import { describe, expect, it } from 'vitest';
import { env, exports } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { trainerFor } from '../src/index.ts';
import { ingestRun, type IngestPayload } from '../src/ingest.ts';
import { PAIRING_HASH_KEY } from '../src/pairing.ts';
import {
  DEFAULT_SETTINGS,
  dueQueue,
  localDayStart,
  readSettings,
  recordReview,
  validateReview,
  validateSettings,
  writeSettings,
  type ReviewInput,
} from '../src/review.ts';
import type { Trainer } from '../src/trainer.ts';
import { loadRunPayload } from './fixtures.ts';

// Both fixture runs, with every puzzle object we have. Playable cards (missed, with a puzzle page):
// 1471858 (etVUz, 2026-12-07) and 5117752 (3EMh8i, 2026-12-08). The other four misses have no page yet.
const NOW = new Date('2026-12-09T15:00:00Z');

function withSql<R>(name: string, fn: (sql: SqlStorage, storage: DurableObjectStorage) => R): Promise<R> {
  return runInDurableObject(trainerFor(env, name), (_i: Trainer, state) => fn(state.storage.sql, state.storage));
}

function seed(storage: DurableObjectStorage, ...runs: IngestPayload[]): void {
  for (const r of runs) storage.transactionSync(() => ingestRun(storage.sql, r));
}

const seedBoth = (storage: DurableObjectStorage) => seed(storage, loadRunPayload('etVUz'), loadRunPayload('3EMh8i'));

const review = (puzzleId: number, reviewedAt: string, rating: ReviewInput['rating'], extra: Partial<ReviewInput> = {}): ReviewInput => ({
  puzzleId,
  reviewedAt,
  rating,
  solveMs: 8000,
  correct: rating !== 1,
  firstWrongMoveUci: null,
  ...extra,
});

const queue = (sql: SqlStorage, now = NOW, timeZone = 'UTC') => dueQueue(sql, { now, timeZone, limit: 100 });

describe('local day start', () => {
  it('is local midnight as a UTC instant', () => {
    const at = (iso: string, tz: string) => new Date(localDayStart(Date.parse(iso), tz)).toISOString();
    expect(at('2026-12-09T15:00:00Z', 'UTC')).toBe('2026-12-09T00:00:00.000Z');
    expect(at('2026-12-09T15:00:00Z', 'America/Chicago')).toBe('2026-12-09T06:00:00.000Z');
    // 02:00 UTC is still the evening before in Chicago.
    expect(at('2026-12-09T02:00:00Z', 'America/Chicago')).toBe('2026-12-08T06:00:00.000Z');
    expect(at('2026-12-09T15:00:00Z', 'Asia/Kolkata')).toBe('2026-12-08T18:30:00.000Z');
    expect(at('2026-12-09T15:00:00Z', 'Pacific/Auckland')).toBe('2026-12-09T11:00:00.000Z');
  });

  it('handles a DST change during the day', () => {
    // US clocks spring forward 2026-03-08; midnight that day was still CST (UTC-6).
    expect(new Date(localDayStart(Date.parse('2026-03-08T20:00:00Z'), 'America/Chicago')).toISOString()).toBe('2026-03-08T06:00:00.000Z');
    // ...and fall back 2026-11-01; midnight was still CDT (UTC-5).
    expect(new Date(localDayStart(Date.parse('2026-11-01T20:00:00Z'), 'America/Chicago')).toISOString()).toBe('2026-11-01T05:00:00.000Z');
  });
});

