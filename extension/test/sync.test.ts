import { beforeEach, describe, expect, it } from 'vitest';
import { CAPTURE_PROTOCOL } from '@rematch/shared/capture';
import { backoffDelayMs, detectGap, sync, type Problem } from '../src/sync.ts';
import { badgeFor, describeProblem, EMPTY_STATE, nextState } from '../src/status.ts';
import { normalizeWorkerUrl, originPattern } from '../src/worker-url.ts';
import {
  deps,
  fakeChess,
  fakeClock,
  homePage,
  html,
  knownRuns,
  memoryOutbox,
  pendingPuzzles,
  PLAYER_ID,
  RUNS,
  runPage,
  workerFetch,
} from './helpers.ts';
import { resetWorker } from './helpers.ts';

let secret = '';
beforeEach(async () => {
  secret = await resetWorker();
});

const MISSED_ETVUZ = [1278569, 1471858, 2551972];

describe('a full sync against the real Worker', () => {
  it('captures new runs oldest first, then puzzle pages, missed ones first', async () => {
    const clock = fakeClock();
    const chess = fakeChess(clock);
    const progress: string[] = [];
    const rewrites: unknown[] = [];
    const result = await sync(
      deps(secret, clock, chess, {
        onProgress: (m) => void progress.push(m),
        ensureHeaderRule: async (r) => void rewrites.push(r),
      }),
    );

    expect(result.problem).toBeNull();
    expect(result.runsIngested).toEqual(['etVUz', '3EMh8i']);
    expect(result.gap).toBeNull();
    // Only two puzzle objects exist as fixtures; the rest 404 and stay pending.
    expect(result.puzzlesSent).toBe(2);
    expect(result.puzzlesSkipped.length).toBeGreaterThan(20);
    expect(result.puzzleErrors).toEqual([]);
    expect(rewrites).toEqual([{ origin: 'https://www.chess.com', referer: 'https://www.chess.com/puzzles/rush' }]);
    expect(progress[0]).toBe('Checking the Worker');

    expect(await knownRuns(secret, ['etVUz', '3EMh8i'])).toEqual({ known: ['etVUz', '3EMh8i'], newestPlayedAt: '2026-12-08T12:28:47Z' });
    const pending = await pendingPuzzles(secret);
    expect(pending).not.toContain(1471858);
    expect(pending).not.toContain(5117752);

    // Request order: identity, run list, each run's page + details, then puzzle pages (missed first).
    const paths = chess.requests.map((r) => new URL(r.url).pathname);
    expect(paths.slice(0, 6)).toEqual([
      '/home',
      '/service/stats/chesscom.stats.v1.StatsService/GetPuzzlesStats',
      '/puzzles/rush/example-user/etVUz',
      '/callback/tactics/challenge/view',
      '/puzzles/rush/example-user/3EMh8i',
      '/callback/tactics/challenge/view',
    ]);
    const firstPuzzles = paths.slice(6, 12).map((p) => Number(p.split('/').pop()));
    expect(firstPuzzles.sort()).toEqual([...MISSED_ETVUZ, 2938724, 3400092, 5117752].sort());

    // The stats POST carries the discovered playerId, unencoded.
    expect(JSON.parse(chess.requests[1]!.body!)).toEqual({ playerId: PLAYER_ID, timeWindow: 'TIME_WINDOW_90_DAYS' });
    expect(chess.requests[1]!.method).toBe('POST');

    // At most one chess.com request per second.
    for (let i = 1; i < chess.requests.length; i++) {
      expect(chess.requests[i]!.at - chess.requests[i - 1]!.at).toBeGreaterThanOrEqual(1000);
    }
  });

  it('a second sync with nothing new only lists runs and retries pending puzzle pages', async () => {
    const clock = fakeClock();
    await sync(deps(secret, clock, fakeChess(clock)));
    const chess = fakeChess(clock);
    const result = await sync(deps(secret, clock, chess));
    expect(result.problem).toBeNull();
    expect(result.runsIngested).toEqual([]);
    expect(result.puzzlesSent).toBe(0);
    expect(chess.requests.some((r) => r.url.includes('/puzzles/rush/'))).toBe(false);
  });

  it('caps the puzzle pages fetched per sync', async () => {
    const clock = fakeClock();
    const chess = fakeChess(clock);
    await sync(deps(secret, clock, chess, { maxPuzzles: 3 }));
    expect(chess.requests.filter((r) => r.url.includes('/puzzles/problem/')).map((r) => Number(r.url.split('/').pop()))).toEqual(MISSED_ETVUZ.slice(0, 3));
  });
});

