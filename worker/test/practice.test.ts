import { describe, expect, it } from 'vitest';
import { env, exports } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { trainerFor } from '../src/index.ts';
import { ingestRun } from '../src/ingest.ts';
import { PAIRING_HASH_KEY } from '../src/pairing.ts';
import {
  drillScores,
  localDayEnd,
  pieceCount,
  practiceQueue,
  recordDrill,
  recordPractice,
  solverMoveCount,
  validateDrill,
  validatePractice,
  type PracticeInput,
  type PracticeMode,
} from '../src/practice.ts';
import { dueQueue, writeSettings } from '../src/review.ts';
import type { Trainer } from '../src/trainer.ts';
import { loadRunPayload } from './fixtures.ts';

// Both fixture runs. Puzzles with a solution (page fetched): 1471858 (18 pieces, 3 solver moves) and
// 5117752 (12 pieces, 2 solver moves). Both are cards (missed), new and due since their runs.
const NOW = new Date('2026-12-09T15:00:00Z');

function withSql<R>(name: string, fn: (sql: SqlStorage) => R): Promise<R> {
  return runInDurableObject(trainerFor(env, name), (_i: Trainer, state) => {
    for (const r of [loadRunPayload('etVUz'), loadRunPayload('3EMh8i')]) state.storage.transactionSync(() => ingestRun(state.storage.sql, r));
    return fn(state.storage.sql);
  });
}

const setDue = (sql: SqlStorage, puzzleId: number, due: string, suspended = 0) =>
  sql.exec('UPDATE cards SET due = ?, suspended = ? WHERE puzzle_id = ?', due, suspended, puzzleId);

const ids = (sql: SqlStorage, mode: PracticeMode, opts: { now?: Date; timeZone?: string; random?: () => number } = {}) =>
  practiceQueue(sql, { now: opts.now ?? NOW, timeZone: opts.timeZone ?? 'UTC', mode, limit: 20, random: opts.random }).puzzles.map((p) => p.puzzleId);

const attempt = (puzzleId: number, attemptedAt: string, extra: Partial<PracticeInput> = {}): PracticeInput => ({
  puzzleId,
  attemptedAt,
  mode: 'notation',
  correct: true,
  solveMs: 20_000,
  firstWrongMoveUci: null,
  peeks: 0,
  notationErrors: 0,
  ...extra,
});

describe('helpers', () => {
  it('counts pieces and solver moves', () => {
    expect(pieceCount('2Q2rk1/5ppp/p7/1p6/3bq3/7P/bP3PP1/2R1R1K1 b - - 0 1')).toBe(18);
    expect(pieceCount('8/6kp/4ppp1/8/B3q3/6P1/5PKP/Q7 w - - 0 1')).toBe(12);
    expect(solverMoveCount(['c8f8', 'g8f8', 'c1c8', 'd5d8', 'c8d8'])).toBe(3);
    expect(solverMoveCount(['e4h1', 'f1e2', 'h1a1'])).toBe(2);
  });

  it('finds the end of the local day, across DST', () => {
    const end = (iso: string, tz: string) => new Date(localDayEnd(Date.parse(iso), tz)).toISOString();
    expect(end('2026-12-09T15:00:00Z', 'UTC')).toBe('2026-12-10T00:00:00.000Z');
    expect(end('2026-12-09T15:00:00Z', 'America/Chicago')).toBe('2026-12-10T06:00:00.000Z');
    // 23-hour and 25-hour days in Chicago.
    expect(end('2026-03-08T12:00:00Z', 'America/Chicago')).toBe('2026-03-09T05:00:00.000Z');
    expect(end('2026-11-01T12:00:00Z', 'America/Chicago')).toBe('2026-11-02T06:00:00.000Z');
  });
});

