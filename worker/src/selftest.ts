/**
 * Restore self-test (plan V.0, spec §11.2): proves on the real Cloudflare
 * account that a migration can be rolled back, without touching the owner's
 * data. It uses a throwaway Durable Object of the same class:
 *
 * 1. The new object runs the migrations in its constructor, which stores a
 *    bookmark from before v1 (under the latest version's key), as any
 *    upgrade does.
 * 2. It writes a marker, then runs the real restore (`restoreBeforeMigration`).
 * 3. Once the object has restarted, the marker must be gone and the
 *    migrations must have run again: the restore took it back to before v1.
 * 4. The throwaway object is deleted, whatever happened.
 *
 * Local workerd has no point-in-time recovery, so there it stops at step 2.
 */
import type { Trainer } from './trainer.ts';
import { MIGRATIONS } from './schema.ts';

export type SelfTestResult =
  | { ok: true; ms: number }
  | { ok: false; step: 'prepare' | 'restore' | 'check'; message: string; ms: number };

export interface SelfTestOptions {
  /** The throwaway object (default: a fresh random name). */
  object: DurableObjectStub<Trainer>;
  /** Re-opens the throwaway object after it restarted. */
  reopen: () => DurableObjectStub<Trainer>;
  pollMs?: number;
  timeoutMs?: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function restoreSelfTest(opts: SelfTestOptions): Promise<SelfTestResult> {
  const started = Date.now();
  const ms = () => Date.now() - started;
  const { pollMs = 500, timeoutMs = 20_000 } = opts;
  const marker = crypto.randomUUID();
  try {
    let prepared: Awaited<ReturnType<Trainer['selftestMark']>>;
    try {
      prepared = await opts.object.selftestMark(marker);
    } catch (e) {
      return { ok: false, step: 'prepare', message: String(e), ms: ms() };
    }
    if (!prepared.hasBookmark) return { ok: false, step: 'prepare', message: 'the new object stored no pre-migration bookmark', ms: ms() };

    // A new object migrates from nothing in one go, so its one bookmark is stored under the latest version.
    const restored = await opts.object.restoreBeforeMigration(MIGRATIONS.length);
    if (!restored.ok) return { ok: false, step: 'restore', message: restored.message, ms: ms() };

    let last = 'the object did not come back';
    while (ms() < timeoutMs) {
      await sleep(pollMs);
      try {
        const now = await opts.reopen().selftestRead();
        if (now.marker === null && now.schemaVersion === MIGRATIONS.length) return { ok: true, ms: ms() };
        last = now.marker === marker ? 'the marker is still there: the restore has not applied' : `unexpected state ${JSON.stringify(now)}`;
      } catch (e) {
        last = String(e); // expected once or twice while the object restarts
      }
    }
    return { ok: false, step: 'check', message: last, ms: ms() };
  } finally {
    try {
      await opts.reopen().selftestCleanup();
    } catch (e) {
      console.error('restore self-test cleanup failed', e);
    }
  }
}
