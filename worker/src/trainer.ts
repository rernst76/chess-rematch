import { themeStats, type Stats, type StatsOptions } from './stats.ts';
import { DurableObject } from 'cloudflare:workers';
import { bookmarkKey, readMeta, runMigrations, writeMeta, type MigrationState } from './migrations.ts';
import {
  addPuzzleObjects,
  exportTables,
  ingestRun,
  knownRuns,
  pendingPuzzles,
  validateIngestPayload,
  validatePuzzleObjects,
  type IngestSummary,
  type PuzzleObjectsSummary,
} from './ingest.ts';
import { describeData, overview, practiceStats, puzzleDetails, reviewHistory } from './insights.ts';
import type { Answer, Question } from './mcp.ts';
import { runQuery } from './query.ts';
import {
  deleteReadKey,
  lastTimeZone,
  READ_KEY_HASH_KEY,
  READ_KEY_PREFIX,
  readKeyStatus,
  rememberTimeZone,
  setReadKeyOptions,
  storeReadKey,
  touchReadKey,
  validateReadKeyOptions,
  type ReadKeyOptions,
  type ReadKeyStatus,
} from './readkey.ts';
import { digestsEqual, generateSecret, PAIRING_HASH_KEY, sha256Hex } from './pairing.ts';
import { MIGRATIONS } from './schema.ts';
import {
  drillScores,
  practiceQueue,
  recordDrill,
  recordPractice,
  validateDrill,
  validatePractice,
  type PracticeMode,
  type PracticeQueue,
} from './practice.ts';
import {
  dueQueue,
  readSettings,
  recordReview,
  validateReview,
  validateSettings,
  writeSettings,
  type DueQueue,
  type ReviewResult,
  type Settings,
} from './review.ts';
import { forceRetag, needsRetag, RETAG_MAX_BATCHES, retagBatch, retagPending, type RetagSummary } from './tags.ts';
import { captureHealth, NIGHTLY_MS, nightlyCaptureCheck, recordCaptureContact, type CaptureHealth } from './health.ts';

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
      // The nightly alarm (capture health, later housekeeping) starts on first activation.
      // A new tagger version re-tags every puzzle from the alarm, starting now (spec §11.3).
      if (this.migration.ok && needsRetag(ctx.storage.sql)) await ctx.storage.setAlarm(Date.now());
      else if ((await ctx.storage.getAlarm()) === null) await ctx.storage.setAlarm(Date.now() + NIGHTLY_MS);
    });
  }

  /**
   * Nightly jobs, and re-tagging in batches while a new tagger version is
   * pending (then the alarm comes back after a second). Always reschedules
   * itself; a failed job is logged, not retried in a loop.
   */
  override async alarm(): Promise<void> {
    let retagging = false;
    try {
      if (this.migration.ok && retagPending(this.ctx.storage.sql)) {
        const sql = this.ctx.storage.sql;
        const summary = this.ctx.storage.transactionSync(() => retagBatch(sql));
        if (summary.failed.length) console.warn('retag: puzzles left without lichess themes', summary.failed);
        retagging = !summary.done;
      }
    } catch (e) {
      console.error('retag failed', e);
    }
    if (retagging) {
      await this.ctx.storage.setAlarm(Date.now() + 1000);
      return;
    }
    try {
      if (this.migration.ok) {
        const health = nightlyCaptureCheck(this.ctx.storage.sql, new Date());
        if (health.status === 'stale') console.warn('capture is stale', health);
      }
    } catch (e) {
      console.error('nightly alarm failed', e);
    }
    await this.ctx.storage.setAlarm(Date.now() + NIGHTLY_MS);
  }

  /**
   * Owner admin: re-tag stored puzzles now (plan 3.4). With `force`, even when
   * they're already tagged with the current version. At most
   * RETAG_MAX_BATCHES batches per call, to stay inside the CPU limit:
   * `done: false` means call again (the alarm also carries on by itself).
   */
  async retagAll(force: boolean): Promise<{ ok: true; summary: RetagSummary } | { ok: false; error: 'retag_failed'; message: string }> {
    const sql = this.ctx.storage.sql;
    const total: RetagSummary = { tagged: 0, failed: [], done: false };
    try {
      if (force) forceRetag(sql);
      for (let i = 0; i < RETAG_MAX_BATCHES && retagPending(sql); i++) {
        const batch = this.ctx.storage.transactionSync(() => retagBatch(sql));
        total.tagged += batch.tagged;
        total.failed.push(...batch.failed);
      }
      total.done = !retagPending(sql);
      // Unfinished: let the alarm carry on in case the caller doesn't come back.
      if (!total.done) await this.ctx.storage.setAlarm(Date.now() + 1000);
      return { ok: true, summary: total };
    } catch (e) {
      console.error('retagAll failed', e);
      return { ok: false, error: 'retag_failed', message: String(e) };
    }
  }

  captureHealth(): CaptureHealth {
    return captureHealth(this.ctx.storage.sql, new Date());
  }

  migrationStatus(): MigrationState {
    return this.migration;
  }

  /** Current schema version, or null if it could not be read. */
  schemaVersion(): number | null {
    return this.migration.version;
  }

  /**
   * Ingest one captured run (spec §6.1). The payload is untrusted: it's
   * validated here, then applied in a single transaction.
   */
  ingest(payload: unknown): { ok: true; summary: IngestSummary } | { ok: false; error: 'bad_payload' | 'ingest_failed'; message: string } {
    const valid = validateIngestPayload(payload);
    if (!valid.ok) return { ok: false, error: 'bad_payload', message: valid.error };
    try {
      const sql = this.ctx.storage.sql;
      const summary = this.ctx.storage.transactionSync(() => {
        const result = ingestRun(sql, valid.value);
        recordCaptureContact(sql, new Date(), result.run === 'inserted');
        return result;
      });
      return { ok: true, summary };
    } catch (e) {
      console.error('ingest failed', e);
      return { ok: false, error: 'ingest_failed', message: String(e) };
    }
  }

  /** Store puzzle objects for puzzles already known from a run (spec §6.1 step 4). Untrusted input. */
  addPuzzleObjects(body: unknown): { ok: true; summary: PuzzleObjectsSummary } | { ok: false; error: 'bad_payload' | 'ingest_failed'; message: string } {
    const valid = validatePuzzleObjects(body);
    if (!valid.ok) return { ok: false, error: 'bad_payload', message: valid.error };
    try {
      const sql = this.ctx.storage.sql;
      const summary = this.ctx.storage.transactionSync(() => {
        const result = addPuzzleObjects(sql, valid.value);
        recordCaptureContact(sql, new Date());
        return result;
      });
      return { ok: true, summary };
    } catch (e) {
      console.error('addPuzzleObjects failed', e);
      return { ok: false, error: 'ingest_failed', message: String(e) };
    }
  }

  pendingPuzzles(limit: number): number[] {
    return pendingPuzzles(this.ctx.storage.sql, limit);
  }

  /** Called at the start of every extension sync, so it doubles as the capture heartbeat. */
  knownRuns(shortUuids: string[]): { known: string[]; newestPlayedAt: string | null } {
    recordCaptureContact(this.ctx.storage.sql, new Date());
    return knownRuns(this.ctx.storage.sql, shortUuids);
  }

  exportAll(): { schemaVersion: number | null; tables: ReturnType<typeof exportTables> } {
    return { schemaVersion: this.migration.version, tables: exportTables(this.ctx.storage.sql) };
  }

  // ---- Review (plan 2.1, spec §6.3) ----

  dueQueue(opts: { timeZone: string; limit: number }): DueQueue {
    rememberTimeZone(this.ctx.storage.sql, opts.timeZone);
    return dueQueue(this.ctx.storage.sql, { now: new Date(), ...opts });
  }

  /** Theme stats (plan 3.1). */
  stats(opts: Omit<StatsOptions, 'now'>): Stats {
    return themeStats(this.ctx.storage.sql, { now: new Date(), ...opts });
  }

  /** Record one review from the app. Untrusted input. */
  recordReview(body: unknown): ReviewResult | { ok: false; error: 'bad_review' | 'review_failed'; message: string } {
    const valid = validateReview(body, new Date());
    if (!valid.ok) return { ok: false, error: 'bad_review', message: valid.error };
    try {
      return this.ctx.storage.transactionSync(() => recordReview(this.ctx.storage.sql, valid.value));
    } catch (e) {
      console.error('recordReview failed', e);
      return { ok: false, error: 'review_failed', message: String(e) };
    }
  }

  settings(): Settings {
    return readSettings(this.ctx.storage.sql);
  }

  // ---- Practice (plan V.1, spec §6.5): never touches cards or reviews ----

  practiceQueue(opts: { timeZone: string; mode: PracticeMode; limit: number }): PracticeQueue {
    return practiceQueue(this.ctx.storage.sql, { now: new Date(), ...opts });
  }

  recordPractice(body: unknown): { ok: true; recorded: boolean } | { ok: false; error: 'bad_attempt' | 'unknown_puzzle'; message: string } {
    const valid = validatePractice(body, new Date());
    if (!valid.ok) return { ok: false, error: 'bad_attempt', message: valid.error };
    return recordPractice(this.ctx.storage.sql, valid.value);
  }

  recordDrill(body: unknown): { ok: true; recorded: boolean } | { ok: false; error: 'bad_drill'; message: string } {
    const valid = validateDrill(body, new Date());
    if (!valid.ok) return { ok: false, error: 'bad_drill', message: valid.error };
    return { ok: true, ...recordDrill(this.ctx.storage.sql, valid.value) };
  }

  drillScores(): ReturnType<typeof drillScores> {
    return drillScores(this.ctx.storage.sql);
  }

  updateSettings(body: unknown): { ok: true; settings: Settings } | { ok: false; error: 'bad_settings'; message: string } {
    const sql = this.ctx.storage.sql;
    const valid = validateSettings(body, readSettings(sql));
    if (!valid.ok) return { ok: false, error: 'bad_settings', message: valid.error };
    return { ok: true, settings: writeSettings(sql, valid.value) };
  }

  // ---- Claude access (plan M, spec §6.6): the read key and the read-only questions it allows ----

  readKeyStatus(): ReadKeyStatus {
    return readKeyStatus(this.ctx.storage.sql);
  }

  /** Makes a new read key, replacing any other. The only time the key is returned. */
  async createReadKey(body: unknown): Promise<{ ok: true; key: string; status: ReadKeyStatus } | { ok: false; message: string }> {
    const valid = validateReadKeyOptions(body);
    if (!valid.ok) return { ok: false, message: valid.error };
    const key = READ_KEY_PREFIX + generateSecret();
    const hash = await sha256Hex(key);
    this.ctx.storage.transactionSync(() => storeReadKey(this.ctx.storage.sql, hash, valid.value, new Date()));
    return { ok: true, key, status: this.readKeyStatus() };
  }

  updateReadKey(body: unknown): { ok: true; status: ReadKeyStatus } | { ok: false; error: 'bad_request' | 'no_key'; message: string } {
    const valid = validateReadKeyOptions(body);
    if (!valid.ok) return { ok: false, error: 'bad_request', message: valid.error };
    if (!this.readKeyStatus().active) return { ok: false, error: 'no_key', message: 'there is no read key' };
    setReadKeyOptions(this.ctx.storage.sql, valid.value);
    return { ok: true, status: this.readKeyStatus() };
  }

  deleteReadKey(): ReadKeyStatus {
    this.ctx.storage.transactionSync(() => deleteReadKey(this.ctx.storage.sql));
    return this.readKeyStatus();
  }

  /** `off`: no read key exists, so `/mcp` isn't there. */
  async checkReadKey(token: string | null): Promise<{ access: 'off' | 'refused' } | { access: 'ok'; options: ReadKeyOptions }> {
    const sql = this.ctx.storage.sql;
    if (!this.readKeyStatus().active) return { access: 'off' };
    const given = token === null ? null : await sha256Hex(token);
    // Read after the await: the key may have been replaced meanwhile.
    const stored = readMeta(sql, READ_KEY_HASH_KEY);
    if (given === null || stored === null || !digestsEqual(given, stored)) return { access: 'refused' };
    touchReadKey(sql, new Date());
    const { puzzles } = this.readKeyStatus();
    return { access: 'ok', options: { puzzles } };
  }

  /** Answers one MCP tool call. Reads only. */
  answer(q: Question): Answer {
    const sql = this.ctx.storage.sql;
    const json = (value: unknown): Answer => ({ ok: true, json: JSON.stringify(value) });
    const checked = <T extends { ok: true } | { ok: false; message: string }>(r: T): Answer => {
      if (!r.ok) return r;
      const { ok: _ok, ...rest } = r;
      return json(rest);
    };
    try {
      if (q.tool === 'describe') return json(describeData(sql));
      if (q.tool === 'query') {
        const r = runQuery(this.ctx.storage, q.sql);
        return r.ok ? json(r.result) : r;
      }
      const clock = { now: new Date(), timeZone: q.timeZone ?? lastTimeZone(sql) };
      switch (q.tool) {
        case 'overview':
          return json(overview(sql, { ...clock, days: q.days }));
        case 'themes':
          return json(themeStats(sql, { ...clock, minSeen: q.minSeen, weeks: q.weeks, recentDays: q.recentDays }));
        case 'history':
          return checked(reviewHistory(sql, { ...clock, from: q.from, to: q.to, groupBy: q.groupBy, theme: q.theme }));
        case 'practice':
          return json(practiceStats(sql, { ...clock, days: q.days }));
        case 'puzzle':
          return checked(puzzleDetails(sql, { ...clock, puzzleId: q.puzzleId }));
      }
    } catch (e) {
      console.error('MCP tool failed', q.tool, e);
      return { ok: false, message: `Rematch couldn't answer that: ${String(e)}` };
    }
  }

  isPaired(): boolean {
    return readMeta(this.ctx.storage.sql, PAIRING_HASH_KEY) !== null;
  }

  /**
   * Claim an unpaired instance: create the pairing secret and return it. This
   * is the only time the secret is ever returned. Returns null if already
   * paired. Atomic: the hash is computed first, then a single INSERT OR IGNORE
   * decides the winner, so concurrent claims can't both succeed.
   */
  async claimPairing(): Promise<{ secret: string } | null> {
    const secret = generateSecret();
    const hash = await sha256Hex(secret);
    const cursor = this.ctx.storage.sql.exec('INSERT OR IGNORE INTO _meta (key, value) VALUES (?, ?)', PAIRING_HASH_KEY, hash);
    return cursor.rowsWritten > 0 ? { secret } : null;
  }

  /** Owner-only: replace the secret, which unpairs every existing device. */
  async rotatePairing(): Promise<{ secret: string }> {
    const secret = generateSecret();
    writeMeta(this.ctx.storage.sql, PAIRING_HASH_KEY, await sha256Hex(secret));
    return { secret };
  }

  async verifyToken(token: string): Promise<boolean> {
    const stored = readMeta(this.ctx.storage.sql, PAIRING_HASH_KEY);
    if (stored === null) return false;
    return digestsEqual(await sha256Hex(token), stored);
  }

  /**
   * Owner-only (HTTP route behind pairing auth: POST /api/admin/restore): roll the whole
   * object back to the bookmark taken before migrating to `targetVersion`.
   * Returns a bookmark that undoes the restore. The object restarts shortly
   * after returning, and the restore applies when it comes back up.
   *
   * Not testable locally: workerd's local storage has no point-in-time recovery.
   */
  async restoreBeforeMigration(
    targetVersion: number,
  ): Promise<{ ok: true; undoBookmark: string } | { ok: false; error: 'no_bookmark' | 'restore_failed'; message: string }> {
    const bookmark = readMeta(this.ctx.storage.sql, bookmarkKey(targetVersion));
    if (!bookmark) return { ok: false, error: 'no_bookmark', message: `no pre-migration bookmark for v${targetVersion}` };
    let undoBookmark: string;
    try {
      undoBookmark = await this.ctx.storage.onNextSessionRestoreBookmark(bookmark);
    } catch (e) {
      return { ok: false, error: 'restore_failed', message: String(e) };
    }
    // Abort after this call has returned, so the caller still gets the undo bookmark.
    setTimeout(() => this.ctx.abort('restoring pre-migration bookmark'), 0);
    return { ok: true, undoBookmark };
  }

  // ---- Restore self-test (plan V.0, spec §11.2) ----
  // Used only on a throwaway object (`restoreSelfTest` in selftest.ts), never on the owner's.

  /** Leaves a marker the restore should take away; says whether the pre-migration bookmark (from before v1, on a new object) exists. */
  selftestMark(marker: string): { schemaVersion: number | null; hasBookmark: boolean } {
    writeMeta(this.ctx.storage.sql, SELFTEST_MARKER_KEY, marker);
    return { schemaVersion: this.migration.version, hasBookmark: readMeta(this.ctx.storage.sql, bookmarkKey(MIGRATIONS.length)) !== null };
  }

  selftestRead(): { schemaVersion: number | null; marker: string | null } {
    return { schemaVersion: this.migration.version, marker: readMeta(this.ctx.storage.sql, SELFTEST_MARKER_KEY) };
  }

  /** Deletes everything this throwaway object holds, alarm included. */
  async selftestCleanup(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
}

const SELFTEST_MARKER_KEY = 'selftest_marker';
