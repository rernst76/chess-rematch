import { describe, expect, it } from 'vitest';
import { env, exports } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { trainerFor } from '../src/index.ts';
import { ingestRun } from '../src/ingest.ts';
import { PAIRING_HASH_KEY } from '../src/pairing.ts';
import { localWeekStart, themeStats, type Stats } from '../src/stats.ts';
import type { Trainer } from '../src/trainer.ts';
import { loadRunPayload } from './fixtures.ts';

/*
 * The three real fixture runs (spec §9), as stored:
 *   etVUz  2026-12-07T19:08:33Z  18 seen, 3 missed (1278569, 1471858, 2551972)
 *   3EMh8i 2026-12-08T12:28:47Z  14 seen, 3 missed (2938724, 3400092, 5117752)
 *   68LKoL 2026-12-07T19:04:49Z  16 seen, 1 missed (2030814); moved below to Sunday night in Chicago
 * Only 1471858 and 5117752 have puzzle pages, so only they carry real themes:
 *   1471858 chesscom BackRankMate, MateIn3Plus; lichess attraction, long, mate, mateIn3, sacrifice
 *   5117752 chesscom EndgameTactics, Skewer; lichess crushing, short, skewer
 * Added by `seed` to make the hand counts below:
 *   chesscom Fork on all 14 puzzles of 3EMh8i; lichess fork on 3 of them (1519194, 2938724, 3400092)
 *   and on 2 of etVUz (1278569 missed, 1057062 passed);
 *   lichess pin on 4 of 68LKoL (2030814 missed; 1336181, 1482820, 1514566 passed).
 * Theme rates count only runs whose every puzzle has a page or themes: as seeded, that's 3EMh8i
 * alone (all 14 tagged Fork); etVUz and 68LKoL are still waiting for pages.
 */
const NOW = new Date('2026-12-09T15:00:00Z'); // Wednesday; the Chicago week began Monday 2026-12-07 06:00Z
const THREE_EMH8I = [1519194, 1830042, 1836036, 1909324, 2278778, 2280628, 2424858, 2887521, 2938724, 3067444, 3161822, 3400092, 5080688, 5117752];

function seed(storage: DurableObjectStorage) {
  const sql = storage.sql;
  for (const r of ['etVUz', '3EMh8i', '68LKoL']) storage.transactionSync(() => ingestRun(sql, loadRunPayload(r)));
  const tag = (ids: number[], theme: string, source: string) => {
    for (const id of ids) sql.exec('INSERT INTO puzzle_themes (puzzle_id, theme, source) VALUES (?, ?, ?)', id, theme, source);
  };
  tag(THREE_EMH8I, 'Fork', 'chesscom');
  tag([1519194, 2938724, 3400092, 1278569, 1057062], 'fork', 'lichess');
  tag([2030814, 1336181, 1482820, 1514566], 'pin', 'lichess');
  // Sunday 23:30 in Chicago: the week before.
  sql.exec("UPDATE runs SET played_at = '2026-12-07T05:30:00Z' WHERE short_uuid = '68LKoL'");
  // Fork's cards: 2938724 due later, 3400092 suspended, 5117752 and 1278569 due.
  sql.exec("UPDATE cards SET due = '2026-12-20T00:00:00Z' WHERE puzzle_id = 2938724");
  sql.exec('UPDATE cards SET suspended = 1 WHERE puzzle_id = 3400092');
  const review = (id: number, at: string, correct: number, source = 'pwa') =>
    sql.exec('INSERT INTO reviews (puzzle_id, reviewed_at, rating, source, solve_ms, correct) VALUES (?, ?, ?, ?, 8000, ?)', id, at, correct ? 3 : 1, source, correct);
  review(5117752, '2026-12-09T10:00:00Z', 1);
  review(1278569, '2026-12-09T11:00:00Z', 0);
  review(2551972, '2026-12-01T10:00:00Z', 1, 'rush_test'); // not a review-app review: ignored
}

function withSeeded<R>(name: string, fn: (sql: SqlStorage) => R): Promise<R> {
  return runInDurableObject(trainerFor(env, name), (_i: Trainer, state) => {
    seed(state.storage);
    return fn(state.storage.sql);
  });
}

const stats = (sql: SqlStorage, extra: Partial<Parameters<typeof themeStats>[1]> = {}): Stats =>
  themeStats(sql, { now: NOW, timeZone: 'America/Chicago', minSeen: 5, weeks: 2, recentDays: 2, ...extra });

