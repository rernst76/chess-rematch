import { Hono, type MiddlewareHandler } from 'hono';
import { bearerToken } from './pairing.ts';
import { PAIRED_PAGE, SETUP_PAGE } from './setup-page.ts';
import { Trainer } from './trainer.ts';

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
app.get('/api/version', (c) => c.json({ appVersion: c.env.APP_VERSION }));

app.get('/api/health', requireMigrated, async (c) => {
  const status = await trainerFor(c.env).migrationStatus();
  return c.json({ ok: true, schemaVersion: status.version });
});

app.get('/', async (c) => {
  const paired = await trainerFor(c.env).isPaired();
  return c.html(paired ? PAIRED_PAGE : SETUP_PAGE, 200, NO_STORE);
});

app.get('/api/setup', async (c) => c.json({ paired: await trainerFor(c.env).isPaired() }));

// First visitor claims the instance (spec §3). The secret is returned only here, once.
app.post('/api/setup', async (c) => {
  const claimed = await trainerFor(c.env).claimPairing();
  if (!claimed) return c.json({ error: 'already_paired' }, 409);
  return c.json(claimed, 201, NO_STORE);
});

// ---- Owner admin: paired, but works even when a migration has failed ------

app.use('/api/admin/*', requirePairing);

app.post('/api/admin/rotate-pairing', async (c) => c.json(await trainerFor(c.env).rotatePairing(), 200, NO_STORE));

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

// ---- Everything else under /api: paired and migrated ----------------------

app.use('/api/*', requirePairing, requireMigrated);

// Lets the extension's options page and the PWA test a pairing.
app.get('/api/auth/check', (c) => c.body(null, 204));

export default app satisfies ExportedHandler<Env>;