describe('practice queue (spec §6.5)', () => {
  it("leaves out cards due before the end of the local day, so practice doesn't give away today's reviews", async () => {
    await withSql('practice-due', (sql) => {
      // Both are new cards, due now.
      expect(practiceQueue(sql, { now: NOW, timeZone: 'UTC', mode: 'notation', limit: 20 }).counts.pool).toBe(0);

      setDue(sql, 1471858, '2026-12-20T00:00:00Z');
      setDue(sql, 5117752, '2026-12-10T03:00:00Z'); // tomorrow in UTC, still today in Chicago
      expect(ids(sql, 'notation').sort()).toEqual([1471858, 5117752]);
      expect(ids(sql, 'notation', { timeZone: 'America/Chicago' })).toEqual([1471858]);

      // A suspended card is never reviewed, so practising it gives nothing away.
      setDue(sql, 1471858, '2026-12-01T00:00:00Z', 1);
      expect(ids(sql, 'notation', { timeZone: 'America/Chicago' })).toEqual([1471858]);
    });
  });

  it('puts puzzles never practised in this mode first, then the longest ago; ties in random order', async () => {
    await withSql('practice-order', (sql) => {
      setDue(sql, 1471858, '2026-12-20T00:00:00Z');
      setDue(sql, 5117752, '2026-12-20T00:00:00Z');
      // Neither practised yet: the random tie-break decides.
      const seq = (...xs: number[]) => {
        let i = 0;
        return () => xs[i++ % xs.length]!;
      };
      const one = ids(sql, 'notation', { random: seq(0.1, 0.9) });
      expect(one.sort()).toEqual([1471858, 5117752].sort());
      expect(ids(sql, 'notation', { random: seq(0.9, 0.1) })).toEqual([...ids(sql, 'notation', { random: seq(0.1, 0.9) })].reverse());

      recordPractice(sql, attempt(1471858, '2026-12-09T10:00:00Z'));
      expect(ids(sql, 'notation')).toEqual([5117752, 1471858]);
      recordPractice(sql, attempt(5117752, '2026-12-09T11:00:00Z'));
      expect(ids(sql, 'notation')).toEqual([1471858, 5117752]);
      const q = practiceQueue(sql, { now: NOW, timeZone: 'UTC', mode: 'notation', limit: 1 });
      expect(q).toMatchObject({ mode: 'notation', dueBefore: '2026-12-10T00:00:00Z', counts: { pool: 2 } });
      expect(q.puzzles).toEqual([
        expect.objectContaining({ puzzleId: 1471858, pieces: 18, solverMoves: 3, lastPracticedAt: '2026-12-09T10:00:00Z' }),
      ]);
      expect(q.puzzles[0]!.puzzle).toMatchObject({ userColor: 'white', setupMoveUci: 'e4d5', solutionUci: ['c8f8', 'g8f8', 'c1c8', 'd5d8', 'c8d8'] });

      // Each mode keeps its own history.
      expect(practiceQueue(sql, { now: NOW, timeZone: 'UTC', mode: 'text', limit: 20 }).puzzles.every((p) => p.lastPracticedAt === null)).toBe(true);
    });
  });

  it('offers blindfold only puzzles within the piece and move limits (settings)', async () => {
    await withSql('practice-blindfold', (sql) => {
      setDue(sql, 1471858, '2026-12-20T00:00:00Z');
      setDue(sql, 5117752, '2026-12-20T00:00:00Z');
      expect(ids(sql, 'blindfold')).toEqual([5117752]); // defaults: 12 pieces, 3 moves
      writeSettings(sql, { blindfoldMaxPieces: 18 });
      expect(ids(sql, 'blindfold').sort()).toEqual([1471858, 5117752]);
      writeSettings(sql, { blindfoldMaxMoves: 2 });
      expect(ids(sql, 'blindfold')).toEqual([5117752]);
      writeSettings(sql, { blindfoldMaxPieces: 11 });
      expect(ids(sql, 'blindfold')).toEqual([]);
      // Other modes don't filter.
      expect(ids(sql, 'readline').sort()).toEqual([1471858, 5117752]);
    });
  });
});