describe('theme stats (plan 3.1)', () => {
  it('matches the hand counts, counting theme rates only from runs with every page fetched', async () => {
    await withSeeded('stats-hand', (sql) => {
      const s = stats(sql);
      expect(s.totals).toEqual({ runs: 3, seen: 48, missed: 7, missRate: 0.146, cards: 6, due: 5, untaggedSeen: 27, themedRuns: 1, pendingRuns: 2, themedMissed: 3 });

      const fork = s.themes.find((t) => t.key === 'fork')!;
      // 3EMh8i only: its 3 misses are all forks, so Fork is every counted miss.
      expect(fork).toEqual({
        key: 'fork',
        label: 'Fork',
        kind: 'motif',
        sources: ['chesscom', 'lichess'],
        codes: ['Fork', 'fork'],
        rated: true,
        seen: 14,
        missed: 3,
        missRate: 0.214,
        missShare: 1,
        recent: { seen: 14, missed: 3, missRate: 0.214 },
        cards: 3,
        due: 2,
        reviews: { count: 2, correct: 1 },
      });
      // 68LKoL still waits for pages: Pin has no counted encounters, but its card still shows.
      expect(s.themes.find((t) => t.key === 'pin')).toMatchObject({ rated: false, seen: 0, missed: 0, missRate: null, missShare: 0, cards: 1, due: 1 });
      expect(s.themes.find((t) => t.key === 'skewer')).toMatchObject({ sources: ['chesscom', 'lichess'], codes: ['Skewer', 'skewer'], seen: 1, missed: 1, missShare: 0.333 });
      expect(s.themes.find((t) => t.key === 'long puzzle')).toMatchObject({ label: 'Long puzzle', kind: 'puzzle', codes: ['long'] });
      expect(s.themes.find((t) => t.key === 'mate in 3+')).toMatchObject({ codes: ['MateIn3Plus'], kind: 'puzzle' });
      expect(s.themes.find((t) => t.key === 'mate in 3')).toMatchObject({ codes: ['mateIn3'], kind: 'puzzle' });
      expect(s.themes[0]!.key).toBe('fork');

      // etVUz's and 68LKoL's pages arrive: their passes count now, not just their misses.
      sql.exec("UPDATE puzzles SET raw_json = '{}' WHERE raw_json IS NULL");
      const all = stats(sql);
      expect(all.totals).toMatchObject({ themedRuns: 3, pendingRuns: 0, themedMissed: 7 });
      // 14 (3EMh8i) + 2 (etVUz): a puzzle tagged Fork and fork counts once.
      expect(all.themes.find((t) => t.key === 'fork')).toMatchObject({ seen: 16, missed: 4, missRate: 0.25, missShare: 0.571, recent: { seen: 16, missed: 4 } });
      // Seen 4 < 5: shown, not rated. Its only run is outside the 2-day window.
      expect(all.themes.find((t) => t.key === 'pin')).toMatchObject({ rated: false, seen: 4, missed: 1, missRate: 0.25, missShare: 0.143, recent: { seen: 0, missed: 0, missRate: null } });
      // Rated first (only Fork), then by how often seen.
      expect(all.themes.slice(0, 2).map((t) => t.key)).toEqual(['fork', 'pin']);
    });
  });

  it('buckets the trend by local week, Monday first', async () => {
    await withSeeded('stats-trend', (sql) => {
      expect(stats(sql).trend).toEqual([
        { weekStart: '2026-11-30', runs: 1, seen: 16, missed: 1, missRate: 0.063, reviews: 0, reviewsCorrect: 0 },
        { weekStart: '2026-12-07', runs: 2, seen: 32, missed: 6, missRate: 0.188, reviews: 2, reviewsCorrect: 1 },
      ]);
      // In UTC the Sunday-night run is already Monday: one week holds all three.
      const utc = stats(sql, { timeZone: 'UTC', weeks: 3 }).trend;
      expect(utc.map((w) => [w.weekStart, w.runs, w.seen])).toEqual([
        ['2026-11-23', 0, 0],
        ['2026-11-30', 0, 0],
        ['2026-12-07', 3, 48],
      ]);
      expect(utc[0]!.missRate).toBeNull();
    });
  });

  it('ranks rated themes by miss rate and honours minSeen', async () => {
    await withSeeded('stats-rank', (sql) => {
      const s = stats(sql, { minSeen: 1 });
      // Everything seen is rated now; 100% misses rank above Fork's 21%.
      expect(s.themes.every((t) => t.rated === t.seen >= 1)).toBe(true);
      const rated = s.themes.filter((t) => t.rated);
      expect(rated.at(-1)!.missRate).toBe(0.214);
      expect(rated[0]!.missRate).toBe(1);
    });
  });

  it('starts weeks on local Mondays across a DST change', () => {
    const at = (iso: string, tz: string) => new Date(localWeekStart(Date.parse(iso), tz)).toISOString();
    // US clocks fell back on Sunday 2026-11-01: that week began on Monday in CDT, the next in CST.
    expect(at('2026-11-01T12:00:00Z', 'America/Chicago')).toBe('2026-10-26T05:00:00.000Z');
    expect(at('2026-11-02T12:00:00Z', 'America/Chicago')).toBe('2026-11-02T06:00:00.000Z');
    expect(at('2026-12-07T00:00:00Z', 'UTC')).toBe('2026-12-07T00:00:00.000Z');
    expect(at('2026-12-06T23:59:59Z', 'UTC')).toBe('2026-11-30T00:00:00.000Z');
  });
});

describe('GET /api/stats', () => {
  it('needs pairing, validates its parameters and answers', async () => {
    await runInDurableObject(trainerFor(env), (_i: Trainer, state) => {
      state.storage.sql.exec('DELETE FROM _meta WHERE key = ?', PAIRING_HASH_KEY);
      seed(state.storage);
    });
    const secret = (await (await exports.default.fetch(new Request('https://rematch.test/api/setup', { method: 'POST' }))).json<{ secret: string }>()).secret;
    const call = (path: string, auth = true) =>
      exports.default.fetch(new Request(`https://rematch.test${path}`, { headers: auth ? { Authorization: `Bearer ${secret}` } : {} }));

    expect((await call('/api/stats', false)).status).toBe(401);
    for (const q of ['tz=Mars/Base', 'minSeen=0', 'weeks=105', 'recentDays=x', 'weeks=1.5']) expect((await call(`/api/stats?${q}`)).status).toBe(400);
    const res = await call('/api/stats?tz=America/Chicago&weeks=4');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const s = await res.json<Stats>();
    expect(s).toMatchObject({ timeZone: 'America/Chicago', minSeen: 5, recentDays: 30, totals: { runs: 3, seen: 48, missed: 7 } });
    expect(s.trend).toHaveLength(4);
    expect(s.themes.find((t) => t.key === 'fork')).toMatchObject({ seen: 14, missed: 3, missShare: 1 });
  });
});
