"""Checks on the committed ONNX file: it loads, scores, varies, and reproduces."""

import calendar
import json
from datetime import date

import numpy as np
import onnxruntime as ort
import pytest

import train

TODAY = date(2026, 12, 5)


@pytest.fixture(scope="module")
def session():
    return ort.InferenceSession(train.MODEL_PATH, providers=["CPUExecutionProvider"])


def month_features(dest_index: int, year: int, month: int) -> np.ndarray:
    days = [date(year, month, d) for d in range(1, calendar.monthrange(year, month)[1] + 1)]
    return np.array(
        [
            [dest_index, d.weekday(), d.timetuple().tm_yday, max((d - TODAY).days, 0)]
            for d in days
        ],
        dtype=np.float32,
    )


def next_12_months():
    y, m = TODAY.year, TODAY.month
    for _ in range(13):
        yield y, m
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)


def test_metadata_matches_destination_list(session):
    meta = session.get_modelmeta().custom_metadata_map
    codes = [d["code"] for d in train.load_destinations()]
    assert len(codes) == len(set(codes)) == 50
    assert json.loads(meta["destinations"]) == codes
    assert json.loads(meta["features"]) == train.FEATURES


def test_every_city_and_month_has_a_meaningful_cheapest_quarter(session):
    for dest_index in range(len(train.load_destinations())):
        for year, month in next_12_months():
            X = month_features(dest_index, year, month)
            (prices,) = session.run(["price"], {"features": X})
            prices = prices.ravel()

            assert prices.shape == (len(X),)
            assert np.all(np.isfinite(prices))
            assert prices.min() > 50 and prices.max() < 5000

            # The cheapest 25% must be clearly cheaper than the rest. Exact ties
            # between days are possible (tree model), so compare the two groups
            # by rank rather than requiring a strict gap at the cut-off.
            order = np.sort(prices)
            k = int(np.ceil(len(prices) / 4))
            low_mean, rest_mean = order[:k].mean(), order[k:].mean()
            assert low_mean < 0.92 * rest_mean, f"flat month: dest {dest_index} {year}-{month:02d}"


def test_training_reproduces_committed_file():
    assert train.train() == train.MODEL_PATH.read_bytes()
