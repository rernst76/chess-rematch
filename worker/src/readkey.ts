/**
 * The read key (spec §6.6): a second secret, for Claude's MCP connector. It
 * opens only `/mcp`, which can't change anything; the pairing secret opens
 * everything else. Kept in `_meta`, hashed like the pairing secret.
 */
import { isoSeconds } from './ingest.ts';
import { readMeta, writeMeta } from './migrations.ts';

export const READ_KEY_HASH_KEY = 'read_key_sha256';
const CREATED_KEY = 'read_key_created_at';
const LAST_USED_KEY = 'read_key_last_used_at';
const PUZZLES_KEY = 'read_key_puzzles';
const TIME_ZONE_KEY = 'last_time_zone';
export const READ_KEY_PREFIX = 'rmr_';
const LAST_USED_EVERY_MS = 60 * 60 * 1000;

/** What the key's owner lets Claude do beyond statistics. */
export interface ReadKeyOptions {
  /** `get_puzzle`: positions and solutions, one puzzle at a time. */
  puzzles: boolean;
}

export interface ReadKeyStatus extends ReadKeyOptions {
  active: boolean;
  createdAt: string | null;
  /** Kept to the hour or so. */
  lastUsedAt: string | null;
}

export function readKeyStatus(sql: SqlStorage): ReadKeyStatus {
  return {
    active: readMeta(sql, READ_KEY_HASH_KEY) !== null,
    createdAt: readMeta(sql, CREATED_KEY),
    lastUsedAt: readMeta(sql, LAST_USED_KEY),
    puzzles: readMeta(sql, PUZZLES_KEY) === '1',
  };
}

export function setReadKeyOptions(sql: SqlStorage, options: Partial<ReadKeyOptions>): void {
  if (options.puzzles !== undefined) writeMeta(sql, PUZZLES_KEY, options.puzzles ? '1' : '0');
}

/** Stores a new key's hash, replacing any key before it. Options not given are off. */
export function storeReadKey(sql: SqlStorage, hash: string, options: Partial<ReadKeyOptions>, now: Date): void {
  deleteReadKey(sql);
  writeMeta(sql, READ_KEY_HASH_KEY, hash);
  writeMeta(sql, CREATED_KEY, isoSeconds(now));
  setReadKeyOptions(sql, options);
}

export function deleteReadKey(sql: SqlStorage): void {
  for (const key of [READ_KEY_HASH_KEY, CREATED_KEY, LAST_USED_KEY, PUZZLES_KEY]) sql.exec('DELETE FROM _meta WHERE key = ?', key);
}

export function touchReadKey(sql: SqlStorage, now: Date): void {
  const last = readMeta(sql, LAST_USED_KEY);
  if (last === null || now.getTime() - Date.parse(last) >= LAST_USED_EVERY_MS) writeMeta(sql, LAST_USED_KEY, isoSeconds(now));
}

/** `{puzzles?: boolean}`; anything else is refused. */
export function validateReadKeyOptions(x: unknown): { ok: true; value: Partial<ReadKeyOptions> } | { ok: false; error: string } {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return { ok: false, error: 'options must be an object' };
  const value: Partial<ReadKeyOptions> = {};
  for (const [k, v] of Object.entries(x)) {
    if (k !== 'puzzles') return { ok: false, error: `unknown option ${k}` };
    if (typeof v !== 'boolean') return { ok: false, error: `${k} must be a boolean` };
    value[k] = v;
  }
  return { ok: true, value };
}

/** The app's time zone, so days in an answer are the owner's days. */
export const lastTimeZone = (sql: SqlStorage): string => readMeta(sql, TIME_ZONE_KEY) ?? 'UTC';

export function rememberTimeZone(sql: SqlStorage, timeZone: string): void {
  if (readMeta(sql, TIME_ZONE_KEY) !== timeZone) writeMeta(sql, TIME_ZONE_KEY, timeZone);
}
