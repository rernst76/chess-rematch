import { DurableObject } from 'cloudflare:workers';
import { bookmarkKey, readMeta, runMigrations, type MigrationState } from './migrations.ts';
import { MIGRATIONS } from './schema.ts';

/**
 * One instance per user, SQLite-backed (spec §3). Migrations run in the
 * constructor, before any request is served.
 *
 * Never rename or delete this class (spec §11.2).
 */
export class Trainer extends DurableObject<Env> {
  private migration: MigrationState = {
    ok: false,
    version: null,
    latest: MIGRATIONS.length,
    failedVersion: null,
    error: 'migrations have not run',
  };

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => {
      // runMigrations never throws, so a failure leaves the object up and
      // serving 503 rather than resetting it in a loop.
      this.migration = await runMigrations(ctx.storage, MIGRATIONS);
      if (!this.migration.ok) console.error('migration failed', this.migration);
    });
  }

  migrationStatus(): MigrationState {
    return this.migration;
  }

  /** Current schema version, or null if it could not be read. */
  schemaVersion(): number | null {
    return this.migration.version;
  }

  /**
   * Owner-only (wire to HTTP behind pairing auth in plan 1.7): roll the whole
   * object back to the bookmark taken before migrating to `targetVersion`.
   * Returns a bookmark that undoes the restore. The object restarts shortly
   * after returning, and the restore applies when it comes back up.
   *
   * Not testable locally: workerd's local storage has no point-in-time recovery.
   */
  async restoreBeforeMigration(targetVersion: number): Promise<{ undoBookmark: string }> {
    const bookmark = readMeta(this.ctx.storage.sql, bookmarkKey(targetVersion));
    if (!bookmark) throw new Error(`no pre-migration bookmark for v${targetVersion}`);
    const undoBookmark = await this.ctx.storage.onNextSessionRestoreBookmark(bookmark);
    // Abort after this call has returned, so the caller still gets the undo bookmark.
    setTimeout(() => this.ctx.abort('restoring pre-migration bookmark'), 0);
    return { undoBookmark };
  }
}
