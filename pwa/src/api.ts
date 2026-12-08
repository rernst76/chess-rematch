/** Client for the Worker's API (same origin, so no CORS). */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Thrown when the network itself failed: offline, or the Worker is unreachable. */
export class OfflineError extends Error {}

export interface Version {
  appVersion: string;
  minProtocol: number;
  maxProtocol: number;
}

export interface CaptureHealth {
  status: 'ok' | 'stale' | 'never';
  lastCaptureAt: string | null;
  lastIngestAt: string | null;
  staleSince: string | null;
  checkedAt: string | null;
}

export interface DueQueue {
  now: string;
  dayStart: string;
  timeZone: string;
  newCardsPerDay: number;
  newIntroducedToday: number;
  counts: { review: number; new: number };
  cards: unknown[];
  nextDueAt: string | null;
}

export interface Settings {
  newCardsPerDay: number;
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export function createApi(secret: () => string | null, fetchImpl: Fetch = (i, init) => fetch(i, init)) {
  async function call<T>(path: string, init: RequestInit & { auth?: boolean } = {}): Promise<T> {
    const headers = new Headers(init.headers);
    const token = init.auth === false ? null : secret();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    if (init.body !== undefined) headers.set('Content-Type', 'application/json');
    let res: Response;
    try {
      res = await fetchImpl(path, { ...init, headers, cache: 'no-store' });
    } catch (e) {
      throw new OfflineError(String(e));
    }
    if (res.status === 204) return undefined as T;
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new ApiError(res.status, String(body.error ?? res.status), String(body.message ?? body.error ?? `HTTP ${res.status}`));
    return body as T;
  }

  return {
    version: () => call<Version>('/api/version', { auth: false }),
    setupStatus: () => call<{ paired: boolean }>('/api/setup', { auth: false }),
    /** First visitor claims the instance; the secret is returned only here. 409 if already claimed. */
    claim: () => call<{ secret: string }>('/api/setup', { method: 'POST', auth: false }),
    /** Checks a candidate secret without storing it. */
    checkSecret: async (candidate: string): Promise<'ok' | 'rejected'> => {
      try {
        await call<void>('/api/auth/check', { auth: false, headers: { Authorization: `Bearer ${candidate}` } });
        return 'ok';
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return 'rejected';
        throw e;
      }
    },
    captureHealth: () => call<CaptureHealth>('/api/status/capture'),
    due: (timeZone: string) => call<DueQueue>(`/api/due?tz=${encodeURIComponent(timeZone)}`),
    settings: () => call<Settings>('/api/settings'),
    saveSettings: (patch: Partial<Settings>) => call<Settings>('/api/settings', { method: 'PUT', body: JSON.stringify(patch) }),
  };
}

export type Api = ReturnType<typeof createApi>;
