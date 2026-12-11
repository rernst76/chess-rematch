import { beforeAll, describe, expect, it } from 'vitest';
import { env, exports } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { CAPTURE_PROTOCOL, fillTemplate, type CaptureConfig } from '@rematch/shared';
import { trainerFor } from '../src/index.ts';
import { APP_VERSION } from '../src/version.ts';
import { PAIRING_HASH_KEY } from '../src/pairing.ts';
import type { Trainer } from '../src/trainer.ts';
import { loadPuzzle, loadRunPayload } from './fixtures.ts';

const BASE = 'https://rematch.test';
let secret = '';

function call(path: string, init: RequestInit & { protocol?: number | string | null } = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${secret}`);
  const protocol = init.protocol === undefined ? CAPTURE_PROTOCOL : init.protocol;
  if (protocol !== null) headers.set('X-Capture-Protocol', String(protocol));
  return exports.default.fetch(new Request(BASE + path, { ...init, headers }));
}

const post = (path: string, body: unknown, init: { protocol?: number | string | null } = {}) =>
  call(path, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'Content-Type': 'application/json' }, ...init });

beforeAll(async () => {
  await runInDurableObject(trainerFor(env), (_i: Trainer, state) => void state.storage.sql.exec('DELETE FROM _meta WHERE key = ?', PAIRING_HASH_KEY));
  const res = await exports.default.fetch(new Request(`${BASE}/api/setup`, { method: 'POST' }));
  secret = (await res.json<{ secret: string }>()).secret;
});

describe('every 1.8 route needs the pairing secret', () => {
  it.each([
    ['GET', '/api/capture-config'],
    ['POST', '/api/ingest'],
    ['POST', '/api/puzzles'],
    ['GET', '/api/puzzles/pending'],
    ['GET', '/api/runs/known?shortUuids=etVUz'],
    ['GET', '/api/export'],
  ])('%s %s', async (method, path) => {
    const res = await exports.default.fetch(new Request(BASE + path, { method, headers: { 'X-Capture-Protocol': '1' } }));
    expect(res.status).toBe(401);
  });
});

describe('/api/version', () => {
  it('reports the app version and the capture protocols this Worker accepts', async () => {
    expect(await (await exports.default.fetch(`${BASE}/api/version`)).json()).toEqual({ appVersion: APP_VERSION, minProtocol: 1, maxProtocol: CAPTURE_PROTOCOL });
  });
});

describe('/api/capture-config', () => {
  let config: CaptureConfig;
  beforeAll(async () => {
    config = await (await call('/api/capture-config')).json<CaptureConfig>();
  });

  it('serves the current protocol and https chess.com URLs only', () => {
    expect(config.protocol).toBe(CAPTURE_PROTOCOL);
    for (const url of [config.identity.url, config.stats.url, config.runPage.url, config.view.url, config.puzzlePage.url]) {
      expect(url.startsWith('https://www.chess.com/')).toBe(true);
    }
  });

  it('fills URL templates from real fixture values', () => {
    const run = loadRunPayload('etVUz');
    expect(fillTemplate(config.runPage.url, { username: 'example-user', shortUuid: run.run.shortUuid })).toBe('https://www.chess.com/puzzles/rush/example-user/etVUz');
    expect(fillTemplate(config.view.url, { uuid: run.challengeUuid })).toBe(`https://www.chess.com/callback/tactics/challenge/view?challengeId=${run.challengeUuid}`);
    expect(fillTemplate(config.puzzlePage.url, { id: 1471858 })).toBe('https://www.chess.com/puzzles/problem/1471858');
    expect(() => fillTemplate(config.runPage.url, { username: 'x' })).toThrow(/shortUuid/);
  });

  it('regexes extract from page text shaped like the spike captures', () => {
    const run = loadRunPayload('etVUz');
    const runPage = `<script>window.x = { rushId: '${run.challengeUuid}', other: 1 };</script>`;
    expect(new RegExp(config.runPage.uuidRegex).exec(runPage)?.[1]).toBe(run.challengeUuid);

    const home = `context = {"user":{"id":1,"username":"example-user","uuid":"00000000-0000-0000-0000-000000000000"}}`;
    expect(new RegExp(config.identity.usernameRegex).exec(home)?.[1]).toBe('example-user');
    expect(new RegExp(config.identity.playerIdRegex).exec(home)?.[1]).toBe('00000000-0000-0000-0000-000000000000');

    // The real 1471858 object, whose PGN is full of `{ ... }` comments, embedded as on the puzzle page.
    const obj = loadPuzzle(1471858);
    const puzzlePage = `window.chesscom.puzzle = {puzzle: ${JSON.stringify(obj)}, settings: {}};`;
    const match = new RegExp(config.puzzlePage.puzzleObjRegex).exec(puzzlePage)?.[1];
    expect(JSON.parse(match!)).toEqual(obj);
  });
});

