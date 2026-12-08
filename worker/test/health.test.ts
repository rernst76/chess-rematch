import { describe, expect, it } from 'vitest';
import { env, exports } from 'cloudflare:workers';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { CAPTURE_PROTOCOL } from '@rematch/shared';
import { trainerFor } from '../src/index.ts';
import {
  captureHealth,
  CAPTURE_STALE_SINCE_KEY,
  LAST_CAPTURE_KEY,
  NIGHTLY_MS,
  nightlyCaptureCheck,
  recordCaptureContact,
  STALE_AFTER_MS,
} from '../src/health.ts';
import { readMeta, writeMeta } from '../src/migrations.ts';
import { PAIRING_HASH_KEY } from '../src/pairing.ts';
import type { Trainer } from '../src/trainer.ts';
import { loadRunPayload } from './fixtures.ts';

const T0 = new Date('2026-12-08T12:00:00Z');
const later = (ms: number) => new Date(T0.getTime() + ms);

function withSql<R>(name: string, fn: (sql: SqlStorage, state: DurableObjectState) => R | Promise<R>): Promise<R> {
  return runInDurableObject(trainerFor(env, name), (_i: Trainer, state) => fn(state.storage.sql, state));
}

describe('capture health rules', () => {
  it('is "never" before any sync, "ok" within 48 h of contact, "stale" after', async () => {
    await withSql('health-rules', (sql) => {
      expect(captureHealth(sql, T0)).toEqual({ status: 'never', lastCaptureAt: null, lastIngestAt: null, staleSince: null, checkedAt: null });
      recordCaptureContact(sql, T0);
      expect(captureHealth(sql, later(STALE_AFTER_MS))).toMatchObject({ status: 'ok', lastCaptureAt: '2026-12-08T12:00:00Z', lastIngestAt: null });
      expect(captureHealth(sql, later(STALE_AFTER_MS + 1000)).status).toBe('stale');
    });
  });

  it('records the last ingest only when a run was inserted', async () => {
    await withSql('health-ingest', (sql) => {
      recordCaptureContact(sql, T0, false);
      expect(readMeta(sql, 'last_ingest_at')).toBeNull();
      recordCaptureContact(sql, later(1000), true);
      expect(captureHealth(sql, later(1000))).toMatchObject({ lastCaptureAt: '2026-12-08T12:00:01Z', lastIngestAt: '2026-12-08T12:00:01Z' });
    });
  });

  it('the nightly check marks when capture first went stale, and the next contact clears it', async () => {
    await withSql('health-nightly', (sql) => {
      recordCaptureContact(sql, T0);
      expect(nightlyCaptureCheck(sql, later(NIGHTLY_MS))).toMatchObject({ status: 'ok', staleSince: null, checkedAt: '2026-12-09T12:00:00Z' });
      expect(nightlyCaptureCheck(sql, later(3 * NIGHTLY_MS))).toMatchObject({ status: 'stale', staleSince: '2026-12-11T12:00:00Z' });
      // A later check keeps the first stale time.
      expect(nightlyCaptureCheck(sql, later(4 * NIGHTLY_MS))).toMatchObject({ status: 'stale', staleSince: '2026-12-11T12:00:00Z' });
      recordCaptureContact(sql, later(4 * NIGHTLY_MS + 1000));
      expect(readMeta(sql, CAPTURE_STALE_SINCE_KEY)).toBeNull();
      expect(captureHealth(sql, later(4 * NIGHTLY_MS + 1000)).status).toBe('ok');
    });
  });
});

describe('nightly alarm', () => {
  it('is scheduled about a day ahead when the object first starts', async () => {
    await withSql('alarm-scheduled', async (_sql, state) => {
      const alarm = await state.storage.getAlarm();
      expect(alarm).not.toBeNull();
      expect(alarm! - Date.now()).toBeGreaterThan(NIGHTLY_MS - 60_000);
      expect(alarm! - Date.now()).toBeLessThanOrEqual(NIGHTLY_MS);
    });
  });

  it('runs the capture check and reschedules itself', async () => {
    const stub = trainerFor(env, 'alarm-runs');
    await runInDurableObject(stub, (_i: Trainer, state) => {
      writeMeta(state.storage.sql, LAST_CAPTURE_KEY, '2026-01-01T00:00:00Z'); // long ago
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await runInDurableObject(stub, async (_i: Trainer, state) => {
      expect(readMeta(state.storage.sql, CAPTURE_STALE_SINCE_KEY)).toMatch(/Z$/);
      expect(await state.storage.getAlarm()).toBeGreaterThan(Date.now() + NIGHTLY_MS - 60_000);
    });
    expect(await stub.captureHealth()).toMatchObject({ status: 'stale', lastCaptureAt: '2026-01-01T00:00:00Z' });
  });
});

describe('capture contact through the API', () => {
  it('runs/known, ingest and puzzles record contact; /api/status/capture reports it', async () => {
    await runInDurableObject(trainerFor(env), (_i: Trainer, state) => void state.storage.sql.exec('DELETE FROM _meta WHERE key = ?', PAIRING_HASH_KEY));
    const secret = (await (await exports.default.fetch(new Request('https://rematch.test/api/setup', { method: 'POST' }))).json<{ secret: string }>()).secret;
    const call = (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${secret}`);
      headers.set('X-Capture-Protocol', String(CAPTURE_PROTOCOL));
      return exports.default.fetch(new Request(`https://rematch.test${path}`, { ...init, headers }));
    };

    expect((await exports.default.fetch('https://rematch.test/api/status/capture')).status).toBe(401);
    expect(await (await call('/api/status/capture')).json()).toMatchObject({ status: 'never' });

    await call('/api/runs/known?shortUuids=etVUz');
    expect(await (await call('/api/status/capture')).json()).toMatchObject({ status: 'ok', lastCaptureAt: expect.stringMatching(/Z$/), lastIngestAt: null });

    await call('/api/ingest', { method: 'POST', body: JSON.stringify(loadRunPayload('etVUz')) });
    expect(await (await call('/api/status/capture')).json()).toMatchObject({ status: 'ok', lastIngestAt: expect.stringMatching(/Z$/) });
  });
});
