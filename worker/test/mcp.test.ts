import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { beforeEach, describe, expect, it } from 'vitest';
import { env, exports } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { trainerFor } from '../src/index.ts';
import { ingestRun } from '../src/ingest.ts';
import { DATA_GUIDE, localMidnight, overview, puzzleDetails, reviewHistory } from '../src/insights.ts';
import { PAIRING_HASH_KEY } from '../src/pairing.ts';
import { CONTENT_COLUMNS, MAX_CHARS, MAX_ROWS, runQuery } from '../src/query.ts';
import { READ_KEY_HASH_KEY } from '../src/readkey.ts';
import type { Trainer } from '../src/trainer.ts';
import { loadRunPayload } from './fixtures.ts';

const BASE = 'https://rematch.test';
const NOW = new Date('2026-12-09T15:00:00Z'); // Wednesday, 09:00 in Chicago
const TZ = 'America/Chicago';

/** Fixture runs, plus app reviews on Dec 4, 6, 7 and 8 (Chicago), three of them of 5117752. */
function seed(storage: DurableObjectStorage) {
  for (const r of ['etVUz', '3EMh8i']) storage.transactionSync(() => ingestRun(storage.sql, loadRunPayload(r)));
  const review = (id: number, at: string, rating: number, ms: number, wrong: string | null = null) =>
    storage.sql.exec(
      "INSERT INTO reviews (puzzle_id, reviewed_at, rating, source, solve_ms, correct, first_wrong_move_uci) VALUES (?, ?, ?, 'pwa', ?, ?, ?)",
      id, at, rating, ms, rating > 1 ? 1 : 0, wrong,
    );
  review(1471858, '2026-12-04T18:00:00Z', 3, 9000);
  review(5117752, '2026-12-07T04:00:00Z', 1, 7000, 'e4a4'); // 22:00 on Sunday the 6th in Chicago
  review(5117752, '2026-12-07T18:00:00Z', 1, 6000, 'e4a4');
  review(5117752, '2026-12-08T18:00:00Z', 4, 3000);
  review(1471858, '2026-12-08T18:05:00Z', 2, 21000);
}

const inTrainer = <R>(name: string, fn: (storage: DurableObjectStorage) => R): Promise<R> =>
  runInDurableObject(trainerFor(env, name), (_i: Trainer, state) => fn(state.storage));

/** The object the HTTP routes use. */
const runOwner = <R>(fn: (storage: DurableObjectStorage) => R): Promise<R> => runInDurableObject(trainerFor(env), (_i: Trainer, state) => fn(state.storage));