describe('capture protocol handshake', () => {
  it('rejects a missing, too-old or too-new X-Capture-Protocol', async () => {
    const payload = loadRunPayload('3EMh8i');
    expect((await post('/api/ingest', payload, { protocol: null })).status).toBe(400);
    expect((await post('/api/ingest', payload, { protocol: 'one' })).status).toBe(400);
    const old = await post('/api/ingest', payload, { protocol: 0 });
    expect(old.status).toBe(426);
    expect(await old.json()).toEqual({ error: 'extension_too_old', minProtocol: 1, maxProtocol: CAPTURE_PROTOCOL });
    const newer = await post('/api/puzzles', { puzzles: [] }, { protocol: CAPTURE_PROTOCOL + 1 });
    expect(newer.status).toBe(409);
    expect(await newer.json()).toMatchObject({ error: 'server_too_old' });
  });
});

describe('capture flow: runs/known → ingest → puzzles/pending → puzzles', () => {
  it('works end to end on run etVUz', async () => {
    // 1. Nothing stored yet.
    let known = await (await call('/api/runs/known?shortUuids=etVUz,3EMh8i')).json();
    expect(known).toEqual({ known: [], newestPlayedAt: null });

    // 2. Ingest the run without puzzle objects.
    const payload = loadRunPayload('etVUz');
    const puzzleObjects = payload.puzzles;
    payload.puzzles = [];
    const ingest = await post('/api/ingest', payload);
    expect(ingest.status).toBe(200);
    expect(await ingest.json()).toMatchObject({ run: 'inserted', newEncounters: 18, cardsCreated: expect.any(Array) });

    known = await (await call('/api/runs/known?shortUuids=etVUz,3EMh8i')).json();
    expect(known).toEqual({ known: ['etVUz'], newestPlayedAt: '2026-12-07T19:08:33Z' });

    // 3. All 18 puzzles wait for their page; the 3 missed ones come first.
    const pending = await (await call('/api/puzzles/pending?limit=200')).json<{ puzzleIds: number[] }>();
    expect(pending.puzzleIds).toHaveLength(18);
    expect(pending.puzzleIds.slice(0, 3)).toEqual([1278569, 1471858, 2551972]);
    expect((await (await call('/api/puzzles/pending?limit=2')).json<{ puzzleIds: number[] }>()).puzzleIds).toEqual([1278569, 1471858]);

    // 4. Send the puzzle page we have, plus one for a puzzle that isn't in any run.
    const res = await post('/api/puzzles', { puzzles: [...puzzleObjects, { id: 5117752, puzzleObj: loadPuzzle(5117752) }] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ enriched: [1471858], unchanged: [], unknown: [5117752], puzzleErrors: [], tagErrors: [] });
    const after = await (await call('/api/puzzles/pending?limit=200')).json<{ puzzleIds: number[] }>();
    expect(after.puzzleIds).toHaveLength(17);
    expect(after.puzzleIds).not.toContain(1471858);

    // Sending it again changes nothing.
    expect(await (await post('/api/puzzles', { puzzles: puzzleObjects })).json()).toMatchObject({ enriched: [], unchanged: [1471858] });
  });

  it('returns 400 for bad bodies and bad queries', async () => {
    expect((await post('/api/ingest', '{not json')).status).toBe(400);
    const bad = await post('/api/ingest', { run: {} });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: 'bad_payload', message: expect.stringMatching(/shortUuid/) });
    expect((await post('/api/puzzles', { nope: 1 })).status).toBe(400);
    expect(await (await call('/api/runs/known')).json()).toMatchObject({ known: [] }); // heartbeat with no recent runs
    expect((await call('/api/runs/known?shortUuids=../etc')).status).toBe(400);
    expect((await call(`/api/runs/known?shortUuids=${Array.from({ length: 51 }, (_, i) => `r${i}`).join(',')}`)).status).toBe(400);
    expect((await call('/api/puzzles/pending?limit=0')).status).toBe(400);
    expect((await call('/api/puzzles/pending?limit=abc')).status).toBe(400);
  });

  it('rejects an oversized body with 413', async () => {
    expect((await post('/api/ingest', 'x'.repeat(4 * 1024 * 1024 + 1))).status).toBe(413);
  });
});

describe('/api/export', () => {
  it('dumps every table as a download, without the pairing hash', async () => {
    await post('/api/ingest', loadRunPayload('3EMh8i'));
    const res = await call('/api/export');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Disposition')).toMatch(/^attachment; filename="rematch-export-\d{4}-\d\d-\d\d\.json"$/);
    const body = await res.json<{ format: string; schemaVersion: number; tables: Record<string, Record<string, unknown>[]> }>();
    expect(body).toMatchObject({ format: 'rematch-export', formatVersion: 1, appVersion: APP_VERSION, schemaVersion: 2 });
    expect(Object.keys(body.tables).sort()).toEqual(['_meta', 'cards', 'drill_results', 'practice_attempts', 'puzzle_themes', 'puzzles', 'reviews', 'run_puzzles', 'runs']);
    expect(body.tables.runs!.map((r) => r.short_uuid)).toContain('3EMh8i');
    expect(body.tables._meta!.map((r) => r.key)).toContain('schema_version');
    expect(body.tables._meta!.map((r) => r.key)).not.toContain(PAIRING_HASH_KEY);
    expect(JSON.stringify(body)).not.toContain(secret);
  });
});
