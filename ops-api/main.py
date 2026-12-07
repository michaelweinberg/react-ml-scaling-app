"""Ops API: the controls and charts behind the ops page.

    GET    /api/ops/load         is a load run in progress?
    POST   /api/ops/load         start a run: {"profile": "ramp", "rps": 60}
    DELETE /api/ops/load         stop the run
    GET    /api/ops/autoscaler   current mode: "pinned" (1 replica) or "autoscale" (1 to 8)
    PUT    /api/ops/autoscaler   switch mode: {"mode": "pinned"}
    GET    /api/ops/metrics      the four chart queries as time series
    GET    /api/ops/healthz      readiness and liveness

A separate service from the pricing API, so a saturated pricing service never
slows the controls. It holds no state of its own: the k6 Job and the
autoscaler object in the cluster are the state, so `make load-start`,
`make pin` and this API always agree.

It talks to the Kubernetes API with the pod's service account, which may only
touch Jobs and the pricing autoscaler in its own namespace
(deploy/ops-api.yaml), and to Prometheus over plain HTTP.

Environment
    PROMETHEUS_URL          default http://prometheus-server
    JOB_TEMPLATE            default job.yaml beside this file, else ../load/job.yaml
    AUTOSCALE_MAX_REPLICAS  default 8; keep in step with deploy/pricing-api.yaml
    DEFAULT_PEAK_RPS        default 60, the tuned peak (README, "Scaling gate")
"""

import asyncio
import json
import math
import os
import ssl
import time
from datetime import datetime
from pathlib import Path
from typing import Annotated, Literal

import httpx2
import yaml
from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

HERE = Path(__file__).parent
QUERIES = json.loads((HERE / "queries.json").read_text())["queries"]

JOB_NAME = "k6-load"
AUTOSCALER_NAME = "pricing-api"
RUN_SECONDS = 180  # every profile in load/low-days.js lasts 3 minutes
AUTOSCALE_MAX_REPLICAS = int(os.environ.get("AUTOSCALE_MAX_REPLICAS", "8"))
DEFAULT_PEAK_RPS = int(os.environ.get("DEFAULT_PEAK_RPS", "60"))
SERVICE_ACCOUNT = Path("/var/run/secrets/kubernetes.io/serviceaccount")

Profile = Literal["steady", "ramp", "spike"]
Mode = Literal["pinned", "autoscale"]


class StartRun(BaseModel):
    profile: Profile = "ramp"
    rps: int = Field(default=DEFAULT_PEAK_RPS, ge=1, le=500, description="Peak requests per second")


class SetMode(BaseModel):
    mode: Mode


def job_template() -> str:
    candidates = [HERE / "job.yaml", HERE.parent / "load" / "job.yaml"]
    if "JOB_TEMPLATE" in os.environ:
        candidates = [Path(os.environ["JOB_TEMPLATE"])]
    for path in candidates:
        if path.exists():
            return path.read_text()
    raise FileNotFoundError(f"No k6 Job template at {', '.join(map(str, candidates))}")


def build_job(template: str, namespace: str, profile: str, rps: int) -> dict:
    """The same substitution `make load-start` does with sed."""
    job = yaml.safe_load(template.replace("${PROFILE}", profile).replace("${PEAK_RPS}", str(rps)))
    job["metadata"]["namespace"] = namespace
    return job


def describe_run(job: dict | None) -> dict:
    """What the ops page needs to know about the current k6 Job, if any."""
    if job is None:
        return {"running": False, "state": "idle"}
    conditions = {
        c["type"] for c in job.get("status", {}).get("conditions", []) if c.get("status") == "True"
    }
    if "Complete" in conditions:
        state = "finished"
    elif "Failed" in conditions:
        state = "failed"
    else:
        state = "running"  # includes the second or two before the pod starts
    env = {
        e["name"]: e.get("value")
        for e in job["spec"]["template"]["spec"]["containers"][0].get("env", [])
    }
    peak = env.get("PEAK_RPS")
    started = job.get("status", {}).get("startTime") or job["metadata"].get("creationTimestamp")
    # Worked out here, on the cluster's clock, so the progress bar does not
    # depend on the browser's clock agreeing with the cluster's.
    elapsed = None
    if state == "finished":
        elapsed = RUN_SECONDS
    elif started:
        since = time.time() - datetime.fromisoformat(started.replace("Z", "+00:00")).timestamp()
        elapsed = round(min(max(since, 0), RUN_SECONDS))
    return {
        "running": state == "running",
        "state": state,
        "profile": env.get("PROFILE"),
        "peakRps": int(peak) if peak and peak.isdigit() else None,
        "startedAt": started,
        "elapsedSeconds": elapsed,
        "durationSeconds": RUN_SECONDS,
    }


def describe_autoscaler(hpa: dict) -> dict:
    spec, status = hpa["spec"], hpa.get("status", {})
    return {
        "mode": "pinned" if spec["maxReplicas"] == 1 else "autoscale",
        "minReplicas": spec.get("minReplicas", 1),
        "maxReplicas": spec["maxReplicas"],
        "currentReplicas": status.get("currentReplicas"),
        "desiredReplicas": status.get("desiredReplicas"),
    }


