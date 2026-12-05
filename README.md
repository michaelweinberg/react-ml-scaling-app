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
addons, and creates the `travel-demo` namespace. It finishes once the ingress
controller is ready and `kubectl top nodes` returns data. It is safe to rerun.

The cluster uses its own minikube profile and kubectl context, both named
`travel-demo`, so it does not touch any other minikube cluster on the machine:

```
kubectl --context travel-demo -n travel-demo get pods
```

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

## Layout

```
web/           React app (search form and ops page)
pricing-api/   FastAPI pricing service
ops-api/       FastAPI ops service
model/         Training script and committed ONNX file
load/          k6 scripts and profiles
deploy/        Kubernetes manifests (plain YAML)
Makefile       make up, make down
```