describe('due queue', () => {
  it('lists playable cards oldest first, with everything the board needs', async () => {
    await withSql('due-basic', (sql, storage) => {
      seedBoth(storage);
      const q = queue(sql);
      expect(q).toMatchObject({ now: '2026-12-09T15:00:00Z', dayStart: '2026-12-09T00:00:00Z', newCardsPerDay: DEFAULT_SETTINGS.newCardsPerDay, easyUnderSec: 5, hardOverSec: 15, easyPerMoveSec: 2, hardPerMoveSec: 5, newIntroducedToday: 0 });
      // Cards without a puzzle page can't be played yet, so they're left out.
      expect(q.counts).toEqual({ review: 0, new: 2, ahead: 0 });
      expect(q.cards.map((c) => c.puzzleId)).toEqual([1471858, 5117752]);
      expect(q.cards[0]).toEqual({
        puzzleId: 1471858,
        due: '2026-12-07T19:08:33Z',
        isNew: true,
        state: 'New',
        reps: 0,
        lapses: 0,
        puzzle: {
          rating: 1349,
          initialFen: expect.stringMatching(/^2Q2rk1\/5ppp\/p7\/1p6\/3bq3\/7P\/bP3PP1\/2R1R1K1 b/),
          userColor: 'white',
          setupMoveUci: 'e4d5',
          solutionUci: ['c8f8', 'g8f8', 'c1c8', 'd5d8', 'c8d8'],
          pgn: expect.stringContaining('[PuzzleThemes'),
          goal: 'Checkmate',
          // Chess.com's first, then the Lichess tagger's (plan 3.4), each sorted.
          themes: ['BackRankMate', 'MateIn3Plus', 'attraction', 'long', 'mate', 'mateIn3', 'sacrifice'],
          chesscomThemes: ['BackRankMate', 'MateIn3Plus'],
          lichessThemes: ['attraction', 'long', 'mate', 'mateIn3', 'sacrifice'],
        },
      });
      expect(q.nextDueAt).toBeNull();
    });
  });

  it('caps new cards per local day; reviewed cards come back when due', async () => {
    await withSql('due-cap', (sql, storage) => {
      seedBoth(storage);
      // No looking ahead here: this checks what's due now (learn ahead has its own test).
      writeSettings(sql, { newCardsPerDay: 1, learnAheadMin: 0 });
      expect(queue(sql).cards.map((c) => c.puzzleId)).toEqual([1471858]);

      expect(storage.transactionSync(() => recordReview(sql, review(1471858, '2026-12-09T14:55:00Z', 3)))).toMatchObject({ ok: true, applied: true });
      const after = queue(sql);
      expect(after).toMatchObject({ newIntroducedToday: 1, counts: { review: 0, new: 0, ahead: 0 }, cards: [] });
      // The reviewed card is in a learning step; the queue says when to look again.
      expect(Date.parse(after.nextDueAt!)).toBeGreaterThan(NOW.getTime());

      // Once its step is over, it's back as a review, still with no new card today.
      const later = queue(sql, new Date(Date.parse(after.nextDueAt!) + 1000));
      expect(later.cards.map((c) => [c.puzzleId, c.isNew, c.state])).toEqual([[1471858, false, 'Learning']]);

      // Next local day: a new allowance.
      expect(queue(sql, new Date('2026-12-10T15:00:00Z')).cards.map((c) => c.puzzleId)).toEqual([1471858, 5117752]);
    });
  });

  it('with nothing due, looks ahead: cards due within learnAheadMin come early, soonest first', async () => {
    await withSql('due-ahead', (sql, storage) => {
      seedBoth(storage);
      writeSettings(sql, { newCardsPerDay: 2 });
      // Both new cards reviewed at 14:59: a miss (Again, back in 1 min) and a Good (back in 10 min).
      storage.transactionSync(() => recordReview(sql, review(5117752, '2026-12-09T14:59:00Z', 1)));
      storage.transactionSync(() => recordReview(sql, review(1471858, '2026-12-09T14:59:00Z', 3)));
      const due = (now: Date) => queue(sql, now);

      // 14:59:30: nothing is due, so both come early, the miss first; nothing else is scheduled.
      const q = due(new Date('2026-12-09T14:59:30Z'));
      expect(q).toMatchObject({ learnAheadMin: 20, counts: { review: 0, new: 0, ahead: 2 }, nextDueAt: null });
      expect(q.cards.map((c) => [c.puzzleId, c.state])).toEqual([[5117752, 'Learning'], [1471858, 'Learning']]);

      // 15:00:30: the miss is due now, so only it is listed; the other is the next due, not looked ahead.
      const now = due(new Date('2026-12-09T15:00:30Z'));
      expect(now).toMatchObject({ counts: { review: 1, new: 0, ahead: 0 }, nextDueAt: '2026-12-09T15:09:00Z' });
      expect(now.cards.map((c) => c.puzzleId)).toEqual([5117752]);

      // A short window only reaches the miss; 0 turns looking ahead off.
      writeSettings(sql, { learnAheadMin: 5 });
      expect(due(new Date('2026-12-09T14:59:30Z'))).toMatchObject({ counts: { ahead: 1 }, nextDueAt: '2026-12-09T15:09:00Z' });
      writeSettings(sql, { learnAheadMin: 0 });
      expect(due(new Date('2026-12-09T14:59:30Z'))).toMatchObject({ counts: { ahead: 0 }, cards: [], nextDueAt: '2026-12-09T15:00:00Z' });

      // An early review counts: Good on the miss's step moves it on from when it was actually done.
      writeSettings(sql, { learnAheadMin: 20 });
      expect(storage.transactionSync(() => recordReview(sql, review(5117752, '2026-12-09T14:59:40Z', 3)))).toMatchObject({ ok: true, applied: true });
    });
  });

  it('counts the day in the owner\'s time zone', async () => {
    await withSql('due-tz', (sql, storage) => {
      seedBoth(storage);
      writeSettings(sql, { newCardsPerDay: 1 });
      // 03:00 UTC on the 10th is 21:00 on the 9th in Chicago: the same local day as this review.
      storage.transactionSync(() => recordReview(sql, review(1471858, '2026-12-09T20:00:00Z', 3)));
      expect(queue(sql, new Date('2026-12-10T03:00:00Z'), 'America/Chicago').counts.new).toBe(0);
      expect(queue(sql, new Date('2026-12-10T03:00:00Z'), 'UTC').counts.new).toBe(1);
    });
  });

  it('a card first seen again in a Rush run does not use up the day\'s new cards', async () => {
    await withSql('due-rush-first', (sql, storage) => {
      seedBoth(storage);
      sql.exec("INSERT INTO reviews (puzzle_id, reviewed_at, rating, source, short_uuid, correct) VALUES (1471858, '2026-12-09T10:00:00Z', 3, 'rush', '3EMh8i', 1)");
      expect(queue(sql).newIntroducedToday).toBe(0);
    });
  });

  it('skips suspended cards and respects the limit', async () => {
    await withSql('due-suspended', (sql, storage) => {
      seedBoth(storage);
      expect(dueQueue(sql, { now: NOW, timeZone: 'UTC', limit: 1 }).cards.map((c) => c.puzzleId)).toEqual([1471858]);
      sql.exec('UPDATE cards SET suspended = 1 WHERE puzzle_id = 1471858');
      expect(queue(sql).cards.map((c) => c.puzzleId)).toEqual([5117752]);
    });
  });
});

