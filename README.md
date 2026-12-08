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
make up          # start the cluster, ending in the demo's starting state and a smoke check
make demo-reset  # back to the demo's starting state, between runs
make rehearse    # play the whole demo script in a headless browser, check and record it (see DEMO.md)
make smoke       # check that everything the demo needs is working
make status      # show cluster, namespaces and node metrics
make down        # stop and delete the cluster
```

`make up` starts the Docker daemon if needed, then starts a minikube cluster on
the Docker driver with 8 cores and 8 GB, enables the ingress and metrics-server
addons, creates the `travel-demo` namespace, installs Prometheus from its helm
chart, builds the pricing image, loads it into the cluster and applies
everything in `deploy/`. It then runs `make demo-reset` and `make smoke`, so
it ends pinned to one replica, and it fails if the smoke check fails. It is
safe to rerun.

**`make demo-reset`** returns the cluster to where the demo script starts:
any load run stopped and removed, the autoscaler pinned to one replica, and
the pricing service back at one pod. Run it between rehearsals; it takes a
few seconds and is safe mid-run. It does not clear chart history: the
previous run scrolls off the ops page's 6 minute window on its own.

**`make smoke`** (`deploy/smoke_check.py`) makes five checks and exits
non-zero, naming the ones that failed, if any does not pass within 2 minutes:

| Check | Passes when |
|---|---|
| pricing | the low-days endpoint answers through the ingress with dates |
| ops API | the ops service answers and can read the autoscaler |
| web app | `/` and `/ops` serve the app |
| Prometheus | every pricing pod is a scrape target and is up |
| autoscaler | the autoscaler reports a CPU reading for the pricing pods |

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
makes the same patches:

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
- `SCORE_REPEATS` is set to 200 in the manifest. See [Scaling gate](#scaling-gate) for why.

Measured on the demo laptop with 16 concurrent clients from the host: starting
from idle, the second pod was serving after about 40 s, and each further
doubling took about 45 s. After the load stopped, replicas returned to 1 in
about 90 s.

## Scaling gate

The before and after contrast in PLAN.md is met with these defaults, measured
on the demo laptop on 2026-12-05 (ticket #8).

| Setting | Value | Where |
|---|---|---|
| Profile and peak rate | ramp, 60 requests/s | `make load-start` defaults |
| CPU per request | `SCORE_REPEATS=200`, about 12 ms | `deploy/pricing-api.yaml` |
| Overload limits | 2 scoring at once, 12 in flight, then 503 | `deploy/pricing-api.yaml` |
| Pod size | 250m CPU | `deploy/pricing-api.yaml` |
| Autoscaler | 50% CPU target, 1 to 8 replicas, scale-down window 60 s | `deploy/pricing-api.yaml` |

One pod serves about 9 requests/s, so the peak is roughly 6 times what one pod
can take. Three consecutive runs of each mode, all numbers from Prometheus:

| Run | Target | Run 1 | Run 2 | Run 3 |
|---|---|---|---|---|
| Pinned, p95 over the peak | above 1 s | 1366 ms | 1544 ms | 1420 ms |
| Pinned, errors over the peak | above 5% | 84.3% | 86.5% | 84.8% |
| Autoscaled, p95 from 90 s into the peak | under 200 ms | 24 ms | 25 ms | 25 ms |
| Autoscaled, errors from 90 s into the peak | under 1% | 0.0% | 0.0% | 0.0% |
| Autoscaled, live readings on target after | 90 s of peak | 20 s | 20 s | 30 s |

Re-checked on 2026-12-08 with the web app, ops service and Prometheus all
sharing the cluster (ticket #15), one `make measure` run per mode. Nothing
had drifted, so no setting changed:

| Run | Target | 2026-12-08 |
|---|---|---|
| Pinned, p95 over the peak | above 1 s | 1335 ms |
| Pinned, errors over the peak | above 5% | 83.5% |
| Autoscaled, p95 from 90 s into the peak | under 200 ms | 24 ms |
| Autoscaled, errors from 90 s into the peak | under 1% | 0.0% |

k6 used at most 35m of its 2000m CPU cap and sent every request it was meant
to, so the load generator is not starved.

The demo's running order, talking points, rehearsal results and the fallback
recording are in [DEMO.md](DEMO.md).

- **Scale-up:** the second pod was serving 30 to 40 s into the run, then 4
  pods, then 6. It never needed more than 6 of the 8.
- **Scale-down:** back to 1 replica 88 to 93 s after the load stopped. That is
  the 60 s window plus the autoscaler's metric delay.
- **k6 was not starved:** it peaked at 40m of its 2000m CPU cap, sent every
  request it planned to, and 59.8 to 60.1 requests/s reached the pods.
- An earlier autoscaled run also passed but showed one 10 s reading of 704 ms
  p95 at 80 s into the peak. It did not recur in the three runs above.

To repeat a run (about 5 minutes each):

```
make measure mode=pinned      # exits 0 on pass, 1 on miss, 2 if the load was not delivered
make measure mode=autoscale
```

Keep the laptop awake and plugged in for the demo. If it sleeps mid-run the
cluster freezes and the charts stop; `make measure` prevents sleep on macOS,
but `make load-start` and the ops service do not.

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

The four queries the ops page charts are saved in `ops-api/queries.json`, and
the ops service relays them (`GET /api/ops/metrics`):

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

## Ops service

`ops-api/` is a second FastAPI service, behind the same ingress at `/api/ops`. It
is what the ops page will call. It runs in its own pod with its own CPU, so
the controls keep answering while the pricing service is saturated.

```
make ops-test     # run the tests (fake Kubernetes and Prometheus, no cluster needed)
make deploy       # rebuild both images and roll them out
```

| Endpoint | Purpose |
|---|---|
| `GET /api/ops/load` | Is a run in progress? `state` is `idle`, `running`, `finished` or `failed`, with `elapsedSeconds` of the 180. |
| `POST /api/ops/load` | Start a run. Body `{"profile": "ramp", "rps": 60}`; both optional, those are the defaults. 409 if a run is in progress. |
| `DELETE /api/ops/load` | Stop the run. Safe to call when nothing is running. |
| `GET /api/ops/autoscaler` | Current mode, `pinned` or `autoscale`, with current and desired replicas. |
| `PUT /api/ops/autoscaler` | Switch mode. Body `{"mode": "pinned"}` or `{"mode": "autoscale"}`. |
| `GET /api/ops/metrics?minutes=5&step=5` | The four chart queries as time series: `series.<name>.points` is a list of `[unix seconds, value]`. |
| `GET /api/ops/healthz` | Probes. |

The whole demo with curl:

```
B=http://localhost:8080/api/ops
curl -X PUT  $B/autoscaler -H 'content-type: application/json' -d '{"mode":"pinned"}'
curl -X POST $B/load       -H 'content-type: application/json' -d '{"profile":"ramp"}'
curl "$B/metrics?minutes=1"
curl -X PUT  $B/autoscaler -H 'content-type: application/json' -d '{"mode":"autoscale"}'
curl $B/autoscaler          # replicas rise over the next minute
curl -X DELETE $B/load
```

- The service keeps no state. The k6 Job and the autoscaler object are the
  state, so `make load-start`, `make pin`, `make measure` and this API can be
  mixed freely and always agree.
- A second `POST /api/ops/load` during a run is refused with 409 and the details
  of the run in progress; it does not replace it. A finished run is cleared
  away by the next start.
- It creates the Job from `load/job.yaml`, which is copied into the image, so
  a change to that file needs `make deploy`. The k6 script itself is still
  read from the ConfigMap.
- Permissions (`deploy/ops-api.yaml`): a Role in the `travel-demo` namespace
  only. It may create Jobs, get and delete the Job named `k6-load`, and get
  and patch the autoscaler named `pricing-api`. Nothing else: no pods, no
  secrets, no other namespace.
- No access control, by design: it only ever runs on the demo machine.
- If Kubernetes or Prometheus cannot be reached, the answer is a 502 that
  names which one.

## Web app

`web/` is a Vite, React and TypeScript app, built into an nginx image and
served from the cluster behind the same ingress as the APIs. The ops page is
built, and so is the search form: location, dates, travelers and a submit
summary.

| URL | Page |
|---|---|
| `http://localhost:8080/` | Search form |
| `http://localhost:8080/ops` | Ops page |

