import { STATS_DEFAULTS, STATS_LIMITS } from './stats.ts';
import { restoreSelfTest } from './selftest.ts';
import { isPracticeMode, PRACTICE_LIMIT, PRACTICE_MODES } from './practice.ts';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { CAPTURE_CONFIG, MAX_CAPTURE_PROTOCOL, MIN_CAPTURE_PROTOCOL } from './capture-config.ts';
import { engineSelfTest } from './analyze.ts';
import { serveMcp } from './mcp.ts';
import { bearerToken } from './pairing.ts';
import { isTimeZone } from './review.ts';
import { Trainer } from './trainer.ts';
import { APP_VERSION } from './version.ts';

export { Trainer };

type AppEnv = { Bindings: Env };

const app = new Hono<AppEnv>();

// v1 is single-tenant (spec §3): one DO per deployment.
export function trainerFor(env: Env, user = 'owner'): DurableObjectStub<Trainer> {
  return env.TRAINER.get(env.TRAINER.idFromName(user));
}

const NO_STORE = { 'Cache-Control': 'no-store' };

/** Requires `Authorization: Bearer <pairing secret>`. */
const requirePairing: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = bearerToken(c.req.header('Authorization'));
  if (token === null || !(await trainerFor(c.env).verifyToken(token))) {
    return c.json({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer' });
  }
  await next();
};

/** Every data route needs a migrated DO (spec §11.2 step 4). */
const requireMigrated: MiddlewareHandler<AppEnv> = async (c, next) => {
  const status = await trainerFor(c.env).migrationStatus();
  if (!status.ok) {
    return c.json(
      {
        error: 'migration_failed',
        version: status.version,
        latest: status.latest,
        failedVersion: status.failedVersion,
        message: status.error,
      },
      503,
    );
  }
  await next();
};

// ---- Public -------------------------------------------------------------

// Served even when the DO is broken, so clients can tell which release is live.
app.get('/api/version', (c) =>
  c.json({ appVersion: APP_VERSION, minProtocol: MIN_CAPTURE_PROTOCOL, maxProtocol: MAX_CAPTURE_PROTOCOL }),
);

app.get('/api/health', requireMigrated, async (c) => {
  const status = await trainerFor(c.env).migrationStatus();
  return c.json({ ok: true, schemaVersion: status.version });
});

app.get('/api/setup', async (c) => c.json({ paired: await trainerFor(c.env).isPaired() }));

// First visitor claims the instance (spec §3), from the PWA's setup screen. The secret is returned only here, once.
// Everything outside /api/* is the PWA, served as static assets (wrangler.jsonc `assets`).
app.post('/api/setup', async (c) => {
  const claimed = await trainerFor(c.env).claimPairing();
  if (!claimed) return c.json({ error: 'already_paired' }, 409);
  return c.json(claimed, 201, NO_STORE);
});

// ---- Owner admin: paired, but works even when a migration has failed ------

app.use('/api/admin/*', requirePairing);

app.post('/api/admin/rotate-pairing', async (c) => c.json(await trainerFor(c.env).rotatePairing(), 200, NO_STORE));

// Re-tag every stored puzzle with the Lichess tagger now (plan 3.4). The DO alarm does this by itself
// after a TAGGER_VERSION bump; this is for doing it at once, or again (`{"force": true}`).
app.post('/api/admin/retag', requireMigrated, async (c) => {
  const body = await c.req.json<{ force?: unknown }>().catch(() => ({}) as { force?: unknown });
  const result = await trainerFor(c.env).retagAll(body.force === true);
  return c.json(result, result.ok ? 200 : 500);
});

// Roll the DO back to the bookmark taken before migrating to `targetVersion` (spec §11.2).
app.post('/api/admin/restore', async (c) => {
  const body = await c.req.json<{ targetVersion?: unknown }>().catch(() => ({}) as { targetVersion?: unknown });
  const target = body.targetVersion;
  if (typeof target !== 'number' || !Number.isInteger(target) || target < 1) {
    return c.json({ error: 'bad_request', message: 'targetVersion must be a positive integer' }, 400);
  }
  const result = await trainerFor(c.env).restoreBeforeMigration(target);
  if (!result.ok) return c.json({ error: result.error, message: result.message }, result.error === 'no_bookmark' ? 404 : 500);
  return c.json({ undoBookmark: result.undoBookmark });
});

// Proves a migration rollback works on this account, on a throwaway object (plan V.0). The owner's data is never touched.
app.post('/api/admin/restore-selftest', async (c) => {
  const name = `selftest-restore-${crypto.randomUUID()}`;
  const result = await restoreSelfTest({ object: trainerFor(c.env, name), reopen: () => trainerFor(c.env, name) });
  return c.json(result, result.ok ? 200 : 500, NO_STORE);
});

// ---- MCP (plan M, spec §6.6): the read key, and nothing but the read key ------

app.all('/mcp', async (c) => {
  const trainer = trainerFor(c.env);
  const check = await trainer.checkReadKey(bearerToken(c.req.header('Authorization')));
  if (check.access === 'off') return c.json({ error: 'not_found' }, 404, NO_STORE);
  if (check.access !== 'ok') return c.json({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer', ...NO_STORE });
  const status = await trainer.migrationStatus();
  if (!status.ok) return c.json({ error: 'migration_failed' }, 503, NO_STORE);
  return serveMcp(c.req.raw, async (q) => await trainer.answer(q), check.options);
});

// There is no OAuth server. Without this, a client that looks for one gets the app's page (SPA fallback) instead of a 404.
app.all('/.well-known/*', (c) => c.json({ error: 'not_found' }, 404));

// ---- Everything else under /api: paired and migrated ----------------------

app.use('/api/*', requirePairing, requireMigrated);

// Lets the extension's options page and the PWA test a pairing.
app.get('/api/auth/check', (c) => c.body(null, 204));

// ---- Capture (spec §6.1, §11.4) --------------------------------------------

app.get('/api/capture-config', (c) => c.json(CAPTURE_CONFIG));

/**
 * Capture writes carry `X-Capture-Protocol`. Too old → 426 (the extension keeps
 * the payload in its outbox and asks for an update); too new → 409 (this
 * Worker needs updating).
 */
const requireCaptureProtocol: MiddlewareHandler<AppEnv> = async (c, next) => {
  const raw = c.req.header('X-Capture-Protocol');
  const protocol = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : null;
  const range = { minProtocol: MIN_CAPTURE_PROTOCOL, maxProtocol: MAX_CAPTURE_PROTOCOL };
  if (protocol === null) return c.json({ error: 'bad_request', message: 'X-Capture-Protocol header must be an integer', ...range }, 400);
  if (protocol < MIN_CAPTURE_PROTOCOL) return c.json({ error: 'extension_too_old', ...range }, 426);
  if (protocol > MAX_CAPTURE_PROTOCOL) return c.json({ error: 'server_too_old', ...range }, 409);
  await next();
};

const MAX_BODY_BYTES = 4 * 1024 * 1024;

async function readJsonBody(c: Context<AppEnv>): Promise<{ ok: true; value: unknown } | { ok: false; res: Response }> {
  const text = await c.req.text();
  if (text.length > MAX_BODY_BYTES) return { ok: false, res: c.json({ error: 'too_large', message: `body over ${MAX_BODY_BYTES} bytes` }, 413) };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, res: c.json({ error: 'bad_payload', message: 'body is not JSON' }, 400) };
  }
}

const failureStatus = (error: 'bad_payload' | 'ingest_failed') => (error === 'bad_payload' ? 400 : 500);

app.post('/api/ingest', requireCaptureProtocol, async (c) => {
  const body = await readJsonBody(c);
  if (!body.ok) return body.res;
  const result = await trainerFor(c.env).ingest(body.value);
  if (!result.ok) return c.json({ error: result.error, message: result.message }, failureStatus(result.error));
  return c.json(result.summary);
});

app.post('/api/puzzles', requireCaptureProtocol, async (c) => {
  const body = await readJsonBody(c);
  if (!body.ok) return body.res;
  const result = await trainerFor(c.env).addPuzzleObjects(body.value);
  if (!result.ok) return c.json({ error: result.error, message: result.message }, failureStatus(result.error));
  return c.json(result.summary);
});

// Puzzles still waiting for their puzzle page, missed ones first.
app.get('/api/puzzles/pending', async (c) => {
  const raw = c.req.query('limit') ?? '50';
  const limit = /^\d+$/.test(raw) ? Math.min(Number(raw), 200) : NaN;
  if (!(limit >= 1)) return c.json({ error: 'bad_request', message: 'limit must be 1-200' }, 400);
  return c.json({ puzzleIds: await trainerFor(c.env).pendingPuzzles(limit) });
});

// Which of the runs Chess.com listed are already stored, plus the newest stored run's time for the gap check.
// Also the capture heartbeat (plan 1.10), so an empty list (no recent runs) is allowed.
app.get('/api/runs/known', async (c) => {
  const list = (c.req.query('shortUuids') ?? '').split(',').filter(Boolean);
  if (list.length > 50 || !list.every((u) => /^[A-Za-z0-9]{1,32}$/.test(u))) {
    return c.json({ error: 'bad_request', message: 'shortUuids must be 0-50 comma-separated run ids' }, 400);
  }
  return c.json(await trainerFor(c.env).knownRuns(list));
});

// Capture health from the nightly check (plan 1.10); the PWA shows it.
app.get('/api/status/capture', async (c) => c.json(await trainerFor(c.env).captureHealth()));

// ---- Review (plan 2.1, spec §6.3) ---------------------------------------------

// Today's queue. `tz` (IANA, default UTC) sets the local day for the new-card cap.
app.get('/api/due', async (c) => {
  const timeZone = c.req.query('tz') ?? 'UTC';
  if (!isTimeZone(timeZone)) return c.json({ error: 'bad_request', message: 'tz must be an IANA time zone' }, 400);
  const raw = c.req.query('limit') ?? '100';
  const limit = /^\d+$/.test(raw) ? Math.min(Number(raw), 500) : NaN;
  if (!(limit >= 1)) return c.json({ error: 'bad_request', message: 'limit must be 1-500' }, 400);
  return c.json(await trainerFor(c.env).dueQueue({ timeZone, limit }), 200, NO_STORE);
});

// Theme stats (plan 3.1): miss rate by theme, cards due by theme, weekly trend.
app.get('/api/stats', async (c) => {
  const timeZone = c.req.query('tz') ?? 'UTC';
  if (!isTimeZone(timeZone)) return c.json({ error: 'bad_request', message: 'tz must be an IANA time zone' }, 400);
  const opts: { timeZone: string; minSeen: number; weeks: number; recentDays: number } = { timeZone, ...STATS_DEFAULTS };
  for (const name of ['minSeen', 'weeks', 'recentDays'] as const) {
    const raw = c.req.query(name);
    if (raw === undefined) continue;
    const [min, max] = STATS_LIMITS[name];
    const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!(n >= min && n <= max)) return c.json({ error: 'bad_request', message: `${name} must be ${min}-${max}` }, 400);
    opts[name] = n;
  }
  return c.json(await trainerFor(c.env).stats(opts), 200, NO_STORE);
});

