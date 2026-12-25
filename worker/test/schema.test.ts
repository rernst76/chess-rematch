import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { trainerFor } from '../src/index.ts';
import { bookmarkKey, readMeta } from '../src/migrations.ts';
import type { Trainer } from '../src/trainer.ts';

/** Run `fn` against a Trainer DO that the constructor has migrated to the latest schema. */
async function withSql<R>(name: string, fn: (sql: SqlStorage) => R): Promise<R> {
  return runInDurableObject(trainerFor(env, name), (_i: Trainer, state) => fn(state.storage.sql));
}

function columns(sql: SqlStorage, table: string): string[] {
  return sql.exec<{ name: string }>('SELECT name FROM pragma_table_info(?)', table).toArray().map((r) => r.name);
}

function failure(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    return String(e);
  }
  throw new Error('expected the statement to fail');
}

// The §5 query, verbatim.
const MISS_RATE_BY_THEME = `
SELECT t.theme, COUNT(*) AS seen, SUM(1 - rp.is_passed) AS missed,
       ROUND(1.0 * SUM(1 - rp.is_passed) / COUNT(*), 3) AS miss_rate
FROM run_puzzles rp JOIN puzzle_themes t USING (puzzle_id)
GROUP BY t.theme HAVING seen >= 5 ORDER BY miss_rate DESC`;

describe('migrations v1 (§5 schema), v2 (practice, §6.5) and v3 (drill side)', () => {
  it('creates every §5 table on a fresh object and records the latest version with a bookmark', async () => {
    await withSql('v1-tables', (sql) => {
      const tables = sql
        .exec<{ name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\' AND name NOT LIKE 'sqlite%' ORDER BY name")
        .toArray()
        .map((r) => r.name);
      expect(tables).toEqual(['_meta', 'cards', 'drill_results', 'practice_attempts', 'puzzle_themes', 'puzzles', 'reviews', 'run_puzzles', 'runs']);
      expect(readMeta(sql, 'schema_version')).toBe('3');
      // One bookmark, from before the first pending migration, stored under the target version.
      expect(readMeta(sql, bookmarkKey(3))).toEqual(expect.any(String));
    });
  });

  it('has the columns ingest and reprocessing rely on', async () => {
    await withSql('v1-columns', (sql) => {
      expect(columns(sql, 'runs')).toEqual(expect.arrayContaining(['short_uuid', 'challenge_uuid', 'raw_json', 'parser_version', 'captured_at']));
      expect(columns(sql, 'puzzles')).toEqual(
        expect.arrayContaining(['puzzle_id', 'initial_fen', 'user_color', 'setup_move_uci', 'solution_uci', 'pgn', 'tcn_move_list', 'cc_goal', 'raw_json', 'parser_version', 'enriched_at']),
      );
      expect(columns(sql, 'reviews')).toEqual(expect.arrayContaining(['puzzle_id', 'rating', 'source', 'short_uuid', 'solve_ms']));
      const indexes = sql.exec<{ name: string }>("SELECT name FROM sqlite_schema WHERE type = 'index' AND sql IS NOT NULL ORDER BY name").toArray();
      expect(indexes.map((r) => r.name)).toEqual(['cards_due', 'practice_attempts_mode', 'run_puzzles_puzzle']);
      expect(columns(sql, 'practice_attempts')).toEqual(
        expect.arrayContaining(['puzzle_id', 'mode', 'attempted_at', 'correct', 'solve_ms', 'first_wrong_move_uci', 'peeks', 'notation_errors']),
      );
      expect(columns(sql, 'drill_results')).toEqual(expect.arrayContaining(['kind', 'finished_at', 'correct', 'total', 'ms', 'side']));
    });
  });

  it('fills defaults: captured_at as ISO-8601 UTC, card source and suspended, review source', async () => {
    await withSql('v1-defaults', (sql) => {
      sql.exec("INSERT INTO runs (short_uuid) VALUES ('r1')");
      sql.exec('INSERT INTO puzzles (puzzle_id) VALUES (1)');
      sql.exec('INSERT INTO cards (puzzle_id) VALUES (1)');
      sql.exec('INSERT INTO reviews (puzzle_id, rating) VALUES (1, 3)');
      expect(sql.exec<{ captured_at: string }>('SELECT captured_at FROM runs').one().captured_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
      expect(sql.exec('SELECT source, suspended FROM cards').one()).toEqual({ source: 'rush_miss', suspended: 0 });
      expect(sql.exec('SELECT source FROM reviews').one()).toEqual({ source: 'pwa' });
    });
  });

  it('enforces foreign keys: children need their parents first', async () => {
    await withSql('v1-fk', (sql) => {
      expect(failure(() => sql.exec("INSERT INTO run_puzzles VALUES ('nope', 1, 0, 0)"))).toMatch(/FOREIGN KEY/);
      expect(failure(() => sql.exec('INSERT INTO cards (puzzle_id) VALUES (99)'))).toMatch(/FOREIGN KEY/);
      sql.exec('INSERT INTO puzzles (puzzle_id) VALUES (99)');
      expect(failure(() => sql.exec('INSERT INTO reviews (puzzle_id, rating) VALUES (99, 1)'))).toMatch(/FOREIGN KEY/);
    });
  });

  it('allows one rush review per run and puzzle, and any number of PWA reviews', async () => {
    await withSql('v1-reviews', (sql) => {
      sql.exec("INSERT INTO runs (short_uuid) VALUES ('r1')");
      sql.exec('INSERT INTO puzzles (puzzle_id) VALUES (1)');
      sql.exec('INSERT INTO cards (puzzle_id) VALUES (1)');
      const rush = "INSERT INTO reviews (puzzle_id, rating, source, short_uuid) VALUES (1, 3, 'rush', 'r1')";
      sql.exec(rush);
      expect(failure(() => sql.exec(rush))).toMatch(/UNIQUE/);
      sql.exec('INSERT INTO reviews (puzzle_id, rating) VALUES (1, 3)');
      sql.exec('INSERT INTO reviews (puzzle_id, rating) VALUES (1, 1)');
      expect(sql.exec('SELECT count(*) AS n FROM reviews').one()).toEqual({ n: 3 });
    });
  });

  it('runs the §5 miss-rate-by-theme query', async () => {
    await withSql('v1-miss-rate', (sql) => {
      // Two runs of five puzzles. Every puzzle is a fork; 1-3 are also mates.
      sql.exec("INSERT INTO runs (short_uuid) VALUES ('r1'), ('r2')");
      for (let id = 1; id <= 5; id++) {
        sql.exec('INSERT INTO puzzles (puzzle_id) VALUES (?)', id);
        sql.exec("INSERT INTO puzzle_themes (puzzle_id, theme) VALUES (?, 'fork')", id);
        if (id <= 3) sql.exec("INSERT INTO puzzle_themes (puzzle_id, theme) VALUES (?, 'mate')", id);
        // r1 misses puzzles 1 and 2; r2 misses puzzle 1.
        sql.exec("INSERT INTO run_puzzles VALUES ('r1', ?, ?, ?)", id, id, id <= 2 ? 0 : 1);
        sql.exec("INSERT INTO run_puzzles VALUES ('r2', ?, ?, ?)", id, id, id === 1 ? 0 : 1);
      }
      expect(sql.exec(MISS_RATE_BY_THEME).toArray()).toEqual([
        { theme: 'mate', seen: 6, missed: 3, miss_rate: 0.5 },
        { theme: 'fork', seen: 10, missed: 3, miss_rate: 0.3 },
      ]);
    });
  });
});
