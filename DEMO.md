# Demo: running order and talking points

About 8 minutes. One claim: **this architecture holds up under load.** The
same traffic is sent twice, first at one replica and then with autoscaling
on, and the audience watches latency and errors in both.

## Say this first

Say it before any numbers appear, so nobody takes them for production
figures:

> Everything you are about to see runs on this one laptop. The service pods
> are deliberately small, a quarter of a CPU core each, so that we can
> overload one in seconds. The numbers are illustrative. What carries over to
> a real deployment is the behaviour, not the figures.

## Before the audience arrives

```
make up            # if the cluster is not running; ends with a smoke check
make demo-reset    # no load run, autoscaler pinned to 1, one pricing pod
make smoke
```

- Laptop on mains power, notifications off, nothing heavy running: the
  cluster has 8 of the 10 cores.
- Two browser tabs: `http://localhost:8080/` and `http://localhost:8080/ops`.
- The ops page should read **Pinned to 1**, one replica, flat charts. If the
  charts still show the last rehearsal, wait: it scrolls off after 6 minutes.
- Have the fallback recording open and paused (see the end of this page).

## Running order

Times are from the scripted rehearsals; see [Rehearsals](#rehearsals).

### 1. The search form (about 45 seconds)

Do: pick **Lisbon**, open the dates field, step to next month, pick a depart
and a return day, press **Search**.

Say:

- This is the customer's view: a normal travel search.
- The green dots are low-price days. They come from a small machine learning
  model behind an API, asked once for each month shown.
- The model is a stand-in. What it predicts does not matter today; how the
  service behaves under load does.

### 2. One replica under load (about 2 minutes 20 seconds)

Do: on the ops page, with **Pinned to 1** selected, press **Start** on the
**Ramp** profile. Traffic climbs for a minute to 60 requests a second.

Say, while it climbs:

- Four charts: traffic, the slowest 5% of response times, errors, and how
  many copies of the service are running. One copy for now, and it is held
  there.
- One copy can serve roughly 9 requests a second. We are heading for 60.

About 30 seconds in, latency passes the red 1 second line and the error rate
passes 5%. Say:

- This is what running out of capacity looks like. The service is slow, and
  it is turning requests away rather than falling over.

Do: switch to the search tab, pick a city, open the calendar. It opens at
once, but the low-price days are late or missing.

Say:

- The customer can still pick dates. The form never blocks on prices, and it
  shows no error. But the feature is gone.

Do: back on the ops page, press **Stop**.

### 3. Autoscaling on, same load (about 3 minutes)

Do: select **1 to 8**, then press **Start** on the same **Ramp** profile.

Say:

- Nothing else has changed. Same service, same traffic. The platform may now
  add copies when the existing ones are busy.
- Watch the replicas chart.

Replicas step up from about 30 seconds in. There is a short rough patch while
the first new copies start. Say so before it happens:

- New copies take around half a minute to come up, so you will see a brief
  bump first. That delay is the real cost of scaling on demand.

By about 90 seconds into the peak the latency badge is green (under 200 ms)
and errors are at zero. Say:

- Same 60 requests a second that broke one copy. Now latency is flat and
  nothing is failing.

### 4. Stop the load (about 1 minute 30 seconds)

Do: press **Stop**.

Say:

- Traffic is gone, so the extra copies are no longer needed. After about a
  minute the platform removes them, and you stop paying for them.

Replicas step back down to 1. End on that chart.

## If asked

**"Is this realistic?"** The mechanism is: this is the standard Kubernetes
autoscaler acting on CPU use, as it would in a cloud cluster. The scale is
not. Real pods would be larger, there would be more than one machine, and
the thresholds would be tuned against real traffic.

**"Why not cache the prices?"** We left caching out on purpose. The answer
for a given city and month is always the same, so a cache would absorb the
whole test and there would be nothing to scale. In production caching is the
first optimization we would add, in front of the service, and autoscaling
then covers the traffic the cache cannot answer.

**"Why did it get worse before it got better?"** A new copy takes time to
start and pass its health check, and the autoscaler reads CPU every 15
seconds. Ways to shorten that: keep a minimum of two or three copies, scale
on request rate rather than CPU, or scale ahead of known peaks.

**"What happens above 8 copies?"** 8 is a limit we set for a laptop. Past
the limit the service behaves as in step 2: it slows and sheds load but
stays up, and recovers when traffic falls.

**"Why were there errors at one replica instead of just slowness?"** By
design. Each copy accepts a bounded queue and refuses the rest immediately,
so it stays healthy and recovers in seconds instead of collapsing.

**"How good is the price model?"** It is a small model trained on synthetic
data, there to make each request cost real computation. It is not a pricing
product.

## If something goes wrong

- **Charts frozen or an error banner on the ops page:** run `make smoke` in
  a terminal. It names what is broken.
- **A run misbehaves:** `make demo-reset`, wait for one replica, start again.
- **The cluster is unusable:** play the fallback recording and narrate over
  it with the same talking points.
