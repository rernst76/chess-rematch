/**
 * The capture sync (spec §6.1, §11.4), free of any `chrome.*` API so it can be
 * tested against the real Worker with a mocked chess.com.
 *
 * The extension stays thin: it fetches, checks shapes just enough to notice
 * breakage, and forwards raw responses. URLs and regexes come from the
 * Worker's `/api/capture-config`; all parsing happens in the Worker.
 */
import { CAPTURE_PROTOCOL, DEFAULT_CHALLENGE_REGEX, fillTemplate, type CaptureConfig } from '@rematch/shared/capture';

export interface Settings {
  /** Origin of the owner's Worker, e.g. `https://rematch.example.workers.dev`. */
  workerUrl: string;
  /** The pairing secret, sent as a bearer token. */
  secret: string;
}

/** An ingest payload kept for later after the Worker couldn't take it (§11.4). */
export interface OutboxItem {
  shortUuid: string;
  /** The capture protocol it was captured with; it is resent with this one. */
  protocol: number;
  payload: unknown;
  queuedAt: string;
  reason: string;
}

export interface OutboxStore {
  list(): Promise<OutboxItem[]>;
  put(item: OutboxItem): Promise<void>;
  remove(shortUuid: string): Promise<void>;
}

export interface SyncDeps {
  settings: Settings | null;
  /** fetch for chess.com; the extension adds `credentials: 'include'`. */
  chessFetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** fetch for the Worker. */
  workerFetch: (url: string, init?: RequestInit) => Promise<Response>;
  outbox: OutboxStore;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Registers the Origin/Referer rewrite (a DNR session rule in the extension). */
  ensureHeaderRule?: (rewrite: CaptureConfig['rewriteHeaders']) => Promise<void>;
  /** Called at each step; the extension stores it, which also keeps its service worker awake. */
  onProgress?: (message: string) => void | Promise<void>;
  /** Puzzle pages fetched per sync at most (default 100). */
  maxPuzzles?: number;
}

export type Problem =
  | { kind: 'not_configured' }
  | { kind: 'unauthorized' }
  | { kind: 'worker_unreachable'; message: string }
  | { kind: 'worker_error'; status: number; message: string }
  | { kind: 'extension_too_old'; minProtocol: number }
  | { kind: 'server_too_old'; maxProtocol: number }
  /** chess.com answered 429 or 403: stop and wait (§6.1 step 6). */
  | { kind: 'backoff'; status: number; url: string }
  /** An unexpected shape or a challenge page (§6.1 step 7). `snippet` is the start of the raw response. */
  | { kind: 'breakage'; step: string; url: string; status: number | null; message: string; snippet: string };

export interface Gap {
  /** Newest run the Worker already had. */
  newestStoredAt: string;
  /** Oldest run chess.com still lists. */
  oldestListedAt: string;
}

export interface SyncResult {
  startedAt: string;
  finishedAt: string;
  problem: Problem | null;
  /** Runs sent to the Worker this sync, oldest first (including outbox ones). */
  runsIngested: string[];
  puzzlesSent: number;
  /** Puzzle pages that 404'd; they stay pending and are retried next sync. */
  puzzlesSkipped: number[];
  /** Puzzle objects the Worker stored but couldn't parse. */
  puzzleErrors: number[];
  gap: Gap | null;
  outboxSize: number;
}

const PUZZLE_BATCH = 20;
const SNIPPET_CHARS = 2000;

class Stop extends Error {
  constructor(readonly problem: Problem) {
    super(problem.kind);
  }
}

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function breakage(step: string, url: string, status: number | null, message: string, raw = ''): Stop {
  return new Stop({ kind: 'breakage', step, url, status, message, snippet: raw.slice(0, SNIPPET_CHARS) });
}

/**
 * Runs fell out of chess.com's list if the oldest run it still lists is newer
 * than the newest one stored, and the list was cut short: by its length limit,
 * or because the newest stored run is older than the list's time window.
 */
