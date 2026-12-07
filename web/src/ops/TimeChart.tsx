import { useEffect, useRef, useState } from 'react';
import type { Point } from '../api';
import { formatClock } from './format';

export type Tone = 'good' | 'warning' | 'bad';

export type Threshold = { value: number; label: string; tone: Tone };

type Props = {
  title: string;
  points: Point[];
  /** The shared time axis, in unix seconds. Every chart on the page gets the same one. */
  domain: [number, number];
  /** Tick values for the y axis, starting at 0. The last one is the top of the plot. */
  yTicks: number[];
  formatValue: (value: number) => string;
  formatTick?: (value: number) => string;
  /** Draw as steps, for a count that jumps between whole numbers. */
  stepped?: boolean;
  thresholds?: Threshold[];
  /** Judgement of a value, shown as a labelled badge beside it. */
  judge?: (value: number) => { tone: Tone; label: string } | null;
  /** The load run, shaded behind the line: [start, end] in unix seconds. */
  runBand?: [number, number] | null;
  /** The time under the pointer on any chart, so all four show the same moment. */
  hoverTime: number | null;
  onHover: (time: number | null) => void;
};

const MARGIN = { top: 26, right: 18, bottom: 34, left: 62 };

/**
 * Chart height that lets two rows of charts, the controls and the header fit
 * on one screen without scrolling, within sensible limits.
 */
function useChartHeight(): number {
  const measure = () => Math.round(Math.min(Math.max((window.innerHeight - 560) / 2, 150), 320));
  const [height, setHeight] = useState(measure);
  useEffect(() => {
    const update = () => setHeight(measure());
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return height;
}

function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(600);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** One measure over time: a title, the latest value in large type, and a line. */
export function TimeChart({
  title,
  points,
  domain,
  yTicks,
  formatValue,
  formatTick = String,
  stepped = false,
  thresholds = [],
  judge,
  runBand,
  hoverTime,
  onHover,
}: Props) {
  const [ref, width] = useWidth();
  const HEIGHT = useChartHeight();
  const [t0, t1] = domain;
  const yMax = yTicks[yTicks.length - 1];
  const plotWidth = Math.max(width - MARGIN.left - MARGIN.right, 10);
  const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom;
  const x = (t: number) => MARGIN.left + ((t - t0) / (t1 - t0)) * plotWidth;
  // Values above the top tick are drawn at the top edge rather than outside the plot.
  const y = (v: number) => MARGIN.top + plotHeight * (1 - Math.min(v, yMax) / yMax);

  // The line, broken wherever a reading is missing.
  let path = '';
  let pen = false;
  for (const [t, v] of points) {
    if (v === null) {
      pen = false;
      continue;
    }
    const px = x(t).toFixed(1);
    const py = y(v).toFixed(1);
    if (!pen) path += `M${px},${py}`;
    else path += stepped ? `H${px}V${py}` : `L${px},${py}`;
    pen = true;
  }

  const readings = points.filter((p): p is [number, number] => p[1] !== null);
  const latest = readings.at(-1);
  // While the pointer is over any chart, show that moment instead of the latest.
  const hovered =
    hoverTime === null
      ? undefined
      : readings.reduce<[number, number] | undefined>(
          (best, p) =>
            !best || Math.abs(p[0] - hoverTime) < Math.abs(best[0] - hoverTime) ? p : best,
          undefined,
        );
  const shown = hovered ?? latest;
  const verdict = shown && judge ? judge(shown[1]) : null;

  // A tick on each whole minute of clock time.
  const minuteTicks: number[] = [];
  // Skip one whose label would run off the right edge.
  for (let t = Math.ceil(t0 / 60) * 60; t <= t1; t += 60) {
    if (x(t) <= MARGIN.left + plotWidth - 4) minuteTicks.push(t);
  }

  const band = runBand && runBand[1] > t0 && runBand[0] < t1
    ? [Math.max(runBand[0], t0), Math.min(runBand[1], t1)]
    : null;

  function handlePointer(event: React.PointerEvent<SVGSVGElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const fraction = (event.clientX - box.left - MARGIN.left) / plotWidth;
    onHover(fraction < 0 || fraction > 1 ? null : t0 + fraction * (t1 - t0));
  }

  return (
    <section className="chart card">
      <header className="chart-header">
        <h2>{title}</h2>
        <p className="chart-reading">
          {verdict && (
            <span className="badge" data-tone={verdict.tone}>
              {verdict.label}
            </span>
          )}
          <span className="chart-value">{shown ? formatValue(shown[1]) : '–'}</span>
          <span className="chart-when">{hovered ? `at ${formatClock(hovered[0], true)}` : 'now'}</span>
        </p>
      </header>
      <div ref={ref}>
        <svg
          width={width}
          height={HEIGHT}
          role="img"
          aria-label={`${title} over the last ${Math.round((t1 - t0) / 60)} minutes. Latest: ${
            latest ? formatValue(latest[1]) : 'no reading'
          }.`}
          onPointerMove={handlePointer}
          onPointerLeave={() => onHover(null)}
        >
          {band && (
            <rect
              className="chart-run"
              x={x(band[0])}
              y={MARGIN.top}
              width={x(band[1]) - x(band[0])}
              height={plotHeight}
            />
          )}
          {yTicks.map((tick) => (
            <g key={tick}>
              <line className="chart-grid" x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={y(tick)} y2={y(tick)} />
              <text className="chart-tick" x={MARGIN.left - 10} y={y(tick)} dy="0.35em" textAnchor="end">
                {formatTick(tick)}
              </text>
            </g>
          ))}
          {minuteTicks.map((t) => (
            <text key={t} className="chart-tick" x={x(t)} y={HEIGHT - 10} textAnchor="middle">
              {formatClock(t)}
            </text>
          ))}
          {band && band[0] > t0 && (
            <text className="chart-note" x={x(band[0])} y={MARGIN.top - 8}>
              load run
            </text>
          )}
          {thresholds.map((threshold) => (
            <g key={threshold.value} className="chart-threshold" data-tone={threshold.tone}>
              <line x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={y(threshold.value)} y2={y(threshold.value)} />
              <text x={MARGIN.left + plotWidth - 6} y={y(threshold.value) - 6} textAnchor="end">
                {threshold.label}
              </text>
            </g>
          ))}
          <path className="chart-line" d={path} />
          {hovered ? (
            <>
              <line className="chart-crosshair" x1={x(hovered[0])} x2={x(hovered[0])} y1={MARGIN.top} y2={MARGIN.top + plotHeight} />
              <circle className="chart-dot" cx={x(hovered[0])} cy={y(hovered[1])} r={6} />
            </>
          ) : (
            latest && <circle className="chart-dot" cx={x(latest[0])} cy={y(latest[1])} r={6} />
          )}
        </svg>
      </div>
    </section>
  );
}