app.post('/api/review', async (c) => {
  const body = await readJsonBody(c);
  if (!body.ok) return body.res;
  const result = await trainerFor(c.env).recordReview(body.value);
  if (!result.ok) {
    const status = result.error === 'bad_review' ? 400 : result.error === 'not_found' ? 404 : 500;
    return c.json({ error: result.error, message: result.message }, status);
  }
  return c.json({ recorded: result.recorded, applied: result.applied, card: result.card });
});

app.get('/api/settings', async (c) => c.json(await trainerFor(c.env).settings()));

app.put('/api/settings', async (c) => {
  const body = await readJsonBody(c);
  if (!body.ok) return body.res;
  const result = await trainerFor(c.env).updateSettings(body.value);
  if (!result.ok) return c.json({ error: result.error, message: result.message }, 400);
  return c.json(result.settings);
});

// ---- Practice (plan V.1, spec §6.5): never touches the review schedule ----

app.get('/api/practice', async (c) => {
  const mode = c.req.query('mode');
  if (!isPracticeMode(mode)) return c.json({ error: 'bad_request', message: `mode must be one of ${PRACTICE_MODES.join(', ')}` }, 400);
  const timeZone = c.req.query('tz') ?? 'UTC';
  if (!isTimeZone(timeZone)) return c.json({ error: 'bad_request', message: 'tz must be an IANA time zone' }, 400);
  const raw = c.req.query('limit') ?? String(PRACTICE_LIMIT.default);
  const limit = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(limit >= 1 && limit <= PRACTICE_LIMIT.max)) return c.json({ error: 'bad_request', message: `limit must be 1-${PRACTICE_LIMIT.max}` }, 400);
  return c.json(await trainerFor(c.env).practiceQueue({ timeZone, mode, limit }), 200, NO_STORE);
});

