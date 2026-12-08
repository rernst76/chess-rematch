import { beforeEach, describe, expect, it } from 'vitest';
import { env, exports } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { trainerFor } from '../src/index.ts';
import { bookmarkKey } from '../src/migrations.ts';
import { bearerToken, PAIRING_HASH_KEY } from '../src/pairing.ts';
import type { Trainer } from '../src/trainer.ts';

const BASE = 'https://rematch.test';

function call(path: string, init: RequestInit & { token?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.token !== undefined) headers.set('Authorization', `Bearer ${init.token}`);
  return exports.default.fetch(new Request(BASE + path, { ...init, headers }));
}

async function pair(): Promise<string> {
  const res = await call('/api/setup', { method: 'POST' });
  expect(res.status).toBe(201);
  const { secret } = await res.json<{ secret: string }>();
  return secret;
}

/** Run `fn` inside the owner DO the Worker routes to. */
function inOwner(fn: (sql: SqlStorage) => void): Promise<void> {
  return runInDurableObject(trainerFor(env), (_i: Trainer, state) => fn(state.storage.sql));
}

// Storage persists between tests in a file; start each one unpaired.
beforeEach(() => inOwner((sql) => void sql.exec('DELETE FROM _meta WHERE key = ?', PAIRING_HASH_KEY)));

describe('bearerToken', () => {
  it('extracts the token and rejects anything else', () => {
    expect(bearerToken('Bearer abc-_123')).toBe('abc-_123');
    expect(bearerToken('bearer abc')).toBe('abc');
    expect(bearerToken('Basic abc')).toBeNull();
    expect(bearerToken('Bearer')).toBeNull();
    expect(bearerToken('Bearer a b')).toBeNull();
    expect(bearerToken(undefined)).toBeNull();
  });
});

describe('setup (first visitor claims the instance)', () => {
  it('serves the setup page while unpaired, and stops once paired', async () => {
    let res = await call('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.text()).toContain('Create pairing secret');
    expect(await (await call('/api/setup')).json()).toEqual({ paired: false });

    await pair();
    res = await call('/');
    expect(await res.text()).not.toContain('Create pairing secret');
    expect(await (await call('/api/setup')).json()).toEqual({ paired: true });
  });

  it('returns a 43-character base64url secret once, then refuses with 409', async () => {
    const secret = await pair();
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const again = await call('/api/setup', { method: 'POST' });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: 'already_paired' });
  });

  it('stores only a SHA-256 hash of the secret', async () => {
    const secret = await pair();
    await inOwner((sql) => {
      const rows = sql.exec<{ value: string }>('SELECT value FROM _meta WHERE key = ?', PAIRING_HASH_KEY).toArray();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.value).toMatch(/^[0-9a-f]{64}$/);
      expect(rows[0]!.value).not.toContain(secret);
    });
  });

  it('lets exactly one of several simultaneous claims win', async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => call('/api/setup', { method: 'POST' })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
  });
});

describe('bearer auth on /api', () => {
  it('rejects missing, malformed and wrong tokens with 401, accepts the secret', async () => {
    const secret = await pair();
    const none = await call('/api/auth/check');
    expect(none.status).toBe(401);
    expect(none.headers.get('WWW-Authenticate')).toBe('Bearer');
    expect((await call('/api/auth/check', { headers: { Authorization: secret } })).status).toBe(401);
    expect((await call('/api/auth/check', { token: secret.slice(0, -1) + (secret.endsWith('A') ? 'B' : 'A') })).status).toBe(401);
    expect((await call('/api/auth/check', { token: secret })).status).toBe(204);
  });

  it('rejects every token while unpaired', async () => {
    expect((await call('/api/auth/check', { token: 'anything' })).status).toBe(401);
  });

  it('protects unknown /api routes too', async () => {
    expect((await call('/api/nope')).status).toBe(401);
  });

  it('keeps /api/version and /api/health public', async () => {
    expect((await call('/api/version')).status).toBe(200);
    expect((await call('/api/health')).status).toBe(200);
  });
});

describe('owner admin routes', () => {
  it('rotating the secret unpairs old devices', async () => {
    const old = await pair();
    expect((await call('/api/admin/rotate-pairing', { method: 'POST' })).status).toBe(401);
    const res = await call('/api/admin/rotate-pairing', { method: 'POST', token: old });
    expect(res.status).toBe(200);
    const { secret } = await res.json<{ secret: string }>();
    expect(secret).not.toBe(old);
    expect((await call('/api/auth/check', { token: old })).status).toBe(401);
    expect((await call('/api/auth/check', { token: secret })).status).toBe(204);
  });

  it('restore needs the secret and a valid targetVersion', async () => {
    const secret = await pair();
    const post = (body: unknown, token?: string) =>
      call('/api/admin/restore', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' }, ...(token ? { token } : {}) });
    expect((await post({ targetVersion: 1 })).status).toBe(401);
    expect((await post({ targetVersion: 'one' }, secret)).status).toBe(400);
    expect((await post({ targetVersion: 0 }, secret)).status).toBe(400);
    const missing = await post({ targetVersion: 99 }, secret);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: 'no_bookmark' });
  });

  it('restore reaches the PITR call even while a migration has failed (local workerd has no PITR)', async () => {
    const secret = await pair();
    // Corrupt the schema version and restart the object so its migration fails.
    await inOwner((sql) => {
      sql.exec("INSERT OR REPLACE INTO _meta VALUES ('schema_version', 'broken')");
      sql.exec('INSERT OR REPLACE INTO _meta VALUES (?, ?)', bookmarkKey(1), 'dummy-bookmark');
    });
    const { evictDurableObject } = await import('cloudflare:test');
    await evictDurableObject(trainerFor(env));
    expect((await call('/api/auth/check', { token: secret })).status).toBe(503);

    const res = await call('/api/admin/restore', {
      method: 'POST',
      body: JSON.stringify({ targetVersion: 1 }),
      headers: { 'Content-Type': 'application/json' },
      token: secret,
    });
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: 'restore_failed', message: expect.stringMatching(/point-in-time recovery/) });

    // Put the owner object back for later tests.
    await inOwner((sql) => void sql.exec("INSERT OR REPLACE INTO _meta VALUES ('schema_version', '1')"));
    await evictDurableObject(trainerFor(env));
  });
});
