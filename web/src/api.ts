// Calls to the two APIs. Paths are relative: in the cluster the ingress
// serves the app and both APIs from one origin, and in development the Vite
// server proxies them, so there is no CORS setup anywhere.

export type Profile = 'steady' | 'ramp' | 'spike';

export type LoadRun = {
  running: boolean;
  state: 'idle' | 'running' | 'finished' | 'failed';
  profile?: Profile;
  peakRps?: number | null;
  startedAt?: string | null;
  elapsedSeconds?: number | null;
  durationSeconds?: number;
};

/** One point is [unix seconds, value]; the value is null where there is no reading. */
export type Point = [number, number | null];

export type SeriesName = 'requestsPerSecond' | 'p95LatencySeconds' | 'errorRate' | 'replicaCount';

export type Metrics = {
  start: number;
  end: number;
  step: number;
  series: Record<SeriesName, { unit: string; points: Point[] }>;
};

export type Autoscaler = {
  mode: 'pinned' | 'autoscale';
  minReplicas: number;
  maxReplicas: number;
  currentReplicas: number | null;
  desiredReplicas: number | null;
};

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  // Never from the browser's cache: every call must reach the service.
  const response = await fetch(path, { signal, cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`${path} answered ${response.status}`);
  }
  return response.json() as Promise<T>;
}

/** Low-price days for a destination code and a month written as YYYY-MM. */
export async function getLowPriceDates(
  location: string,
  month: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const query = new URLSearchParams({ location, month });
  const body = await getJson<{ lowPriceDates: string[] }>(`/prices/low-days?${query}`, signal);
  return body.lowPriceDates;
}

export const getLoadRun = (signal?: AbortSignal) => getJson<LoadRun>('/api/ops/load', signal);

export const getAutoscaler = (signal?: AbortSignal) =>
  getJson<Autoscaler>('/api/ops/autoscaler', signal);

export const getMetrics = (minutes: number, step: number, signal?: AbortSignal) =>
  getJson<Metrics>(`/api/ops/metrics?minutes=${minutes}&step=${step}`, signal);

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    // The ops API explains itself in `detail`: a string, or {message, run}.
    const detail = await response
      .json()
      .then((json) => json?.detail)
      .catch(() => undefined);
    const message = typeof detail === 'string' ? detail : detail?.message;
    throw new Error(message ?? `${method} ${path} answered ${response.status}`);
  }
  return response.json() as Promise<T>;
}

/** Starts a run at the service's default peak rate. Rejects if one is in progress. */
export const startLoadRun = (profile: Profile) => send<LoadRun>('POST', '/api/ops/load', { profile });

export const stopLoadRun = () => send<LoadRun>('DELETE', '/api/ops/load');

export const setAutoscalerMode = (mode: Autoscaler['mode']) =>
  send<Autoscaler>('PUT', '/api/ops/autoscaler', { mode });
