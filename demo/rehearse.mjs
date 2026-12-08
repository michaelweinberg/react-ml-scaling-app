#!/usr/bin/env node
// Rehearse the demo script against the running cluster, and record it.
//
//   make demo-reset && node demo/rehearse.mjs --out demo/out/run-1 --record
//   (or: make rehearse)
//
// Drives the real search form and ops page in headless Chrome through the
// four steps of the demo script in PLAN.md, pausing where the presenter
// talks, and checks that each step shows what the presenter will claim:
//
//   1  search form: pick a city, open the calendar, low-price days are marked
//   2  ops page, pinned: start the ramp; p95 passes 1 s and errors pass 5%;
//      the search form's calendar is slow or gives up on prices
//   3  autoscaler on, same ramp: replicas rise; 90 s into the peak p95 is
//      under 200 ms and errors under 1%
//   4  stop the load: replicas return to 1
//
// The run is "clean" if every check passes, no error banner appears on the
// ops page, and the whole thing fits in the time limit. Exit status 0 if
// clean, 1 if not. Readings are the ones the ops page charts draw, fetched
// from the same ops API.
//
// With --clean-charts, it first waits (up to about 6 minutes) until no earlier
// run is left on the ops page's charts, so a recording starts from flat lines.
//
// With --record, the screen is captured and written to <out>/recording.mp4,
// encoded by ffmpeg if it is installed and otherwise, on macOS, by
// encode-recording.swift. A dot stands in for the mouse pointer, which a
// headless browser does not have.
//
// Needs Node 22 or later and Google Chrome (set CHROME to its path if it is
// not in the usual place). No npm packages.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:8080' },
    out: { type: 'string', default: 'demo/out/run' },
    record: { type: 'boolean', default: false },
    'clean-charts': { type: 'boolean', default: false }, // first wait for earlier runs to leave the charts
    limit: { type: 'string', default: '510' }, // seconds: the 8 minute script, plus 30 s of slack
  },
});
const URL_BASE = args.url.replace(/\/$/, '');
const OUT = path.resolve(args.out);
const LIMIT_SECONDS = Number(args.limit);
const CHROME =
  process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// The acceptance targets in PLAN.md.
const P95_BAD = 1;
const ERRORS_BAD = 0.05;
const P95_GOOD = 0.2;
const ERRORS_GOOD = 0.01;
const PEAK_STARTS = 60; // seconds into a ramp run
const SETTLED_BY = PEAK_STARTS + 90;

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'frames'), { recursive: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let startedAt = Date.now(); // reset once any wait for clean charts is over
const seconds = () => (Date.now() - startedAt) / 1000;
const clock = (s = seconds()) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const lines = [];
function log(text) {
  const line = `[${clock()}] ${text}`;
  lines.push(line);
  console.log(line);
}

// ---------------------------------------------------------------- browser

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rehearse-chrome-'));
const chrome = spawn(
  CHROME,
  ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profileDir}`, '--hide-scrollbars', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'pipe'] },
);
const port = await new Promise((resolve, reject) => {
  let text = '';
  chrome.stderr.on('data', (chunk) => {
    text += chunk;
    const match = text.match(/DevTools listening on ws:\/\/[^:]+:(\d+)\//);
    if (match) resolve(match[1]);
  });
  chrome.on('exit', () => reject(new Error(`Chrome did not start: ${text}`)));
  chrome.on('error', (error) => reject(new Error(`Cannot run Chrome at ${CHROME}: ${error.message}`)));
});
const tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const socket = new WebSocket(tabs.find((tab) => tab.type === 'page').webSocketDebuggerUrl);
await new Promise((resolve) => (socket.onopen = resolve));

let lastId = 0;
const waiting = new Map();
const frames = []; // { file, at } with `at` in seconds on the browser's clock
socket.onmessage = (message) => {
  const data = JSON.parse(message.data);
  if (data.id) {
    const { resolve, reject } = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error) reject(new Error(data.error.message));
    else resolve(data.result);
  } else if (data.method === 'Page.screencastFrame') {
    const { data: jpeg, metadata, sessionId } = data.params;
    send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    // At most 10 frames a second: plenty for charts that move every 2 s.
    if (frames.length === 0 || metadata.timestamp - frames.at(-1).at >= 0.1) {
      const file = path.join(OUT, 'frames', `${String(frames.length).padStart(6, '0')}.jpg`);
      fs.writeFileSync(file, Buffer.from(jpeg, 'base64'));
      frames.push({ file, at: metadata.timestamp });
    }
  }
};
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    waiting.set(++lastId, { resolve, reject });
    socket.send(JSON.stringify({ id: lastId, method, params }));
  });
}

async function evaluate(expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (exceptionDetails) throw new Error(`${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
  return result.value;
}

/** Wait until a page expression is truthy. Returns how long it took, in ms. */
async function waitFor(expression, timeoutMs, what) {
  const from = Date.now();
  while (Date.now() - from < timeoutMs) {
    if (await evaluate(`Boolean(${expression})`)) return Date.now() - from;
    await sleep(50);
  }
  throw new Error(`Timed out after ${timeoutMs / 1000} s waiting for ${what}`);
}

const q = (selector) => `document.querySelector(${JSON.stringify(selector)})`;

/** Move the pointer dot to an element and click it. */
async function click(selector, what = selector) {
  await waitFor(`${q(selector)} && !${q(selector)}.disabled`, 10_000, what);
  const [x, y] = await evaluate(
    `(() => { const el = ${q(selector)}; el.scrollIntoView({ block: 'nearest' });
       const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`,
  );
  await evaluate(`window.__pointer?.(${x}, ${y})`);
  await sleep(450);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  }
  await sleep(150);
}

