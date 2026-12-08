# One-command cluster for the travel search scaling demo.
# Capacity (8 cores, 8 GB) is fixed by PLAN.md; override only for debugging.

PROFILE   ?= travel-demo
NAMESPACE ?= travel-demo
CPUS      ?= 8
MEMORY_MB ?= 8192
# The one URL for the browser and the API: http://localhost:$(HTTP_PORT).
# It is fixed when the cluster is created; to change it, `make down` first.
HTTP_PORT ?= 8080
# Prometheus is the only helm-managed component. The chart version is pinned
# so the demo does not change under us.
PROMETHEUS_CHART_VERSION ?= 31.0.2

MINIKUBE := minikube -p $(PROFILE)
KUBECTL  := kubectl --context $(PROFILE)

.DEFAULT_GOAL := help
.PHONY: help up down status check-tools docker-up model model-test \
	pricing-test pricing-image pricing-run ops-test ops-image web-image web-dev web-check web-test deploy pin autoscale \
	prometheus queries load-config load-start load-stop load-logs measure demo-reset smoke rehearse

help:
	@echo "make up      start minikube ($(CPUS) cores, $(MEMORY_MB) MB) and deploy everything to http://localhost:$(HTTP_PORT)"
	@echo "make deploy  rebuild the images and re-apply the manifests on a running cluster"
	@echo "make load-start profile=ramp rps=60  start a 3 minute k6 run (profile: steady, ramp or spike)"
	@echo "make load-stop   stop the current run early"
	@echo "make load-logs   follow the current run's k6 output"
	@echo "make measure mode=pinned rps=60  run a full ramp in one mode (pinned or autoscale) and judge it against the targets"
	@echo "make queries  print the current value of the four ops page queries"
	@echo "make pin        before mode: autoscaler pinned to 1 replica"
	@echo "make autoscale  after mode: autoscaler free to use 1 to 8 replicas"
	@echo "make demo-reset  back to the demo's starting state: no load run, autoscaler pinned, one pricing pod"
	@echo "make rehearse  run the whole demo script in a headless browser, check each step and record it (about 8 minutes)"
	@echo "make smoke   check that everything the demo needs is working"
	@echo "make down    stop and delete the cluster"
	@echo "make status  show cluster, addon and node state"
	@echo "make model   retrain the price model and rewrite model/price_model.onnx"
	@echo "make model-test  check the committed model loads, scores and reproduces"
	@echo "make pricing-test   run the pricing-api contract tests"
	@echo "make pricing-image  build the pricing-api container image"
	@echo "make ops-test       run the ops-api tests"
	@echo "make ops-image      build the ops-api container image"
	@echo "make web-dev        run the web app on localhost:5173 with live reload, using the cluster's APIs"
	@echo "make web-check      type-check and build the web app on the host"
	@echo "make web-test       run the web app's tests on the host"
	@echo "make web-image      build the web container image"
	@echo "make pricing-run    run the image on localhost:8000 (SCORE_REPEATS=N to raise CPU per request)"

check-tools:
	@missing=""; \
	for tool in docker kubectl helm minikube; do \
		command -v $$tool >/dev/null 2>&1 || missing="$$missing $$tool"; \
	done; \
	if [ -n "$$missing" ]; then \
		echo "Missing prerequisites:$$missing (see README.md)"; exit 1; \
	fi

# Start the Docker daemon if it is not running, then check it can fit the cluster.
docker-up: check-tools
	@if ! docker info >/dev/null 2>&1; then \
		echo "Docker daemon is not running, starting it..."; \
		if [ "$$(uname)" = "Darwin" ]; then open -ga Docker; \
		else sudo systemctl start docker; fi; \
		tries=0; \
		until docker info >/dev/null 2>&1; do \
			tries=$$((tries + 1)); \
			if [ $$tries -ge 60 ]; then echo "Docker did not start within 2 minutes"; exit 1; fi; \
			sleep 2; \
		done; \
	fi
	@cpus=$$(docker info --format '{{.NCPU}}'); \
	mem_mb=$$(( $$(docker info --format '{{.MemTotal}}') / 1048576 )); \
	if [ $$cpus -lt $(CPUS) ] || [ $$mem_mb -lt $(MEMORY_MB) ]; then \
		echo "Docker has $$cpus CPUs and $$mem_mb MB, but the cluster needs $(CPUS) CPUs and $(MEMORY_MB) MB."; \
		echo "Raise the limits in Docker Desktop > Settings > Resources (12 GB memory recommended), then rerun."; \
		exit 1; \
	fi

