import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { trainerFor } from '../src/index.ts';
import { ingestRun, PARSER_VERSION, validateIngestPayload, type IngestPayload, type IngestSummary } from '../src/ingest.ts';
import type { Trainer } from '../src/trainer.ts';
import { loadPuzzle, loadRunPayload } from './fixtures.ts';

const ETVUZ_MISSES = [2551972, 1278569, 1471858];
const R3EMH8I_MISSES = [3400092, 2938724, 5117752];

/** A fresh, migrated DO per test name. */
function withSql<R>(name: string, fn: (sql: SqlStorage, storage: DurableObjectStorage) => R): Promise<R> {
  return runInDurableObject(trainerFor(env, name), (_i: Trainer, state) => fn(state.storage.sql, state.storage));
}

function ingest(storage: DurableObjectStorage, payload: IngestPayload): IngestSummary {
  return storage.transactionSync(() => ingestRun(storage.sql, payload));
}

function rows(sql: SqlStorage, query: string, ...params: unknown[]): Record<string, SqlStorageValue>[] {
  return sql.exec(query, ...params).toArray();
}

function snapshot(sql: SqlStorage) {
  return Object.fromEntries(
    ['runs', 'puzzles', 'puzzle_themes', 'run_puzzles', 'cards', 'reviews'].map((t) => [t, rows(sql, `SELECT * FROM ${t} ORDER BY 1, 2`)]),
  );
}

function card(sql: SqlStorage, puzzleId: number) {
  const row = sql.exec<{ fsrs: string; due: string; created_at: string }>('SELECT fsrs, due, created_at FROM cards WHERE puzzle_id = ?', puzzleId).one();
  return { ...row, fsrs: JSON.parse(row.fsrs) as { fsrs_lib: string; params_version: number; card: Record<string, unknown> } };
}

/** The later fixture run (3EMh8i), with an extra problem copied from etVUz. */
function laterRunWith(puzzleId: number, isPassed: boolean): IngestPayload {
  const payload = loadRunPayload('3EMh8i');
  const from = loadRunPayload('etVUz');
  const problem = from.view.problems.find((p) => p.problemId === puzzleId)!;
  payload.view.problems.push({ ...problem, isPassed });
  const obj = from.puzzles.find((p) => p.id === puzzleId);
  if (obj) payload.puzzles.push(obj);
  return payload;
}

describe('validateIngestPayload', () => {
  it('accepts both real fixture runs', () => {
    expect(validateIngestPayload(loadRunPayload('etVUz')).ok).toBe(true);
    expect(validateIngestPayload(loadRunPayload('3EMh8i')).ok).toBe(true);
  });

  it('rejects a non-object', () => {
    expect(validateIngestPayload('nope')).toEqual({ ok: false, error: 'payload must be an object' });
  });

  it.each([
    ['missing shortUuid', (p: any) => delete p.run.shortUuid, /shortUuid/],
    ['bad timestamp', (p: any) => (p.run.timestamp = 'yesterday'), /timestamp/],
    ['short uuid in place of the long one', (p: any) => (p.challengeUuid = 'etVUz'), /challengeUuid/],
    ['bad userColor', (p: any) => (p.view.problems[0].userColor = 'WHITE'), /userColor/],
    ['duplicate problem', (p: any) => p.view.problems.push(p.view.problems[0]), /twice/],
    ['puzzle object for a puzzle not in the run', (p: any) => (p.puzzles = [{ id: 5117752, puzzleObj: loadPuzzle(5117752) }]), /not in this run/],
    ['puzzle object under the wrong id', (p: any) => (p.puzzles[0].puzzleObj.id = 1), /does not match/],
  ])('rejects %s', (_name, mutate: (p: any) => unknown, message) => {
    const payload = loadRunPayload('etVUz') as unknown;
    mutate(payload);
    const result = validateIngestPayload(payload);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.error).toMatch(message);
  });
});

