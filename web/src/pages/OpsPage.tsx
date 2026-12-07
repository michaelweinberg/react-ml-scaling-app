import { useState } from 'react';
import {
  setAutoscalerMode,
  startLoadRun,
  stopLoadRun,
  type Autoscaler,
  type Profile,
} from '../api';
import { TimeChart } from '../ops/TimeChart';
import { formatDuration, formatLatency, formatPercent, formatRate, niceTicks } from '../ops/format';
import { useOpsData } from '../ops/useOpsData';

const PROFILES: { value: Profile; label: string; shape: string }[] = [
  { value: 'steady', label: 'Steady', shape: 'Peak rate for all 3 minutes' },
  { value: 'ramp', label: 'Ramp', shape: 'Climbs for 1 minute, then holds peak for 2' },
  { value: 'spike', label: 'Spike', shape: 'Light traffic with a sudden 1 minute burst' },
];

const MODES: { value: Autoscaler['mode']; label: string }[] = [
  { value: 'pinned', label: 'Pinned to 1' },
  { value: 'autoscale', label: '1 to 8' },
];

// The acceptance targets in PLAN.md.
const LATENCY_TARGET = 0.2;
const LATENCY_BAD = 1;
const ERRORS_TARGET = 0.01;
const ERRORS_BAD = 0.05;

function Choice<T extends string>({
  legend,
  options,
  value,
  disabled,
  onChange,
}: {
  legend: string;
  options: { value: T; label: string }[];
  value: T | null;
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <div className="choice" role="group" aria-label={legend}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          disabled={disabled}
          onClick={() => option.value !== value && onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function OpsPage() {
  const { run, autoscaler, metrics, error, refresh } = useOpsData();
  const [profile, setProfile] = useState<Profile>('ramp');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [hoverTime, setHoverTime] = useState<number | null>(null);

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setActionError(null);
    try {
      await action();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      refresh();
    }
  }

  const running = run?.running ?? false;
  const duration = run?.durationSeconds ?? 180;
  const elapsed = run?.elapsedSeconds ?? 0;
  const shownProfile = running && run?.profile ? run.profile : profile;

  let runStatus = 'No load run in progress.';
  if (running) {
    runStatus = `${PROFILES.find((p) => p.value === run?.profile)?.label ?? 'Load'} run at ${run?.peakRps} requests/s peak: ${formatDuration(elapsed)} of ${formatDuration(duration)}`;
  } else if (run?.state === 'finished') {
    runStatus = 'Last run finished.';
  } else if (run?.state === 'failed') {
    runStatus = 'Last run failed.';
  }

  const series = metrics?.series;
  const domain: [number, number] = metrics ? [metrics.start, metrics.end] : [0, 1];
  const started = run?.startedAt ? Date.parse(run.startedAt) / 1000 : null;
  const runBand: [number, number] | null =
    started === null ? null : [started, started + (running ? elapsed : duration)];
  const max = (name: keyof NonNullable<typeof series>) =>
    Math.max(0, ...(series?.[name].points.map((p) => p[1] ?? 0) ?? []));
  const shared = { domain, runBand, hoverTime, onHover: setHoverTime };

  return (
    <div className="ops">
      <h1>Operations</h1>

      <div className="controls">
        <section className="card control">
          <h2>Load run</h2>
          <div className="control-row">
            <Choice
              legend="Load profile"
              options={PROFILES}
              value={shownProfile}
              disabled={running || busy}
              onChange={setProfile}
            />
            {running ? (
              <button type="button" className="action" data-kind="stop" disabled={busy} onClick={() => act(stopLoadRun)}>
                Stop
              </button>
            ) : (
              <button type="button" className="action" disabled={busy || run === null} onClick={() => act(() => startLoadRun(profile))}>
                Start
              </button>
            )}
          </div>
          <div
            className="progress"
            role="progressbar"
            aria-label="Load run progress"
            aria-valuemin={0}
            aria-valuemax={duration}
            aria-valuenow={running ? elapsed : 0}
          >
            <div style={{ width: `${running ? (elapsed / duration) * 100 : 0}%` }} />
          </div>
          <p className="control-status" role="status">
            {runStatus}
            {!running && <span className="hint"> {PROFILES.find((p) => p.value === profile)?.shape}.</span>}
          </p>
        </section>

        <section className="card control">
          <h2>Autoscaler</h2>
          <div className="control-row">
            <Choice
              legend="Autoscaler mode"
              options={MODES}
              value={autoscaler?.mode ?? null}
              disabled={busy || autoscaler === null}
              onChange={(mode) => act(() => setAutoscalerMode(mode))}
            />
          </div>
          <p className="control-status" role="status">
            {autoscaler === null
              ? 'Checking…'
              : autoscaler.mode === 'pinned'
                ? 'Held at one replica, whatever the load.'
                : `Free to add replicas, up to ${autoscaler.maxReplicas}.`}
          </p>
        </section>
      </div>

      {(actionError || error) && (
        <p className="alert" role="alert">
          {actionError ?? `Cannot reach the ops service (${error}). Showing the last readings.`}
        </p>
      )}

      <div className="charts">
        <TimeChart
          title="Requests per second"
          points={series?.requestsPerSecond.points ?? []}
          yTicks={niceTicks(Math.max(max('requestsPerSecond'), 60))}
          formatValue={formatRate}
          {...shared}
        />
        <TimeChart
          title="p95 latency"
          points={series?.p95LatencySeconds.points ?? []}
          yTicks={niceTicks(Math.max(max('p95LatencySeconds'), 1.5), 3)}
          formatValue={formatLatency}
          formatTick={(v) => (v === 0 ? '0' : `${v} s`)}
          thresholds={[
            { value: LATENCY_TARGET, label: '200 ms target', tone: 'good' },
            { value: LATENCY_BAD, label: '1 s', tone: 'bad' },
          ]}
          judge={(v) =>
            v < LATENCY_TARGET
              ? { tone: 'good', label: 'Under 200 ms' }
              : v > LATENCY_BAD
                ? { tone: 'bad', label: 'Over 1 s' }
                : { tone: 'warning', label: 'Over 200 ms' }
          }
          {...shared}
        />
        <TimeChart
          title="Error rate"
          points={series?.errorRate.points ?? []}
          yTicks={niceTicks(Math.min(Math.max(max('errorRate'), 0.1), 1))}
          formatValue={formatPercent}
          formatTick={formatPercent}
          judge={(v) =>
            v < ERRORS_TARGET
              ? { tone: 'good', label: 'Under 1%' }
              : v > ERRORS_BAD
                ? { tone: 'bad', label: 'Over 5%' }
                : { tone: 'warning', label: 'Over 1%' }
          }
          {...shared}
        />
        <TimeChart
          title="Replicas"
          points={series?.replicaCount.points ?? []}
          yTicks={[0, 2, 4, 6, 8]}
          formatValue={(v) => String(Math.round(v))}
          stepped
          {...shared}
        />
      </div>
    </div>
  );
}
