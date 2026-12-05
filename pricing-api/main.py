"""Pricing service: marks the low-price days of a month for one destination.

    GET /prices/low-days?location=LIS&month=2027-03
    200 {"lowPriceDates": ["2027-03-04", "2027-03-11", ...]}

There is deliberately no caching anywhere (see PLAN.md): every request scores
the whole month with the ONNX model, so load turns into real CPU work.

Environment
    MODEL_PATH     path to price_model.onnx (default: ../model/price_model.onnx)
    SCORE_REPEATS  how many times each request scores the month (default 1).
                   The tuning knob for CPU cost per request. It is real compute,
                   not a sleep, so the CPU-based autoscaler sees it.
"""

import calendar
import json
import math
import os
import time
from datetime import date
from pathlib import Path
from typing import Annotated

import numpy as np
import onnxruntime as ort
from fastapi import FastAPI, HTTPException, Query, Request, Response
from prometheus_client import CONTENT_TYPE_LATEST, Counter, Histogram, generate_latest

MODEL_PATH = Path(
    os.environ.get("MODEL_PATH", Path(__file__).parent.parent / "model" / "price_model.onnx")
)
SCORE_REPEATS = int(os.environ.get("SCORE_REPEATS", "1"))
if SCORE_REPEATS < 1:
    raise ValueError(f"SCORE_REPEATS must be at least 1, got {SCORE_REPEATS}")

LOW_PRICE_FRACTION = 0.25
LOW_DAYS_PATH = "/prices/low-days"

# One thread per pod: a pod has a quarter core, and the default (one thread per
# host core) would only add contention inside that limit.
_options = ort.SessionOptions()
_options.intra_op_num_threads = 1
_options.inter_op_num_threads = 1
SESSION = ort.InferenceSession(MODEL_PATH, _options, providers=["CPUExecutionProvider"])

# The model carries its own destination list, so index and code cannot drift.
DESTINATION_INDEX = {
    code: i
    for i, code in enumerate(
        json.loads(SESSION.get_modelmeta().custom_metadata_map["destinations"])
    )
}

# Only the pricing endpoint is measured, so probes and scrapes do not dilute
# the request rate, error rate and latency shown on the ops page.
REQUESTS = Counter(
    "pricing_requests_total", "Requests to the low-days endpoint, by HTTP status.", ["status"]
)
LATENCY = Histogram(
    "pricing_request_duration_seconds",
    "Latency of the low-days endpoint.",
    # Dense around the acceptance targets: p95 under 200 ms and above 1 s.
    buckets=(0.005, 0.01, 0.025, 0.05, 0.1, 0.15, 0.2, 0.3, 0.5, 0.75, 1, 1.5, 2, 3, 5, 10),
)

app = FastAPI(title="pricing-api")


@app.middleware("http")
async def record_metrics(request: Request, call_next):
    if request.url.path != LOW_DAYS_PATH:
        return await call_next(request)
    start = time.perf_counter()
    status = 500  # an unhandled error never produces a response object here
    try:
        response = await call_next(request)
        status = response.status_code
        return response
    finally:
        LATENCY.observe(time.perf_counter() - start)
        REQUESTS.labels(status=str(status)).inc()


def month_features(destination: int, year: int, month: int, today: date) -> tuple[list[date], np.ndarray]:
    """The days of a month and their model input rows (see model/train.py)."""
    days = [date(year, month, d) for d in range(1, calendar.monthrange(year, month)[1] + 1)]
    features = np.array(
        [
            [destination, d.weekday(), d.timetuple().tm_yday, max((d - today).days, 0)]
            for d in days
        ],
        dtype=np.float32,
    )
    return days, features


# A plain `def` runs in the thread pool, so scoring never blocks the event loop
# and the health and metrics endpoints keep answering while the pod is saturated.
@app.get(LOW_DAYS_PATH)
def low_days(
    location: Annotated[str, Query(description="Destination code, for example LIS")],
    month: Annotated[str, Query(pattern=r"^\d{4}-(0[1-9]|1[0-2])$", description="YYYY-MM")],
) -> dict[str, list[str]]:
    destination = DESTINATION_INDEX.get(location)
    if destination is None:
        raise HTTPException(status_code=404, detail=f"Unknown location: {location}")
    year, month_number = int(month[:4]), int(month[5:])
    if year < 1:
        raise HTTPException(status_code=422, detail=f"Invalid month: {month}")

    days, features = month_features(destination, year, month_number, date.today())
    for _ in range(SCORE_REPEATS):
        (prices,) = SESSION.run(["price"], {"features": features})

    # Cheapest quarter by rank, not by a price threshold: days can tie exactly.
    # The stable sort breaks ties by date, so the answer is deterministic.
    count = math.ceil(len(days) * LOW_PRICE_FRACTION)
    cheapest = np.argsort(prices.ravel(), kind="stable")[:count]
    return {"lowPriceDates": [days[i].isoformat() for i in sorted(cheapest)]}


@app.get("/healthz")
def healthz() -> dict[str, str]:
    """Readiness and liveness. The model loads at import, so answering means ready."""
    return {"status": "ok"}


@app.get("/metrics")
def metrics() -> Response:
    return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)