describe('recording practice', () => {
  it('validates an attempt', () => {
    const ok = validatePractice(attempt(1471858, '2026-12-09T14:00:00Z', { correct: false, firstWrongMoveUci: 'c8c7', peeks: 2, notationErrors: 1 }), NOW);
    expect(ok).toMatchObject({ ok: true, value: { mode: 'notation', peeks: 2, notationErrors: 1 } });
    // Counts default to 0.
    expect(validatePractice({ puzzleId: 1, attemptedAt: '2026-12-09T14:00:00Z', mode: 'text', correct: true }, NOW)).toMatchObject({ ok: true, value: { peeks: 0, notationErrors: 0, solveMs: null } });
    for (const bad of [
      { mode: 'rush' },
      { attemptedAt: '2026-12-09T15:06:00Z' },
      { attemptedAt: 'yesterday' },
      { correct: 'yes' },
      { firstWrongMoveUci: 'c8c7' }, // with correct: true
      { correct: false, firstWrongMoveUci: 'Qc7' },
      { peeks: -1 },
      { notationErrors: 1.5 },
      { solveMs: -5 },
      { puzzleId: 0 },
    ]) {
      expect(validatePractice({ ...attempt(1471858, '2026-12-09T14:00:00Z'), ...bad }, NOW), JSON.stringify(bad)).toMatchObject({ ok: false });
    }
  });

  it('stores an attempt once and never touches cards, reviews or the due queue', async () => {
    await withSql('practice-record', (sql) => {
      const before = { cards: sql.exec('SELECT * FROM cards ORDER BY puzzle_id').toArray(), reviews: sql.exec('SELECT * FROM reviews ORDER BY id').toArray() };
      const due = dueQueue(sql, { now: NOW, timeZone: 'UTC', limit: 100 });

      expect(recordPractice(sql, attempt(1471858, '2026-12-09T14:00:00.400Z', { correct: false, firstWrongMoveUci: 'c8c7' }))).toEqual({ ok: true, recorded: true });
      expect(recordPractice(sql, attempt(1471858, '2026-12-09T14:00:00Z', { correct: false, firstWrongMoveUci: 'c8c7' }))).toEqual({ ok: true, recorded: false }); // a resend, to the second
      expect(recordPractice(sql, attempt(1471858, '2026-12-09T14:00:00Z', { mode: 'text' }))).toEqual({ ok: true, recorded: true }); // another mode
      expect(recordPractice(sql, attempt(42, '2026-12-09T14:00:00Z'))).toMatchObject({ ok: false, error: 'unknown_puzzle' });
      // A puzzle passed in Rush (no card) can be practised too, once its page is there; a bare row also exists in puzzles.
      expect(recordPractice(sql, attempt(2551972, '2026-12-09T14:00:00Z'))).toEqual({ ok: true, recorded: true });

      expect(sql.exec('SELECT puzzle_id, mode, attempted_at, correct, first_wrong_move_uci FROM practice_attempts ORDER BY id').toArray()).toEqual([
        { puzzle_id: 1471858, mode: 'notation', attempted_at: '2026-12-09T14:00:00Z', correct: 0, first_wrong_move_uci: 'c8c7' },
        { puzzle_id: 1471858, mode: 'text', attempted_at: '2026-12-09T14:00:00Z', correct: 1, first_wrong_move_uci: null },
        { puzzle_id: 2551972, mode: 'notation', attempted_at: '2026-12-09T14:00:00Z', correct: 1, first_wrong_move_uci: null },
      ]);
      expect({ cards: sql.exec('SELECT * FROM cards ORDER BY puzzle_id').toArray(), reviews: sql.exec('SELECT * FROM reviews ORDER BY id').toArray() }).toEqual(before);
      expect(dueQueue(sql, { now: NOW, timeZone: 'UTC', limit: 100 })).toEqual(due);
    });
  });
});

describe('coordinate drills', () => {
  it('validates, stores once, and reports the last and best round per kind', async () => {
    await withSql('drills', (sql) => {
      expect(validateDrill({ kind: 'find', finishedAt: '2026-12-09T14:00:00Z', correct: 12, total: 14, ms: 30_000 }, NOW)).toMatchObject({ ok: true });
      for (const bad of [{ kind: 'knight' }, { correct: 15 }, { total: 0, correct: 0 }, { ms: -1 }, { side: 'red' }, { finishedAt: '2026-12-09T16:00:00Z' }]) {
        expect(validateDrill({ kind: 'find', finishedAt: '2026-12-09T14:00:00Z', correct: 12, total: 14, ms: 30_000, ...bad }, NOW), JSON.stringify(bad)).toMatchObject({ ok: false });
      }

      const round = (finishedAt: string, correct: number) => recordDrill(sql, { kind: 'find', finishedAt, correct, total: correct + 2, ms: 30_000, side: null });
      expect(round('2026-12-09T10:00:00Z', 9)).toEqual({ recorded: true });
      expect(round('2026-12-09T10:00:00Z', 9)).toEqual({ recorded: false });
      round('2026-12-09T11:00:00Z', 14);
      round('2026-12-09T12:00:00Z', 14);
      round('2026-12-09T13:00:00Z', 11);

      const scores = drillScores(sql);
      expect(scores.find).toEqual({
        rounds: 4,
        last: { finishedAt: '2026-12-09T13:00:00Z', correct: 11, total: 13, ms: 30_000 },
        best: { finishedAt: '2026-12-09T11:00:00Z', correct: 14, total: 16, ms: 30_000 }, // a tie goes to the earlier round
        sides: { white: [], black: [] }, // rounds stored without a colour count for neither
      });
      expect(scores.name).toEqual({ rounds: 0, last: null, best: null, sides: { white: [], black: [] } });
      expect(scores.colour).toEqual({ rounds: 0, last: null, best: null, sides: { white: [], black: [] } });
    });
  });

  it('keeps the colour of a round and returns the latest 10 per colour, newest first', async () => {
    await withSql('drill-sides', (sql) => {
      const base = { kind: 'moves', finishedAt: '2026-12-09T14:00:00Z', correct: 9, total: 10, ms: 30_000 };
      expect(validateDrill({ ...base, side: 'black' }, NOW)).toMatchObject({ ok: true, value: { side: 'black' } });
      expect(validateDrill(base, NOW)).toMatchObject({ ok: true, value: { side: null } }); // an app from before the field

      for (let i = 0; i < 24; i++) {
        recordDrill(sql, { kind: 'moves', finishedAt: `2026-12-09T10:${String(i).padStart(2, '0')}:00Z`, correct: i, total: 30, ms: 30_000, side: i % 2 === 0 ? 'white' : 'black' });
      }
      recordDrill(sql, { kind: 'find', finishedAt: '2026-12-09T11:00:00Z', correct: 5, total: 6, ms: 30_000, side: 'white' });

      const scores = drillScores(sql);
      expect(scores.moves.sides.white.map((r) => r.correct)).toEqual([22, 20, 18, 16, 14, 12, 10, 8, 6, 4]);
      expect(scores.moves.sides.black.map((r) => r.correct)).toEqual([23, 21, 19, 17, 15, 13, 11, 9, 7, 5]);
      expect(scores.moves).toMatchObject({ rounds: 24, last: { correct: 23 }, best: { correct: 23 } });
      expect(scores.find.sides).toMatchObject({ white: [{ correct: 5 }], black: [] });
    });
  });
});