describe('read-only SQL (spec §6.6)', () => {
  it('undoes every kind of write', async () => {
    await inTrainer('writes', (storage) => {
      seed(storage);
      const dump = () => JSON.stringify([storage.sql.exec('SELECT * FROM reviews').toArray(), storage.sql.exec('SELECT * FROM cards').toArray(), storage.sql.exec('SELECT name, sql FROM sqlite_master').toArray()]);
      const before = dump();
      for (const sql of [
        'DELETE FROM reviews',
        'WITH x AS (SELECT 1) DELETE FROM reviews RETURNING *',
        'WITH x AS (SELECT 1) UPDATE cards SET suspended = 1',
        'SELECT 1; DELETE FROM reviews',
        'SELECT 1; DROP TABLE reviews',
        'SELECT 1; CREATE TABLE extra (x)',
        '/* SELECT */ DROP TABLE cards',
        'SELECT 1; COMMIT; DELETE FROM reviews',
      ]) {
        const r = runQuery(storage, sql);
        if (!/DROP TABLE reviews|CREATE/.test(sql)) expect(r.ok, sql).toBe(false);
        expect(dump(), sql).toBe(before);
      }
    });
  });

  it('answers a select, and reports SQL errors as text', async () => {
    await inTrainer('select', (storage) => {
      seed(storage);
      expect(runQuery(storage, '-- how many\nSELECT rating AS r, count(*) AS n FROM reviews GROUP BY 1 ORDER BY 1')).toEqual({
        ok: true,
        result: { columns: ['r', 'n'], rows: [[1, 2], [2, 1], [3, 1], [4, 1]], truncated: false },
      });
      expect(runQuery(storage, 'SELECT nope FROM reviews')).toMatchObject({ ok: false, message: expect.stringContaining('no such column') });
      expect(runQuery(storage, 'PRAGMA table_info(cards)')).toMatchObject({ ok: false });
    });
  });

  it('keeps _meta private however it is written', async () => {
    await inTrainer('meta', (storage) => {
      for (const t of ['_meta', '"_meta"', '[_meta]', '`_META`', 'main._Meta', '/**/_meta']) {
        expect(runQuery(storage, `SELECT * FROM ${t}`), t).toEqual({ ok: false, message: 'The _meta table is private.' });
      }
    });
  });

  it('leaves puzzle content out', async () => {
    await inTrainer('content', (storage) => {
      seed(storage);
      for (const c of CONTENT_COLUMNS) expect(runQuery(storage, `SELECT ${c.toUpperCase()} FROM puzzles`), c).toMatchObject({ ok: false });
      const all = runQuery(storage, 'SELECT * FROM puzzles WHERE puzzle_id = 1471858');
      if (!all.ok) throw new Error(all.message);
      expect(all.result.omittedColumns).toHaveLength(CONTENT_COLUMNS.length);
      expect(all.result.columns).toContain('rating');
      expect(all.result.columns.filter((c) => (CONTENT_COLUMNS as readonly string[]).includes(c))).toEqual([]);
      expect(all.result.rows[0]).toHaveLength(all.result.columns.length);
      expect(JSON.stringify(all)).not.toContain('2Q2rk1');
    });
  });

  it('cuts long answers and says so', async () => {
    await inTrainer('long', (storage) => {
      const many = runQuery(storage, 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c LIMIT 5000) SELECT x FROM c');
      expect(many).toMatchObject({ ok: true, result: { truncated: true } });
      if (many.ok) expect(many.result.rows).toHaveLength(MAX_ROWS);
      const wide = runQuery(storage, "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c LIMIT 100) SELECT printf('%.*c', 1900, 'a') FROM c");
      expect(wide).toMatchObject({ ok: true, result: { truncated: true } });
      expect(JSON.stringify(wide).length).toBeLessThan(MAX_CHARS + 1000);
    });
  });
});