app.post('/api/practice', async (c) => {
  const body = await readJsonBody(c);
  if (!body.ok) return body.res;
  const result = await trainerFor(c.env).recordPractice(body.value);
  if (!result.ok) return c.json({ error: result.error, message: result.message }, result.error === 'unknown_puzzle' ? 404 : 400);
  return c.json({ recorded: result.recorded });
});

app.get('/api/drills', async (c) => c.json(await trainerFor(c.env).drillScores(), 200, NO_STORE));

app.post('/api/drills', async (c) => {
  const body = await readJsonBody(c);
  if (!body.ok) return body.res;
  const result = await trainerFor(c.env).recordDrill(body.value);
  if (!result.ok) return c.json({ error: result.error, message: result.message }, 400);
  return c.json({ recorded: result.recorded });
});

// ---- Claude access (spec §6.6): managing the read key takes the pairing secret ----

app.get('/api/read-key', async (c) => c.json(await trainerFor(c.env).readKeyStatus(), 200, NO_STORE));

app.post('/api/read-key', async (c) => {
  const body = await readJsonBody(c);
  if (!body.ok) return body.res;
  const result = await trainerFor(c.env).createReadKey(body.value);
  if (!result.ok) return c.json({ error: 'bad_request', message: result.message }, 400);
  return c.json({ key: result.key, status: result.status }, 201, NO_STORE);
});