describe('recording a review', () => {
  it('runs FSRS, stores the review and the new card state', async () => {
    await withSql('review-good', (sql, storage) => {
      seedBoth(storage);
      const result = storage.transactionSync(() => recordReview(sql, review(5117752, '2026-12-09T14:00:00.250Z', 3, { solveMs: 7400 })));
      expect(result).toMatchObject({ ok: true, recorded: true, applied: true, card: { puzzleId: 5117752, state: 'Learning', reps: 1, lapses: 0 } });
      expect(sql.exec('SELECT puzzle_id, reviewed_at, rating, source, short_uuid, solve_ms, correct, first_wrong_move_uci FROM reviews').toArray()).toEqual([
        { puzzle_id: 5117752, reviewed_at: '2026-12-09T14:00:00Z', rating: 3, source: 'pwa', short_uuid: null, solve_ms: 7400, correct: 1, first_wrong_move_uci: null },
      ]);
      const stored = sql.exec<{ fsrs: string; due: string }>('SELECT fsrs, due FROM cards WHERE puzzle_id = 5117752').one();
      const fsrs = JSON.parse(stored.fsrs) as { fsrs_lib: string; card: { last_review: string; reps: number } };
      expect(fsrs.fsrs_lib).toMatch(/^ts-fsrs@/);
      expect(fsrs.card).toMatchObject({ last_review: '2026-12-09T14:00:00Z', reps: 1 });
      expect(result.ok && result.card.due).toBe(stored.due);
    });
  });

  it('state persists across reviews: a lapse after graduating', async () => {
    await withSql('review-sequence', (sql, storage) => {
      seedBoth(storage);
      const r = (at: string, rating: ReviewInput['rating']) => storage.transactionSync(() => recordReview(sql, review(1471858, at, rating)));
      r('2026-12-09T14:00:00Z', 3);
      r('2026-12-09T14:20:00Z', 3);
      const graduated = r('2026-12-12T14:00:00Z', 3);
      expect(graduated).toMatchObject({ card: { state: 'Review', reps: 3, lapses: 0 } });
      const lapse = r('2026-12-20T14:00:00Z', 1);
      expect(lapse).toMatchObject({ card: { state: 'Relearning', reps: 4, lapses: 1 } });
    });
  });

  it('a retry of the same review is stored once', async () => {
    await withSql('review-retry', (sql, storage) => {
      seedBoth(storage);
      const first = storage.transactionSync(() => recordReview(sql, review(1471858, '2026-12-09T14:00:00Z', 4, { solveMs: 3000 })));
      const again = storage.transactionSync(() => recordReview(sql, review(1471858, '2026-12-09T14:00:00Z', 4, { solveMs: 3000 })));
      expect(again).toEqual({ ...first, recorded: false, applied: false });
      expect(sql.exec('SELECT count(*) AS n FROM reviews').one().n).toBe(1);
    });
  });

  it('a review older than the card\'s latest review is stored but not applied', async () => {
    await withSql('review-late', (sql, storage) => {
      seedBoth(storage);
      storage.transactionSync(() => recordReview(sql, review(1471858, '2026-12-09T14:00:00Z', 3)));
      const before = sql.exec('SELECT fsrs, due FROM cards WHERE puzzle_id = 1471858').one();
      const late = storage.transactionSync(() => recordReview(sql, review(1471858, '2026-12-09T13:00:00Z', 1, { firstWrongMoveUci: 'c1c7' })));
      expect(late).toMatchObject({ ok: true, recorded: true, applied: false });
      expect(sql.exec('SELECT fsrs, due FROM cards WHERE puzzle_id = 1471858').one()).toEqual(before);
      expect(sql.exec('SELECT count(*) AS n FROM reviews').one().n).toBe(2);
    });
  });

  it('a puzzle without a card is not found', async () => {
    await withSql('review-missing', (sql, storage) => {
      seedBoth(storage);
      expect(recordReview(sql, review(999, '2026-12-09T14:00:00Z', 3))).toMatchObject({ ok: false, error: 'not_found' });
    });
  });

  it.each<[string, Record<string, unknown>, RegExp]>([
    ['no puzzleId', { puzzleId: 0 }, /puzzleId/],
    ['bad time', { reviewedAt: 'yesterday' }, /reviewedAt/],
    ['future time', { reviewedAt: '2026-12-09T16:00:00Z' }, /future/],
    ['bad rating', { rating: 5 }, /rating/],
    ['wrong but not Again', { correct: false }, /Again/],
    ['Again but correct', { rating: 1, correct: true }, /Again/],
    ['negative time', { solveMs: -1 }, /solveMs/],
    ['bad wrong move', { rating: 1, correct: false, firstWrongMoveUci: 'Qxd8' }, /UCI/],
    ['wrong move on a solve', { firstWrongMoveUci: 'c1c7' }, /null when correct/],
  ])('rejects %s', (_name, patch, message) => {
    const result = validateReview({ ...review(1471858, '2026-12-09T14:00:00Z', 3), ...patch }, NOW);
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(message) });
  });

  it('accepts a promotion as the wrong move, and a missing solveMs', () => {
    const r = validateReview({ puzzleId: 1, reviewedAt: '2026-12-09T14:00:00Z', rating: 1, correct: false, firstWrongMoveUci: 'e7e8q' }, NOW);
    expect(r).toMatchObject({ ok: true, value: { solveMs: null, firstWrongMoveUci: 'e7e8q' } });
  });
});