up: docker-up
	$(MINIKUBE) start --driver=docker --cpus=$(CPUS) --memory=$(MEMORY_MB) \
		--ports=127.0.0.1:$(HTTP_PORT):80 \
		--addons=ingress,metrics-server
	$(KUBECTL) apply -f deploy/namespace.yaml
	$(KUBECTL) -n ingress-nginx rollout status deployment/ingress-nginx-controller --timeout=300s
	@# The addon samples CPU every 60 s, which alone would delay scale-up by
	@# up to a minute. 15 s matches the autoscaler's own sync period.
	@args=$$($(KUBECTL) -n kube-system get deployment metrics-server \
		-o jsonpath='{.spec.template.spec.containers[0].args}' \
		| sed 's/--metric-resolution=[0-9]*s/--metric-resolution=15s/'); \
	$(KUBECTL) -n kube-system patch deployment metrics-server --type json \
		-p "[{\"op\":\"replace\",\"path\":\"/spec/template/spec/containers/0/args\",\"value\":$$args}]"
	$(KUBECTL) -n kube-system rollout status deployment/metrics-server --timeout=300s
	@echo "Waiting for node metrics..."
	@tries=0; \
	until $(KUBECTL) top nodes >/dev/null 2>&1; do \
		tries=$$((tries + 1)); \
		if [ $$tries -ge 60 ]; then echo "kubectl top nodes returned no data within 3 minutes"; exit 1; fi; \
		sleep 3; \
	done
	@$(KUBECTL) top nodes
	@# Leave the cluster as the demo starts, and prove it works. A failed
	@# smoke check fails `make up`.
	@$(MAKE) --no-print-directory prometheus deploy demo-reset smoke
	@echo "Cluster '$(PROFILE)' is up. Namespace: $(NAMESPACE)."
	@echo "Search form: http://localhost:$(HTTP_PORT)/   Ops page: http://localhost:$(HTTP_PORT)/ops"

down:
	$(MINIKUBE) delete

status:
	-@$(MINIKUBE) status
	-@$(KUBECTL) get nodes,ns
	-@$(KUBECTL) top nodes

# The trained file is committed; retraining is only needed after changing
# model/train.py or model/destinations.json.
model:
	cd model && uv run --frozen train.py

model-test:
	cd model && uv run --frozen pytest -q

SCORE_REPEATS ?= 1

pricing-test:
	cd pricing-api && uv run --frozen pytest -q

# The build context is the repository root, because the image includes
# model/price_model.onnx.
pricing-image:
	docker build -f pricing-api/Dockerfile -t pricing-api .

ops-test:
	cd ops-api && uv run --frozen pytest -q

# Also built from the repository root: the image includes load/job.yaml.
ops-image:
	docker build -f ops-api/Dockerfile -t ops-api .

# The image build needs only Docker. The two host targets need Node.
web-image:
	docker build -f web/Dockerfile -t web .

web/node_modules: web/package-lock.json
	cd web && npm ci
	@touch $@

# API calls are proxied to the cluster (CLUSTER_URL, default localhost:8080),
# so the cluster must be up.
web-dev: web/node_modules
	cd web && CLUSTER_URL=http://localhost:$(HTTP_PORT) npm run dev

web-check: web/node_modules
	cd web && npm run build

web-test: web/node_modules
	cd web && npm test

# Prometheus server plus kube-state-metrics, scraping the pricing pods every
# 5 s. See deploy/helm/prometheus-values.yaml.
prometheus:
	helm --kube-context $(PROFILE) upgrade --install prometheus prometheus \
		--repo https://prometheus-community.github.io/helm-charts \
		--version $(PROMETHEUS_CHART_VERSION) \
		--namespace $(NAMESPACE) \
		--values deploy/helm/prometheus-values.yaml \
		--wait --timeout 300s

# Run the queries in ops-api/queries.json against the cluster's Prometheus.
queries:
	@python3 ops-api/check_queries.py --context $(PROFILE) --namespace $(NAMESPACE)

# Build on the host, copy the images into the cluster, apply, and restart the
# pods so they pick up the new images (the tags do not change).
deploy: pricing-image ops-image web-image
	$(MINIKUBE) image load pricing-api:latest
	$(MINIKUBE) image load ops-api:latest
	$(MINIKUBE) image load web:latest
	$(KUBECTL) apply -f deploy/
	@$(MAKE) --no-print-directory load-config
	$(KUBECTL) -n $(NAMESPACE) rollout restart deployment/pricing-api deployment/ops-api deployment/web
	$(KUBECTL) -n $(NAMESPACE) rollout status deployment/pricing-api --timeout=180s
	$(KUBECTL) -n $(NAMESPACE) rollout status deployment/ops-api --timeout=180s
	$(KUBECTL) -n $(NAMESPACE) rollout status deployment/web --timeout=180s

