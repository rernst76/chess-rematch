/** A fake chess.com built from the real fixtures, and wiring for the real Worker. */
import { env, exports } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { trainerFor } from '../../worker/src/index.ts';
import { PAIRING_HASH_KEY } from '../../worker/src/pairing.ts';
import type { Trainer } from '../../worker/src/trainer.ts';
import type { OutboxItem, OutboxStore, SyncDeps } from '../src/sync.ts';
import p1471858 from '../../fixtures/puzzles/1471858.json' with { type: 'json' };
import p5117752 from '../../fixtures/puzzles/5117752.json' with { type: 'json' };
import r3EMh8i from '../../fixtures/runs/3EMh8i.json' with { type: 'json' };
import retVUz from '../../fixtures/runs/etVUz.json' with { type: 'json' };
import stats from '../../fixtures/stats/get-puzzles-stats-2026-12-08.json' with { type: 'json' };

export const WORKER = 'https://rematch.test';
export const USERNAME = 'example-user';
export const PLAYER_ID = '00000000-0000-0000-0000-000000000000';

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const puzzles: Record<string, unknown> = { 1471858: p1471858.puzzle, 5117752: p5117752.puzzle };
export const RUNS = { etVUz: retVUz, '3EMh8i': r3EMh8i };
type RunFixture = typeof retVUz;

/** The real GetPuzzlesStats response with its run list replaced by `entries`. */
export function statsWith(entries: unknown[]): unknown {
  const response = clone(stats.response) as { puzzlesAttempts: { recentPuzzleRushes: unknown[] } };
  response.puzzlesAttempts.recentPuzzleRushes = entries;
  return response;
}

export const homePage = (username = USERNAME, playerId = PLAYER_ID) =>
  `<html><script>window.context = {"user":{"id":1,"username":"${username}","uuid":"${playerId}","premium":true}};</script></html>`;
export const runPage = (uuid: string) => `<html><script>window.chesscom.rush = { mode: 'three', rushId: '${uuid}', other: 1 };</script></html>`;
export const puzzlePage = (obj: unknown) => `<script>window.chesscom.puzzle = {puzzle: ${JSON.stringify(obj)}, settings: {}};</script>`;

export interface ChessRequest {
  url: string;
  method: string;
  body: string | null;
  at: number;
}

/**
 * chess.com as seen by the extension. `runs` are listed newest first, like the
 * real API. `override` can answer any URL first (return undefined to fall through).
 */
export function fakeChess(clock: Clock, runs: RunFixture[] = [RUNS['3EMh8i'], RUNS.etVUz], override?: (url: string) => Response | undefined) {
  const requests: ChessRequest[] = [];
  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    requests.push({ url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : null, at: clock.now() });
    const over = override?.(url);
    if (over) return over;
    const u = new URL(url);
    if (u.origin !== 'https://www.chess.com') return new Response('not chess.com', { status: 500 });
    if (u.pathname === '/home') return html(homePage());
    if (u.pathname.endsWith('/GetPuzzlesStats')) return Response.json(statsWith(runs.map((r) => r.listEntry)));
    const rush = /^\/puzzles\/rush\/([^/]+)\/(\w+)$/.exec(u.pathname);
    if (rush) {
      const run = runs.find((r) => r.listEntry.shortUuid === rush[2]);
      return rush[1] === USERNAME && run ? html(runPage(run.challengeUuid)) : html('not found', 404);
    }
    if (u.pathname === '/callback/tactics/challenge/view') {
      const run = runs.find((r) => r.challengeUuid === u.searchParams.get('challengeId'));
      return run ? Response.json(run.view) : Response.json({ message: 'not found' }, { status: 404 });
    }
    const problem = /^\/puzzles\/problem\/(\d+)$/.exec(u.pathname);
    if (problem) {
      const obj = puzzles[problem[1]!];
      return obj ? html(puzzlePage(obj)) : html('not found', 404);
    }
    return html('unexpected', 500);
  };
  return { fetch, requests };
}

export const html = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html' } });

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export function fakeClock(start = Date.parse('2026-12-08T13:00:00Z')): Clock {
  let t = start;
  return {
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
  };
}

export function memoryOutbox(): OutboxStore & { items: OutboxItem[] } {
  const box = {
    items: [] as OutboxItem[],
    async list() {
      return clone(box.items);
    },
    async put(item: OutboxItem) {
      box.items = [...box.items.filter((i) => i.shortUuid !== item.shortUuid), item];
    },
    async remove(shortUuid: string) {
      box.items = box.items.filter((i) => i.shortUuid !== shortUuid);
    },
  };
  return box;
}

/** The real Worker; `intercept` can answer a request first. */
export function workerFetch(intercept?: (url: URL, init?: RequestInit) => Response | undefined) {
  return async (url: string, init?: RequestInit): Promise<Response> =>
    intercept?.(new URL(url), init) ?? exports.default.fetch(new Request(url, init));
}

/** Empties the Trainer's data and pairs it afresh; returns the pairing secret. */
export async function resetWorker(): Promise<string> {
  await runInDurableObject(trainerFor(env), (_i: Trainer, state) => {
    for (const t of ['reviews', 'cards', 'run_puzzles', 'puzzle_themes', 'puzzles', 'runs']) state.storage.sql.exec(`DELETE FROM ${t}`);
    state.storage.sql.exec('DELETE FROM _meta WHERE key = ?', PAIRING_HASH_KEY);
  });
  const res = await exports.default.fetch(new Request(`${WORKER}/api/setup`, { method: 'POST' }));
  return (await res.json<{ secret: string }>()).secret;
}

export function deps(secret: string, clock: Clock, chess: ReturnType<typeof fakeChess>, overrides: Partial<SyncDeps> = {}): SyncDeps {
  return {
    settings: { workerUrl: WORKER, secret },
    chessFetch: chess.fetch,
    workerFetch: workerFetch(),
    outbox: memoryOutbox(),
    now: clock.now,
    sleep: clock.sleep,
    ...overrides,
  };
}

export async function knownRuns(secret: string, shortUuids: string[]): Promise<{ known: string[]; newestPlayedAt: string | null }> {
  const res = await exports.default.fetch(
    new Request(`${WORKER}/api/runs/known?shortUuids=${shortUuids.join(',')}`, { headers: { Authorization: `Bearer ${secret}` } }),
  );
  return res.json();
}

export async function pendingPuzzles(secret: string): Promise<number[]> {
  const res = await exports.default.fetch(new Request(`${WORKER}/api/puzzles/pending?limit=200`, { headers: { Authorization: `Bearer ${secret}` } }));
  return (await res.json<{ puzzleIds: number[] }>()).puzzleIds;
}
