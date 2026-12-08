/**
 * Durable Object schema migration runner (spec §11.2).
 *
 * - The schema version lives in `_meta` (key `schema_version`), because DO
 *   SQLite rejects `PRAGMA user_version` with SQLITE_AUTH.
 * - Before applying anything, a PITR bookmark is stored in `_meta` under
 *   `pre_migration_bookmark_v{target}` so the owner can roll back.
 * - Each migration runs in its own `transactionSync` together with the version
 *   bump, so a step either fully applies or leaves no trace.
 * - Failures never throw out of the runner: the caller gets a failed state and
 *   serves 503 until a fixed release is deployed or the owner restores.
 */

export interface Migration {
  /** 1, 2, 3, … with no gaps. */
  version: number;
  name: string;
  up(sql: SqlStorage): void;
}

export type MigrationState =
  | { ok: true; version: number; latest: number }
  | { ok: false; version: number | null; latest: number; failedVersion: number | null; error: string };

export class MigrationStateError extends Error {
  override name = 'MigrationStateError';
}

const META_DDL = 'CREATE TABLE IF NOT EXISTS _meta (key TEXT PRIMARY KEY, value TEXT)';
const SCHEMA_VERSION_KEY = 'schema_version';

export function bookmarkKey(targetVersion: number): string {
  return `pre_migration_bookmark_v${targetVersion}`;
}

export function readMeta(sql: SqlStorage, key: string): string | null {
  const row = sql.exec<{ value: string }>('SELECT value FROM _meta WHERE key = ?', key).toArray()[0];
  return row ? row.value : null;
}

export function writeMeta(sql: SqlStorage, key: string, value: string): void {
  sql.exec('INSERT OR REPLACE INTO _meta (key, value) VALUES (?, ?)', key, value);
}

/** The stored schema version; 0 if never migrated. Throws on a corrupt value. */
export function readSchemaVersion(sql: SqlStorage): number {
  sql.exec(META_DDL);
  const raw = readMeta(sql, SCHEMA_VERSION_KEY);
  if (raw === null) return 0;
  if (!/^\d+$/.test(raw)) {
    throw new MigrationStateError(`corrupt _meta.schema_version: ${JSON.stringify(raw)}`);
  }
  return Number(raw);
}

export function validateMigrations(migrations: readonly Migration[]): void {
  migrations.forEach((m, i) => {
    if (m.version !== i + 1) {
      throw new MigrationStateError(`migration #${i} has version ${m.version}; expected ${i + 1} (no gaps, in order)`);
    }
  });
}

export async function runMigrations(
  storage: DurableObjectStorage,
  migrations: readonly Migration[],
): Promise<MigrationState> {
  const sql = storage.sql;
  const latest = migrations.length;

  let current: number;
  try {
    validateMigrations(migrations);
    current = readSchemaVersion(sql);
  } catch (e) {
    return { ok: false, version: null, latest, failedVersion: null, error: String(e) };
  }

  // A newer schema than this code knows about: a rolled-back deploy. Expand →
  // migrate → contract keeps N-1 code working against an N schema (§11.2).
  if (current >= latest) return { ok: true, version: current, latest };

  try {
    const bookmark = await storage.getCurrentBookmark();
    writeMeta(sql, bookmarkKey(latest), bookmark);
  } catch (e) {
    // Without a bookmark there is no rollback; don't migrate.
    return { ok: false, version: current, latest, failedVersion: current + 1, error: `bookmark failed: ${String(e)}` };
  }

  for (const m of migrations.slice(current)) {
    try {
      storage.transactionSync(() => {
        m.up(sql);
        writeMeta(sql, SCHEMA_VERSION_KEY, String(m.version));
      });
      current = m.version;
    } catch (e) {
      return { ok: false, version: current, latest, failedVersion: m.version, error: `${m.name}: ${String(e)}` };
    }
  }
  return { ok: true, version: current, latest };
}