describe('ingestRun', () => {
  it('stores run etVUz: every puzzle, 3 cards for the 3 misses, and the enriched puzzle', async () => {
    await withSql('ingest-etvuz', (sql, storage) => {
      const summary = ingest(storage, loadRunPayload('etVUz'));
      expect(summary).toMatchObject({ shortUuid: 'etVUz', run: 'inserted', newEncounters: 18, rushReviews: [], puzzleErrors: [] });
      expect(summary.cardsCreated.sort()).toEqual([...ETVUZ_MISSES].sort());
      expect(summary.puzzlesEnriched).toEqual([1471858]);

      expect(rows(sql, 'SELECT short_uuid, challenge_uuid, played_at, type, score, longest_streak, highest_resolved_rating, time_per_puzzle, duration_s, parser_version FROM runs')).toEqual([
        {
          short_uuid: 'etVUz',
          challenge_uuid: '98ef43a0-f271-11f1-914e-0fc49f0c8f19',
          played_at: '2026-12-07T19:08:33Z',
          type: 'PUZZLE_RUSH_TYPE_THREE_MINUTES',
          score: 15,
          longest_streak: 14,
          highest_resolved_rating: 1284,
          time_per_puzzle: 9,
          duration_s: 158,
          parser_version: PARSER_VERSION,
        },
      ]);
      expect(rows(sql, 'SELECT count(*) AS n, sum(1 - is_passed) AS missed FROM run_puzzles')).toEqual([{ n: 18, missed: 3 }]);
      expect(rows(sql, 'SELECT count(*) AS n FROM puzzles')).toEqual([{ n: 18 }]);
      expect(rows(sql, 'SELECT position, puzzle_id FROM run_puzzles ORDER BY position LIMIT 2')).toEqual([
        { position: 0, puzzle_id: 1740758 },
        { position: 1, puzzle_id: 2616364 },
      ]);

      // The enriched puzzle: §4.4's canonical example.
      const p = rows(sql, 'SELECT * FROM puzzles WHERE puzzle_id = 1471858')[0]!;
      expect(p).toMatchObject({
        rating: 1349,
        initial_fen: '2Q2rk1/5ppp/p7/1p6/3bq3/7P/bP3PP1/2R1R1K1 b - - 0 1',
        user_color: 'white',
        setup_move_uci: 'e4d5',
        solution_uci: '["c8f8","g8f8","c1c8","d5d8","c8d8"]',
        tcn_move_list: 'CJ69!9c6J767',
        cc_goal: 'Checkmate',
        target_seconds: 36,
        parser_version: PARSER_VERSION,
      });
      expect(p.enriched_at).toMatch(/Z$/);
      expect(JSON.parse(p.raw_json as string)).toEqual(loadPuzzle(1471858));
      // Chess.com's themes, then the Lichess tagger's (plan 3.4): no backRankMate there (see tags.test.ts).
      expect(rows(sql, 'SELECT theme, source FROM puzzle_themes ORDER BY source, theme')).toEqual([
        { theme: 'BackRankMate', source: 'chesscom' },
        { theme: 'MateIn3Plus', source: 'chesscom' },
        ...['attraction', 'long', 'mate', 'mateIn3', 'sacrifice'].map((theme) => ({ theme, source: 'lichess' })),
      ]);

      // A puzzle with no object yet keeps the run's fields and waits for enrichment.
      expect(rows(sql, 'SELECT rating, initial_fen, user_color, pgn, enriched_at FROM puzzles WHERE puzzle_id = 2551972')).toEqual([
        { rating: 1241, initial_fen: '2kr3r/pp1n2p1/2pRqp2/7p/2P2B2/1P3Q2/P3B1P1/6K1 b - -', user_color: 'white', pgn: null, enriched_at: null },
      ]);

      // New cards: FSRS state New, due when the run was played, created at that time.
      const c = card(sql, 1471858);
      expect(c.due).toBe('2026-12-07T19:08:33Z');
      expect(c.created_at).toBe('2026-12-07T19:08:33Z');
      expect(c.fsrs).toMatchObject({ fsrs_lib: expect.stringMatching(/^ts-fsrs@\d/), params_version: 1, card: { state: 0, reps: 0, lapses: 0 } });
    });
  });

  it('re-ingesting the same payload changes nothing', async () => {
    await withSql('ingest-idempotent', (sql, storage) => {
      ingest(storage, loadRunPayload('etVUz'));
      ingest(storage, laterRunWith(1471858, true));
      const before = snapshot(sql);
      expect(ingest(storage, loadRunPayload('etVUz'))).toEqual({
        shortUuid: 'etVUz', run: 'unchanged', newEncounters: 0, unfinished: [], cardsCreated: [], rushReviews: [], puzzlesEnriched: [], puzzleErrors: [], tagErrors: [],
      });
      expect(ingest(storage, laterRunWith(1471858, true))).toMatchObject({ run: 'unchanged', newEncounters: 0, rushReviews: [], cardsCreated: [] });
      expect(snapshot(sql)).toEqual(before);
    });
  });

  it('a later run that passes a carded puzzle adds a Good review and advances the card', async () => {
    await withSql('ingest-good', (sql, storage) => {
      ingest(storage, loadRunPayload('etVUz'));
      const summary = ingest(storage, laterRunWith(1471858, true));
      expect(summary.rushReviews).toEqual([{ puzzleId: 1471858, rating: 'good', applied: true }]);
      expect(summary.cardsCreated.sort()).toEqual([...R3EMH8I_MISSES].sort());
      expect(summary.puzzlesEnriched).toEqual([5117752]);

      expect(rows(sql, 'SELECT puzzle_id, reviewed_at, rating, source, short_uuid, solve_ms, correct FROM reviews')).toEqual([
        { puzzle_id: 1471858, reviewed_at: '2026-12-08T12:28:47Z', rating: 3, source: 'rush', short_uuid: '3EMh8i', solve_ms: null, correct: 1 },
      ]);
      const c = card(sql, 1471858);
      expect(c.fsrs.card).toMatchObject({ reps: 1, lapses: 0, last_review: '2026-12-08T12:28:47Z' });
      expect(c.due > '2026-12-08T12:28:47Z').toBe(true);
      expect(c.created_at).toBe('2026-12-07T19:08:33Z');
    });
  });

  it('a later run that misses a carded puzzle again adds an Again review', async () => {
    await withSql('ingest-again', (sql, storage) => {
      ingest(storage, loadRunPayload('etVUz'));
      expect(ingest(storage, laterRunWith(2551972, false)).rushReviews).toEqual([{ puzzleId: 2551972, rating: 'again', applied: true }]);
      expect(rows(sql, 'SELECT rating, correct FROM reviews')).toEqual([{ rating: 1, correct: 0 }]);
      expect(card(sql, 2551972).fsrs.card).toMatchObject({ reps: 1, last_review: '2026-12-08T12:28:47Z' });
    });
  });

  it('a pass on a puzzle with no card is only a statistic', async () => {
    await withSql('ingest-pass-no-card', (sql, storage) => {
      ingest(storage, loadRunPayload('etVUz'));
      const summary = ingest(storage, laterRunWith(1740758, true)); // passed in etVUz too
      expect(summary.rushReviews).toEqual([]);
      expect(rows(sql, 'SELECT count(*) AS n FROM cards WHERE puzzle_id = 1740758')).toEqual([{ n: 0 }]);
      expect(rows(sql, 'SELECT count(*) AS n FROM run_puzzles WHERE puzzle_id = 1740758')).toEqual([{ n: 2 }]);
    });
  });

  it('a late backfill of an older run is stored but not applied to the card', async () => {
    await withSql('ingest-backfill', (sql, storage) => {
      // The later run is captured first and creates the card for 1471858...
      expect(ingest(storage, laterRunWith(1471858, false)).cardsCreated).toContain(1471858);
      const before = card(sql, 1471858);
      // ...then the older run arrives, which also missed it.
      expect(ingest(storage, loadRunPayload('etVUz')).rushReviews).toEqual([{ puzzleId: 1471858, rating: 'again', applied: false }]);
      expect(rows(sql, 'SELECT short_uuid, rating FROM reviews')).toEqual([{ short_uuid: 'etVUz', rating: 1 }]);
      expect(card(sql, 1471858)).toEqual(before);
    });
  });

  it('ignores a puzzle left unfinished when time ran out: stored, but no card and no encounter', async () => {
    await withSql('ingest-unfinished', (sql, storage) => {
      const payload = loadRunPayload('etVUz');
      const last = payload.view.problems.at(-1)!; // 1471858, a miss
      last.isComplete = false;
      const summary = ingest(storage, payload);
      expect(summary).toMatchObject({ newEncounters: 17, unfinished: [1471858] });
      expect(summary.cardsCreated.sort()).toEqual([1278569, 2551972]);
      expect(rows(sql, 'SELECT count(*) AS n FROM run_puzzles WHERE puzzle_id = 1471858')).toEqual([{ n: 0 }]);
      expect(rows(sql, 'SELECT count(*) AS n FROM puzzles WHERE puzzle_id = 1471858')).toEqual([{ n: 1 }]);
      expect(rows(sql, 'SELECT max(position) AS p FROM run_puzzles')).toEqual([{ p: 16 }]);
    });
  });

  it('real run 68LKoL ended on time: its last puzzle comes back isComplete false and is not an encounter', async () => {
    await withSql('ingest-68LKoL', (sql, storage) => {
      const summary = ingest(storage, loadRunPayload('68LKoL'));
      expect(summary).toMatchObject({ newEncounters: 16, unfinished: [675258], cardsCreated: [2030814] });
      expect(rows(sql, 'SELECT count(*) AS n FROM run_puzzles WHERE puzzle_id = 675258')).toEqual([{ n: 0 }]);
      expect(rows(sql, 'SELECT count(*) AS n FROM puzzles WHERE puzzle_id = 675258')).toEqual([{ n: 1 }]);
      expect(rows(sql, 'SELECT duration_s FROM runs')).toEqual([{ duration_s: 181 }]);
    });
  });

  it('treats omitted protobuf fields as zero', async () => {
    await withSql('ingest-omitted', (sql, storage) => {
      const payload = loadRunPayload('etVUz');
      delete payload.run.result;
      delete payload.run.longestStreak;
      delete payload.view.problems[0]!.isPassed;
      ingest(storage, payload);
      expect(rows(sql, 'SELECT score, longest_streak FROM runs')).toEqual([{ score: 0, longest_streak: 0 }]);
      expect(rows(sql, 'SELECT is_passed FROM run_puzzles WHERE position = 0')).toEqual([{ is_passed: 0 }]);
    });
  });

  it('stores a puzzle object that fails to parse raw, reports it, and still ingests the run', async () => {
    await withSql('ingest-bad-puzzle', (sql, storage) => {
      const payload = loadRunPayload('etVUz');
      payload.puzzles[0]!.puzzleObj.tcnMoveList = 'CJ69!9c6J7'; // one move short of the PGN
      const summary = ingest(storage, payload);
      expect(summary.puzzlesEnriched).toEqual([]);
      expect(summary.puzzleErrors).toEqual([{ puzzleId: 1471858, error: expect.stringMatching(/Error/) }]);
      expect(summary.cardsCreated).toHaveLength(3);
      const p = rows(sql, 'SELECT raw_json, parser_version, pgn, enriched_at FROM puzzles WHERE puzzle_id = 1471858')[0]!;
      expect(p).toMatchObject({ parser_version: PARSER_VERSION, pgn: null, enriched_at: null });
      expect(JSON.parse(p.raw_json as string).tcnMoveList).toBe('CJ69!9c6J7');
    });
  });

  it('refreshes live counters when a newer puzzle object arrives', async () => {
    await withSql('ingest-counters', (sql, storage) => {
      ingest(storage, loadRunPayload('etVUz'));
      const payload = loadRunPayload('etVUz');
      payload.puzzles[0]!.puzzleObj.passRate = 70.3;
      payload.puzzles[0]!.puzzleObj.attemptCount = 23100;
      const summary = ingest(storage, payload);
      expect(summary).toMatchObject({ run: 'unchanged', newEncounters: 0, puzzlesEnriched: [1471858] });
      expect(rows(sql, 'SELECT pass_rate, attempt_count FROM puzzles WHERE puzzle_id = 1471858')).toEqual([{ pass_rate: 70.3, attempt_count: 23100 }]);
    });
  });
});

describe('Trainer.ingest (RPC)', () => {
  it('ingests a valid payload and returns the summary', async () => {
    const result = await trainerFor(env, 'rpc-ingest').ingest(loadRunPayload('etVUz'));
    expect(result).toMatchObject({ ok: true, summary: { run: 'inserted', newEncounters: 18 } });
  });

  it('rejects a malformed payload without writing anything', async () => {
    const stub = trainerFor(env, 'rpc-ingest-bad');
    expect(await stub.ingest({ run: {} })).toMatchObject({ ok: false, error: 'bad_payload' });
    await runInDurableObject(stub, (_i: Trainer, state) => {
      expect(state.storage.sql.exec('SELECT count(*) AS n FROM runs').one()).toEqual({ n: 0 });
    });
  });
});
