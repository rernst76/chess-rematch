import { describe, expect, it } from 'vitest';
import { env, exports } from 'cloudflare:workers';
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { trainerFor } from '../src/index.ts';
import { bookmarkKey, readMeta, runMigrations, type Migration } from '../src/migrations.ts';
import type { Trainer } from '../src/trainer.ts';

type Storage = DurableObjectStorage;

/**
 * Await an RPC call that should fail and return its error. Handing the RPC
 * promise straight to `expect().rejects` leaves workerd reporting an
 * unhandled rejection, so catch it here first.
 */
async function rpcError(call: () => Promise<unknown>): Promise<unknown> {
  try {
    await call();
  } catch (e) {
    return e;
  }
  throw new Error('expected the RPC call to fail');
}

/**
 * Run `fn` against an empty DO's storage (each test name gets its own object).
 * The constructor has already applied the real migrations, so wipe them first.
 */
async function withStorage<R>(name: string, fn: (storage: Storage) => Promise<R> | R): Promise<R> {
  return runInDurableObject(trainerFor(env, name), async (_i: Trainer, state) => {
    await state.storage.deleteAll();
    return fn(state.storage);
  });
}

function setStoredVersion(storage: Storage, value: string): void {
  storage.sql.exec('CREATE TABLE IF NOT EXISTS _meta (key TEXT PRIMARY KEY, value TEXT)');
  storage.sql.exec("INSERT OR REPLACE INTO _meta VALUES ('schema_version', ?)", value);
}

function tableExists(storage: Storage, table: string): boolean {
  return storage.sql.exec("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?", table).toArray().length > 0;
}

function counting(version: number, table: string, calls: Record<number, number>): Migration {
  return {
    version,
    name: `create ${table}`,
    up(sql) {
      calls[version] = (calls[version] ?? 0) + 1;
      sql.exec(`CREATE TABLE ${table} (x INTEGER)`);
    },
  };
}

describe('runMigrations', () => {
  it('applies every migration to a fresh object, records the version and a bookmark', async () => {
    await withStorage('fresh', async (storage) => {
      const calls: Record<number, number> = {};
      const state = await runMigrations(storage, [counting(1, 'a', calls), counting(2, 'b', calls)]);
      expect(state).toEqual({ ok: true, version: 2, latest: 2 });
      expect(tableExists(storage, 'a') && tableExists(storage, 'b')).toBe(true);
      expect(readMeta(storage.sql, 'schema_version')).toBe('2');
      expect(readMeta(storage.sql, bookmarkKey(2))).toEqual(expect.any(String));
      expect(calls).toEqual({ 1: 1, 2: 1 });
    });
  });

  it('does nothing when already current', async () => {
    await withStorage('current', async (storage) => {
      const calls: Record<number, number> = {};
      const migrations = [counting(1, 'a', calls)];
      await runMigrations(storage, migrations);
      storage.sql.exec("DELETE FROM _meta WHERE key = ?", bookmarkKey(1));
      expect(await runMigrations(storage, migrations)).toEqual({ ok: true, version: 1, latest: 1 });
      expect(calls).toEqual({ 1: 1 });
      expect(readMeta(storage.sql, bookmarkKey(1))).toBeNull(); // no new bookmark when nothing to do
    });
  });

  it('only applies pending migrations', async () => {
    await withStorage('pending', async (storage) => {
      const calls: Record<number, number> = {};
      await runMigrations(storage, [counting(1, 'a', calls)]);
      expect(await runMigrations(storage, [counting(1, 'a', calls), counting(2, 'b', calls)])).toEqual({
        ok: true,
        version: 2,
        latest: 2,
      });
      expect(calls).toEqual({ 1: 1, 2: 1 });
    });
  });

  it('rolls back a failing migration completely and keeps earlier ones', async () => {
    await withStorage('failing', async (storage) => {
      const calls: Record<number, number> = {};
      const broken: Migration = {
        version: 2,
        name: 'broken',
        up(sql) {
          sql.exec('CREATE TABLE half (x INTEGER)');
          sql.exec('INSERT INTO a VALUES (1)');
          throw new Error('boom');
        },
      };
      const state = await runMigrations(storage, [counting(1, 'a', calls), broken]);
      expect(state).toMatchObject({ ok: false, version: 1, latest: 2, failedVersion: 2 });
      expect(state.ok ? '' : state.error).toContain('boom');
      expect(tableExists(storage, 'half')).toBe(false);
      expect(storage.sql.exec('SELECT count(*) AS n FROM a').one()).toEqual({ n: 0 });
      expect(readMeta(storage.sql, 'schema_version')).toBe('1');

      // A fixed release picks up where it stopped.
      expect(await runMigrations(storage, [counting(1, 'a', calls), counting(2, 'half', calls)])).toEqual({
        ok: true,
        version: 2,
        latest: 2,
      });
      expect(calls).toEqual({ 1: 1, 2: 1 });
    });
  });

  it('accepts a schema newer than the code (rolled-back deploy)', async () => {
    await withStorage('ahead', async (storage) => {
      setStoredVersion(storage, '5');
      expect(await runMigrations(storage, [counting(1, 'a', {})])).toEqual({ ok: true, version: 5, latest: 1 });
      expect(tableExists(storage, 'a')).toBe(false);
    });
  });

  it('fails on a corrupt stored version instead of guessing', async () => {
    await withStorage('corrupt', async (storage) => {
      setStoredVersion(storage, 'v1');
      const state = await runMigrations(storage, [counting(1, 'a', {})]);
      expect(state).toMatchObject({ ok: false, version: null, failedVersion: null });
      expect(state.ok ? '' : state.error).toMatch(/corrupt/);
      expect(tableExists(storage, 'a')).toBe(false);
    });
  });

  it('rejects a migration list with gaps or out of order', async () => {
    await withStorage('gaps', async (storage) => {
      const state = await runMigrations(storage, [counting(1, 'a', {}), counting(3, 'c', {})]);
      expect(state).toMatchObject({ ok: false });
      expect(tableExists(storage, 'a')).toBe(false);
    });
  });
});

describe('Trainer + Worker', () => {
  it('a broken DO serves 503 on /api/* but still answers /api/version', async () => {
    const stub = trainerFor(env); // the 'owner' object the Worker routes to
    await runInDurableObject(stub, (_i: Trainer, state) => {
      state.storage.sql.exec("INSERT OR REPLACE INTO _meta VALUES ('schema_version', 'garbage')");
    });
    await evictDurableObject(stub); // next request re-runs the constructor

    const health = await exports.default.fetch('https://rematch.test/api/health');
    expect(health.status).toBe(503);
    expect(await health.json()).toMatchObject({ error: 'migration_failed', version: null });

    const version = await exports.default.fetch('https://rematch.test/api/version');
    expect(version.status).toBe(200);
  });

  it('restore refuses a version with no bookmark', async () => {
    expect(String(await rpcError(() => trainerFor(env, 'restore-missing').restoreBeforeMigration(7)))).toMatch(/no pre-migration bookmark/);
  });

  it('restore reaches the PITR call (local workerd has no PITR, so it stops there)', async () => {
    const stub = trainerFor(env, 'restore-local');
    await runInDurableObject(stub, async (_i: Trainer, state) => {
      state.storage.sql.exec("INSERT OR REPLACE INTO _meta VALUES (?, ?)", bookmarkKey(1), await state.storage.getCurrentBookmark());
    });
    expect(String(await rpcError(() => stub.restoreBeforeMigration(1)))).toMatch(/point-in-time recovery/);
  });
});
