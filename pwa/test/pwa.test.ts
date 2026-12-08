import { describe, expect, it } from 'vitest';
import { ApiError, createApi, OfflineError } from '../src/api.ts';
import { freshness } from '../src/freshness.ts';
import { looksLikeSecret, pairingLink, parsePastedCode, readPairFragment } from '../src/pairing.ts';

const SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE';

describe('pairing links', () => {
  it('a secret is 43 base64url characters', () => {
    expect(SECRET).toHaveLength(43);
    expect(looksLikeSecret(SECRET)).toBe(true);
    expect(looksLikeSecret(SECRET.slice(1))).toBe(false);
    expect(looksLikeSecret(`${SECRET.slice(1)}+`)).toBe(false);
  });

  it('round-trips through the QR link fragment, which the server never sees', () => {
    const link = pairingLink('https://rematch.example.workers.dev', SECRET);
    expect(link).toBe(`https://rematch.example.workers.dev/#pair=${SECRET}`);
    const url = new URL(link);
    expect(url.pathname + url.search).toBe('/');
    expect(readPairFragment(url.hash)).toBe(SECRET);
  });

  it('ignores fragments without a well-formed secret', () => {
    expect(readPairFragment('')).toBeNull();
    expect(readPairFragment('#pair=short')).toBeNull();
    expect(readPairFragment('#other=1')).toBeNull();
    expect(readPairFragment(`#x=1&pair=${SECRET}`)).toBe(SECRET);
  });

  it('accepts a pasted code or a pasted link', () => {
    expect(parsePastedCode(`  ${SECRET}\n`)).toBe(SECRET);
    expect(parsePastedCode(`https://rematch.example.workers.dev/#pair=${SECRET}`)).toBe(SECRET);
    expect(parsePastedCode('hello')).toBeNull();
  });
});

describe('freshness (spec §11.5)', () => {
  it('reloads once per server version, then gives up instead of looping', () => {
    expect(freshness('0.1.0', '0.1.0', null)).toEqual({ kind: 'ok' });
    expect(freshness('0.1.0', '0.2.0', null)).toEqual({ kind: 'reload', serverVersion: '0.2.0' });
    expect(freshness('0.1.0', '0.2.0', '0.2.0')).toEqual({ kind: 'stuck', serverVersion: '0.2.0' });
    expect(freshness('0.1.0', '0.3.0', '0.2.0')).toEqual({ kind: 'reload', serverVersion: '0.3.0' });
  });
});

describe('API client', () => {
  const fake = (status: number, body?: unknown) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      return body === undefined ? new Response(null, { status }) : Response.json(body, { status });
    };
    return { calls, fetchImpl };
  };

  it('sends the bearer token, but not on public routes', async () => {
    const f = fake(200, { newCardsPerDay: 10 });
    const api = createApi(() => SECRET, f.fetchImpl);
    await api.settings();
    await api.version();
    expect(new Headers(f.calls[0]!.init.headers).get('Authorization')).toBe(`Bearer ${SECRET}`);
    expect(new Headers(f.calls[1]!.init.headers).get('Authorization')).toBeNull();
    expect(f.calls[0]!.init.cache).toBe('no-store');
  });

  it('checks a candidate code without using the stored one', async () => {
    const ok = fake(204);
    expect(await createApi(() => 'stored', ok.fetchImpl).checkSecret(SECRET)).toBe('ok');
    expect(new Headers(ok.calls[0]!.init.headers).get('Authorization')).toBe(`Bearer ${SECRET}`);
    expect(await createApi(() => null, fake(401, { error: 'unauthorized' }).fetchImpl).checkSecret(SECRET)).toBe('rejected');
  });

  it('sends the time zone with the due query and JSON for settings', async () => {
    const f = fake(200, {});
    const api = createApi(() => SECRET, f.fetchImpl);
    await api.due('America/Chicago');
    await api.saveSettings({ newCardsPerDay: 20 });
    expect(f.calls[0]!.url).toBe('/api/due?tz=America%2FChicago');
    expect(f.calls[1]!.init).toMatchObject({ method: 'PUT', body: '{"newCardsPerDay":20}' });
  });

  it('turns failures into ApiError or OfflineError', async () => {
    await expect(createApi(() => SECRET, fake(503, { error: 'migration_failed', message: 'v2 failed' }).fetchImpl).settings()).rejects.toMatchObject({
      status: 503,
      code: 'migration_failed',
      message: 'v2 failed',
    });
    await expect(createApi(() => SECRET, fake(503, { error: 'x' }).fetchImpl).settings()).rejects.toBeInstanceOf(ApiError);
    const offline = createApi(() => SECRET, async () => {
      throw new TypeError('Load failed');
    });
    await expect(offline.settings()).rejects.toBeInstanceOf(OfflineError);
  });
});