export function detectGap(
  listedTimes: string[],
  newestStoredAt: string | null,
  stats: Pick<CaptureConfig['stats'], 'listLimit' | 'windowDays'>,
  now: number,
): Gap | null {
  if (newestStoredAt === null || listedTimes.length === 0) {
    return null;
  }
  const oldestListedAt = listedTimes.reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b));
  const stored = Date.parse(newestStoredAt);
  if (Date.parse(oldestListedAt) <= stored) return null;
  const truncated = listedTimes.length >= stats.listLimit || stored < now - stats.windowDays * 24 * 60 * 60 * 1000;
  return truncated ? { newestStoredAt, oldestListedAt } : null;
}

/** Delay before the next automatic sync after chess.com said 429/403 `level` times in a row. */
export function backoffDelayMs(level: number): number {
  const base = 15 * 60 * 1000;
  return Math.min(base * 2 ** Math.max(0, level - 1), 24 * 60 * 60 * 1000);
}

/** One sync. Never throws: every failure ends up in `problem`. */
export async function sync(deps: SyncDeps): Promise<SyncResult> {
  const startedAt = iso(deps.now());
  const result: SyncResult = {
    startedAt,
    finishedAt: startedAt,
    problem: null,
    runsIngested: [],
    puzzlesSent: 0,
    puzzlesSkipped: [],
    puzzleErrors: [],
    gap: null,
    outboxSize: 0,
  };
  try {
    if (!deps.settings) throw new Stop({ kind: 'not_configured' });
    await new Run(deps, deps.settings, result).go();
  } catch (e) {
    result.problem =
      e instanceof Stop ? e.problem : { kind: 'breakage', step: 'sync', url: '', status: null, message: String(e), snippet: '' };
  }
  try {
    result.outboxSize = (await deps.outbox.list()).length;
  } catch {
    // Reporting only.
  }
  result.finishedAt = iso(deps.now());
  return result;
}

interface RunEntry {
  shortUuid: string;
  timestamp: string;
}

class Run {
  private config!: CaptureConfig;
  /** From the config (`challengeRegex`), else the built-in one. */
  private challenge = new RegExp(DEFAULT_CHALLENGE_REGEX, 'i');
  private lastChessRequest = -Infinity;

  constructor(
    private readonly deps: SyncDeps,
    private readonly settings: Settings,
    private readonly result: SyncResult,
  ) {}

  private progress(message: string) {
    return this.deps.onProgress?.(message);
  }

  // ---- Worker ----------------------------------------------------------------

