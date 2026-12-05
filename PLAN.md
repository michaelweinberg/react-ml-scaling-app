# Plan: travel search scaling prototype

Agreed on 2026-12-03. Target: demo-ready within one week.

## Purpose

A prototype for a live client demo. A React travel search form is backed by a
small pricing model, and an ops page stress tests the system and shows it
scaling under load.

The claim the client should walk away with: **this architecture holds up under
load**. Latency and error rate stay flat as traffic ramps, because the system
scales out. The demo proves it with a before and after: the same load against
one replica, then with autoscaling on.

The model's capability does not matter. The scaling behaviour does.

Everything runs on one laptop (Apple M4, 10 cores, 32 GB) in minikube. The
numbers are illustrative, and the pods are deliberately small. Say so to the
client.

## Search form

| Field | Behaviour |
|---|---|
| Location | Autocomplete over a static list of about 50 cities held in the front end. |
| Dates | Depart and return range in one calendar popover, one month at a time. Past dates disabled. Navigation limited to the next 12 months. |
| Travelers | Popover with adult and child counters. Not an input to the model. |
| Submit | Shows a summary of the chosen search. No results page. |

- The calendar marks low-price days returned by the pricing service.
- Prices appear only after a location is chosen.
- If the pricing call is slow or fails, the calendar stays usable: a subtle
  loading state on the month, give up after 2 seconds, then no markers.
- Original design with a neutral placeholder brand name. Colors live in one
  theme file so the client's palette can be swapped in later. Do not copy an
  existing travel site's design.

## Pricing service

FastAPI serving a small ONNX model.

**Contract**

```
GET /prices/low-days?location=LIS&month=2027-03

200 { "lowPriceDates": ["2027-03-04", "2027-03-11", ...] }
```

- One request per month view: on calendar open and on each next or previous
  month.
- Keyed on location and month only.

**Model**

- Tiny gradient-boosted regressor trained on synthetic data.
- Features: destination, day of week, day of year, days until departure.
- Exported to ONNX. The trained file is committed, so startup never depends on
  training.
- The service scores every day of the month in one batch.
- "Low price" means the cheapest 25% of days in that month, so every month
  shows some marked days.

**Caching**

None anywhere in v1. Results for a given location and month are identical on
every call, so a cache would make the load test meaningless. Caching is a later
optimization to describe if the client asks.

## Scaling

- **Pod size:** a quarter core CPU limit per pricing pod, so real CPU
  saturation happens at modest traffic.
- **Tuning knob:** a configurable amount of extra real compute per request (for
  example, scoring the month several times). No artificial sleeps: a sleep uses
  no CPU, so CPU-based autoscaling would never trigger.
- **Autoscaler:** the built-in Kubernetes HorizontalPodAutoscaler on CPU, range
  1 to 8 replicas, tuned to react quickly. Expect scale-up to take roughly 30
  to 60 seconds on screen.
- **Scale-down:** shortened to about a minute so the client sees it.
- **Before mode:** the autoscaler pinned to one replica.

## Load generation

- k6, run as a Kubernetes job inside the cluster, hitting the same ingress as
  the browser.
- Three preset profiles: steady, ramp, spike.
- Requests spread over 50 cities and 12 months (600 distinct requests).
- Each demo run lasts 3 minutes.

## Ops page

A route in the same React app. No access control: it only ever runs on the
demo machine.

- Start and stop a load run, with a choice of profile.
- Toggle the autoscaler between "pinned to 1" and "1 to 8".
- Live charts: requests per second, p95 latency, error rate, replica count.

**Ops service**

A second FastAPI service, separate from the pricing service so load never
starves the controls.

- Starts and stops k6 jobs.
- Toggles the autoscaler.
- Relays Prometheus queries to the ops page.
- Kubernetes permissions limited to this one namespace.

**Metrics**

Prometheus in the cluster scrapes the pricing service. The ops page draws its
own charts from Prometheus queries. No Grafana.

## Capacity split

minikube gets 8 cores and 8 GB.

| Consumer | Allocation |
|---|---|
| Pricing pods | 0.25 core each, 2 cores at the 8-replica maximum |
| k6 | Capped at 2 cores |
| Prometheus, ingress, ops service, web | The remainder |

If k6 is starved of CPU, the charts lie. Check this during tuning.

## Acceptance targets

On the demo laptop, ramp profile. The peak request rate is whatever tuning
shows produces this contrast.

| Run | p95 latency | Error rate |
|---|---|---|
| Pinned to one replica, at peak | above 1 second | above 5% |
| Autoscaler on, within 90 seconds of peak starting | under 200 ms | under 1% |

## Demo script (about 8 minutes)

1. Show the search form. Pick a city, open the calendar, see low-price days.
2. Open the ops page with the autoscaler pinned to one replica and start the
   ramp profile. Latency climbs and errors appear. Open the search form to
   show it is visibly sluggish.
3. Switch the autoscaler on and run the same profile. Replicas rise, latency
   recovers, errors go to zero.
4. Stop the load. Replicas scale back down.

Fallback: a screen recording of one clean run, captured during the day 5
rehearsal.

## Stack and packaging

- **Front end:** Vite, React, TypeScript, react-day-picker. Built into an nginx
  container and served from minikube behind the same ingress as the API. One
  cluster, one URL.
- **Services:** Python, FastAPI, ONNX Runtime.
- **Cluster:** minikube on Docker.
- **Manifests:** plain YAML. Prometheus alone comes from its helm chart.

**Repository layout**

```
web/           React app (search form and ops page)
pricing-api/   FastAPI pricing service
ops-api/       FastAPI ops service
model/         Training script and committed ONNX file
load/          k6 scripts and profiles
deploy/        Kubernetes manifests
Makefile       make up, make down, make demo-reset
```

## Testing

A thin layer only. The load run against the acceptance targets is the real
test.

- Contract tests on the pricing endpoint.
- One component test that the calendar marks the returned days.
- A scripted smoke check that runs after `make up`.
- No browser end-to-end suite.

## Week plan

Risk first. The form is the least risky part, so it comes late.

| Day | Work |
|---|---|
| 1 to 2 | Pricing service, model, minikube, autoscaler and k6 from the command line, until the before and after contrast in the acceptance targets is proven. |
| 3 | Ops service and ops page with live charts. |
| 4 | Search form. |
| 5 | Tuning, rehearsal of the demo script, fallback recording, reset command. |

If the scaling contrast cannot be produced by the end of day 2, stop and
rethink before building any UI.

## Setup needed before day 1

Checked on 2026-12-03:

- Installed: Docker, kubectl, helm, Node 25, Python 3.13, uv.
- Missing: minikube. k6 is also not installed locally, but it runs in the
  cluster, so a local install is optional.
- The Docker daemon was not running.

## Out of scope for v1

- Search results page.
- Caching.
- Cloud deployment.
- Grafana.
- Access control on the ops page.
- Client branding (theme file is ready for it).
- Handover packaging beyond the one-command startup.
