# react-ml-scaling-app
Simple Application for Sandboxing Real-world Scaling Scenarios

A travel search form backed by a small pricing model, with an ops page that
stress tests the system and shows it scaling under load. Everything runs on one
laptop in minikube. See [PLAN.md](PLAN.md) for the full design.

## Prerequisites

| Tool | Used for | Install (macOS) |
|---|---|---|
| Docker | minikube driver, image builds | [Docker Desktop](https://docs.docker.com/desktop/) |
| kubectl | talking to the cluster | `brew install kubectl` |
| helm | Prometheus chart | `brew install helm` |
| minikube | the local cluster | `brew install minikube` |
| Node | the React app in `web/` | `brew install node` |
| Python 3.13 | the FastAPI services and model training | `brew install python@3.13` |
| uv | Python dependency management | `brew install uv` |

Docker must be allowed at least 8 CPUs and more than 8 GB of memory, because
the cluster itself takes 8 cores and 8 GB. In Docker Desktop, set
Settings > Resources > Memory to 12 GB. The default of 8 GB is slightly too
small, and `make up` stops with a message if so.

## Cluster

```
make up       # start the cluster
make status   # show cluster, namespaces and node metrics
make down     # stop and delete the cluster
```

`make up` starts the Docker daemon if needed, then starts a minikube cluster on
the Docker driver with 8 cores and 8 GB, enables the ingress and metrics-server
addons, creates the `travel-demo` namespace, installs Prometheus from its helm
chart, builds the pricing image, loads it into the cluster and applies
everything in `deploy/`. It is safe to rerun.

Everything is served at one URL, **http://localhost:8080**, which is the
cluster's ingress published on the host. No `minikube tunnel` is needed.

```
curl 'localhost:8080/prices/low-days?location=LIS&month=2027-03'
```

The port is fixed when the cluster is created. To use another one, run
`make down` and then `make up HTTP_PORT=9090`.

The cluster uses its own minikube profile and kubectl context, both named
`travel-demo`, so it does not touch any other minikube cluster on the machine:

```
kubectl --context travel-demo -n travel-demo get pods
```

## Deployment and autoscaling

`deploy/pricing-api.yaml` holds the pricing Deployment, Service, Ingress and
HorizontalPodAutoscaler.

```
make deploy      # rebuild the image and roll it out to a running cluster
make pin         # before mode: autoscaler pinned to 1 replica
make autoscale   # after mode: autoscaler free to use 1 to 8 replicas
kubectl --context travel-demo -n travel-demo get hpa pricing-api --watch
```

The two modes are the same autoscaler with a different `maxReplicas`. These are
the exact commands behind `make pin` and `make autoscale`, and the ops service
will make the same patches:

```
kubectl --context travel-demo -n travel-demo patch hpa pricing-api --type merge -p '{"spec":{"maxReplicas":1}}'
kubectl --context travel-demo -n travel-demo patch hpa pricing-api --type merge -p '{"spec":{"maxReplicas":8}}'
```

`make up` and `make deploy` re-apply the manifest, which puts the autoscaler
back in 1 to 8 mode.

- Each pod has a CPU request and limit of 250m, so the autoscaler's percentage
  is a share of what a pod can really use. The target is 50%.
- Because a pod cannot exceed 100% of its limit, a 50% target can at most
  double the replica count per step: 1, 2, 4, 8.
- `make up` lowers the metrics-server sampling interval from the addon's 60 s
  to 15 s. Without this, scale-up waits up to a minute for the first reading.
- Scale-down waits 60 s instead of the default 5 minutes.
- Only `/prices` is routed through the ingress. `/metrics` and `/healthz` are
  reachable inside the cluster only.
- `SCORE_REPEATS` is set to 200 in the manifest as a starting value for tuning.

Measured on the demo laptop with 16 concurrent clients from the host: starting
from idle, the second pod was serving after about 40 s, and each further
doubling took about 45 s. After the load stopped, replicas returned to 1 in
about 90 s.

## Metrics

Prometheus is the only helm-managed component. `make up` installs the
`prometheus-community/prometheus` chart (version pinned in the Makefile) with
`deploy/helm/prometheus-values.yaml`: one Prometheus server and
kube-state-metrics, nothing else. No Grafana, alertmanager or node exporter.

- It scrapes every pricing pod and kube-state-metrics every 5 seconds.
- It keeps 2 hours of data in the pod's own storage, which is lost when the
  pod restarts.
- Limits are 0.5 core and 512 MB. Under a light test it used about 3 millicores
  and 54 MB.
- Inside the cluster it is at `http://prometheus-server.travel-demo.svc`. It is
  not exposed through the ingress.

The four queries the ops page charts are saved in `ops-api/queries.json`, for
the ops service to relay:

| Name | Meaning |
|---|---|
| `requestsPerSecond` | Requests per second, summed over all pricing pods. |
| `p95LatencySeconds` | 95th percentile latency across all pricing pods. |
| `errorRate` | Share of requests answered with a 5xx status, 0 to 1. |
| `replicaCount` | Pricing pods that are ready to serve. |

Each query returns exactly one series and returns 0 when there is no traffic.
All use a 20 second window, so a chart reacts to a change within about 20
seconds.

```
make queries     # print the current value of each query
```

Latency and status are measured inside the pricing pods. A request that the
ingress rejects or times out before a pod answers is not counted.

## Load runs

Load comes from k6, running as a Kubernetes Job inside the cluster and calling
the same ingress the browser uses. Every run lasts 3 minutes.

```
make load-start profile=ramp rps=60   # profile: steady, ramp or spike; rps: peak requests per second
make load-logs                        # follow k6's output; the summary prints at the end
make load-stop                        # stop early
make queries                          # what Prometheus sees right now
```

| Profile | Shape |
|---|---|
| `steady` | Peak rate for the whole 3 minutes. |
| `ramp` | Climbs from 10% to peak over 1 minute, then holds peak for 2 minutes. |
| `spike` | 20% of peak, with a sudden 1 minute burst at peak starting at 0:45. |

- `load/low-days.js` is the script and `load/job.yaml` is the Job template.
  `make load-start` fills in the profile and peak rate and creates the Job, so
  changing either needs no image build. Script edits also take effect on the
  next `make load-start`.
- There is only ever one run. Starting a new one replaces the current one.
- Requests step through all 600 combinations of 50 cities and the next 12
  months in a fixed order, so every combination is hit once per 600 requests.
- k6 sends at a fixed arrival rate. When the service slows down, k6 keeps
  sending at the same rate, as real users would.
- A request fails if it takes longer than 2 seconds, which is when the
  calendar gives up.
- The k6 pod is capped at 2 cores. If `kubectl top pod` shows it at the cap,
  it cannot hold its rate and the charts are not trustworthy.

## Price model

`model/price_model.onnx` is a small gradient-boosted regressor trained on
synthetic prices. It is committed, so nothing needs training at startup.

```
make model        # retrain; reproduces the committed file byte for byte
make model-test   # load it in ONNX Runtime, score every city and month, check it reproduces
```

- Input `features`: float32 `[N, 4]` of destination index, day of week
  (0 = Monday), day of year (1 to 366), days until departure.
- Output `price`: float32 `[N, 1]`.
- `model/destinations.json` is the single list of the 50 cities. The
  destination index is a city's position in that list, and the codes are also
  stored in the ONNX metadata under `destinations`. The front end reads the
  same file.
- Days can have exactly equal prices, so pick the cheapest 25% of a month by
  rank (sort and take the first quarter), not by a price threshold.

## Pricing service

`pricing-api/` is a FastAPI service that scores a whole month with the ONNX
model in one batch and returns the cheapest 25% of days.

```
make pricing-test    # contract tests
make pricing-run     # build the image and serve on localhost:8000
curl 'localhost:8000/prices/low-days?location=LIS&month=2027-03'
# {"lowPriceDates":["2027-03-02","2027-03-09", ...]}
```

| Endpoint | Purpose |
|---|---|
| `GET /prices/low-days?location=LIS&month=2027-03` | Low-price days. 404 for an unknown location, 422 for a malformed month. |
| `GET /healthz` | Readiness and liveness probes. |
| `GET /metrics` | Prometheus: `pricing_requests_total{status}` and the `pricing_request_duration_seconds` histogram. Both cover the low-days endpoint only. |

- There is no cache. Every request runs the model.
- Days until departure is counted from the current date, so the answer for a
  location and month is stable within a day but can change overnight.
- `SCORE_REPEATS` (default 1) is the tuning knob: each request scores the month
  that many times. It is real CPU work, not a sleep. Measured in the container
  on the demo laptop: about 1.9 ms of CPU per request at 1, 4 ms at 50, 12 ms
  at 200 and 55 ms at 1000 (roughly 0.05 ms per repeat). Try it with
  `make pricing-run SCORE_REPEATS=200`.
- `MODEL_PATH` overrides where the ONNX file is read from.

## Layout

```
web/           React app (search form and ops page)
pricing-api/   FastAPI pricing service
ops-api/       FastAPI ops service (so far: the Prometheus queries)
model/         Training script and committed ONNX file
load/          k6 script (three profiles) and its Job template
deploy/        Kubernetes manifests (plain YAML), and helm values for Prometheus
Makefile       make up, make down, make deploy, make pin, make autoscale, make queries,
               make load-start, make load-stop
```