  private async worker(path: string, init: RequestInit & { protocol?: number } = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${this.settings.secret}`);
    if (init.body !== undefined) {
      headers.set('Content-Type', 'application/json');
      headers.set('X-Capture-Protocol', String(init.protocol ?? CAPTURE_PROTOCOL));
    }
    let res: Response;
    try {
      res = await this.deps.workerFetch(this.settings.workerUrl.replace(/\/+$/, '') + path, { ...init, headers });
    } catch (e) {
      throw new Stop({ kind: 'worker_unreachable', message: String(e) });
    }
    if (res.ok) return res;
    const body = await res.text();
    let json: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(body);
      if (isObject(parsed)) json = parsed;
    } catch {
      // Not JSON; the status says enough.
    }
    if (res.status === 401) throw new Stop({ kind: 'unauthorized' });
    if (res.status === 426) throw new Stop({ kind: 'extension_too_old', minProtocol: Number(json.minProtocol) });
    if (res.status === 409 && json.error === 'server_too_old') {
      throw new Stop({ kind: 'server_too_old', maxProtocol: Number(json.maxProtocol) });
    }
    if (res.status === 400 && json.error === 'bad_payload') {
      // The Worker refused what chess.com sent: its shape changed.
      throw breakage(`worker refused ${path}`, path, 400, String(json.message ?? 'bad_payload'), body);
    }
    throw new Stop({ kind: 'worker_error', status: res.status, message: String(json.message ?? json.error ?? body.slice(0, 200)) });
  }

  private async workerJson(path: string, init: RequestInit & { protocol?: number } = {}): Promise<Record<string, unknown>> {
    const res = await this.worker(path, init);
    const json: unknown = await res.json().catch(() => null);
    if (!isObject(json)) throw new Stop({ kind: 'worker_error', status: res.status, message: `${path}: not a JSON object` });
    return json;
  }

  private post(path: string, body: unknown, protocol?: number) {
    return this.workerJson(path, { method: 'POST', body: JSON.stringify(body), ...(protocol === undefined ? {} : { protocol }) });
  }

  // ---- chess.com ---------------------------------------------------------------

  /** Throttled fetch to chess.com, with the §6.1 step 6/7 checks. Returns the body text. */
  private async chess(step: string, url: string, init?: RequestInit): Promise<{ status: number; text: string }> {
    const wait = this.lastChessRequest + this.config.minIntervalMs - this.deps.now();
    if (wait > 0) await this.deps.sleep(wait);
    this.lastChessRequest = this.deps.now();
    let res: Response;
    try {
      res = await this.deps.chessFetch(url, init);
    } catch (e) {
      throw breakage(step, url, null, `request failed: ${String(e)}`);
    }
    const text = await res.text();
    const challenge = this.challenge.exec(text);
    if (challenge) {
      // Say what matched, with a little context: it may be far past the snippet.
      const at = challenge.index;
      const context = text.slice(Math.max(0, at - 60), at + challenge[0].length + 60).replace(/\s+/g, ' ');
      throw breakage(step, url, res.status, `got a Cloudflare challenge page (matched "${challenge[0]}" in …${context}…)`, text);
    }
    if (res.status === 429 || res.status === 403) throw new Stop({ kind: 'backoff', status: res.status, url });
    return { status: res.status, text };
  }

  private async chessJson(step: string, url: string, init?: RequestInit): Promise<Record<string, unknown>> {
    const { status, text } = await this.chess(step, url, init);
    if (status !== 200) throw breakage(step, url, status, `HTTP ${status}`, text);
    try {
      const json: unknown = JSON.parse(text);
      if (isObject(json)) return json;
    } catch {
      // fall through
    }
    throw breakage(step, url, status, 'expected a JSON object', text);
  }

  // ---- Steps -------------------------------------------------------------------

  async go(): Promise<void> {
    await this.progress('Checking the Worker');
    await this.handshake();
    await this.flushOutbox();

    await this.progress('Reading your Chess.com identity');
    const identity = await this.identity();

    await this.progress('Listing recent runs');
    const runs = await this.listRuns(identity.playerId);
    const known = await this.workerJson(`/api/runs/known?shortUuids=${runs.map((r) => encodeURIComponent(r.shortUuid)).join(',')}`);
    const knownSet = new Set(Array.isArray(known.known) ? known.known : []);
    const newestStoredAt = typeof known.newestPlayedAt === 'string' ? known.newestPlayedAt : null;
    this.result.gap = detectGap(
      runs.map((r) => r.timestamp),
      newestStoredAt,
      this.config.stats,
      this.deps.now(),
    );

    // Oldest first, so Rush encounters reach the Worker in played_at order (§6.1 step 5).
    const fresh = runs.filter((r) => !knownSet.has(r.shortUuid)).sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    for (const [i, entry] of fresh.entries()) {
      await this.progress(`Capturing run ${i + 1} of ${fresh.length}`);
      await this.captureRun(identity.username, entry);
    }

    await this.puzzlePages();
  }

  private async handshake(): Promise<void> {
    const version = await this.workerJson('/api/version');
    const min = version.minProtocol;
    const max = version.maxProtocol;
    if (typeof min !== 'number' || typeof max !== 'number') {
      throw new Stop({ kind: 'worker_error', status: 200, message: '/api/version has no protocol range' });
    }
    if (CAPTURE_PROTOCOL < min) throw new Stop({ kind: 'extension_too_old', minProtocol: min });
    if (CAPTURE_PROTOCOL > max) throw new Stop({ kind: 'server_too_old', maxProtocol: max });

    const config = await this.workerJson('/api/capture-config');
    if (!isCaptureConfig(config)) throw new Stop({ kind: 'worker_error', status: 200, message: '/api/capture-config has an unexpected shape' });
    this.config = config;
    if (config.challengeRegex !== undefined) {
      try {
        this.challenge = new RegExp(config.challengeRegex, 'i');
      } catch {
        throw new Stop({ kind: 'worker_error', status: 200, message: '/api/capture-config challengeRegex is not a valid regex' });
      }
    }
    await this.deps.ensureHeaderRule?.(config.rewriteHeaders);
  }

  private async flushOutbox(): Promise<void> {
    const items = (await this.deps.outbox.list()).sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
    for (const item of items) {
      await this.progress(`Sending saved run ${item.shortUuid}`);
      try {
        await this.post('/api/ingest', item.payload, item.protocol);
      } catch (e) {
        // A refused payload would block every later sync; drop it and report.
        if (e instanceof Stop && e.problem.kind === 'breakage') await this.deps.outbox.remove(item.shortUuid);
        throw e;
      }
      await this.deps.outbox.remove(item.shortUuid);
      this.result.runsIngested.push(item.shortUuid);
    }
  }

  private async identity(): Promise<{ username: string; playerId: string }> {
    const { url, usernameRegex, playerIdRegex } = this.config.identity;
    const { status, text } = await this.chess('identity', url);
    const username = new RegExp(usernameRegex).exec(text)?.[1];
    const playerId = new RegExp(playerIdRegex).exec(text)?.[1];
    if (status !== 200 || !username || !playerId) {
      throw breakage('identity', url, status, 'username/playerId not found: signed out of Chess.com, or the page changed', text);
    }
    return { username, playerId };
  }

  private async listRuns(playerId: string): Promise<RunEntry[]> {
    const { url, method, headers, body, runsPath } = this.config.stats;
    const filled = Object.fromEntries(Object.entries(body).map(([k, v]) => [k, fillTemplate(v, { playerId }, false)]));
    const json = await this.chessJson('run list', url, { method, headers, body: JSON.stringify(filled) });
    let node: unknown = json;
    for (const key of runsPath) node = isObject(node) ? node[key] : undefined;
    // An account with no runs may omit the array (protobuf-JSON drops empty fields).
    if (node === undefined) return [];
    const ok =
      Array.isArray(node) &&
      node.every((r) => isObject(r) && typeof r.shortUuid === 'string' && /^[A-Za-z0-9]{1,32}$/.test(r.shortUuid) && typeof r.timestamp === 'string' && !Number.isNaN(Date.parse(r.timestamp)));
    if (!ok) throw breakage('run list', url, 200, `${runsPath.join('.')} is not a list of runs`, JSON.stringify(json));
    return node as RunEntry[];
  }

  private async captureRun(username: string, entry: RunEntry): Promise<void> {
    const pageUrl = fillTemplate(this.config.runPage.url, { username, shortUuid: entry.shortUuid });
    const page = await this.chess('run page', pageUrl);
    const matches = [...page.text.matchAll(new RegExp(this.config.runPage.uuidRegex, 'g'))];
    if (page.status !== 200 || matches.length !== 1 || !matches[0]?.[1]) {
      throw breakage('run page', pageUrl, page.status, `expected exactly one run UUID, found ${matches.length}`, page.text);
    }
    const challengeUuid = matches[0][1];

    const viewUrl = fillTemplate(this.config.view.url, { uuid: challengeUuid });
    const view = await this.chessJson('run details', viewUrl);
    if (!Array.isArray(view.problems)) throw breakage('run details', viewUrl, 200, 'no problems list', JSON.stringify(view));

    const payload = { run: entry, challengeUuid, view, puzzles: [] };
    try {
      await this.post('/api/ingest', payload);
    } catch (e) {
      // Keep the raw payload if the Worker is down or wants a newer extension (§11.4).
      if (e instanceof Stop && ['worker_unreachable', 'worker_error', 'extension_too_old', 'server_too_old'].includes(e.problem.kind)) {
        await this.deps.outbox.put({ shortUuid: entry.shortUuid, protocol: CAPTURE_PROTOCOL, payload, queuedAt: iso(this.deps.now()), reason: e.problem.kind });
      }
      throw e;
    }
    this.result.runsIngested.push(entry.shortUuid);
  }

  /** §6.1 step 4: fetch the puzzle pages the Worker still lacks, missed ones first. */
  private async puzzlePages(): Promise<void> {
    const limit = this.deps.maxPuzzles ?? 100;
    const pending = await this.workerJson(`/api/puzzles/pending?limit=${limit}`);
    const ids = Array.isArray(pending.puzzleIds) ? pending.puzzleIds.filter((x): x is number => Number.isInteger(x)) : [];
    let batch: { id: number; puzzleObj: unknown }[] = [];
    const send = async () => {
      if (batch.length === 0) return;
      const summary = await this.post('/api/puzzles', { puzzles: batch });
      this.result.puzzlesSent += batch.length;
      if (Array.isArray(summary.puzzleErrors)) {
        for (const err of summary.puzzleErrors) if (isObject(err) && typeof err.puzzleId === 'number') this.result.puzzleErrors.push(err.puzzleId);
      }
      batch = [];
    };

    try {
      for (const [i, id] of ids.entries()) {
        await this.progress(`Fetching puzzle ${i + 1} of ${ids.length}`);
        const url = fillTemplate(this.config.puzzlePage.url, { id });
        const { status, text } = await this.chess('puzzle page', url);
        if (status === 404) {
          this.result.puzzlesSkipped.push(id);
          continue;
        }
        const match = new RegExp(this.config.puzzlePage.puzzleObjRegex).exec(text)?.[1];
        let obj: unknown;
        try {
          obj = match === undefined ? undefined : JSON.parse(match);
        } catch {
          // handled below
        }
        if (status !== 200 || !isObject(obj)) throw breakage('puzzle page', url, status, 'no puzzle object on the page', text);
        batch.push({ id, puzzleObj: obj });
        if (batch.length >= PUZZLE_BATCH) await send();
      }
    } catch (e) {
      // Don't waste pages already fetched; a Worker failure here just rethrows.
      if (e instanceof Stop && (e.problem.kind === 'backoff' || e.problem.kind === 'breakage')) await send().catch(() => undefined);
      throw e;
    }
    await send();
  }
}

function isCaptureConfig(x: Record<string, unknown>): x is CaptureConfig & Record<string, unknown> {
  const str = (o: unknown, ...keys: string[]) => isObject(o) && keys.every((k) => typeof o[k] === 'string');
  const stats = x.stats;
  return (
    typeof x.protocol === 'number' &&
    typeof x.minIntervalMs === 'number' &&
    str(x.identity, 'url', 'usernameRegex', 'playerIdRegex') &&
    str(stats, 'url', 'method') &&
    isObject(stats) &&
    isObject(stats.headers) &&
    isObject(stats.body) &&
    Array.isArray(stats.runsPath) &&
    typeof stats.listLimit === 'number' &&
    typeof stats.windowDays === 'number' &&
    str(x.rewriteHeaders, 'origin', 'referer') &&
    str(x.runPage, 'url', 'uuidRegex') &&
    str(x.view, 'url') &&
    str(x.puzzlePage, 'url', 'puzzleObjRegex') &&
    (x.challengeRegex === undefined || typeof x.challengeRegex === 'string')
  );
}