describe('what the tools report', () => {
  it('gives the overview by hand count, in local days', async () => {
    await inTrainer('overview', (storage) => {
      seed(storage);
      const o = overview(storage.sql, { now: NOW, timeZone: TZ, days: 3 });
      expect(o.window.from).toBe('2026-12-07T06:00:00Z');
      expect(o.appReviews).toEqual({ inWindow: 3, correct: 2, correctRate: 0.667, allTime: 5, daysWithReviews: 2, currentStreakDays: 3, longestStreakDays: 3 });
      expect(o.timedRuns).toMatchObject({ inWindow: 2, allTime: 2, puzzlesSeen: 32, puzzlesMissed: 6 });
      expect(o.cards).toMatchObject({ total: 6, suspended: 0, neverReviewed: 6, reviewsDueNow: 0 });
      // Two days without a review end the streak.
      expect(overview(storage.sql, { now: new Date('2026-12-10T15:00:00Z'), timeZone: TZ, days: 3 }).appReviews).toMatchObject({ currentStreakDays: 0, longestStreakDays: 3 });
    });
  });

  it('gives review history per local day and week', async () => {
    await inTrainer('history', (storage) => {
      seed(storage);
      const byDay = reviewHistory(storage.sql, { now: NOW, timeZone: TZ, groupBy: 'day', from: '2026-12-06', to: '2026-12-08' });
      if (!byDay.ok) throw new Error(byDay.message);
      expect(byDay.periods.map((p) => [p.start, p.app.reviews, p.app.correctRate, p.app.medianSolveMsWhenCorrect])).toEqual([
        ['2026-12-06', 1, 0, null],
        ['2026-12-07', 1, 0, null],
        ['2026-12-08', 2, 1, 12000],
      ]);
      expect(byDay.periods[2]!.app).toMatchObject({ again: 0, hard: 1, good: 0, easy: 1 });
      expect(byDay.keepMissing.map((c) => [c.puzzleId, c.missesInPeriod])).toEqual([[5117752, 2]]);

      const byWeek = reviewHistory(storage.sql, { now: NOW, timeZone: TZ, groupBy: 'week', from: '2026-12-01' });
      if (!byWeek.ok) throw new Error(byWeek.message);
      expect(byWeek.periods.map((p) => [p.start, p.app.reviews])).toEqual([['2026-11-30', 2], ['2026-12-07', 3]]);

      for (const theme of ['Skewer', 'skewer']) {
        const one = reviewHistory(storage.sql, { now: NOW, timeZone: TZ, groupBy: 'week', from: '2026-12-01', theme });
        if (!one.ok) throw new Error(one.message);
        expect(one.periods.map((p) => p.app.reviews)).toEqual([1, 2]);
      }
      expect(reviewHistory(storage.sql, { now: NOW, timeZone: TZ, groupBy: 'day', theme: 'Zebra' })).toMatchObject({ ok: false });
      expect(reviewHistory(storage.sql, { now: NOW, timeZone: TZ, groupBy: 'day', from: '2026-12-08', to: '2026-12-01' })).toMatchObject({ ok: false });
      expect(reviewHistory(storage.sql, { now: NOW, timeZone: TZ, groupBy: 'day', from: '2020-01-01' })).toMatchObject({ ok: false });
    });
  });

  it('finds local midnight either side of UTC and across a clock change', () => {
    expect(new Date(localMidnight('2026-12-09', 'America/Chicago')).toISOString()).toBe('2026-12-09T06:00:00.000Z');
    expect(new Date(localMidnight('2026-12-09', 'Pacific/Auckland')).toISOString()).toBe('2026-12-08T11:00:00.000Z');
    expect(new Date(localMidnight('2026-03-08', 'America/Chicago')).toISOString()).toBe('2026-03-08T06:00:00.000Z');
  });

  it('gives one puzzle with its line, history and a spoiler warning', async () => {
    await inTrainer('puzzle', (storage) => {
      seed(storage);
      const p = puzzleDetails(storage.sql, { now: NOW, timeZone: TZ, puzzleId: 1471858 });
      if (!p.ok) throw new Error(p.message);
      expect(p.position).toMatchObject({ solver: 'white', setupMove: 'Qd5', solution: '1…Qd5 2.Qxf8+ Kxf8 3.Rc8+ Qd8 4.Rxd8#', solverMoves: 3, endsInCheckmate: true });
      expect(p.position!.pieces.white).toBe('Kg1 Qc8 Rc1 Re1 b2 f2 g2 h3');
      expect(p.dueToday).toBe(true);
      expect(p.spoiler).toMatch(/Warn the owner/);
      expect(p.themes).toContain('Back rank mate');
      expect(p.timedRuns).toEqual([{ playedAt: '2026-12-07T19:08:33Z', passed: false }]);
      expect(p.appReviews.map((r) => r.grade)).toEqual(['good', 'hard']);

      const q = puzzleDetails(storage.sql, { now: NOW, timeZone: TZ, puzzleId: 5117752 });
      if (!q.ok) throw new Error(q.message);
      expect(q.appReviews[0]!.firstWrongMove).toEqual({ uci: 'e4a4', playedAs: [{ move: 'Qxa4', atSolverMove: 1 }] });

      storage.sql.exec("UPDATE cards SET due = '2026-12-20T00:00:00Z' WHERE puzzle_id = 1471858");
      const later = puzzleDetails(storage.sql, { now: NOW, timeZone: TZ, puzzleId: 1471858 });
      expect(later).toMatchObject({ ok: true, dueToday: false });
      expect(later).not.toHaveProperty('spoiler');
      expect(puzzleDetails(storage.sql, { now: NOW, timeZone: TZ, puzzleId: 1278569 })).toMatchObject({ ok: true, position: null });
      expect(puzzleDetails(storage.sql, { now: NOW, timeZone: TZ, puzzleId: 1 })).toMatchObject({ ok: false });
    });
  });

  it('describes every table and column that can be queried', async () => {
    await inTrainer('guide', (storage) => {
      const tables = storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_%' ESCAPE '\\'").toArray().map((t) => t.name);
      expect(Object.keys(DATA_GUIDE).sort()).toEqual(tables.sort());
      for (const t of tables) {
        const columns = storage.sql.exec<{ name: string }>(`SELECT name FROM pragma_table_info('${t}')`).toArray().map((c) => c.name);
        expect(Object.keys(DATA_GUIDE[t]!.columns).sort(), t).toEqual(columns.filter((c) => !(CONTENT_COLUMNS as readonly string[]).includes(c)).sort());
      }
    });
  });
});

