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

### 1. The search form (about 30 seconds)

Do: pick **Lisbon**, open the dates field, step to next month, pick a depart
and a return day, press **Search**.

Say:

- This is the customer's view: a normal travel search.
- The green dots are low-price days. They come from a small machine learning
  model behind an API, asked once for each month shown.
- The model is a stand-in. What it predicts does not matter today; how the
  service behaves under load does.

### 2. One replica under load (about 2 minutes 15 seconds)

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

Do: about 1 minute 40 seconds into the run, switch to the search tab, pick a
city and open the calendar. It opens at once, with no low-price days. In
both rehearsals the overloaded pod turned the request away immediately, so
expect missing prices rather than a visible wait.

Say:

- The customer can still pick dates. The form never blocks on prices, and it
  shows no error. But the feature is gone.

Do: back on the ops page, press **Stop**.

### 3. Autoscaling on, same load (about 2 minutes 55 seconds)

Do: select **1 to 8**, then press **Start** on the same **Ramp** profile.

Say:

- Nothing else has changed. Same service, same traffic. The platform may now
  add copies when the existing ones are busy.
- Watch the replicas chart.

A second copy appears within seconds, because the autoscaler has just seen
the busy pod from step 2. That is not enough for the ramp: from about 50
seconds in there is a rough patch of about 45 seconds, with latency near
0.8 seconds and up to a third of requests failing, while more copies start.
Say so before it happens:

- New copies take around half a minute to come up, so you will see a bump
  first. That delay is the real cost of scaling on demand.

By about 1 minute 35 seconds into the run (35 seconds after traffic reaches
its peak) the latency badge is green, under 200 ms, and errors are at zero,
with 4 copies running and 6 or 7 a little later. Say:

- Same 60 requests a second that broke one copy. Now latency is flat and
  nothing is failing.

### 4. Stop the load (about 1 minute 40 seconds)

Do: about 2 minutes 45 seconds into the run, press **Stop**.

Say:

- Traffic is gone, so the extra copies are no longer needed. After about a
  minute the platform removes them, and you stop paying for them.

Replicas step back down to 1, 90 to 100 seconds after the stop. End on that
chart.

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

## Fallback recording

`demo/fallback-recording.mp4`: 7 minutes 23 seconds, 1920x1080, 13 MB, no
sound. It is the second rehearsal below, recorded on 2026-12-08, and follows
the running order above step for step. A grey dot stands in for the mouse
pointer.

It is an ordinary video file on the demo laptop and plays without the
cluster. It is not in git (the file is ignored), so copy it to wherever else
it should live before the day. To make a new one, for example after a
rebrand:

```
make rehearse run=my-run    # about 8 minutes, plus up to 6 waiting for clear charts
cp demo/out/my-run/recording.mp4 demo/fallback-recording.mp4
```

## Rehearsals

`make rehearse` runs `make demo-reset`, then plays the running order through
the real pages in a headless browser, with pauses where the presenter talks.
It checks each step, times it, and saves a log, screenshots and a recording
under `demo/out/`. It exits non-zero unless the run is clean: every check
passes, no error banner appears on the ops page, and it fits in 8 minutes 30
seconds.

It proves that the system and the timings hold. It is not a person
presenting: the pauses add up to about a minute of talking, so say the
talking points aloud against the recording at least once.

Two consecutive runs on the demo laptop on 2026-12-08, both clean:

| | Rehearsal 1 | Rehearsal 2 |
|---|---|---|
| Total time | 7:11 | 7:21 |
| Step 1: low-price days marked | 8 days, 65 ms after opening | 8 days, 48 ms |
| Step 2: p95 over 1 s and errors over 5% on screen | 30 s into the run | 30 s into the run |
| Step 2: worst p95 and error rate | 1428 ms, 83% | 1733 ms, 86% |
| Step 2: search form under load | no low-price days, days still pickable, no error | the same |
| Step 3: most replicas | 6 | 7 |
| Step 3: on target (p95 under 200 ms, errors under 1%) from | 25 s into the peak | 35 s into the peak |
| Step 3: reading 90 s into the peak | 39 ms, 0.0% | 27 ms, 0.0% |
| Step 4: back to 1 replica | 90 s after the stop | 100 s after the stop |
