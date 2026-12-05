"""Contract tests for GET /prices/low-days."""

import calendar
from datetime import date

import pytest
from fastapi.testclient import TestClient

import main

client = TestClient(main.app)

MONTHS = ["2027-02", "2027-03", "2027-04", "2028-02"]  # 28, 31, 30 and 29 days


def get(location="LIS", month="2027-03"):
    return client.get("/prices/low-days", params={"location": location, "month": month})


def test_response_shape():
    response = get()
    assert response.status_code == 200
    body = response.json()
    assert list(body) == ["lowPriceDates"]
    dates = body["lowPriceDates"]
    assert all(isinstance(d, str) for d in dates)
    parsed = [date.fromisoformat(d) for d in dates]
    assert parsed == sorted(set(parsed)), "dates must be unique and ascending"


@pytest.mark.parametrize("month", MONTHS)
def test_dates_fall_inside_the_requested_month(month):
    for d in get(month=month).json()["lowPriceDates"]:
        assert d.startswith(month + "-")
        date.fromisoformat(d)


@pytest.mark.parametrize("month", MONTHS)
@pytest.mark.parametrize("location", list(main.DESTINATION_INDEX))
def test_about_a_quarter_of_days_are_returned(location, month):
    days_in_month = calendar.monthrange(int(month[:4]), int(month[5:]))[1]
    count = len(get(location, month).json()["lowPriceDates"])
    assert count in (7, 8)
    assert 0.25 <= count / days_in_month < 0.29


def test_same_input_gives_same_output():
    first = get().json()
    assert first == get().json() == get().json()


def test_different_locations_differ():
    lis, hnd = get("LIS"), get("HND")
    assert lis.status_code == hnd.status_code == 200
    assert lis.json() != hnd.json()


@pytest.mark.parametrize("location", ["XXX", "lis", ""])
def test_unknown_location_is_rejected(location):
    assert get(location=location).status_code == 404


@pytest.mark.parametrize(
    "month", ["2027-13", "2027-00", "2027-3", "27-03", "2027-03-01", "March", "", "0000-03"]
)
def test_malformed_month_is_rejected(month):
    assert get(month=month).status_code == 422


@pytest.mark.parametrize("params", [{}, {"location": "LIS"}, {"month": "2027-03"}])
def test_missing_parameter_is_rejected(params):
    assert client.get("/prices/low-days", params=params).status_code == 422


def test_overloaded_service_sheds_load_with_503(monkeypatch):
    monkeypatch.setattr(main, "_in_flight", main.MAX_IN_FLIGHT)
    assert get().status_code == 503
    # Bad input is still reported as bad input, and health still answers.
    assert get(location="XXX").status_code == 404
    assert client.get("/healthz").status_code == 200
    monkeypatch.setattr(main, "_in_flight", 0)
    assert get().status_code == 200
    assert main._in_flight == 0


def test_health():
    assert client.get("/healthz").status_code == 200


def test_metrics_count_requests_by_status_and_time_them():
    get()
    get(location="XXX")
    text = client.get("/metrics").text
    assert 'pricing_requests_total{status="200"}' in text
    assert 'pricing_requests_total{status="404"}' in text
    # Buckets must resolve both acceptance thresholds: 200 ms and 1 s.
    assert 'pricing_request_duration_seconds_bucket{le="0.2"}' in text
    assert 'pricing_request_duration_seconds_bucket{le="1.0"}' in text
