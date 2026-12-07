import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getAutoscaler,
  getLoadRun,
  getMetrics,
  type Autoscaler,
  type LoadRun,
  type Metrics,
} from '../api';

export const WINDOW_MINUTES = 6; // a 3 minute run, with room before and after it
export const STEP_SECONDS = 5; // the Prometheus scrape interval
const POLL_MS = 2000;

export type OpsData = {
  run: LoadRun | null;
  autoscaler: Autoscaler | null;
  metrics: Metrics | null;
  /** Set while the ops API cannot be reached; the last good data stays on screen. */
  error: string | null;
  /** Fetch now, without waiting for the next poll. Call after changing something. */
  refresh: () => void;
};

/** Everything the ops page shows, fetched together every two seconds. */
export function useOpsData(): OpsData {
  const [data, setData] = useState<Omit<OpsData, 'refresh'>>({
    run: null,
    autoscaler: null,
    metrics: null,
    error: null,
  });
  const latest = useRef(0);

  const refresh = useCallback(() => {
    // A slow answer must not overwrite a newer one.
    const id = ++latest.current;
    Promise.all([getLoadRun(), getAutoscaler(), getMetrics(WINDOW_MINUTES, STEP_SECONDS)]).then(
      ([run, autoscaler, metrics]) => {
        if (id === latest.current) setData({ run, autoscaler, metrics, error: null });
      },
      (error: unknown) => {
        if (id === latest.current) {
          setData((old) => ({ ...old, error: error instanceof Error ? error.message : String(error) }));
        }
      },
    );
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  return { ...data, refresh };
}