```
make deploy      # rebuild all three images and roll them out
make web-dev     # live reload on http://localhost:5173, using the cluster's APIs
make web-check   # type-check and build on the host
make web-test    # component tests (Vitest, jsdom)
```

One URL serves everything, so the browser never makes a cross-origin call
and there is no CORS setup:

| Path | Goes to |
|---|---|
| `/prices` | pricing service |
| `/api/ops` | ops service |
| everything else | web app |

- **Theme:** `web/src/theme.ts` holds the brand name and every color. No
  other file names a color; CSS reads them as `var(--color-...)`. The brand
  name, Kestrel Travel, is a neutral placeholder.
- **Search form:** `web/src/pages/SearchPage.tsx` and `web/src/search/`.
  The city list is imported from `model/destinations.json`, the file the
  model was trained on. Typing matches city, country or airport code and
  ignores accents; arrow keys and enter pick, escape closes. Travelers are
  1 to 9 people with at least one adult. Submit shows a summary and calls no
  API.
- **Calendar:** `web/src/search/DatesField.tsx`, built on react-day-picker.
  One popover picks the depart and return range, one month at a time, from
  today through this month and the 11 after it. While it is open and a city
  is chosen it makes one `GET /prices/low-days` call per month shown, with
  no caching, and marks the days returned. The call is a nicety
  (`useLowPriceDays.ts`): if it fails, or has not answered after 2 seconds,
  the month simply has no markers and no error is shown, and an answer for
  one city and month is never drawn on another.
