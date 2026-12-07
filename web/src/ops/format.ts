// How the ops page writes numbers and times.

export const formatRate = (v: number) => (v === 0 ? '0' : `${v < 10 ? v.toFixed(1) : Math.round(v)}`);

/** Seconds, written as milliseconds below one second: "45 ms", "1.37 s". */
export function formatLatency(seconds: number): string {
  if (seconds < 0.9995) return `${Math.round(seconds * 1000)} ms`;
  return `${seconds.toFixed(2)} s`;
}

/** A 0 to 1 fraction as a percentage: "0%", "0.4%", "84%". */
export function formatPercent(fraction: number): string {
  const percent = fraction * 100;
  if (percent === 0) return '0%';
  return `${percent < 10 ? percent.toFixed(1) : Math.round(percent)}%`;
}

const two = (n: number) => String(n).padStart(2, '0');

/** Unix seconds as local clock time: "14:05" or, with seconds, "14:05:30". */
export function formatClock(unixSeconds: number, withSeconds = false): string {
  const d = new Date(unixSeconds * 1000);
  const base = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return withSeconds ? `${base}:${two(d.getSeconds())}` : base;
}

/** A duration as minutes and seconds: 75 -> "1:15". */
export const formatDuration = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${two(Math.floor(seconds % 60))}`;

/** Round tick values from 0 up to at least `max`, about `count` of them. */
export function niceTicks(max: number, count = 4): number[] {
  const rough = max / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= rough)!;
  const ticks: number[] = [];
  for (let i = 0; i * step < max + step - 1e-9; i++) ticks.push(+(i * step).toPrecision(10));
  return ticks;
}