async function type(text) {
  for (const character of text) {
    await send('Input.insertText', { text: character });
    await sleep(90);
  }
}

async function press(key, code) {
  for (const type of ['keyDown', 'keyUp']) {
    await send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code });
  }
}

/** Time for the presenter to talk. */
async function talk(secondsToTalk, about) {
  log(`  (presenter: ${about}, ${secondsToTalk} s)`);
  await sleep(secondsToTalk * 1000);
}

async function screenshot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
}

// ------------------------------------------------------------- ops readings

async function api(pathname) {
  const response = await fetch(`${URL_BASE}${pathname}`);
  if (!response.ok) throw new Error(`${pathname} answered ${response.status}`);
  return response.json();
}

/** The latest reading of each chart, as the ops page would draw it. */
async function readings() {
  const { series } = await api('/api/ops/metrics?minutes=1&step=5');
  const latest = (name) => series[name].points.findLast((point) => point[1] !== null)?.[1] ?? 0;
  return {
    rps: latest('requestsPerSecond'),
    p95: latest('p95LatencySeconds'),
    errors: latest('errorRate'),
    replicas: latest('replicaCount'),
  };
}
const show = (r) =>
  `${r.rps.toFixed(0)} req/s, p95 ${(r.p95 * 1000).toFixed(0)} ms, errors ${(r.errors * 100).toFixed(1)}%, ${r.replicas} replica${r.replicas === 1 ? '' : 's'}`;

const checks = [];
function check(name, passed, detail) {
  checks.push({ name, passed, detail });
  log(`  ${passed ? 'ok  ' : 'FAIL'}  ${name}: ${detail}`);
}

let bannerSeen = null;
async function watchForBanner() {
  const text = await evaluate(`document.querySelector('.ops ~ .alert, .ops .alert')?.textContent ?? null`);
  if (text && !bannerSeen) bannerSeen = text;
}

// The page's own controls, by what they say.
const buttonWithText = (group, text) =>
  `[...document.querySelectorAll(${JSON.stringify(group)})].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`;
async function clickButton(group, text) {
  await evaluate(`${buttonWithText(group, text)}?.setAttribute('data-rehearse', ${JSON.stringify(text)})`);
  await click(`[data-rehearse=${JSON.stringify(text)}]`, `the ${text} button`);
}

/**
 * Open the calendar and time, inside the page, how long it shows "Checking
 * prices" before it settles (with or without low-price days). In ms.
 */
