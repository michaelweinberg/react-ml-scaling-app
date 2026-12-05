"""Train the synthetic travel price model and export it to ONNX.

    uv run train.py            # rewrites price_model.onnx
    uv run train.py --out X    # writes elsewhere (used by the reproducibility test)

The model's accuracy does not matter. It only has to be real compute that
returns plausible prices which vary by day. Everything is seeded, so rerunning
with the locked dependencies reproduces the committed file byte for byte.

ONNX interface
    input   "features"  float32 [N, 4], columns in FEATURES order
    output  "price"     float32 [N, 1], price in whole currency units

    destination          index into destinations.json (also stored in the
                         model's metadata under "destinations")
    day_of_week          0 = Monday ... 6 = Sunday, of the departure date
    day_of_year          1 ... 366, of the departure date
    days_until_departure 0 = departing today
"""

import argparse
import json
from pathlib import Path

import numpy as np
from skl2onnx import convert_sklearn
from skl2onnx.common.data_types import FloatTensorType
from sklearn.ensemble import GradientBoostingRegressor

HERE = Path(__file__).parent
DESTINATIONS_PATH = HERE / "destinations.json"
MODEL_PATH = HERE / "price_model.onnx"

FEATURES = ["destination", "day_of_week", "day_of_year", "days_until_departure"]
SEED = 20261203
N_ROWS = 60_000
# The calendar reaches 12 months ahead; leave headroom past the last month.
MAX_DAYS_UNTIL = 430

# Mon..Sun: midweek is cheap, Friday and Sunday are expensive.
WEEKDAY_FACTOR = np.array([0.97, 0.87, 0.89, 0.98, 1.13, 1.04, 1.10])


def load_destinations() -> list[dict]:
    return json.loads(DESTINATIONS_PATH.read_text(encoding="utf-8"))


def synthesize(n_destinations: int, rng: np.random.Generator):
    """Return (X, y): random departures priced by a made-up but plausible rule."""
    # Per-destination character.
    base = rng.uniform(280, 950, n_destinations)
    season_peak = rng.integers(1, 366, n_destinations)
    season_strength = rng.uniform(0.10, 0.25, n_destinations)
    weekday = WEEKDAY_FACTOR + rng.normal(0, 0.03, (n_destinations, 7))
    # A few local events (festivals, holidays) that spike prices for some days.
    event_day = rng.integers(1, 366, (n_destinations, 5))
    event_lift = rng.uniform(0.15, 0.35, (n_destinations, 5))

    dest = rng.integers(0, n_destinations, N_ROWS)
    dow = rng.integers(0, 7, N_ROWS)
    doy = rng.integers(1, 367, N_ROWS)
    until = rng.integers(0, MAX_DAYS_UNTIL + 1, N_ROWS)

    phase = 2 * np.pi * (doy - season_peak[dest]) / 365.25
    season = 1 + season_strength[dest] * np.cos(phase) + 0.05 * np.cos(2 * phase)

    gap = np.abs(doy[:, None] - event_day[dest])
    gap = np.minimum(gap, 366 - gap)
    events = 1 + (event_lift[dest] * np.exp(-((gap / 2.5) ** 2))).sum(axis=1)

    # Last-minute bookings cost more; the sweet spot is about two months out.
    lead = 1 + 0.40 * np.exp(-until / 12) - 0.05 * np.exp(-(((until - 60) / 40) ** 2))

    noise = rng.lognormal(0, 0.03, N_ROWS)
    y = base[dest] * weekday[dest, dow] * season * events * lead * noise

    X = np.column_stack([dest, dow, doy, until]).astype(np.float32)
    return X, y.astype(np.float32)


def train() -> bytes:
    destinations = load_destinations()
    rng = np.random.default_rng(SEED)
    X, y = synthesize(len(destinations), rng)

    model = GradientBoostingRegressor(
        n_estimators=300, max_depth=5, learning_rate=0.1, random_state=SEED
    )
    model.fit(X, y)

    onnx_model = convert_sklearn(
        model,
        name="price_model",
        initial_types=[("features", FloatTensorType([None, len(FEATURES)]))],
        final_types=[("price", FloatTensorType([None, 1]))],
        target_opset={"": 17, "ai.onnx.ml": 3},
    )
    for key, value in {
        "features": json.dumps(FEATURES),
        "destinations": json.dumps([d["code"] for d in destinations]),
    }.items():
        prop = onnx_model.metadata_props.add()
        prop.key, prop.value = key, value
    # The converter emits opset imports in hash order, which changes between
    # runs. Sort them so the file is byte-for-byte reproducible.
    opsets = sorted(onnx_model.opset_import, key=lambda o: o.domain)
    del onnx_model.opset_import[:]
    onnx_model.opset_import.extend(opsets)
    return onnx_model.SerializeToString(deterministic=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=MODEL_PATH)
    args = parser.parse_args()
    data = train()
    args.out.write_bytes(data)
    print(f"wrote {args.out} ({len(data) / 1024:.0f} KB)")
