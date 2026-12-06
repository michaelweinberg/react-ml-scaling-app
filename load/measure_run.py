"""Run one 3 minute load test in a chosen mode and judge it against PLAN.md.

    python3 load/measure_run.py --mode pinned    --rps 60
    python3 load/measure_run.py --mode autoscale --rps 60

Steps: switch the autoscaler mode, wait for the service to settle at one
replica, start the k6 Job, wait for it to finish, then read everything from
Prometheus using the queries in ops-api/queries.json.

Acceptance targets (ramp profile, where peak starts at 60 s):
    pinned     over the peak (60-180 s):  p95 above 1 s   and errors above 5%
    autoscale  from 90 s into the peak (150-180 s):
                                          p95 under 200 ms and errors under 1%

Exits 0 if the run meets its target, 1 if it misses it, and 2 if the run is
not a fair test: k6 did not finish, or the pods did not see the target rate
(k6 starved, or the laptop went to sleep mid-run). Standard library only;
needs kubectl.
"""

import argparse
import json
import re
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from urllib.parse import urlencode

ROOT = Path(__file__).parent.parent
QUERIES = json.loads((ROOT / "ops-api" / "queries.json").read_text())["queries"]
RUN_SECONDS = 180
PEAK_START = 60  # ramp profile
SETTLED_BY = PEAK_START + 90


class Cluster:
    def __init__(self, context: str, namespace: str):
        self.base = ["kubectl", "--context", context]
        self.ns = namespace

    def kubectl(self, *args: str, namespaced: bool = True, check: bool = True, stdin: str | None = None) -> str:
        cmd = self.base + (["-n", self.ns] if namespaced else []) + list(args)
        return subprocess.run(cmd, check=check, capture_output=True, text=True, input=stdin).stdout

    def prometheus(self, endpoint: str, **params) -> list:
        path = (
            f"/api/v1/namespaces/{self.ns}/services/prometheus-server:80"
            f"/proxy/api/v1/{endpoint}?{urlencode(params)}"
        )
        body = json.loads(self.kubectl("get", "--raw", path, namespaced=False))
        return body["data"]["result"]

    def instant(self, query: str, at: float) -> float:
        result = self.prometheus("query", query=query, time=at)
        return float(result[0]["value"][1]) if result else float("nan")

    def series(self, query: str, start: float, end: float, step: int = 10) -> list[tuple[int, float]]:
        result = self.prometheus("query_range", query=query, start=start, end=end, step=step)
        if not result:
            return []
        return [(round(float(t) - start), float(v)) for t, v in result[0]["values"]]

    def ready_replicas(self) -> int:
        out = self.kubectl("get", "deployment", "pricing-api", "-o", "jsonpath={.status.readyReplicas}")
        return int(out or 0)

    def pod_count(self) -> int:
        return len(self.kubectl("get", "pods", "-l", "app=pricing-api", "--no-headers").splitlines())


def windowed(query: str, seconds: int) -> str:
    """The same query over a longer window, to summarise a whole phase."""
    return query.replace("[20s]", f"[{seconds}s]")


def start_load(cluster: Cluster, profile: str, rps: int) -> float:
    """Create the k6 Job and return the time its container started."""
    cluster.kubectl("delete", "job", "k6-load", "--ignore-not-found", "--wait=true")
    files = [f"--from-file={ROOT / 'load' / 'low-days.js'}", f"--from-file={ROOT / 'model' / 'destinations.json'}"]
    config = cluster.kubectl("create", "configmap", "k6-load", *files, "--dry-run=client", "-o", "yaml")
    cluster.kubectl("apply", "-f", "-", stdin=config)
    job = (ROOT / "load" / "job.yaml").read_text().replace("${PROFILE}", profile).replace("${PEAK_RPS}", str(rps))
    cluster.kubectl("apply", "-f", "-", stdin=job)
    # `kubectl wait` fails at once if the Job has not created its pod yet.
    deadline = time.time() + 120
    while not cluster.kubectl("get", "pods", "-l", "app=k6-load", "-o", "name"):
        if time.time() > deadline:
            raise RuntimeError("The k6 Job did not create a pod within 2 minutes")
        time.sleep(1)
    cluster.kubectl("wait", "--for=condition=Ready", "pod", "-l", "app=k6-load", "--timeout=120s")
    started = cluster.kubectl(
        "get", "pods", "-l", "app=k6-load",
        "-o", "jsonpath={.items[0].status.containerStatuses[0].state.running.startedAt}",
    )
    return datetime.fromisoformat(started.replace("Z", "+00:00")).timestamp()


def k6_cpu_millicores(cluster: Cluster) -> int | None:
    out = cluster.kubectl("top", "pod", "-l", "app=k6-load", "--no-headers", check=False)
    match = re.search(r"\s(\d+)m\s", out)
    return int(match.group(1)) if match else None


