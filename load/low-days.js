// k6 load script for GET /prices/low-days.
//
// Parameters (environment variables, set by the Job in load/job.yaml):
//   PROFILE     steady | ramp | spike      (default ramp)
//   PEAK_RPS    peak requests per second   (default 60)
//   TARGET_URL  base URL of the ingress    (default: the in-cluster ingress)
//
// Every profile lasts 3 minutes. Requests are sent at a fixed arrival rate
// (an "open" model): when the service slows down, k6 keeps sending at the
// same rate instead of slowing down with it, as real users would.
//
// Requests walk through all 600 combinations of 50 cities and 12 months in a
// fixed order, so coverage does not depend on chance.

import http from 'k6/http';
import exec from 'k6/execution';
import { check } from 'k6';
import { SharedArray } from 'k6/data';

const PROFILE = __ENV.PROFILE || 'ramp';
const PEAK = parseInt(__ENV.PEAK_RPS || '60', 10);
const TARGET_URL =
  __ENV.TARGET_URL || 'http://ingress-nginx-controller.ingress-nginx.svc.cluster.local';
// The calendar gives up on a slow pricing call after 2 seconds (PLAN.md), so
// a slower response counts as a failure here too.
const TIMEOUT = '2s';

if (!Number.isInteger(PEAK) || PEAK < 1) {
  throw new Error(`PEAK_RPS must be a positive integer, got "${__ENV.PEAK_RPS}"`);
}

const share = (fraction) => Math.max(1, Math.round(PEAK * fraction));

// Each profile is a start rate and a list of stages that add up to 180 s.
const PROFILES = {
  // Peak rate from the first second to the last.
  steady: {
    startRate: PEAK,
    stages: [{ target: PEAK, duration: '180s' }],
  },
  // Climb from 10% to peak over one minute, then hold peak for two.
  ramp: {
    startRate: share(0.1),
    stages: [
      { target: PEAK, duration: '60s' },
      { target: PEAK, duration: '120s' },
    ],
  },
  // 20% background traffic with a sudden one-minute burst at peak.
  spike: {
    startRate: share(0.2),
    stages: [
      { target: share(0.2), duration: '45s' },
      { target: PEAK, duration: '5s' },
      { target: PEAK, duration: '60s' },
      { target: share(0.2), duration: '5s' },
      { target: share(0.2), duration: '65s' },
    ],
  },
};

if (!PROFILES[PROFILE]) {
  throw new Error(`Unknown PROFILE "${PROFILE}". Use one of: ${Object.keys(PROFILES).join(', ')}`);
}

// Enough virtual users to hold the peak rate even when every request runs
// into the timeout. If k6 still runs short, it reports "dropped_iterations".
const VUS = Math.ceil(PEAK * 2.5) + 10;

export const options = {
  discardResponseBodies: true,
  scenarios: {
    load: {
      executor: 'ramping-arrival-rate',
      timeUnit: '1s',
      preAllocatedVUs: VUS,
      maxVUs: VUS,
      gracefulStop: '3s',
      ...PROFILES[PROFILE],
    },
  },
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
};

// The same 50-city list the model and the front end use.
const cities = new SharedArray('cities', () =>
  JSON.parse(open('./destinations.json')).map((d) => d.code),
);

// The current month and the 11 after it: what the calendar can navigate to.
const months = (() => {
  const now = new Date();
  const out = [];
  for (let i = 0; i < 12; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
})();

const COMBINATIONS = cities.length * months.length;
// Stepping by a number with no common factor with 600 visits every
// combination once per 600 requests, while changing both city and month on
// each request.
const STRIDE = 7;

export default function () {
  const n = (exec.scenario.iterationInTest * STRIDE) % COMBINATIONS;
  const city = cities[n % cities.length];
  const month = months[Math.floor(n / cities.length)];
  const res = http.get(`${TARGET_URL}/prices/low-days?location=${city}&month=${month}`, {
    timeout: TIMEOUT,
    // One name for all 600 URLs, so k6 keeps one set of metrics, not 600.
    tags: { name: 'low-days' },
  });
  check(res, { 'status is 200': (r) => r.status === 200 });
}
