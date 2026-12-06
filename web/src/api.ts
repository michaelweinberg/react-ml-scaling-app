// Calls to the two APIs. Paths are relative: in the cluster the ingress
// serves the app and both APIs from one origin, and in development the Vite
// server proxies them, so there is no CORS setup anywhere.

export type LoadRun = {
  running: boolean;
  state: 'idle' | 'running' | 'finished' | 'failed';
  profile?: 'steady' | 'ramp' | 'spike';
  peakRps?: number;
  startedAt?: string;
  durationSeconds?: number;
};

export type Autoscaler = {
  mode: 'pinned' | 'autoscale';
  minReplicas: number;
  maxReplicas: number;
  currentReplicas: number | null;
  desiredReplicas: number | null;
};

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal });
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