def fmt_series(points: list[tuple[int, float]], scale: float = 1, digits: int = 0) -> str:
    return " ".join(f"{v * scale:5.{digits}f}" for _, v in points)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--mode", choices=["pinned", "autoscale"], required=True)
    parser.add_argument("--rps", type=int, default=60, help="peak requests per second")
    parser.add_argument("--profile", choices=["steady", "ramp", "spike"], default="ramp")
    parser.add_argument("--context", default="travel-demo")
    parser.add_argument("--namespace", default="travel-demo")
    args = parser.parse_args()
    cluster = Cluster(args.context, args.namespace)

    max_replicas = 1 if args.mode == "pinned" else 8
    cluster.kubectl("patch", "hpa", "pricing-api", "--type", "merge", "-p", json.dumps({"spec": {"maxReplicas": max_replicas}}))
    print(f"Mode {args.mode} (max {max_replicas} replicas). Waiting for one idle replica...", flush=True)
    while not (cluster.ready_replicas() == 1 and cluster.pod_count() == 1):
        time.sleep(5)

    start = start_load(cluster, args.profile, args.rps)
    print(f"Started {args.profile} at peak {args.rps} requests/s.", flush=True)
    k6_cpu = []
    while time.time() < start + RUN_SECONDS + 8:
        time.sleep(10)
        cpu = k6_cpu_millicores(cluster)
        if cpu is not None:
            k6_cpu.append(cpu)
    end = start + RUN_SECONDS
    cluster.kubectl("wait", "--for=condition=Complete", "job/k6-load", "--timeout=60s", check=False)
    completed = cluster.kubectl("get", "job", "k6-load", "-o", "jsonpath={.status.succeeded}") == "1"
    k6_log = cluster.kubectl("logs", "job/k6-load", check=False)

    scale_down = None
    if args.mode == "autoscale":
        while cluster.ready_replicas() > 1 and time.time() < end + 300:
            time.sleep(5)
        scale_down = time.time() - end

    q = {name: spec["query"] for name, spec in QUERIES.items()}
    rps = cluster.series(q["requestsPerSecond"], start, end)
    p95 = cluster.series(q["p95LatencySeconds"], start, end)
    err = cluster.series(q["errorRate"], start, end)
    replicas = cluster.series(q["replicaCount"], start, end)

    print(f"\n  time (s)      {' '.join(f'{t:5d}' for t, _ in rps)}")
    print(f"  requests/s    {fmt_series(rps)}")
    print(f"  p95 (ms)      {fmt_series(p95, 1000)}")
    print(f"  errors (%)    {fmt_series(err, 100, 1)}")
    print(f"  replicas      {fmt_series(replicas)}")

    peak_len = RUN_SECONDS - PEAK_START
    tail_len = RUN_SECONDS - SETTLED_BY
    peak_p95 = cluster.instant(windowed(q["p95LatencySeconds"], peak_len), end)
    peak_err = cluster.instant(windowed(q["errorRate"], peak_len), end)
    peak_rps = cluster.instant(windowed(q["requestsPerSecond"], peak_len), end)
    tail_p95 = cluster.instant(windowed(q["p95LatencySeconds"], tail_len), end)
    tail_err = cluster.instant(windowed(q["errorRate"], tail_len), end)

    print(f"\n  Whole peak (60-180 s):   p95 {peak_p95 * 1000:.0f} ms, errors {peak_err:.1%}, {peak_rps:.1f} requests/s reached the pods (target {args.rps})")
    print(f"  Late peak (150-180 s):   p95 {tail_p95 * 1000:.0f} ms, errors {tail_err:.1%}")

    if args.mode == "autoscale":
        # When did the live 20 s readings meet the target and stay there?
        healthy_from = None
        for (t, latency), (_, errors) in zip(reversed(p95), reversed(err)):
            if latency < 0.2 and errors < 0.01:
                healthy_from = t
            else:
                break
        # The replica metric lags by a few seconds, so the first reading can
        # still show the previous run. Count from the first reading of 1.
        idle_at = next((i for i, (_, n) in enumerate(replicas) if n <= 1), 0)
        first_extra = next((t for t, n in replicas[idle_at:] if n > 1), None)
        print(f"  First extra replica ready at {first_extra} s; most replicas {max(n for _, n in replicas):.0f}")
        if healthy_from is not None:
            print(f"  Live readings on target from {healthy_from} s ({healthy_from - PEAK_START} s after peak started) to the end")
        print(f"  Back to 1 replica {scale_down:.0f} s after the load stopped")

    for label, pattern in (
        ("requests sent", r"http_reqs\S*:\s+(\d+)"),
        ("failed or timed out", r"http_req_failed\S*:\s+([\d.]+%)"),
    ):
        match = re.search(pattern, k6_log)
        print(f"  k6 {label:22} {match.group(1) if match else 'not reported'}")
    dropped = re.search(r"dropped_iterations\S*:\s+(\d+)", k6_log)
    print(f"  k6 {'requests not sent':22} {dropped.group(1) if dropped else 0}")
    if k6_cpu:
        print(f"  k6 {'CPU peak':22} {max(k6_cpu)}m of 2000m")

    # A run only counts if the load was really delivered. Otherwise an idle
    # service would pass the autoscale target with no traffic at all.
    k6_cpu_cap = 2000
    problems = []
    if not completed:
        problems.append("the k6 job did not run to completion")
    if not peak_rps >= 0.95 * args.rps:
        problems.append(f"only {peak_rps:.1f} of {args.rps} requests/s reached the pods over the peak")
    if dropped and int(dropped.group(1)) > 0:
        problems.append(f"k6 could not send {dropped.group(1)} requests")
    if k6_cpu and max(k6_cpu) > 0.8 * k6_cpu_cap:
        problems.append(f"k6 used {max(k6_cpu)}m of its {k6_cpu_cap}m CPU cap")
    if problems:
        print(f"\n  INVALID RUN: {'; '.join(problems)}")
        return 2

    if args.mode == "pinned":
        ok = peak_p95 > 1 and peak_err > 0.05
        target = "p95 above 1 s and errors above 5% over the peak"
    else:
        ok = tail_p95 < 0.2 and tail_err < 0.01
        target = "p95 under 200 ms and errors under 1% from 90 s into the peak"
    print(f"\n  {'PASS' if ok else 'FAIL'}: {args.mode} target is {target}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