describe('practice API', () => {
  it('needs pairing, validates input, and round-trips', async () => {
    await runInDurableObject(trainerFor(env), (_i: Trainer, state) => {
      for (const t of ['practice_attempts', 'drill_results', 'reviews', 'cards', 'run_puzzles', 'puzzle_themes', 'puzzles', 'runs']) state.storage.sql.exec(`DELETE FROM ${t}`);
      state.storage.sql.exec('DELETE FROM _meta WHERE key = ?', PAIRING_HASH_KEY);
      for (const r of [loadRunPayload('etVUz'), loadRunPayload('3EMh8i')]) state.storage.transactionSync(() => ingestRun(state.storage.sql, r));
      state.storage.sql.exec("UPDATE cards SET due = '2099-01-01T00:00:00Z'");
    });
    const secret = (await (await exports.default.fetch(new Request('https://rematch.test/api/setup', { method: 'POST' }))).json<{ secret: string }>()).secret;
    const call = (path: string, init: RequestInit = {}, auth = true) =>
      exports.default.fetch(new Request(`https://rematch.test${path}`, { ...init, headers: auth ? { Authorization: `Bearer ${secret}` } : {} }));

    for (const [method, path] of [['GET', '/api/practice?mode=text'], ['POST', '/api/practice'], ['GET', '/api/drills'], ['POST', '/api/drills']] as const) {
      expect((await call(path, { method }, false)).status).toBe(401);
    }
    expect((await call('/api/practice')).status).toBe(400);
    expect((await call('/api/practice?mode=rush')).status).toBe(400);
    expect((await call('/api/practice?mode=text&tz=Mars/Base')).status).toBe(400);
    expect((await call('/api/practice?mode=text&limit=101')).status).toBe(400);

    const res = await call('/api/practice?mode=blindfold&tz=America/Chicago&limit=5');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const q = await res.json<{ puzzles: { puzzleId: number }[]; counts: { pool: number } }>();
    expect(q.puzzles.map((p) => p.puzzleId)).toEqual([5117752]);

    const post = (path: string, body: unknown) => call(path, { method: 'POST', body: JSON.stringify(body) });
    const now = new Date().toISOString();
    expect(await (await post('/api/practice', attempt(5117752, now, { mode: 'blindfold', peeks: 1 }))).json()).toEqual({ recorded: true });
    expect(await (await post('/api/practice', attempt(5117752, now, { mode: 'blindfold', peeks: 1 }))).json()).toEqual({ recorded: false });
    expect((await post('/api/practice', attempt(42, now))).status).toBe(404);
    expect((await post('/api/practice', { puzzleId: 5117752 })).status).toBe(400);

    expect(await (await post('/api/drills', { kind: 'colour', finishedAt: now, correct: 20, total: 22, ms: 30_000 })).json()).toEqual({ recorded: true });
    expect((await post('/api/drills', { kind: 'colour', finishedAt: now, correct: 23, total: 22, ms: 30_000 })).status).toBe(400);
    expect(await (await call('/api/drills')).json()).toMatchObject({ colour: { rounds: 1, best: { correct: 20 } }, find: { rounds: 0 }, play: { rounds: 0, last: null, best: null } });
    expect(await (await post('/api/drills', { kind: 'moves', finishedAt: now, correct: 9, total: 10, ms: 30_000, side: 'black' })).json()).toEqual({ recorded: true });
    expect(await (await call('/api/drills')).json()).toMatchObject({ moves: { rounds: 1, last: { correct: 9, total: 10 }, sides: { white: [], black: [{ correct: 9 }] } }, play: { rounds: 0 } });

    expect(await (await call('/api/settings')).json()).toMatchObject({ blindfoldShowSec: 10, blindfoldMaxPieces: 12, blindfoldMaxMoves: 3 });
    expect((await call('/api/settings', { method: 'PUT', body: JSON.stringify({ blindfoldMaxPieces: 2 }) })).status).toBe(400);
  });
});
