// Builds the fixture database for the current release (spec §11.6, plan U.2):
// starts `wrangler dev` on a fresh local state, pairs, ingests the §9 fixture
// runs and puzzles through the real API, changes a setting, records two
// reviews, a practice attempt and a drill round, and writes the export plus the due queue and stats it served to
// fixtures/db/v<version>.json. Run once per release, before tagging it:
//
//   pnpm fixture:db
//
// The upgrade test (worker/test/upgrade.test.ts) loads every file in
// fixtures/db/ into a DO at its schema version and migrates it to the current one.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('../', import.meta.url).pathname;
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const port = 8799;
const base = `http://127.0.0.1:${port}`;
const out = join(root, 'fixtures/db', `v${version}.json`);
const json = async (path) => JSON.parse(await readFile(join(root, path), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const state = await mkdtemp(join(tmpdir(), 'rematch-fixture-db-'));
const dev = spawn('pnpm', ['exec', 'wrangler', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', state], {
  cwd: root,
  stdio: ['ignore', 'inherit', 'inherit'],
  env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  detached: true,
});

try {
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${base}/api/version`)).ok) break;
    } catch {}
    if (i > 240) throw new Error('wrangler dev did not start');
    await sleep(500);
  }

  const call = async (path, init = {}, token) => {
    const res = await fetch(base + path, {
      ...init,
      headers: { 'Content-Type': 'application/json', 'X-Capture-Protocol': '1', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path}: ${res.status} ${JSON.stringify(body)}`);
    return body;
  };

  const { secret } = await call('/api/setup', { method: 'POST' });
  const api = (path, init) => call(path, init, secret);

  // Oldest run first, as the extension sends them (§6.1).
  const puzzles = { 1471858: await json('fixtures/puzzles/1471858.json'), 5117752: await json('fixtures/puzzles/5117752.json') };
  const runs = await Promise.all(['etVUz', '3EMh8i', '68LKoL'].map((id) => json(`fixtures/runs/${id}.json`)));
  runs.sort((a, b) => a.listEntry.date - b.listEntry.date);
  for (const r of runs) {
    const ps = r.view.problems.filter((p) => puzzles[p.problemId]).map((p) => ({ id: p.problemId, puzzleObj: puzzles[p.problemId].puzzle }));
    await api('/api/ingest', { method: 'POST', body: JSON.stringify({ run: r.listEntry, challengeUuid: r.challengeUuid, view: r.view, puzzles: ps }) });
  }

  // Non-default settings, so the upgrade test sees them survive.
  await api('/api/settings', { method: 'PUT', body: JSON.stringify({ newCardsPerDay: 12, easyUnderSec: 4, hardOverSec: 14 }) });

  // Two review-app reviews, one solved and one missed, after the cards were made (whole seconds).
  await sleep(1100);
  const due = await api('/api/due?tz=UTC');
  const reviews = [
    { rating: 3, solveMs: 9000, correct: true, firstWrongMoveUci: null },
    { rating: 1, solveMs: 4000, correct: false, firstWrongMoveUci: 'a1a2' },
  ];
  for (const [i, card] of due.cards.slice(0, 2).entries()) {
    const reviewedAt = new Date(Date.now() + i * 1000).toISOString();
    const res = await api('/api/review', { method: 'POST', body: JSON.stringify({ puzzleId: card.puzzleId, reviewedAt, ...reviews[i] }) });
    if (!res.applied) throw new Error(`review of ${card.puzzleId} was not applied`);
  }

  // Practice (from 0.2.0, schema v2): one attempt and one drill round, so later upgrades must keep them. The round's colour is from 0.3.0 (schema v3).
  const practised = await api('/api/practice', {
    method: 'POST',
    body: JSON.stringify({ puzzleId: 1471858, attemptedAt: new Date().toISOString(), mode: 'text', correct: true, solveMs: 31_000, firstWrongMoveUci: null, peeks: 1, notationErrors: 2 }),
  });
  if (!practised.recorded) throw new Error('practice attempt was not recorded');
  await api('/api/drills', { method: 'POST', body: JSON.stringify({ kind: 'find', finishedAt: new Date().toISOString(), correct: 17, total: 19, ms: 30_000, side: 'black' }) });

  const exported = await api('/api/export');
  const fixture = {
    appVersion: version,
    schemaVersion: exported.schemaVersion,
    generatedAt: new Date().toISOString(),
    export: exported,
    due: await api('/api/due?tz=UTC'),
    stats: await api('/api/stats?tz=UTC'),
  };
  await writeFile(out, JSON.stringify(fixture, null, 1) + '\n');
  const counts = Object.entries(exported.tables).map(([t, rows]) => `${t} ${rows.length}`).join(', ');
  console.log(`wrote ${out}: schema v${fixture.schemaVersion}, ${counts}`);
} finally {
  try {
    process.kill(-dev.pid, 'SIGTERM');
  } catch {}
  await rm(state, { recursive: true, force: true });
}
