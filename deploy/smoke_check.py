"""Smoke check: is everything the demo needs actually working?

    python3 deploy/smoke_check.py --url http://localhost:8080

Runs at the end of `make up`, and on its own as `make smoke`. Five checks:

    pricing     the low-days endpoint answers through the ingress with dates
    ops API     the ops service answers, and can read the autoscaler
    web app     the search form and the ops page are served
    Prometheus  every pricing pod is a scrape target and is up
    autoscaler  the autoscaler reports a CPU reading for the pricing pods

Right after a deploy some of these lag by a few seconds (a new pod's first
scrape, its first CPU sample), so each check is retried until it passes or
--timeout seconds have gone by. Exits non-zero if any check fails.

The first three go through the ingress, as the browser does. The last two
ask the cluster through kubectl. Standard library only.
"""

import argparse
import json
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import date
from urllib.parse import quote

POLL_SECONDS = 3


class Failed(Exception):
    """A check did not pass; the message says what was seen."""


def http_get(url: str) -> tuple[int, str]:
    try:
        with urllib.request.urlopen(url, timeout=5) as response:
            return response.status, response.read().decode()
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode(errors="replace")
    except (urllib.error.URLError, OSError) as error:
        raise Failed(f"GET {url}: {getattr(error, 'reason', error)}") from None


def get_json(url: str):
    status, body = http_get(url)
    if status != 200:
        raise Failed(f"GET {url} answered {status}: {body[:200].strip()}")
    try:
        return json.loads(body)
    except ValueError:
        raise Failed(f"GET {url} did not answer with JSON: {body[:200].strip()}") from None


def kubectl_json(context: str, *args: str):
    result = subprocess.run(
        ["kubectl", "--context", context, *args], capture_output=True, text=True
    )
    if result.returncode != 0:
        raise Failed(f"kubectl {' '.join(args)}: {result.stderr.strip()}")
    return json.loads(result.stdout)


def check_pricing(args) -> str:
    today = date.today()
    # Next month, so the answer never depends on what day it is today.
    year, month = (today.year + 1, 1) if today.month == 12 else (today.year, today.month + 1)
    body = get_json(f"{args.url}/prices/low-days?location=LIS&month={year}-{month:02d}")
    dates = body.get("lowPriceDates") if isinstance(body, dict) else None
    if not dates:
        raise Failed(f"no lowPriceDates in the answer: {body}")
    return f"{len(dates)} low-price days for Lisbon in {year}-{month:02d}"


def check_ops_api(args) -> str:
    get_json(f"{args.url}/api/ops/healthz")
    # Proves the ops service can reach Kubernetes with its own permissions.
    autoscaler = get_json(f"{args.url}/api/ops/autoscaler")
    return f"answers; autoscaler mode is {autoscaler.get('mode')}"


def check_web(args) -> str:
    for path in ("/", "/ops"):
        status, body = http_get(f"{args.url}{path}")
        if status != 200:
            raise Failed(f"GET {path} answered {status}")
        if 'id="root"' not in body:
            raise Failed(f"GET {path} did not return the app's page")
    return "serves / and /ops"


def check_prometheus(args) -> str:
    path = (
        f"/api/v1/namespaces/{args.namespace}/services/prometheus-server:80"
        f"/proxy/api/v1/query?query={quote('up{job="pricing-api"}', safe='')}"
    )
    body = kubectl_json(args.context, "get", "--raw", path)
    targets = body.get("data", {}).get("result", [])
    if not targets:
        raise Failed("Prometheus has no pricing-api target")
    down = [t["metric"].get("pod", "?") for t in targets if t["value"][1] != "1"]
    if down:
        raise Failed(f"pricing target down: {', '.join(down)}")
    return f"{len(targets)} pricing target{'s' if len(targets) != 1 else ''} up"


def check_autoscaler(args) -> str:
    hpa = kubectl_json(args.context, "-n", args.namespace, "get", "hpa", "pricing-api", "-o", "json")
    for metric in hpa.get("status", {}).get("currentMetrics") or []:
        cpu = metric.get("resource", {}).get("current", {}).get("averageUtilization")
        if metric.get("type") == "Resource" and cpu is not None:
            return f"CPU reading {cpu}% of request"
    conditions = hpa.get("status", {}).get("conditions") or []
    why = next((c.get("message") for c in conditions if c.get("status") == "False"), None)
    raise Failed(f"no CPU reading yet{': ' + why if why else ''}")


CHECKS = [
    ("pricing", check_pricing),
    ("ops API", check_ops_api),
    ("web app", check_web),
    ("Prometheus", check_prometheus),
    ("autoscaler", check_autoscaler),
]


def run(check, args, deadline: float) -> tuple[bool, str]:
    """Retry one check until it passes or the shared deadline is reached."""
    while True:
        try:
            return True, check(args)
        except Failed as failure:
            if time.monotonic() + POLL_SECONDS > deadline:
                return False, str(failure)
        time.sleep(POLL_SECONDS)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--url", default="http://localhost:8080", help="the ingress, as the browser sees it")
    parser.add_argument("--context", default="travel-demo")
    parser.add_argument("--namespace", default="travel-demo")
    parser.add_argument("--timeout", type=float, default=120, help="seconds to keep retrying, all checks together")
    args = parser.parse_args()
    args.url = args.url.rstrip("/")

    print(f"Smoke check against {args.url}")
    deadline = time.monotonic() + args.timeout
    failed = []
    for name, check in CHECKS:
        ok, detail = run(check, args, deadline)
        print(f"  {'ok  ' if ok else 'FAIL'}  {name:11} {detail}", flush=True)
        if not ok:
            failed.append(name)

    if failed:
        print(f"\nSMOKE CHECK FAILED: {', '.join(failed)}. The demo is not ready.", file=sys.stderr)
        return 1
    print("Smoke check passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
