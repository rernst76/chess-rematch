/**
 * Capture health (plan 1.10, spec §3 "Scheduled jobs").
 *
 * The signal is the extension's last *contact*, not the last ingest: a sync
 * with no new runs still calls `/api/runs/known`, so "no contact in 48 h"
 * means capture is broken (extension off, browser closed, pairing lost),
 * while "no ingest" would also fire whenever the owner just didn't play.
 */
import { isoSeconds } from './ingest.ts';
import { readMeta, writeMeta } from './migrations.ts';

export const LAST_CAPTURE_KEY = 'last_capture_at';
export const LAST_INGEST_KEY = 'last_ingest_at';
/** Set by the nightly check when capture went stale; cleared on the next contact. */
export const CAPTURE_STALE_SINCE_KEY = 'capture_stale_since';
export const CAPTURE_CHECKED_KEY = 'capture_checked_at';

export const STALE_AFTER_MS = 48 * 60 * 60 * 1000;
export const NIGHTLY_MS = 24 * 60 * 60 * 1000;

export interface CaptureHealth {
  /** 'never': no extension has synced yet. */
  status: 'ok' | 'stale' | 'never';
  lastCaptureAt: string | null;
  lastIngestAt: string | null;
  /** When the nightly check first saw it stale, if it has. */
  staleSince: string | null;
  checkedAt: string | null;
}

export function recordCaptureContact(sql: SqlStorage, now: Date, ingestedRun = false): void {
  writeMeta(sql, LAST_CAPTURE_KEY, isoSeconds(now));
  if (ingestedRun) writeMeta(sql, LAST_INGEST_KEY, isoSeconds(now));
  sql.exec('DELETE FROM _meta WHERE key = ?', CAPTURE_STALE_SINCE_KEY);
}

export function captureHealth(sql: SqlStorage, now: Date): CaptureHealth {
  const lastCaptureAt = readMeta(sql, LAST_CAPTURE_KEY);
  const stale = lastCaptureAt !== null && now.getTime() - Date.parse(lastCaptureAt) > STALE_AFTER_MS;
  return {
    status: lastCaptureAt === null ? 'never' : stale ? 'stale' : 'ok',
    lastCaptureAt,
    lastIngestAt: readMeta(sql, LAST_INGEST_KEY),
    staleSince: readMeta(sql, CAPTURE_STALE_SINCE_KEY),
    checkedAt: readMeta(sql, CAPTURE_CHECKED_KEY),
  };
}

/** The nightly check: record when capture first went stale. Push/email hooks go here later. */
export function nightlyCaptureCheck(sql: SqlStorage, now: Date): CaptureHealth {
  const health = captureHealth(sql, now);
  if (health.status === 'stale' && health.staleSince === null) writeMeta(sql, CAPTURE_STALE_SINCE_KEY, isoSeconds(now));
  writeMeta(sql, CAPTURE_CHECKED_KEY, isoSeconds(now));
  return captureHealth(sql, now);
}
