import { describe, expect, it } from 'vitest';
import { env, exports } from 'cloudflare:workers';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { parsePuzzle } from '@rematch/shared';
import { trainerFor } from '../src/index.ts';
import { ingestRun } from '../src/ingest.ts';
import { readMeta, writeMeta } from '../src/migrations.ts';
import { PAIRING_HASH_KEY } from '../src/pairing.ts';
import {
  lichessTags,
  needsRetag,
  RETAG_CURSOR_KEY,
  retagBatch,
  solverCp,
  TAGGER_VERSION,
  TAGGER_VERSION_KEY,
  writeLichessTags,
} from '../src/tags.ts';
import type { Trainer } from '../src/trainer.ts';
import { loadPuzzle, loadRunPayload } from './fixtures.ts';
import { NIGHTLY_MS } from '../src/health.ts';

// Recorded output of the ported tagger, checked against the Python original (lichess-puzzler
// tagger at 8e24b6d, python-chess 1.3.0) on 2026-12-10.
const TAGS_1471858 = ['mateIn3', 'mate', 'attraction', 'sacrifice', 'long'];
const TAGS_5117752 = ['crushing', 'skewer', 'short'];

const parsed = (id: number) => parsePuzzle(loadPuzzle(id));

function withSql<R>(name: string, fn: (sql: SqlStorage, storage: DurableObjectStorage) => R): Promise<R> {
  return runInDurableObject(trainerFor(env, name), (_i: Trainer, state) => fn(state.storage.sql, state.storage));
}

/** Both fixture runs: every puzzle row, with puzzle objects for 1471858 (etVUz) and 5117752 (3EMh8i). */
function ingestFixtures(storage: DurableObjectStorage): void {
  storage.transactionSync(() => {
    ingestRun(storage.sql, loadRunPayload('etVUz'));
    ingestRun(storage.sql, loadRunPayload('3EMh8i'));
  });
}

const lichessRows = (sql: SqlStorage) =>
  sql
    .exec<{ puzzle_id: number; theme: string }>("SELECT puzzle_id, theme FROM puzzle_themes WHERE source = 'lichess' ORDER BY puzzle_id, theme")
    .toArray()
    .map((r) => `${r.puzzle_id}:${r.theme}`);

const expectedRows = [
  ...[...TAGS_1471858].sort().map((t) => `1471858:${t}`),
  ...[...TAGS_5117752].sort().map((t) => `5117752:${t}`),
];

describe('solverCp: Chess.com eval of the solver’s first move, turned to the solver’s side', () => {
  it('1471858 (White solves): Qxf8+ is M5', () => {
    expect(solverCp(parsed(1471858))).toEqual({ mate: 5 });
  });

  it('5117752 (Black solves): Qh1+ is -7.28 from White’s side, so +728 for the solver', () => {
    expect(solverCp(parsed(5117752))).toBe(728);
  });

  it('is null when the PGN has no evaluation for that move', () => {
    const obj = loadPuzzle(5117752);
    obj.pgn = obj.pgn!.replace('{ Qh1+: -7.28, Qc4+: 4.4 } ', '');
    expect(solverCp(parsePuzzle(obj))).toBeNull();
  });
});

describe('lichessTags on the real fixtures', () => {
  it('1471858: a mate in 3 with a sacrifice; Lichess does not call it a back-rank mate', () => {
    // Chess.com says MateIn3Plus, BackRankMate. Lichess's backRankMate needs the king's own pieces on
    // all three squares in front of it; here e7 is empty (covered by White's e1 rook), so it says no.
    expect(lichessTags(parsed(1471858))).toEqual(TAGS_1471858);
  });

  it('5117752: agrees with Chess.com on the skewer', () => {
    // Chess.com says EndgameTactics, Skewer.
    expect(lichessTags(parsed(5117752))).toEqual(TAGS_5117752);
  });

  it('leaves out crushing/advantage/equality when the evaluation is unknown', () => {
    const obj = loadPuzzle(5117752);
    obj.pgn = obj.pgn!.replace('{ Qh1+: -7.28, Qc4+: 4.4 } ', '');
    expect(lichessTags(parsePuzzle(obj))).toEqual(['skewer', 'short']);
  });
});

describe('writeLichessTags', () => {
  it('replaces only that puzzle’s lichess rows', async () => {
    await withSql('tags-write', (sql, storage) => {
      ingestFixtures(storage);
      sql.exec("INSERT INTO puzzle_themes (puzzle_id, theme, source) VALUES (1471858, 'fork', 'lichess')");
      expect(writeLichessTags(sql, 1471858, parsed(1471858))).toEqual({ ok: true, tags: TAGS_1471858 });
      expect(lichessRows(sql)).toEqual(expectedRows);
      expect(sql.exec("SELECT count(*) AS n FROM puzzle_themes WHERE source = 'chesscom'").one().n).toBe(4);
    });
  });
});

