/**
 * Upgrades from every released database (spec §11.6, plan U.2). Each file in
 * fixtures/db/ is the export of a release's DO built from the §9 fixtures by
 * `pnpm fixture:db`. The test rebuilds that DO at its own schema version,
 * runs the current migrations, and checks that nothing was lost or changed.
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { trainerFor } from '../src/index.ts';
import { readSchemaVersion, runMigrations } from '../src/migrations.ts';
import { dueQueue, readSettings } from '../src/review.ts';
import { MIGRATIONS } from '../src/schema.ts';
import { themeStats } from '../src/stats.ts';
import type { Trainer } from '../src/trainer.ts';
import rootPackage from '../../package.json' with { type: 'json' };

type Row = Record<string, string | number | null>;
interface FixtureDb {
  appVersion: string;
  schemaVersion: number;
  export: { tables: Record<string, Row[]> };
  stats: { now: string; totals: Record<string, unknown> };
}

const FIXTURES = import.meta.glob<FixtureDb>('../../fixtures/db/*.json', { eager: true, import: 'default' });
const fixtures = Object.values(FIXTURES);

/** Parents before children: DO SQLite enforces foreign keys. */
const TABLE_ORDER = ['runs', 'puzzles', 'puzzle_themes', 'run_puzzles', 'cards', 'reviews', 'practice_attempts', 'drill_results', '_meta'];

function load(sql: SqlStorage, tables: Record<string, Row[]>): void {
  for (const table of TABLE_ORDER) {
    for (const row of tables[table] ?? []) {
      const cols = Object.keys(row);
      sql.exec(`INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...cols.map((c) => row[c] ?? null));
    }
  }
}

const rows = (sql: SqlStorage, table: string): Row[] => sql.exec<Row>(`SELECT * FROM ${table}`).toArray();

/** `actual` holds every row of `expected`, each with at least its columns and values (later releases may add columns). */
function expectRowsKept(actual: Row[], expected: Row[]): void {
  expect(actual).toHaveLength(expected.length);
  expect(actual).toEqual(expect.arrayContaining(expected.map((r) => expect.objectContaining(r))));
}

describe('upgrade from every released database (spec §11.6)', () => {
  it('has a fixture database for the current release', () => {
    // Make it with `pnpm fixture:db` when bumping the version, before tagging.
    expect(fixtures.map((f) => f.appVersion)).toContain(rootPackage.version);
  });

  it.each(fixtures.map((f) => [f.appVersion, f] as const))('v%s upgrades to the current schema', async (appVersion, fixture) => {
    await runInDurableObject(trainerFor(env, `upgrade-${appVersion}`), async (_i: Trainer, state) => {
      await state.storage.deleteAll();
      const sql = state.storage.sql;

      // The release's schema, then its data.
      expect(await runMigrations(state.storage, MIGRATIONS.slice(0, fixture.schemaVersion))).toMatchObject({ ok: true, version: fixture.schemaVersion });
      load(sql, fixture.export.tables);

      // Upgrade.
      expect(await runMigrations(state.storage, MIGRATIONS)).toEqual({ ok: true, version: MIGRATIONS.length, latest: MIGRATIONS.length });
      expect(readSchemaVersion(sql)).toBe(MIGRATIONS.length);

      // Every row kept as it was: runs, puzzles, themes, encounters, cards (FSRS state and due), reviews.
      for (const table of TABLE_ORDER.filter((t) => t !== '_meta')) expectRowsKept(rows(sql, table), fixture.export.tables[table] ?? []);
      const settings = Object.fromEntries((fixture.export.tables._meta ?? []).filter((r) => String(r.key).startsWith('setting_')).map((r) => [r.key, r.value]));
      for (const [key, value] of Object.entries(settings)) {
        expect(sql.exec<{ value: string }>('SELECT value FROM _meta WHERE key = ?', key).one().value).toBe(value);
      }

      // The current code reads it: settings, the due queue and the stats it served.
      expect(readSettings(sql)).toMatchObject({
        ...(settings.setting_new_cards_per_day ? { newCardsPerDay: Number(settings.setting_new_cards_per_day) } : {}),
        ...(settings.setting_easy_under_sec ? { easyUnderSec: Number(settings.setting_easy_under_sec) } : {}),
        ...(settings.setting_hard_over_sec ? { hardOverSec: Number(settings.setting_hard_over_sec) } : {}),
      });
      const stats = themeStats(sql, { now: new Date(fixture.stats.now), timeZone: 'UTC', minSeen: 5, weeks: 12, recentDays: 30 });
      const { runs, seen, missed, cards, due, untaggedSeen } = fixture.stats.totals;
      expect(stats.totals).toMatchObject({ runs, seen, missed, cards, due, untaggedSeen });

      // A month on, every card with its puzzle page is due (none are suspended in the fixtures).
      const later = new Date(Date.parse(fixture.stats.now) + 30 * 86_400_000);
      const playable = (fixture.export.tables.cards ?? [])
        .filter((c) => (fixture.export.tables.puzzles ?? []).some((p) => p.puzzle_id === c.puzzle_id && p.solution_uci))
        .map((c) => c.puzzle_id);
      const queue = dueQueue(sql, { now: later, timeZone: 'UTC', limit: 100 });
      expect(queue.cards.map((c) => c.puzzleId).sort()).toEqual([...playable].sort());
    });
  });
});