# Load runs: a k6 Job inside the cluster, aimed at the ingress.
profile ?= ramp
rps     ?= 60

# The k6 script and the city list, as a ConfigMap the Job mounts.
load-config:
	@$(KUBECTL) -n $(NAMESPACE) create configmap k6-load \
		--from-file=load/low-days.js --from-file=model/destinations.json \
		--dry-run=client -o yaml | $(KUBECTL) apply -f -

# Replaces any run in progress: there is only ever one k6 Job.
load-start: load-config load-stop
	@case "$(profile)" in steady|ramp|spike) ;; *) echo "profile must be steady, ramp or spike"; exit 1;; esac
	@case "$(rps)" in ''|*[!0-9]*) echo "rps must be a whole number"; exit 1;; esac
	@sed -e 's/$${PROFILE}/$(profile)/' -e 's/$${PEAK_RPS}/$(rps)/' load/job.yaml | $(KUBECTL) apply -f -
	@echo "Started: profile=$(profile), peak $(rps) requests/s, 3 minutes. Follow with: make load-logs"

load-stop:
	@$(KUBECTL) -n $(NAMESPACE) delete job k6-load --ignore-not-found --wait=true

load-logs:
	@$(KUBECTL) -n $(NAMESPACE) wait --for=condition=Ready pod -l app=k6-load --timeout=120s >/dev/null
	@$(KUBECTL) -n $(NAMESPACE) logs -f job/k6-load

# One complete ramp run in one mode, judged against the acceptance targets in
# PLAN.md with numbers read from Prometheus. Takes about 4 to 5 minutes.
# On macOS, caffeinate keeps the laptop awake: a sleep mid-run freezes the
# cluster and ruins the measurement.
mode ?= autoscale
KEEP_AWAKE := $(shell command -v caffeinate >/dev/null 2>&1 && echo "caffeinate -is")
measure:
	@$(KEEP_AWAKE) python3 load/measure_run.py --mode $(mode) --rps $(rps) --context $(PROFILE) --namespace $(NAMESPACE)

# The two demo modes. The ops service will make the same two patches.
pin:
	$(KUBECTL) -n $(NAMESPACE) patch hpa pricing-api --type merge -p '{"spec":{"maxReplicas":1}}'

autoscale:
	$(KUBECTL) -n $(NAMESPACE) patch hpa pricing-api --type merge -p '{"spec":{"maxReplicas":8}}'

# The demo's starting state (demo script step 2): no load run, autoscaler
# pinned, one pricing pod. Safe to run at any time, including mid-run.
# The scale to 1 is explicit because the autoscaler, left to itself, waits
# out its one minute scale-down window. Chart history is kept: the previous
# run scrolls off the ops page's 6 minute window on its own.
demo-reset: load-stop pin
	$(KUBECTL) -n $(NAMESPACE) scale deployment pricing-api --replicas=1
	$(KUBECTL) -n $(NAMESPACE) rollout status deployment/pricing-api --timeout=180s
	@echo "Waiting for the extra pricing pods to go..."
	@tries=0; \
	until [ "$$($(KUBECTL) -n $(NAMESPACE) get pods -l app=pricing-api --no-headers 2>/dev/null | wc -l)" -eq 1 ]; do \
		tries=$$((tries + 1)); \
		if [ $$tries -ge 60 ]; then echo "pricing-api did not settle at one pod within 2 minutes"; exit 1; fi; \
		sleep 2; \
	done
	@echo "Reset: no load run, autoscaler pinned to 1, one pricing pod."

# Also the last step of `make up`. See deploy/smoke_check.py for the checks.
smoke:
	@python3 deploy/smoke_check.py --url http://localhost:$(HTTP_PORT) --context $(PROFILE) --namespace $(NAMESPACE)

# The demo script in PLAN.md, driven through the real pages in headless
# Chrome from the starting state, with each step checked and timed. Writes a
# log, screenshots and (with ffmpeg installed) recording.mp4 to demo/out/<run>.
# See DEMO.md.
run ?= $(shell date +%Y%m%d-%H%M%S)
rehearse: demo-reset
	@$(KEEP_AWAKE) node demo/rehearse.mjs --url http://localhost:$(HTTP_PORT) --out demo/out/$(run) --record --clean-charts

pricing-run: pricing-image
	docker run --rm -p 8000:8000 -e SCORE_REPEATS=$(SCORE_REPEATS) pricing-api
