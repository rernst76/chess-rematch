import { describe, expect, it } from 'vitest';
import { env, exports } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { trainerFor } from '../src/index.ts';
import { PAIRING_HASH_KEY } from '../src/pairing.ts';
import { MIGRATIONS } from '../src/schema.ts';
import { restoreSelfTest } from '../src/selftest.ts';
import type { Trainer } from '../src/trainer.ts';

type Stub = DurableObjectStub<Trainer>;

/** A stand-in for the throwaway object whose restore applies after `restartAfter` reads. */
function fakeObject(opts: { hasBookmark?: boolean; restoreOk?: boolean; restartAfter?: number; neverRestores?: boolean }) {
  let marker: string | null = null;
  let reads = 0;
  let restoring = false;
  const log: string[] = [];
  const obj = {
    selftestMark: async (m: string) => {
      marker = m;
      log.push('mark');
      return { schemaVersion: MIGRATIONS.length, hasBookmark: opts.hasBookmark ?? true };
    },
    restoreBeforeMigration: async (v: number) => {
      log.push(`restore ${v}`);
      if (opts.restoreOk === false) return { ok: false as const, error: 'restore_failed' as const, message: 'no PITR here' };
      restoring = true;
      return { ok: true as const, undoBookmark: 'undo' };
    },
    selftestRead: async () => {
      reads++;
      if (restoring && !opts.neverRestores && reads > (opts.restartAfter ?? 0)) marker = null;
      if (restoring && reads === 1) throw new Error('Durable Object reset because its code was updated'); // the restart
      return { schemaVersion: MIGRATIONS.length, marker };
    },
    selftestCleanup: async () => {
      log.push('cleanup');
    },
  };
  return { stub: obj as unknown as Stub, log };
}

describe('restore self-test (plan V.0)', () => {
  it('passes once the restarted object no longer has the marker, and always cleans up', async () => {
    const { stub, log } = fakeObject({ restartAfter: 2 });
    expect(await restoreSelfTest({ object: stub, reopen: () => stub, pollMs: 1 })).toMatchObject({ ok: true });
    expect(log).toEqual(['mark', `restore ${MIGRATIONS.length}`, 'cleanup']);
  });

  it('reports the step that failed', async () => {
    const noBookmark = fakeObject({ hasBookmark: false });
    expect(await restoreSelfTest({ object: noBookmark.stub, reopen: () => noBookmark.stub, pollMs: 1 })).toMatchObject({ ok: false, step: 'prepare' });
    expect(noBookmark.log).toEqual(['mark', 'cleanup']);

    const refused = fakeObject({ restoreOk: false });
    expect(await restoreSelfTest({ object: refused.stub, reopen: () => refused.stub, pollMs: 1 })).toMatchObject({ ok: false, step: 'restore', message: 'no PITR here' });
    expect(refused.log).toEqual(['mark', `restore ${MIGRATIONS.length}`, 'cleanup']);

    const stuck = fakeObject({ neverRestores: true });
    const result = await restoreSelfTest({ object: stuck.stub, reopen: () => stuck.stub, pollMs: 1, timeoutMs: 30 });
    expect(result).toMatchObject({ ok: false, step: 'check' });
    expect(result.ok ? '' : result.message).toMatch(/marker is still there/);
  });

  it('runs on a real throwaway object: needs pairing, stops at the restore locally, and leaves nothing behind', async () => {
    await runInDurableObject(trainerFor(env), (_i: Trainer, state) => {
      state.storage.sql.exec('DELETE FROM _meta WHERE key = ?', PAIRING_HASH_KEY);
    });
    const secret = (await (await exports.default.fetch(new Request('https://rematch.test/api/setup', { method: 'POST' }))).json<{ secret: string }>()).secret;
    const post = (auth: boolean) =>
      exports.default.fetch(new Request('https://rematch.test/api/admin/restore-selftest', { method: 'POST', headers: auth ? { Authorization: `Bearer ${secret}` } : {} }));

    expect((await post(false)).status).toBe(401);

    // Same path as the route, with a name we can look at afterwards.
    const name = 'selftest-restore-local';
    const result = await restoreSelfTest({ object: trainerFor(env, name), reopen: () => trainerFor(env, name), pollMs: 1 });
    expect(result).toMatchObject({ ok: false, step: 'restore' });
    expect(result.ok ? '' : result.message).toMatch(/point-in-time recovery/);
    await runInDurableObject(trainerFor(env, name), (_i: Trainer, state) => {
      // Deleted: no tables left (SQLite's and Cloudflare's own aside).
      const tables = state.storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table'").toArray().map((t) => t.name);
      expect(tables.filter((t) => !t.startsWith('_cf_') && !t.startsWith('sqlite_'))).toEqual([]);
    });

    const res = await post(true);
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ ok: false, step: 'restore' });
  });
});
