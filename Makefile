# One-command cluster for the travel search scaling demo.
# Capacity (8 cores, 8 GB) is fixed by PLAN.md; override only for debugging.

PROFILE   ?= travel-demo
NAMESPACE ?= travel-demo
CPUS      ?= 8
MEMORY_MB ?= 8192

MINIKUBE := minikube -p $(PROFILE)
KUBECTL  := kubectl --context $(PROFILE)

.DEFAULT_GOAL := help
.PHONY: help up down status check-tools docker-up model model-test \
	pricing-test pricing-image pricing-run

help:
	@echo "make up      start minikube ($(CPUS) cores, $(MEMORY_MB) MB), addons and the $(NAMESPACE) namespace"
	@echo "make down    stop and delete the cluster"
	@echo "make status  show cluster, addon and node state"
	@echo "make model   retrain the price model and rewrite model/price_model.onnx"
	@echo "make model-test  check the committed model loads, scores and reproduces"
	@echo "make pricing-test   run the pricing-api contract tests"
	@echo "make pricing-image  build the pricing-api container image"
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
		--addons=ingress,metrics-server
	$(KUBECTL) apply -f deploy/namespace.yaml
	$(KUBECTL) -n ingress-nginx rollout status deployment/ingress-nginx-controller --timeout=300s
	$(KUBECTL) -n kube-system rollout status deployment/metrics-server --timeout=300s
	@echo "Waiting for node metrics..."
	@tries=0; \
	until $(KUBECTL) top nodes >/dev/null 2>&1; do \
		tries=$$((tries + 1)); \
		if [ $$tries -ge 60 ]; then echo "kubectl top nodes returned no data within 3 minutes"; exit 1; fi; \
		sleep 3; \
	done
	@$(KUBECTL) top nodes
	@echo "Cluster '$(PROFILE)' is up. Namespace: $(NAMESPACE)."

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

pricing-run: pricing-image
	docker run --rm -p 8000:8000 -e SCORE_REPEATS=$(SCORE_REPEATS) pricing-api