describe('/mcp and the read key', () => {
  let secret = '';
  const http = (path: string, token: string | null, init: RequestInit = {}) =>
    exports.default.fetch(new Request(BASE + path, { ...init, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) } }));
  const newKey = async (options = {}) => (await (await http('/api/read-key', secret, { method: 'POST', body: JSON.stringify(options) })).json<{ key: string }>()).key;
  const ping = { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) };

  async function connect(key: string, mode: 'legacy' | 'auto') {
    const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode } });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${key}` } },
        fetch: (url, init) => exports.default.fetch(new Request(url, init)),
      }),
    );
    return client;
  }
  const data = (r: unknown) => JSON.parse((r as { content: { text: string }[] }).content[0]!.text);

  beforeEach(async () => {
    await runOwner((storage) => {
      for (const t of ['practice_attempts', 'drill_results', 'reviews', 'cards', 'run_puzzles', 'puzzle_themes', 'puzzles', 'runs']) storage.sql.exec(`DELETE FROM ${t}`);
      storage.sql.exec("DELETE FROM _meta WHERE key LIKE 'read_key%' OR key IN (?, 'last_time_zone')", PAIRING_HASH_KEY);
      seed(storage);
    });
    secret = (await (await http('/api/setup', null, { method: 'POST' })).json<{ secret: string }>()).secret;
  });

  it('is absent until a key is made, and again once it is turned off', async () => {
    expect((await http('/mcp', secret, ping)).status).toBe(404);
    const key = await newKey();
    expect(key).toMatch(/^rmr_[\w-]{43}$/);
    expect((await http('/mcp', key, ping)).status).toBe(200);
    expect(await (await http('/api/read-key', secret, { method: 'DELETE' })).json()).toMatchObject({ active: false, createdAt: null });
    expect((await http('/mcp', key, ping)).status).toBe(404);
  });

  it('keeps the two secrets apart', async () => {
    const key = await newKey({ puzzles: true });
    for (const bad of [null, secret, `${key}x`, 'rmr_']) expect((await http('/mcp', bad, ping)).status).toBe(401);
    for (const [method, path] of [
      ['GET', '/api/auth/check'], ['GET', '/api/due'], ['GET', '/api/stats'], ['GET', '/api/export'], ['GET', '/api/settings'], ['GET', '/api/drills'],
      ['GET', '/api/read-key'], ['POST', '/api/read-key'], ['PATCH', '/api/read-key'], ['POST', '/api/read-key/engine-test'], ['DELETE', '/api/read-key'], ['POST', '/api/review'], ['POST', '/api/ingest'],
      ['PUT', '/api/settings'], ['POST', '/api/admin/rotate-pairing'], ['POST', '/api/admin/restore'],
    ] as const) {
      expect((await http(path, key, method === 'GET' ? {} : { method, body: '{}' })).status, `${method} ${path}`).toBe(401);
    }
  });

  it('replaces the old key at once, stores only a hash, and never exports it', async () => {
    const old = await newKey({ puzzles: true });
    const key = await newKey();
    expect((await http('/mcp', old, ping)).status).toBe(401);
    expect((await http('/mcp', key, ping)).status).toBe(200);
    expect(await (await http('/api/read-key', secret)).json()).toMatchObject({ active: true, puzzles: false, lastUsedAt: expect.stringMatching(/Z$/) });
    const exported = await (await http('/api/export', secret)).text();
    expect(exported).not.toContain(key);
    expect(exported).not.toContain(READ_KEY_HASH_KEY);
  });

  it('refuses unknown options, and options without a key', async () => {
    expect((await http('/api/read-key', secret, { method: 'POST', body: '{"write":true}' })).status).toBe(400);
    expect((await http('/api/read-key', secret, { method: 'PATCH', body: '{"puzzles":true}' })).status).toBe(404);
  });

  it('answers 404, not the app page, to clients looking for OAuth', async () => {
    expect((await http('/.well-known/oauth-protected-resource/mcp', null)).status).toBe(404);
  });

  it.each(['legacy', 'auto'] as const)('serves every tool to the SDK client (%s)', async (mode) => {
    const key = await newKey({ puzzles: true, engine: true });
    const client = await connect(key, mode);
    expect(client.getNegotiatedProtocolVersion()).toBe(mode === 'auto' ? '2026-07-28' : '2025-11-25');
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['analyze_position', 'describe_data', 'get_overview', 'get_practice_stats', 'get_puzzle', 'get_review_history', 'get_theme_stats', 'query']);
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
    for (const t of tools) {
      const args: Record<string, unknown> = t.name === 'get_puzzle' ? { puzzleId: 1471858 } : t.name === 'analyze_position' ? { fen: '2Q2rk1/5ppp/p7/1p6/3bq3/7P/bP3PP1/2R1R1K1 b - - 0 1', moves: ['Qd5'], effort: 'quick' } : t.name === 'query' ? { sql: 'SELECT count(*) AS n FROM reviews' } : {};
      const r = await client.callTool({ name: t.name, arguments: args });
      expect(r.isError, `${t.name}: ${JSON.stringify(r)}`).toBeFalsy();
      expect(typeof data(r)).toBe('object');
    }
    await client.close();
  });

  it('gives the Themes screen numbers, in the time zone the app last used', async () => {
    const client = await connect(await newKey(), 'auto');
    expect(data(await client.callTool({ name: 'get_overview', arguments: {} }))).toMatchObject({ timeZone: 'UTC' });
    await http(`/api/due?tz=${encodeURIComponent(TZ)}`, secret);
    const { now: _a, ...fromTool } = data(await client.callTool({ name: 'get_theme_stats', arguments: {} }));
    const { now: _b, ...fromApp } = await (await http(`/api/stats?tz=${encodeURIComponent(TZ)}`, secret)).json<Record<string, unknown>>();
    expect(fromTool).toEqual(fromApp);
    await client.close();
  });

  it('lists get_puzzle and analyze_position only while their switches are on, and reports mistakes as tool errors', async () => {
    const client = await connect(await newKey(), 'auto');
    const names = async () => (await client.listTools()).tools.map((t) => t.name);
    expect(await names()).not.toContain('get_puzzle');
    expect(await names()).not.toContain('analyze_position');
    await expect(client.callTool({ name: 'get_puzzle', arguments: { puzzleId: 1471858 } }).then((r) => (r.isError ? 'refused' : 'answered'), () => 'refused')).resolves.toBe('refused');
    expect(await (await http('/api/read-key', secret, { method: 'PATCH', body: '{"puzzles":true}' })).json()).toMatchObject({ puzzles: true, engine: false });
    expect(await names()).not.toContain('analyze_position');
    expect(await client.callTool({ name: 'get_puzzle', arguments: { puzzleId: 1471858 } })).not.toMatchObject({ isError: true });
    expect(await client.callTool({ name: 'query', arguments: { sql: 'SELECT * FROM _meta' } })).toMatchObject({ isError: true });
    await client.close();
  });
});