app.patch('/api/read-key', async (c) => {
  const body = await readJsonBody(c);
  if (!body.ok) return body.res;
  const result = await trainerFor(c.env).updateReadKey(body.value);
  if (!result.ok) return c.json({ error: result.error, message: result.message }, result.error === 'no_key' ? 404 : 400);
  return c.json(result.status, 200, NO_STORE);
});

// Whether this Cloudflare account can run the engine: too little CPU time or memory ends the request here, before Claude relies on it.
app.post('/api/read-key/engine-test', async (c) => {
  const result = await engineSelfTest();
  return c.json(result.ok ? result : { error: 'engine_failed', message: result.message }, result.ok ? 200 : 500, NO_STORE);
});

app.delete('/api/read-key', async (c) => c.json(await trainerFor(c.env).deleteReadKey(), 200, NO_STORE));

// ---- Export (spec §11.6) ----------------------------------------------------

app.get('/api/export', async (c) => {
  const { schemaVersion, tables } = await trainerFor(c.env).exportAll();
  const exportedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  return c.json({ format: 'rematch-export', formatVersion: 1, exportedAt, appVersion: APP_VERSION, schemaVersion, tables }, 200, {
    'Content-Disposition': `attachment; filename="rematch-export-${exportedAt.slice(0, 10)}.json"`,
    ...NO_STORE,
  });
});

export default app satisfies ExportedHandler<Env>;