describe('re-tagging after a TAGGER_VERSION change (spec §11.3)', () => {
  it('needsRetag: nothing to do on a new instance, so the version is just recorded', async () => {
    await withSql('tags-needs-empty', (sql) => {
      writeMeta(sql, TAGGER_VERSION_KEY, '0');
      expect(needsRetag(sql)).toBe(false);
      expect(readMeta(sql, TAGGER_VERSION_KEY)).toBe(String(TAGGER_VERSION));
    });
  });

  it('retagBatch walks the stored puzzles in batches from raw_json, then records the version', async () => {
    await withSql('tags-batches', (sql, storage) => {
      ingestFixtures(storage);
      sql.exec("DELETE FROM puzzle_themes WHERE source = 'lichess'");
      writeMeta(sql, TAGGER_VERSION_KEY, '0');
      expect(needsRetag(sql)).toBe(true);

      expect(retagBatch(sql, 1)).toEqual({ tagged: 1, failed: [], done: false });
      expect(readMeta(sql, RETAG_CURSOR_KEY)).toBe('1471858');
      expect(retagBatch(sql, 1)).toEqual({ tagged: 1, failed: [], done: false });
      expect(retagBatch(sql, 1)).toEqual({ tagged: 0, failed: [], done: true });
      expect(readMeta(sql, RETAG_CURSOR_KEY)).toBeNull();
      expect(readMeta(sql, TAGGER_VERSION_KEY)).toBe(String(TAGGER_VERSION));
      expect(lichessRows(sql)).toEqual(expectedRows);
    });
  });

  it('drops the old tags of a puzzle whose raw_json no longer parses', async () => {
    await withSql('tags-parse-fail', (sql, storage) => {
      ingestFixtures(storage);
      // As if a parser change now rejected it: a signed-out page object has no moves.
      const { pgn: _pgn, tcnMoveList: _tcn, ...signedOut } = loadPuzzle(5117752);
      sql.exec('UPDATE puzzles SET raw_json = ? WHERE puzzle_id = 5117752', JSON.stringify(signedOut));
      writeMeta(sql, TAGGER_VERSION_KEY, '0');

      const summary = retagBatch(sql);
      expect(summary).toMatchObject({ tagged: 1, done: true, failed: [{ puzzleId: 5117752, error: expect.stringMatching(/^PuzzleParseError/) }] });
      expect(lichessRows(sql)).toEqual([...TAGS_1471858].sort().map((t) => `1471858:${t}`));
      // Chess.com's rows are the parser's business (rebuilt from raw_json, spec §11.3), not the tagger's.
      expect(sql.exec("SELECT count(*) AS n FROM puzzle_themes WHERE puzzle_id = 5117752 AND source = 'chesscom'").one().n).toBe(2);
    });
  });

  it('the alarm re-tags, then goes back to the nightly schedule', async () => {
    const stub = trainerFor(env, 'tags-alarm');
    await runInDurableObject(stub, (_i: Trainer, state) => {
      ingestFixtures(state.storage);
      state.storage.sql.exec("DELETE FROM puzzle_themes WHERE source = 'lichess'");
      writeMeta(state.storage.sql, TAGGER_VERSION_KEY, '0');
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await runInDurableObject(stub, async (_i: Trainer, state) => {
      expect(lichessRows(state.storage.sql)).toEqual(expectedRows);
      expect(readMeta(state.storage.sql, TAGGER_VERSION_KEY)).toBe(String(TAGGER_VERSION));
      expect(await state.storage.getAlarm()).toBeGreaterThan(Date.now() + NIGHTLY_MS - 60_000);
    });
  });
});

describe('POST /api/admin/retag', () => {
  it('needs pairing, and re-tags everything with force', async () => {
    expect((await exports.default.fetch(new Request('https://rematch.test/api/admin/retag', { method: 'POST' }))).status).toBe(401);

    const stub = trainerFor(env);
    await runInDurableObject(stub, (_i: Trainer, state) => {
      state.storage.sql.exec('DELETE FROM _meta WHERE key = ?', PAIRING_HASH_KEY);
      ingestFixtures(state.storage);
      state.storage.sql.exec("DELETE FROM puzzle_themes WHERE source = 'lichess'");
    });
    const { secret } = await (await exports.default.fetch(new Request('https://rematch.test/api/setup', { method: 'POST' }))).json<{ secret: string }>();
    const res = await exports.default.fetch(
      new Request('https://rematch.test/api/admin/retag', {
        method: 'POST',
        headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true }),
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, summary: { tagged: 2, failed: [], done: true } });
    await runInDurableObject(stub, (_i: Trainer, state) => {
      expect(lichessRows(state.storage.sql)).toEqual(expectedRows);
    });
  });
});
