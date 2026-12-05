"""Print the current value of each query in queries.json.

    python3 ops-api/check_queries.py --context travel-demo --namespace travel-demo

Talks to Prometheus through the Kubernetes API server proxy, so it needs only
kubectl and no port-forward. Exits non-zero if a query fails or does not
return exactly one series. Standard library only.
"""

import argparse
import json
import subprocess
import sys
from pathlib import Path
from urllib.parse import quote

QUERIES = json.loads((Path(__file__).parent / "queries.json").read_text())["queries"]


def run_query(context: str, namespace: str, query: str) -> list:
    path = (
        f"/api/v1/namespaces/{namespace}/services/prometheus-server:80"
        f"/proxy/api/v1/query?query={quote(query, safe='')}"
    )
    out = subprocess.run(
        ["kubectl", "--context", context, "get", "--raw", path],
        check=True, capture_output=True, text=True,
    ).stdout
    body = json.loads(out)
    if body["status"] != "success":
        raise RuntimeError(body)
    return body["data"]["result"]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--context", default="travel-demo")
    parser.add_argument("--namespace", default="travel-demo")
    args = parser.parse_args()

    failed = False
    for name, spec in QUERIES.items():
        try:
            result = run_query(args.context, args.namespace, spec["query"])
        except (subprocess.CalledProcessError, RuntimeError) as error:
            detail = getattr(error, "stderr", "") or str(error)
            print(f"{name:20} FAILED: {detail.strip()}")
            failed = True
            continue
        if len(result) != 1:
            print(f"{name:20} FAILED: expected 1 series, got {len(result)}")
            failed = True
            continue
        print(f"{name:20} {float(result[0]['value'][1]):10.4f} {spec['unit']}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