def create_app(kube: httpx2.AsyncClient, prometheus: httpx2.AsyncClient, namespace: str) -> FastAPI:
    """Build the app around two HTTP clients, so tests can pass in fakes."""
    app = FastAPI(title="ops-api")
    jobs_url = f"/apis/batch/v1/namespaces/{namespace}/jobs"
    job_url = f"{jobs_url}/{JOB_NAME}"
    hpa_url = f"/apis/autoscaling/v2/namespaces/{namespace}/horizontalpodautoscalers/{AUTOSCALER_NAME}"
    template = job_template()

    @app.exception_handler(httpx2.HTTPError)
    async def upstream_failed(request, exc: httpx2.HTTPError) -> JSONResponse:
        # Kubernetes or Prometheus is unreachable or refused us. Say which,
        # so the ops page can show something more useful than "500".
        try:
            where = exc.request.url.host
        except RuntimeError:  # the error carries no request
            where = "upstream"
        detail = f"{where}: {exc}"
        if isinstance(exc, httpx2.HTTPStatusError):
            detail = f"{where} answered {exc.response.status_code}: {exc.response.text[:300]}"
        return JSONResponse(status_code=502, content={"detail": detail})

    async def get_job() -> dict | None:
        response = await kube.get(job_url)
        if response.status_code == 404:
            return None
        response.raise_for_status()
        return response.json()

    async def delete_job() -> None:
        """Delete the Job and its pod, and wait until the Job is gone."""
        # Background: the Job disappears at once and its pod is stopped
        # right after (within the pod's 5 s grace period).
        response = await kube.request(
            "DELETE", job_url, json={"propagationPolicy": "Background"}
        )
        if response.status_code != 404:
            response.raise_for_status()
        deadline = time.monotonic() + 10
        while await get_job() is not None:
            if time.monotonic() > deadline:
                raise HTTPException(status_code=504, detail="The k6 Job was not deleted within 10 s")
            await asyncio.sleep(0.2)

    @app.get("/api/ops/load")
    async def load_status() -> dict:
        return describe_run(await get_job())

    @app.post("/api/ops/load", status_code=201)
    async def start_load(run: StartRun | None = None) -> dict:
        run = run or StartRun()
        current = describe_run(await get_job())
        if current["running"]:
            raise HTTPException(
                status_code=409,
                detail={"message": "A load run is already in progress. Stop it first.", "run": current},
            )
        if current["state"] != "idle":
            await delete_job()  # clear away the last finished run
        response = await kube.post(jobs_url, json=build_job(template, namespace, run.profile, run.rps))
        if response.status_code == 409:
            # Someone else started a run between our check and our create.
            raise HTTPException(
                status_code=409,
                detail={
                    "message": "A load run is already in progress. Stop it first.",
                    "run": describe_run(await get_job()),
                },
            )
        response.raise_for_status()
        return describe_run(response.json())

    @app.delete("/api/ops/load")
    async def stop_load() -> dict:
        """Stop the run. Safe to call when nothing is running."""
        await delete_job()
        return describe_run(None)

    @app.get("/api/ops/autoscaler")
    async def autoscaler() -> dict:
        response = await kube.get(hpa_url)
        response.raise_for_status()
        return describe_autoscaler(response.json())

    @app.put("/api/ops/autoscaler")
    async def set_autoscaler(body: SetMode) -> dict:
        """The same patch as `make pin` and `make autoscale`."""
        max_replicas = 1 if body.mode == "pinned" else AUTOSCALE_MAX_REPLICAS
        response = await kube.patch(
            hpa_url,
            content=json.dumps({"spec": {"maxReplicas": max_replicas}}),
            headers={"Content-Type": "application/merge-patch+json"},
        )
        response.raise_for_status()
        return describe_autoscaler(response.json())

    @app.get("/api/ops/metrics")
    async def metrics(
        minutes: Annotated[float, Query(gt=0, le=30, description="How far back to go")] = 5,
        step: Annotated[int, Query(ge=1, le=60, description="Seconds between points")] = 5,
    ) -> dict:
        # Snap to the step, so successive polls return the same timestamps
        # and the charts do not shimmer.
        end = math.floor(time.time() / step) * step
        start = end - math.ceil(minutes * 60 / step) * step

        async def one(name: str) -> tuple[str, dict]:
            response = await prometheus.get(
                "/api/v1/query_range",
                params={"query": QUERIES[name]["query"], "start": start, "end": end, "step": step},
            )
            response.raise_for_status()
            result = response.json()["data"]["result"]
            points = []
            for timestamp, value in result[0]["values"] if result else []:
                number = float(value)
                points.append([int(float(timestamp)), number if math.isfinite(number) else None])
            return name, {"unit": QUERIES[name]["unit"], "points": points}

        series = dict(await asyncio.gather(*(one(name) for name in QUERIES)))
        return {"start": start, "end": end, "step": step, "series": series}

    @app.get("/api/ops/healthz")
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    return app


class ServiceAccountToken(httpx2.Auth):
    """Reads the token on every request: the kubelet replaces the file hourly."""

    def auth_flow(self, request):
        token = (SERVICE_ACCOUNT / "token").read_text().strip()
        request.headers["Authorization"] = f"Bearer {token}"
        yield request


def in_cluster_app() -> FastAPI:
    """The app as it runs in its pod: `uvicorn --factory main:in_cluster_app`."""
    host = os.environ["KUBERNETES_SERVICE_HOST"]
    port = os.environ.get("KUBERNETES_SERVICE_PORT", "443")
    if ":" in host:  # IPv6
        host = f"[{host}]"
    kube = httpx2.AsyncClient(
        base_url=f"https://{host}:{port}",
        verify=ssl.create_default_context(cafile=str(SERVICE_ACCOUNT / "ca.crt")),
        auth=ServiceAccountToken(),
        timeout=5,
        trust_env=False,
    )
    prometheus = httpx2.AsyncClient(
        base_url=os.environ.get("PROMETHEUS_URL", "http://prometheus-server"),
        timeout=5,
        trust_env=False,
    )
    return create_app(kube, prometheus, (SERVICE_ACCOUNT / "namespace").read_text().strip())
