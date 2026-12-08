import { Hono } from 'hono';
import { Trainer } from './trainer.ts';

export { Trainer };

type AppEnv = { Bindings: Env };

const app = new Hono<AppEnv>();

// v1 is single-tenant (spec §3): one DO per deployment. Pairing auth (plan 1.7)
// will resolve the user before this point.
export function trainerFor(env: Env, user = 'owner'): DurableObjectStub<Trainer> {
  return env.TRAINER.get(env.TRAINER.idFromName(user));
}

// Served even when the DO is broken, so clients can tell which release is live.
app.get('/api/version', (c) => c.json({ appVersion: c.env.APP_VERSION }));

// Every other API route needs a migrated DO (spec §11.2 step 4).
app.use('/api/*', async (c, next) => {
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
});

app.get('/api/health', async (c) => {
  const status = await trainerFor(c.env).migrationStatus();
  return c.json({ ok: true, schemaVersion: status.version });
});

export default app satisfies ExportedHandler<Env>;
