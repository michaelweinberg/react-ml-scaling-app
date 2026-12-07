"""Tests for the ops API against a fake Kubernetes API and a fake Prometheus."""

import json
import time
from datetime import UTC, datetime

import httpx2
import pytest
from fastapi.testclient import TestClient

import main

NS = "travel-demo"
JOBS = f"/apis/batch/v1/namespaces/{NS}/jobs"
HPA = f"/apis/autoscaling/v2/namespaces/{NS}/horizontalpodautoscalers/pricing-api"


class FakeKube:
    """Just enough of the Kubernetes API: one Job slot and one autoscaler."""

    def __init__(self):
        self.job = None
        self.max_replicas = 8
        self.requests = []

    def handler(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append((request.method, request.url.path))
        started = datetime.fromtimestamp(time.time() - 42, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        path = request.url.path
        if path == JOBS and request.method == "POST":
            if self.job is not None:
                return httpx2.Response(409, json={"reason": "AlreadyExists"})
            self.job = json.loads(request.content)
            self.job["status"] = {"startTime": started, "active": 1}
            return httpx2.Response(201, json=self.job)
        if path == f"{JOBS}/k6-load":
            if self.job is None:
                return httpx2.Response(404, json={"reason": "NotFound"})
            if request.method == "DELETE":
                assert json.loads(request.content) == {"propagationPolicy": "Background"}
                self.job = None
                return httpx2.Response(200, json={})
            return httpx2.Response(200, json=self.job)
        if path == HPA:
            if request.method == "PATCH":
                assert request.headers["content-type"] == "application/merge-patch+json"
                self.max_replicas = json.loads(request.content)["spec"]["maxReplicas"]
            return httpx2.Response(
                200,
                json={
                    "spec": {"minReplicas": 1, "maxReplicas": self.max_replicas},
                    "status": {"currentReplicas": 1, "desiredReplicas": 1},
                },
            )
        return httpx2.Response(403, json={"reason": "Forbidden"})

    def finish(self, condition="Complete"):
        self.job["status"] = {"conditions": [{"type": condition, "status": "True"}]}


def fake_prometheus(request: httpx2.Request) -> httpx2.Response:
    assert request.url.path == "/api/v1/query_range"
    start, step = int(request.url.params["start"]), int(request.url.params["step"])
    values = [[start, "1.5"], [start + step, "NaN"]]
    return httpx2.Response(200, json={"status": "success", "data": {"result": [{"values": values}]}})


@pytest.fixture
def kube():
    return FakeKube()


@pytest.fixture
def client(kube):
    app = main.create_app(
        httpx2.AsyncClient(transport=httpx2.MockTransport(kube.handler), base_url="https://kube"),
        httpx2.AsyncClient(transport=httpx2.MockTransport(fake_prometheus), base_url="http://prom"),
        NS,
    )
    return TestClient(app)


def test_idle_when_there_is_no_job(client):
    assert client.get("/api/ops/load").json() == {"running": False, "state": "idle"}


def test_start_reports_the_run_and_creates_the_same_job_as_make(client, kube):
    response = client.post("/api/ops/load", json={"profile": "spike", "rps": 40})
    assert response.status_code == 201
    body = response.json()
    assert body.pop("startedAt").endswith("Z")
    assert body.pop("elapsedSeconds") in (42, 43)
    assert body == {
        "running": True,
        "state": "running",
        "profile": "spike",
        "peakRps": 40,
        "durationSeconds": 180,
    }
    assert client.get("/api/ops/load").json() == response.json()
    container = kube.job["spec"]["template"]["spec"]["containers"][0]
    env = {e["name"]: e["value"] for e in container["env"]}
    assert (env["PROFILE"], env["PEAK_RPS"]) == ("spike", "40")
    assert kube.job["metadata"] == {"name": "k6-load", "namespace": NS, "labels": {"app": "k6-load"}}
    assert container["resources"]["limits"]["cpu"] == "2"


def test_start_defaults_to_the_tuned_ramp(client):
    body = client.post("/api/ops/load").json()
    assert (body["profile"], body["peakRps"]) == ("ramp", 60)


def test_start_while_running_is_refused_and_leaves_the_run_alone(client, kube):
    client.post("/api/ops/load", json={"profile": "ramp", "rps": 60})
    response = client.post("/api/ops/load", json={"profile": "steady", "rps": 10})
    assert response.status_code == 409
    detail = response.json()["detail"]
    assert "already in progress" in detail["message"]
    assert (detail["run"]["profile"], detail["run"]["peakRps"]) == ("ramp", 60)
    assert ("DELETE", f"{JOBS}/k6-load") not in kube.requests


def test_start_that_loses_a_race_is_refused(client, kube):
    # The Job appears between this request's check and its create.
    real = kube.handler

    def racing(request):
        if request.method == "POST":
            kube.job = main.build_job(main.job_template(), NS, "ramp", 60)
        return real(request)

    app = main.create_app(
        httpx2.AsyncClient(transport=httpx2.MockTransport(racing), base_url="https://kube"),
        httpx2.AsyncClient(transport=httpx2.MockTransport(fake_prometheus), base_url="http://prom"),
        NS,
    )
    response = TestClient(app).post("/api/ops/load", json={"profile": "steady"})
    assert response.status_code == 409
    assert response.json()["detail"]["run"]["profile"] == "ramp"


@pytest.mark.parametrize("condition, state", [("Complete", "finished"), ("Failed", "failed")])
def test_a_finished_run_is_reported_and_replaced_by_the_next_start(client, kube, condition, state):
    client.post("/api/ops/load", json={"profile": "ramp"})
    kube.finish(condition)
    status = client.get("/api/ops/load").json()
    assert (status["running"], status["state"]) == (False, state)
    assert status["elapsedSeconds"] == (180 if state == "finished" else None)
    response = client.post("/api/ops/load", json={"profile": "steady"})
    assert response.status_code == 201
    assert response.json()["profile"] == "steady"


def test_stop_removes_the_run_and_is_safe_to_repeat(client, kube):
    client.post("/api/ops/load")
    assert client.delete("/api/ops/load").json() == {"running": False, "state": "idle"}
    assert kube.job is None
    assert client.delete("/api/ops/load").status_code == 200


@pytest.mark.parametrize("body", [{"profile": "flood"}, {"rps": 0}, {"rps": 501}, {"rps": "fast"}])
def test_bad_start_requests_are_rejected(client, kube, body):
    assert client.post("/api/ops/load", json=body).status_code == 422
    assert kube.job is None


def test_autoscaler_toggle(client, kube):
    assert client.get("/api/ops/autoscaler").json() == {
        "mode": "autoscale", "minReplicas": 1, "maxReplicas": 8,
        "currentReplicas": 1, "desiredReplicas": 1,
    }
    pinned = client.put("/api/ops/autoscaler", json={"mode": "pinned"}).json()
    assert (pinned["mode"], pinned["maxReplicas"]) == ("pinned", 1)
    assert client.get("/api/ops/autoscaler").json()["mode"] == "pinned"
    free = client.put("/api/ops/autoscaler", json={"mode": "autoscale"}).json()
    assert (free["mode"], free["maxReplicas"]) == ("autoscale", 8)
    assert client.put("/api/ops/autoscaler", json={"mode": "off"}).status_code == 422


def test_metrics_returns_all_four_series(client):
    response = client.get("/api/ops/metrics", params={"minutes": 1, "step": 5})
    assert response.status_code == 200
    body = response.json()
    assert body["step"] == 5 and body["end"] - body["start"] == 60 and body["end"] % 5 == 0
    assert set(body["series"]) == {"requestsPerSecond", "p95LatencySeconds", "errorRate", "replicaCount"}
    series = body["series"]["p95LatencySeconds"]
    assert series["unit"] == "seconds"
    # Numbers, not Prometheus's strings; NaN becomes null so the JSON is valid.
    assert series["points"] == [[body["start"], 1.5], [body["start"] + 5, None]]


@pytest.mark.parametrize("params", [{"minutes": 0}, {"minutes": 31}, {"step": 0}, {"step": 61}])
def test_metrics_rejects_out_of_range_windows(client, params):
    assert client.get("/api/ops/metrics", params=params).status_code == 422


def test_upstream_failure_is_a_502_that_says_what_failed(kube):
    def down(request):
        raise httpx2.ConnectError("connection refused", request=request)

    app = main.create_app(
        httpx2.AsyncClient(transport=httpx2.MockTransport(kube.handler), base_url="https://kube"),
        httpx2.AsyncClient(transport=httpx2.MockTransport(down), base_url="http://prom"),
        NS,
    )
    client = TestClient(app)
    response = client.get("/api/ops/metrics")
    assert response.status_code == 502
    assert "prom" in response.json()["detail"]
    # The controls do not depend on Prometheus.
    assert client.get("/api/ops/load").status_code == 200


def test_kubernetes_refusal_is_a_502():
    app = main.create_app(
        httpx2.AsyncClient(
            transport=httpx2.MockTransport(lambda r: httpx2.Response(403, text="forbidden")),
            base_url="https://kube",
        ),
        httpx2.AsyncClient(transport=httpx2.MockTransport(fake_prometheus), base_url="http://prom"),
        NS,
    )
    response = TestClient(app).get("/api/ops/autoscaler")
    assert response.status_code == 502
    assert "403" in response.json()["detail"]


def test_health(client):
    assert client.get("/api/ops/healthz").json() == {"status": "ok"}