describe('settings', () => {
  it('defaults to 10 new cards a day and 5 s / 15 s, and stores a change', async () => {
    await withSql('settings', (sql) => {
      expect(readSettings(sql)).toEqual(DEFAULT_SETTINGS);
      expect(DEFAULT_SETTINGS).toEqual({
        newCardsPerDay: 10,
        easyUnderSec: 5,
        hardOverSec: 15,
        easyPerMoveSec: 2,
        hardPerMoveSec: 5,
        blindfoldShowSec: 10,
        blindfoldMaxPieces: 12,
        blindfoldMaxMoves: 3,
        learnAheadMin: 20,
      });
      expect(writeSettings(sql, { newCardsPerDay: 25 })).toEqual({ ...DEFAULT_SETTINGS, newCardsPerDay: 25 });
      expect(writeSettings(sql, { easyUnderSec: 3, hardOverSec: 20 })).toEqual({ ...DEFAULT_SETTINGS, newCardsPerDay: 25, easyUnderSec: 3, hardOverSec: 20 });
      expect(readSettings(sql)).toEqual({ ...DEFAULT_SETTINGS, newCardsPerDay: 25, easyUnderSec: 3, hardOverSec: 20 });
    });
  });

  it('validates each value and keeps easy at or below hard', () => {
    const cur = DEFAULT_SETTINGS;
    expect(validateSettings({ easyUnderSec: 8 }, cur)).toEqual({ ok: true, value: { easyUnderSec: 8 } });
    expect(validateSettings({ easyUnderSec: 15 }, cur)).toEqual({ ok: true, value: { easyUnderSec: 15 } });
    expect(validateSettings({ easyUnderSec: 16 }, cur)).toMatchObject({ ok: false });
    expect(validateSettings({ easyUnderSec: 20, hardOverSec: 30 }, cur)).toEqual({ ok: true, value: { easyUnderSec: 20, hardOverSec: 30 } });
    expect(validateSettings({ hardOverSec: 0 }, cur)).toMatchObject({ ok: false });
    expect(validateSettings({ hardOverSec: 601 }, cur)).toMatchObject({ ok: false });
    expect(validateSettings({ hardOverSec: 7.5 }, cur)).toMatchObject({ ok: false });
    expect(validateSettings({ newCardsPerDay: 0 }, cur)).toEqual({ ok: true, value: { newCardsPerDay: 0 } });
    expect(validateSettings({ theme: 'dark' }, cur)).toMatchObject({ ok: false });
    // Per-move times may be 0 (no allowance), and easy stays at or below hard there too.
    expect(validateSettings({ easyPerMoveSec: 0, hardPerMoveSec: 0 }, cur)).toEqual({ ok: true, value: { easyPerMoveSec: 0, hardPerMoveSec: 0 } });
    expect(validateSettings({ easyPerMoveSec: 5 }, cur)).toEqual({ ok: true, value: { easyPerMoveSec: 5 } });
    expect(validateSettings({ easyPerMoveSec: 6 }, cur)).toMatchObject({ ok: false });
    expect(validateSettings({ hardPerMoveSec: -1 }, cur)).toMatchObject({ ok: false });
  });

  it('falls back to the default thresholds when the stored pair is out of order', async () => {
    await withSql('settings-order', (sql) => {
      writeSettings(sql, { easyUnderSec: 30, hardOverSec: 10 });
      expect(readSettings(sql)).toMatchObject({ easyUnderSec: 5, hardOverSec: 15 });
      // Each pair falls back on its own.
      writeSettings(sql, { easyUnderSec: 4, hardOverSec: 12, easyPerMoveSec: 9, hardPerMoveSec: 3 });
      expect(readSettings(sql)).toMatchObject({ easyUnderSec: 4, hardOverSec: 12, easyPerMoveSec: 2, hardPerMoveSec: 5 });
    });
  });
});

