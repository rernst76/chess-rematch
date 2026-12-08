import { describe, expect, it } from 'vitest';
import { env, exports } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { trainerFor } from '../src/index.ts';
import { APP_VERSION } from '../src/version.ts';
import { MIGRATIONS } from '../src/schema.ts';
import type { Trainer } from '../src/trainer.ts';

describe('worker scaffold', () => {
  it('serves /api/version', async () => {
    const res = await exports.default.fetch('https://rematch.test/api/version');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ appVersion: APP_VERSION, minProtocol: 1, maxProtocol: 1 });
  });

  it('reaches a migrated Trainer DO over RPC', async () => {
    expect(await trainerFor(env).schemaVersion()).toBe(MIGRATIONS.length);
  });

  it('gives the DO SQLite storage', async () => {
    const stub = trainerFor(env, 'storage-check');
    await runInDurableObject(stub, (_instance: Trainer, state) => {
      state.storage.sql.exec('CREATE TABLE t (x INTEGER)');
      state.storage.sql.exec('INSERT INTO t VALUES (1)');
      expect(state.storage.sql.exec('SELECT count(*) AS n FROM t').one()).toEqual({ n: 1 });
    });
  });

  it('routes /api/health through the DO', async () => {
    const res = await exports.default.fetch('https://rematch.test/api/health');
    expect(await res.json()).toEqual({ ok: true, schemaVersion: MIGRATIONS.length });
  });
});