async function openCalendarTimed() {
  await evaluate(`(() => {
    delete window.__settledMs;
    ${q('.dates button.field-box')}.addEventListener('click', () => {
      const opened = performance.now();
      const look = () => {
        if (document.querySelector('.calendar') && !document.querySelector('.calendar-checking')) {
          window.__settledMs = Math.round(performance.now() - opened);
        } else requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    }, { once: true });
  })()`);
  await click('.dates button.field-box', 'the dates field');
  await waitFor('window.__settledMs !== undefined', 5_000, 'the calendar to stop checking prices');
  return evaluate('window.__settledMs');
}

async function pickCity(name) {
  await click('input[role=combobox]', 'the city field');
  await type(name);
  await sleep(400);
  await press('Enter', 13);
}

// ------------------------------------------------------------------ the run

const result = { clean: false, steps: {}, checks };
let failure = null;
try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  // A dot that stands in for the mouse pointer in the recording.
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.addEventListener('DOMContentLoaded', () => {
      const dot = document.createElement('div');
      dot.style.cssText = 'position:fixed;z-index:99999;left:960px;top:540px;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:rgba(29,36,48,.35);border:2px solid rgba(255,255,255,.9);pointer-events:none;transition:left .4s ease,top .4s ease';
      document.body.append(dot);
      window.__pointer = (x, y) => { dot.style.left = x + 'px'; dot.style.top = y + 'px'; };
    });`,
  });

  const before = await api('/api/ops/autoscaler');
  const load = await api('/api/ops/load');
  if (before.mode !== 'pinned' || load.running || (await readings()).replicas !== 1) {
    throw new Error('Not at the starting state (pinned, one replica, no load run). Run `make demo-reset` first.');
  }

  if (args['clean-charts']) {
    const quiet = async () => {
      const { series } = await api('/api/ops/metrics?minutes=6&step=10');
      const flat = (name, most) => series[name].points.every((point) => (point[1] ?? 0) <= most);
      return flat('requestsPerSecond', 0.5) && flat('replicaCount', 1);
    };
    const from = Date.now();
    while (!(await quiet())) {
      if (Date.now() - from > 420_000) throw new Error('The charts still show an earlier run after 7 minutes.');
      await sleep(10_000);
    }
    console.log(`Charts are clear of earlier runs (waited ${Math.round((Date.now() - from) / 1000)} s).`);
  }
  startedAt = Date.now();

  await send('Page.navigate', { url: `${URL_BASE}/` });
  await waitFor(q('input[role=combobox]'), 15_000, 'the search form');
  if (args.record) {
    await send('Page.startScreencast', { format: 'jpeg', quality: 80, maxWidth: 1920, maxHeight: 1080 });
  }

  // ---- Step 1
  log('Step 1: search form');
  await talk(8, 'introduce the search form');
  await pickCity('Lisbon');
  const idleMs = await openCalendarTimed();
  const marked = await evaluate(`document.querySelectorAll('td.low-price').length`);
  check('low-price days are marked', marked > 0, `${marked} days marked, ${idleMs} ms after opening the calendar`);
  await screenshot('1-calendar');
  await talk(10, 'point out the low-price days; each month view is one model call');
  await click('.rdp-button_next', 'next month');
  await waitFor(q('td.low-price'), 5_000, 'low-price days in the next month');
  await sleep(1200);
  // Depart and return on the first and last low-price days of that month.
  await evaluate(`(() => { const days = document.querySelectorAll('td.low-price button');
    days[0].setAttribute('data-rehearse', 'depart'); days[days.length - 1].setAttribute('data-rehearse', 'return'); })()`);
  await click('[data-rehearse="depart"]', 'a depart day');
  await click('[data-rehearse="return"]', 'a return day');
  await clickButton('.calendar .link-button', 'Done');
  await click('.search-submit', 'Search');
  await waitFor(q('.summary'), 5_000, 'the search summary');
  await screenshot('1-summary');
  await talk(6, 'the summary; there is no results page');
  result.steps.step1EndedAt = seconds();

  // ---- Step 2
  log('Step 2: ops page, pinned to one replica, ramp');
  await click('.site-nav a[href="/ops"]', 'the Ops link');
  await waitFor(buttonWithText('.action', 'Start'), 10_000, 'the ops page');
  await talk(12, 'the four charts; the autoscaler is pinned to one replica');
  await clickButton('.action', 'Start');
  const pinnedStart = Date.now();
  const pinnedAt = () => (Date.now() - pinnedStart) / 1000;
  let contrastAt = null;
  let worst = { p95: 0, errors: 0 };
  while (pinnedAt() < 100) {
    await sleep(5000);
    const now = await readings();
    await watchForBanner();
    worst = { p95: Math.max(worst.p95, now.p95), errors: Math.max(worst.errors, now.errors) };
    log(`  pinned ${pinnedAt().toFixed(0)} s: ${show(now)}`);
    if (contrastAt === null && now.p95 > P95_BAD && now.errors > ERRORS_BAD) {
      contrastAt = pinnedAt();
    }
  }
  await screenshot('2-pinned-overloaded');
  check(
    'pinned: p95 above 1 s and errors above 5%',
    contrastAt !== null,
    contrastAt !== null
      ? `both on screen ${contrastAt.toFixed(0)} s into the run; worst p95 ${(worst.p95 * 1000).toFixed(0)} ms, errors ${(worst.errors * 100).toFixed(0)}%`
      : `not seen in 100 s; worst p95 ${(worst.p95 * 1000).toFixed(0)} ms, errors ${(worst.errors * 100).toFixed(0)}%`,
  );

  // The search form, while the one pod is overloaded.
  await click('.site-nav a[href="/"]', 'the Search link');
  await pickCity('Tokyo');
  const sluggishMs = await openCalendarTimed();
  const markedUnderLoad = await evaluate(`document.querySelectorAll('td.low-price').length`);
  await screenshot('2-form-under-load');
  check(
    'search form is visibly degraded under load',
    sluggishMs > Math.max(500, 3 * idleMs) || markedUnderLoad === 0,
    markedUnderLoad === 0
      ? `no low-price days: the calendar settled without them after ${sluggishMs} ms (idle: ${marked} days in ${idleMs} ms)`
      : `low-price days took ${sluggishMs} ms (idle: ${idleMs} ms)`,
  );
  const usable = await evaluate(`!document.querySelector('td:not(.rdp-disabled) button.rdp-day_button')?.disabled`);
  check('calendar stays usable under load', usable, usable ? 'days can still be picked, no error shown' : 'days are disabled');
  await talk(8, 'the form is slow or has no prices; one pod cannot keep up');
  await press('Escape', 27);
  await click('.site-nav a[href="/ops"]', 'the Ops link');
  await waitFor(buttonWithText('.action', 'Stop'), 10_000, 'the ops page with the run in progress');
  await talk(6, 'latency and errors, still bad');
  await clickButton('.action', 'Stop');
  await waitFor(buttonWithText('.action', 'Start'), 30_000, 'the load run to stop');
  result.steps.step2EndedAt = seconds();

  // ---- Step 3
  log('Step 3: autoscaler on, same ramp');
  await clickButton('[aria-label="Autoscaler mode"] button', '1 to 8');
  await waitFor(`${buttonWithText('[aria-label="Autoscaler mode"] button', '1 to 8')}?.getAttribute('aria-pressed') === 'true'`, 10_000, 'the autoscaler to switch');
  await talk(5, 'same service, same load; the only change is the autoscaler');
  await clickButton('.action', 'Start');
  const autoStart = Date.now();
  const autoAt = () => (Date.now() - autoStart) / 1000;
  let scaledAt = null;
  let recoveredAt = null;
  let peakReplicas = 1;
  let settled = null;
  while (autoAt() < SETTLED_BY + 8) {
    await sleep(5000);
    const now = await readings();
    await watchForBanner();
    log(`  autoscaled ${autoAt().toFixed(0)} s: ${show(now)}`);
    peakReplicas = Math.max(peakReplicas, now.replicas);
    if (scaledAt === null && now.replicas > 1) scaledAt = autoAt();
    const onTarget = now.p95 < P95_GOOD && now.errors < ERRORS_GOOD;
    if (autoAt() >= PEAK_STARTS) {
      if (onTarget && recoveredAt === null) recoveredAt = autoAt();
      if (!onTarget) recoveredAt = null;
    }
    if (autoAt() >= SETTLED_BY) settled = now;
  }
  await screenshot('3-autoscaled');
  check('replicas rise', peakReplicas > 1, scaledAt === null ? 'stayed at 1' : `second replica ready ${scaledAt.toFixed(0)} s into the run, ${peakReplicas} at most`);
  check(
    'autoscaled: p95 under 200 ms and errors under 1%, 90 s into the peak',
    settled !== null && settled.p95 < P95_GOOD && settled.errors < ERRORS_GOOD,
    `${show(settled)}; on target from ${recoveredAt === null ? 'never' : `${Math.max(0, recoveredAt - PEAK_STARTS).toFixed(0)} s into the peak`}`,
  );
  await talk(8, 'replicas rose, latency recovered, errors at zero');
  result.steps.step3EndedAt = seconds();

  // ---- Step 4
  log('Step 4: stop the load, replicas scale back down');
  await clickButton('.action', 'Stop');
  const stopped = Date.now();
  let downAt = null;
  while (Date.now() - stopped < 180_000) {
    await sleep(5000);
    const now = await readings();
    await watchForBanner();
    log(`  after stop ${((Date.now() - stopped) / 1000).toFixed(0)} s: ${show(now)}`);
    if (now.replicas === 1) {
      downAt = (Date.now() - stopped) / 1000;
      break;
    }
  }
  check('replicas return to 1', downAt !== null, downAt === null ? 'still above 1 after 180 s' : `${downAt.toFixed(0)} s after the stop`);
  await sleep(4000); // let the chart draw the last step down
  await screenshot('4-scaled-down');

  result.totalSeconds = seconds();
  check('no error banner on the ops page', bannerSeen === null, bannerSeen ?? 'none seen');
  check(`fits in ${clock(LIMIT_SECONDS)}`, result.totalSeconds <= LIMIT_SECONDS, `took ${clock(result.totalSeconds)}`);
  result.clean = checks.every((c) => c.passed);
} catch (error) {
  failure = error;
  result.error = error.message;
  log(`STOPPED: ${error.message}`);
  await screenshot('stopped').catch(() => {});
}

if (args.record) await send('Page.stopScreencast').catch(() => {});
socket.close();
chrome.kill();
await sleep(300);
fs.rmSync(profileDir, { recursive: true, force: true });

// ---------------------------------------------------------------- recording

if (args.record && frames.length > 1) {
  // Frames arrive only when the screen changes, so each carries its own time.
  const video = path.join(OUT, 'recording.mp4');
  const listFile = path.join(OUT, 'frames.txt');
  const duration = (i) => ((frames[i + 1]?.at ?? frames[i].at + 1) - frames[i].at).toFixed(3);
  fs.writeFileSync(
    listFile,
    `${frames.map((frame, i) => `file '${frame.file}'\nduration ${duration(i)}`).join('\n')}\nfile '${frames.at(-1).file}'\n`,
  );
  let encoded = spawnSync(
    'ffmpeg',
    ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile,
      '-vf', 'fps=10,format=yuv420p', '-c:v', 'libx264', '-crf', '23', '-movflags', '+faststart', video],
    { stdio: 'inherit' },
  );
  if (encoded.error && process.platform === 'darwin') {
    // No ffmpeg: macOS can encode it with what it ships with.
    fs.writeFileSync(listFile, frames.map((frame) => `${frame.file}\t${frame.at.toFixed(3)}`).join('\n'));
    const encoder = path.join(path.dirname(new URL(import.meta.url).pathname), 'encode-recording.swift');
    encoded = spawnSync('swift', [encoder, listFile, video], { stdio: 'inherit' });
  }
  if (encoded.status === 0) {
    fs.rmSync(path.join(OUT, 'frames'), { recursive: true });
    fs.rmSync(listFile);
    result.recording = video;
    log(`Recording: ${video} (${(fs.statSync(video).size / 1e6).toFixed(1)} MB)`);
  } else {
    log(`No recording written: the encoder ${encoded.error ? 'could not be run' : 'failed'}. The frames are in ${path.join(OUT, 'frames')}.`);
  }
} else {
  fs.rmSync(path.join(OUT, 'frames'), { recursive: true, force: true });
}

log(result.clean ? `CLEAN RUN in ${clock(result.totalSeconds)}.` : 'NOT A CLEAN RUN.');
fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 2));
fs.writeFileSync(path.join(OUT, 'log.txt'), `${lines.join('\n')}\n`);
process.exit(result.clean && !failure ? 0 : 1);