- **Refresh works on any route.** nginx serves the app for any path that is
  not a file, and the app's router shows the page.
- **Development:** `make web-dev` proxies `/prices` and `/api` to the
  cluster, so the cluster must be up. It needs Node on the host; the image
  build does not.
- The ops API lives under `/api/ops`, not `/ops`, so that `/ops` can be the
  page.

## Ops page

`http://localhost:8080/ops` drives demo steps 2 to 4 with no terminal.

| Demo step | On the page |
|---|---|
| 2. Before | Choose **Pinned to 1**, then **Ramp** and **Start**. p95 latency crosses the red 1 s line and the error rate climbs past 80%. |
| 3. After | Choose **1 to 8**, wait for the charts to settle, and **Start** again. Replicas step up, latency drops under the green 200 ms line, errors go to 0. |
| 4. Stop | **Stop**, or let the 3 minutes run out. Replicas step back down to 1 after about a minute and a half. |

- **Load run:** pick steady, ramp or spike, then Start. The bar shows how far
  through its 3 minutes the run is. Runs use the tuned peak of 60 requests/s.
- **Autoscaler:** the highlighted button is the current mode. It can be
  switched during a run.
- **Charts:** requests per second, p95 latency, error rate and replicas, over
  the last 6 minutes on one shared time axis, refreshed every 2 seconds. The
  large number is the latest reading. The shaded band is the current run.
- **Latency levels:** the 200 ms target and 1 s are drawn as lines, and the
  latency and error readings carry a labelled badge (for example "Over 1 s")
  judged against the acceptance targets.
- **Hover** over any chart to read all four at that moment.
- Sized for a projector: at 1920x1080 everything fits without scrolling.
- The page keeps no state. It shows what the cluster says, so a run started
  with `make load-start` or a mode set with `make pin` appears here too.
- If the ops service cannot be reached, a message says so and the last
  readings stay on screen.
- Switch to **1 to 8** straight after a pinned run and the autoscaler may add
  a replica before the next run starts, because the pod is still busy. Wait
  for requests per second to reach 0 for a cleaner "after" chart.

The code is in `web/src/pages/OpsPage.tsx` and `web/src/ops/`. The charts are
plain SVG drawn by the page, with no chart library. All colors come from
`web/src/theme.ts`.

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
| `GET /prices/low-days?location=LIS&month=2027-03` | Low-price days. 404 for an unknown location, 422 for a malformed month, 503 when the pod is overloaded. |
| `GET /healthz` | Readiness and liveness probes. |
| `GET /metrics` | Prometheus: `pricing_requests_total{status}` and the `pricing_request_duration_seconds` histogram. Both cover the low-days endpoint only. |

- There is no cache. Every request runs the model.
- An overloaded pod sheds load instead of falling over. It scores 2 requests at
  a time (`MAX_CONCURRENT_SCORES`), lets 12 be in flight (`MAX_IN_FLIGHT`), and
  answers the rest at once with 503. Health checks and `/metrics` keep
  answering throughout, which the autoscaler depends on.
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
web/           React app (search form and ops page), served by nginx
pricing-api/   FastAPI pricing service
ops-api/       FastAPI ops service: load runs, autoscaler toggle, chart data
model/         Training script and committed ONNX file
load/          k6 script (three profiles) and its Job template
deploy/        Kubernetes manifests (plain YAML), and helm values for Prometheus
demo/          Scripted rehearsal of the demo, and the fallback recording (not in git)
DEMO.md        Running order and talking points for the demo
Makefile       make up, make down, make deploy, make pin, make autoscale, make queries,
               make load-start, make load-stop
```