describe('review API', () => {
  it('needs pairing, validates input, and round-trips a review', async () => {
    await runInDurableObject(trainerFor(env), (_i: Trainer, state) => {
      for (const t of ['reviews', 'cards', 'run_puzzles', 'puzzle_themes', 'puzzles', 'runs']) state.storage.sql.exec(`DELETE FROM ${t}`);
      state.storage.sql.exec('DELETE FROM _meta WHERE key = ?', PAIRING_HASH_KEY);
      seedBoth(state.storage);
    });
    const secret = (await (await exports.default.fetch(new Request('https://rematch.test/api/setup', { method: 'POST' }))).json<{ secret: string }>()).secret;
    const call = (path: string, init: RequestInit = {}, auth = true) =>
      exports.default.fetch(new Request(`https://rematch.test${path}`, { ...init, headers: auth ? { Authorization: `Bearer ${secret}` } : {} }));

    for (const [method, path] of [['GET', '/api/due'], ['POST', '/api/review'], ['GET', '/api/settings'], ['PUT', '/api/settings']] as const) {
      expect((await call(path, { method }, false)).status).toBe(401);
    }

    expect((await call('/api/due?tz=Mars/Base')).status).toBe(400);
    expect((await call('/api/due?limit=0')).status).toBe(400);
    const due = await call('/api/due?tz=America/Chicago');
    expect(due.headers.get('Cache-Control')).toBe('no-store');
    const q = await due.json<{ timeZone: string; cards: { puzzleId: number }[] }>();
    expect(q.timeZone).toBe('America/Chicago');
    expect(q.cards.map((c) => c.puzzleId)).toEqual([1471858, 5117752]);

    const body = (x: unknown) => ({ method: 'POST', body: JSON.stringify(x) });
    const now = new Date().toISOString();
    expect((await call('/api/review', body({ puzzleId: 1471858 }))).status).toBe(400);
    expect((await call('/api/review', body(review(999, now, 3)))).status).toBe(404);
    const ok = await call('/api/review', body(review(1471858, now, 3)));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ recorded: true, applied: true, card: { puzzleId: 1471858, state: 'Learning' } });

    expect(await (await call('/api/settings')).json()).toEqual(DEFAULT_SETTINGS);
    expect((await call('/api/settings', { method: 'PUT', body: JSON.stringify({ newCardsPerDay: -1 }) })).status).toBe(400);
    expect((await call('/api/settings', { method: 'PUT', body: JSON.stringify({ easyUnderSec: 20 }) })).status).toBe(400);
    expect((await call('/api/settings', { method: 'PUT', body: JSON.stringify({ theme: 'dark' }) })).status).toBe(400);
    expect(await (await call('/api/settings', { method: 'PUT', body: JSON.stringify({ newCardsPerDay: 20 }) })).json()).toEqual({ ...DEFAULT_SETTINGS, newCardsPerDay: 20 });
    expect(await (await call('/api/settings', { method: 'PUT', body: JSON.stringify({ easyUnderSec: 4, hardOverSec: 12 }) })).json()).toEqual({ ...DEFAULT_SETTINGS, newCardsPerDay: 20, easyUnderSec: 4, hardOverSec: 12 });
    expect(await (await call('/api/due')).json()).toMatchObject({ easyUnderSec: 4, hardOverSec: 12, easyPerMoveSec: 2, hardPerMoveSec: 5 });
  });
});