describe('stops and reports', () => {
  const run = async (opts: { chess?: (url: string) => Response | undefined; worker?: Parameters<typeof workerFetch>[0]; settings?: null; secret?: string }) => {
    const clock = fakeClock();
    const chess = fakeChess(clock, undefined, opts.chess);
    const outbox = memoryOutbox();
    const d = deps(opts.secret ?? secret, clock, chess, { workerFetch: workerFetch(opts.worker), outbox });
    if (opts.settings === null) d.settings = null;
    const result = await sync(d);
    return { result, chess, outbox };
  };

  it('not paired: no settings', async () => {
    const { result, chess } = await run({ settings: null });
    expect(result.problem).toEqual({ kind: 'not_configured' });
    expect(chess.requests).toEqual([]);
  });

  it('wrong pairing code', async () => {
    const { result, chess } = await run({ secret: 'nope' });
    expect(result.problem).toEqual({ kind: 'unauthorized' });
    expect(chess.requests).toEqual([]);
  });

  it('Worker unreachable: chess.com is never touched', async () => {
    const { result, chess } = await run({
      worker: () => {
        throw new TypeError('Failed to fetch');
      },
    });
    expect(result.problem).toMatchObject({ kind: 'worker_unreachable', message: expect.stringMatching(/Failed to fetch/) });
    expect(chess.requests).toEqual([]);
  });

  it('extension too old or Worker too old, from /api/version', async () => {
    const tooOld = await run({ worker: (u) => (u.pathname === '/api/version' ? Response.json({ appVersion: 'x', minProtocol: CAPTURE_PROTOCOL + 1, maxProtocol: CAPTURE_PROTOCOL + 1 }) : undefined) });
    expect(tooOld.result.problem).toEqual({ kind: 'extension_too_old', minProtocol: CAPTURE_PROTOCOL + 1 });
    expect(tooOld.chess.requests).toEqual([]);
    const tooNew = await run({ worker: (u) => (u.pathname === '/api/version' ? Response.json({ appVersion: 'x', minProtocol: 0, maxProtocol: CAPTURE_PROTOCOL - 1 }) : undefined) });
    expect(tooNew.result.problem).toEqual({ kind: 'server_too_old', maxProtocol: CAPTURE_PROTOCOL - 1 });
  });

  it('signed out of chess.com: breakage at identity', async () => {
    const { result } = await run({ chess: (url) => (url.endsWith('/home') ? html('<html>Log in</html>') : undefined) });
    expect(result.problem).toMatchObject({ kind: 'breakage', step: 'identity', status: 200, snippet: '<html>Log in</html>' });
  });

  it('a Cloudflare challenge page is breakage, even with a 403, and says what matched', async () => {
    const { result } = await run({ chess: (url) => (url.includes('GetPuzzlesStats') ? html('<title>Just a moment...</title>', 403) : undefined) });
    expect(result.problem).toMatchObject({ kind: 'breakage', step: 'run list', status: 403, message: /challenge page \(matched "<title>Just a moment"/ });
  });

  it('Cloudflare\'s bot-detection script on an ordinary page is not a challenge', async () => {
    // Cloudflare injects this into ordinary pages; it once stopped capture at identity (2026-12-16).
    const jsd = "<script>(function(){window.__CF$cv$params={r:'x',t:'y'};var a=document.createElement('script');a.src='/cdn-cgi/challenge-platform/scripts/jsd/main.js';document.getElementsByTagName('head')[0].appendChild(a);})();</script>";
    const { result } = await run({ chess: (url) => (url.endsWith('/home') ? html(homePage().replace('</html>', `${jsd}</html>`)) : undefined) });
    expect(result.problem).toBeNull();
    expect(result.runsIngested).toEqual(['etVUz', '3EMh8i']);
  });

  it('429 or 403 backs off, keeping runs already sent', async () => {
    const { result } = await run({ chess: (url) => (url.endsWith('/3EMh8i') ? new Response('', { status: 429 }) : undefined) });
    expect(result.problem).toEqual({ kind: 'backoff', status: 429, url: 'https://www.chess.com/puzzles/rush/example-user/3EMh8i' });
    expect(result.runsIngested).toEqual(['etVUz']);
    expect((await knownRuns(secret, ['etVUz', '3EMh8i'])).known).toEqual(['etVUz']);
  });

  it('a run list in an unexpected shape is breakage; a missing list is no runs', async () => {
    const bad = await run({ chess: (url) => (url.includes('GetPuzzlesStats') ? Response.json({ puzzlesAttempts: { recentPuzzleRushes: [{ id: 1 }] } }) : undefined) });
    expect(bad.result.problem).toMatchObject({ kind: 'breakage', step: 'run list', message: /puzzlesAttempts\.recentPuzzleRushes/ });
    const html200 = await run({ chess: (url) => (url.includes('GetPuzzlesStats') ? html('<html></html>') : undefined) });
    expect(html200.result.problem).toMatchObject({ kind: 'breakage', step: 'run list', message: 'expected a JSON object' });
    const none = await run({ chess: (url) => (url.includes('GetPuzzlesStats') ? Response.json({ puzzlesAttempts: {} }) : undefined) });
    expect(none.result.problem).toBeNull();
    expect(none.result.runsIngested).toEqual([]);
  });

  it('a run page needs exactly one run UUID', async () => {
    const uuid = RUNS.etVUz.challengeUuid;
    const { result } = await run({ chess: (url) => (url.endsWith('/etVUz') ? html(runPage(uuid) + runPage(uuid)) : undefined) });
    expect(result.problem).toMatchObject({ kind: 'breakage', step: 'run page', message: 'expected exactly one run UUID, found 2' });
  });

  it('a puzzle page without the puzzle object is breakage; puzzles fetched before it are still sent', async () => {
    // 1278569 is the first pending (a miss, no fixture → would 404); make 1471858 (second) the broken one.
    const { result, chess } = await run({ chess: (url) => (url.endsWith('/problem/2551972') ? html('<html>changed</html>') : undefined) });
    expect(result.problem).toMatchObject({ kind: 'breakage', step: 'puzzle page' });
    expect(chess.requests.map((r) => r.url).filter((u) => u.includes('/problem/'))).toEqual([
      'https://www.chess.com/puzzles/problem/1278569',
      'https://www.chess.com/puzzles/problem/1471858',
      'https://www.chess.com/puzzles/problem/2551972',
    ]);
    expect(result.puzzlesSent).toBe(1);
    expect(await pendingPuzzles(secret)).not.toContain(1471858);
  });
});

describe('outbox (spec §11.4)', () => {
  it('keeps the raw payload when the Worker refuses with 426, and sends it first on the next sync', async () => {
    const clock = fakeClock();
    const outbox = memoryOutbox();
    const first = await sync(
      deps(secret, clock, fakeChess(clock), {
        outbox,
        workerFetch: workerFetch((u) => (u.pathname === '/api/ingest' ? Response.json({ error: 'extension_too_old', minProtocol: 2, maxProtocol: 2 }, { status: 426 }) : undefined)),
      }),
    );
    expect(first.problem).toEqual({ kind: 'extension_too_old', minProtocol: 2 });
    expect(first.outboxSize).toBe(1);
    expect(outbox.items[0]).toMatchObject({ shortUuid: 'etVUz', protocol: CAPTURE_PROTOCOL, reason: 'extension_too_old', payload: { challengeUuid: RUNS.etVUz.challengeUuid } });

    // Next sync: the saved payload goes first; chess.com is asked only for the other run.
    const chess = fakeChess(clock);
    const second = await sync(deps(secret, clock, chess, { outbox }));
    expect(second.problem).toBeNull();
    expect(second.runsIngested).toEqual(['etVUz', '3EMh8i']);
    expect(second.outboxSize).toBe(0);
    expect(chess.requests.some((r) => r.url.endsWith('/etVUz'))).toBe(false);
  });

  it('keeps it when the Worker is down mid-sync', async () => {
    const clock = fakeClock();
    const outbox = memoryOutbox();
    const result = await sync(
      deps(secret, clock, fakeChess(clock), {
        outbox,
        workerFetch: workerFetch((u) => {
          if (u.pathname === '/api/ingest') throw new TypeError('network down');
          return undefined;
        }),
      }),
    );
    expect(result.problem).toMatchObject({ kind: 'worker_unreachable' });
    expect(outbox.items.map((i) => i.shortUuid)).toEqual(['etVUz']);
  });

  it('drops a saved payload the Worker refuses as malformed, and reports breakage', async () => {
    const clock = fakeClock();
    const outbox = memoryOutbox();
    await outbox.put({ shortUuid: 'zzz', protocol: CAPTURE_PROTOCOL, payload: { run: {} }, queuedAt: '2026-12-08T00:00:00Z', reason: 'worker_error' });
    const result = await sync(deps(secret, clock, fakeChess(clock), { outbox }));
    expect(result.problem).toMatchObject({ kind: 'breakage', step: 'worker refused /api/ingest', status: 400 });
    expect(outbox.items).toEqual([]);
  });
});

describe('gap check', () => {
  const stats = { listLimit: 25, windowDays: 90 };
  const now = Date.parse('2026-12-08T13:00:00Z');
  const full = Array.from({ length: 25 }, (_, i) => new Date(Date.parse('2026-12-08T12:00:00Z') - i * 3600_000).toISOString());

  it('flags a full list whose oldest run is newer than the newest stored one', () => {
    expect(detectGap(full, '2026-12-01T00:00:00Z', stats, now)).toEqual({ newestStoredAt: '2026-12-01T00:00:00Z', oldestListedAt: full[24] });
  });

  it('no gap when the lists overlap, nothing is stored yet, or the list is short and recent', () => {
    expect(detectGap(full, full[24]!, stats, now)).toBeNull();
    expect(detectGap(full, null, stats, now)).toBeNull();
    expect(detectGap(full.slice(0, 3), '2026-12-01T00:00:00Z', stats, now)).toBeNull();
    expect(detectGap([], '2026-12-01T00:00:00Z', stats, now)).toBeNull();
  });

  it('a short list still means a gap if the newest stored run is older than the window', () => {
    expect(detectGap(full.slice(0, 3), '2026-08-01T00:00:00Z', stats, now)).toMatchObject({ newestStoredAt: '2026-08-01T00:00:00Z' });
  });

  it('is reported by a sync', async () => {
    const clock = fakeClock();
    // Store etVUz with an old timestamp, then list 25 runs all newer than it.
    const old = { ...RUNS.etVUz, listEntry: { ...RUNS.etVUz.listEntry, timestamp: '2026-11-01T00:00:00Z' } };
    await sync(deps(secret, clock, fakeChess(clock, [old])));
    const listed = Array.from({ length: 25 }, (_, i) => ({ ...RUNS['3EMh8i'], listEntry: { ...RUNS['3EMh8i'].listEntry, shortUuid: `r${i}` } }));
    const result = await sync(deps(secret, clock, fakeChess(clock, listed)));
    expect(result.gap).toEqual({ newestStoredAt: '2026-11-01T00:00:00Z', oldestListedAt: '2026-12-08T12:28:47Z' });
  });
});

describe('status, badge and backoff', () => {
  const result = (problem: Problem | null) => ({
    startedAt: '2026-12-08T13:00:00Z',
    finishedAt: '2026-12-08T13:01:00Z',
    problem,
    runsIngested: [],
    puzzlesSent: 0,
    puzzlesSkipped: [],
    puzzleErrors: [],
    gap: null,
    outboxSize: 0,
  });

  it('badge: "!" for a problem, "gap" for a gap, empty otherwise', () => {
    expect(badgeFor(EMPTY_STATE).text).toBe('');
    expect(badgeFor({ ...EMPTY_STATE, gap: { newestStoredAt: 'a', oldestListedAt: 'b' } }).text).toBe('gap');
    expect(badgeFor({ ...EMPTY_STATE, lastResult: result({ kind: 'unauthorized' }) }).text).toBe('!');
  });

  it('backoff doubles from 15 minutes up to a day and resets on success', () => {
    expect([1, 2, 3, 10].map(backoffDelayMs)).toEqual([15 * 60_000, 30 * 60_000, 60 * 60_000, 24 * 3600_000]);
    const now = 1_000_000;
    const s1 = nextState(EMPTY_STATE, result({ kind: 'backoff', status: 429, url: 'u' }), now, backoffDelayMs);
    expect(s1).toMatchObject({ backoffLevel: 1, backoffUntil: now + 15 * 60_000, lastSuccessAt: null });
    const s2 = nextState(s1, result({ kind: 'backoff', status: 403, url: 'u' }), now, backoffDelayMs);
    expect(s2.backoffLevel).toBe(2);
    const s3 = nextState(s2, result(null), now, backoffDelayMs);
    expect(s3).toMatchObject({ backoffLevel: 0, backoffUntil: null, lastSuccessAt: '2026-12-08T13:01:00Z' });
  });

  it('keeps the first gap until dismissed', () => {
    const gap = { newestStoredAt: 'a', oldestListedAt: 'b' };
    const s = nextState({ ...EMPTY_STATE, gap }, { ...result(null), gap: { newestStoredAt: 'c', oldestListedAt: 'd' } }, 0, backoffDelayMs);
    expect(s.gap).toEqual(gap);
  });

  it('every problem has a message', () => {
    const problems: Problem[] = [
      { kind: 'not_configured' },
      { kind: 'unauthorized' },
      { kind: 'worker_unreachable', message: 'm' },
      { kind: 'worker_error', status: 503, message: 'm' },
      { kind: 'extension_too_old', minProtocol: 2 },
      { kind: 'server_too_old', maxProtocol: 0 },
      { kind: 'backoff', status: 429, url: 'u' },
      { kind: 'breakage', step: 's', url: 'u', status: 200, message: 'm', snippet: '' },
    ];
    for (const p of problems) expect(describeProblem(p)).toMatch(/\w/);
  });
});

describe('Worker URL', () => {
  it('keeps only the origin; https only, except localhost', () => {
    expect(normalizeWorkerUrl(' https://rematch.example.workers.dev/some/path ')).toBe('https://rematch.example.workers.dev');
    expect(normalizeWorkerUrl('http://localhost:8787/')).toBe('http://localhost:8787');
    expect(normalizeWorkerUrl('http://rematch.example.com')).toBeNull();
    expect(normalizeWorkerUrl('https://user:pw@rematch.example.com')).toBeNull();
    expect(normalizeWorkerUrl('rematch.example.com')).toBeNull();
    expect(originPattern('http://localhost:8787')).toBe('http://localhost/*');
  });
});

it('homePage helper matches the pinned identity regexes', () => {
  expect(homePage()).toMatch(/"uuid":"0{8}-/);
});
