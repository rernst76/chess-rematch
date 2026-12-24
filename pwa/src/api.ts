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

/** One card from `GET /api/due` (spec §6.3, `DueCard` in worker/src/review.ts). */
export interface DueCard {
  puzzleId: number;
  due: string;
  isNew: boolean;
  state: string;
  reps: number;
  lapses: number;
  puzzle: {
    rating: number | null;
    initialFen: string;
    userColor: 'white' | 'black';
    setupMoveUci: string;
    solutionUci: string[];
    pgn: string | null;
    goal: string | null;
    themes: string[];
    /** By source (plan 3.4). Missing from a queue cached before 3.4, whose `themes` are all Chess.com's. */
    chesscomThemes?: string[];
    lichessThemes?: string[];
  };
}

/** Practice modes (spec §6.5). */
export type PracticeMode = 'notation' | 'text' | 'blindfold' | 'readline';

export interface PracticePuzzle {
  puzzleId: number;
  puzzle: DueCard['puzzle'];
  pieces: number;
  solverMoves: number;
  lastPracticedAt: string | null;
}

export interface PracticeQueue {
  now: string;
  mode: PracticeMode;
  dueBefore: string;
  puzzles: PracticePuzzle[];
  counts: { pool: number };
}

/** Notation drills (spec §6.5 level 0). */
export type DrillKind = 'moves' | 'find' | 'name' | 'colour';

export interface DrillScore {
  finishedAt: string;
  correct: number;
  total: number;
  ms: number;
}

/** Per kind, the latest and best rounds. A kind is missing from a Worker older than it. */
export type DrillScores = Partial<Record<DrillKind, { last: DrillScore | null; best: DrillScore | null; rounds: number }>>;

/** One practice attempt (spec §6.5); never touches the review schedule. */
export interface PracticeInput {
  puzzleId: number;
  attemptedAt: string;
  mode: PracticeMode;
  correct: boolean;
  solveMs: number;
  firstWrongMoveUci: string | null;
  peeks: number;
  notationErrors: number;
}

export interface ReviewInput {
  puzzleId: number;
  reviewedAt: string;
  rating: 1 | 2 | 3 | 4;
  solveMs: number;
  correct: boolean;
  firstWrongMoveUci: string | null;
}

export interface ReviewResult {
  recorded: boolean;
  applied: boolean;
  card: { puzzleId: number; due: string; state: string; reps: number; lapses: number };
}

export interface DueQueue {
  now: string;
  dayStart: string;
  timeZone: string;
  newCardsPerDay: number;
  easyUnderSec: number;
  hardOverSec: number;
  easyPerMoveSec: number;
  hardPerMoveSec: number;
  newIntroducedToday: number;
  /** Minutes looked ahead when nothing is due (missing from an older Worker). */
  learnAheadMin?: number;
  /** `ahead`: cards due within `learnAheadMin`, queued only when nothing is due now (missing from an older Worker). */
  counts: { review: number; new: number; ahead?: number };
  cards: DueCard[];
  nextDueAt: string | null;
}

export interface Settings {
  newCardsPerDay: number;
  /** A correct solve faster than this is Easy (spec §6.3). */
  easyUnderSec: number;
  /** A correct solve slower than this is Hard; in between is Good. */
  hardOverSec: number;
  /** Added to the Easy time for each solver move after the first. */
  easyPerMoveSec: number;
  /** Added to the Hard time for each solver move after the first. */
  hardPerMoveSec: number;
  /** Blindfold practice (spec §6.5): seconds the position is shown, and the size limits for its puzzles. */
  blindfoldShowSec: number;
  blindfoldMaxPieces: number;
  blindfoldMaxMoves: number;
  /** When nothing is due, cards due within this many minutes are shown early; 0 turns it off. */
  learnAheadMin: number;
}

/** A miss rate (`GET /api/stats`, `worker/src/stats.ts`). */
export interface Rate {
  seen: number;
  missed: number;
  missRate: number | null;
}

export interface ThemeStats extends Rate {
  key: string;
  label: string;
  kind: 'motif' | 'puzzle';
  sources: ('chesscom' | 'lichess')[];
  codes: string[];
  rated: boolean;
  /** Share of all counted misses that had this theme; themes overlap, so shares add up to more than 1. Missing from an older Worker. */
  missShare?: number | null;
  recent: Rate;
  cards: number;
  due: number;
  reviews: { count: number; correct: number };
}

export interface Stats {
  now: string;
  timeZone: string;
  minSeen: number;
  recentDays: number;
  /** `themedRuns`/`pendingRuns`/`themedMissed`: theme rates count only runs with every puzzle page fetched (missing from an older Worker). */
  totals: Rate & { runs: number; cards: number; due: number; untaggedSeen: number; themedRuns?: number; pendingRuns?: number; themedMissed?: number };
  themes: ThemeStats[];
  trend: (Rate & { weekStart: string; runs: number; reviews: number; reviewsCorrect: number })[];
}

/** Claude's read-only key (spec §6.6). */
export interface ReadKeyStatus {
  active: boolean;
  createdAt: string | null;
  lastUsedAt: string | null;
  /** Claude may look up single puzzles. */
  puzzles: boolean;
  /** Claude may run the chess engine on the server. */
  engine: boolean;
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
    stats: (timeZone: string) => call<Stats>(`/api/stats?tz=${encodeURIComponent(timeZone)}`),
    review: (r: ReviewInput) => call<ReviewResult>('/api/review', { method: 'POST', body: JSON.stringify(r) }),
    practice: (mode: PracticeMode, timeZone: string, limit = 20) =>
      call<PracticeQueue>(`/api/practice?mode=${mode}&tz=${encodeURIComponent(timeZone)}&limit=${limit}`),
    drills: () => call<DrillScores>('/api/drills'),
    recordDrill: (r: DrillScore & { kind: DrillKind }) => call<{ recorded: boolean }>('/api/drills', { method: 'POST', body: JSON.stringify(r) }),
    recordPractice: (a: PracticeInput) => call<{ recorded: boolean }>('/api/practice', { method: 'POST', body: JSON.stringify(a) }),
    settings: () => call<Settings>('/api/settings'),
    saveSettings: (patch: Partial<Settings>) => call<Settings>('/api/settings', { method: 'PUT', body: JSON.stringify(patch) }),
    readKey: () => call<ReadKeyStatus>('/api/read-key'),
    /** Makes a key, replacing any other; it's returned only here. */
    createReadKey: (options: Partial<Pick<ReadKeyStatus, 'puzzles' | 'engine'>>) => call<{ key: string; status: ReadKeyStatus }>('/api/read-key', { method: 'POST', body: JSON.stringify(options) }),
    updateReadKey: (options: Partial<Pick<ReadKeyStatus, 'puzzles' | 'engine'>>) => call<ReadKeyStatus>('/api/read-key', { method: 'PATCH', body: JSON.stringify(options) }),
    /** Runs the server's engine at full effort; throws if the Cloudflare account can't carry it. */
    testEngine: () => call<{ ok: true; depth: number; memoryMb: number }>('/api/read-key/engine-test', { method: 'POST' }),
    deleteReadKey: () => call<ReadKeyStatus>('/api/read-key', { method: 'DELETE' }),
    /** Rolls back a throwaway copy, never your data (plan V.0). Resolves when it passed; a failure throws with the reason. */
    restoreSelfTest: () => call<{ ok: true; ms: number }>('/api/admin/restore-selftest', { method: 'POST' }),
  };
}

export type Api = ReturnType<typeof createApi>;
