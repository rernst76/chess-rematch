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
const OPTION_KEYS: { [K in keyof ReadKeyOptions]: string } = { puzzles: 'read_key_puzzles', engine: 'read_key_engine' };
const OPTION_NAMES = Object.keys(OPTION_KEYS) as (keyof ReadKeyOptions)[];
const TIME_ZONE_KEY = 'last_time_zone';
export const READ_KEY_PREFIX = 'rmr_';
const LAST_USED_EVERY_MS = 60 * 60 * 1000;

/** What the key's owner lets Claude do beyond statistics. */
export interface ReadKeyOptions {
  /** `get_puzzle`: positions and solutions, one puzzle at a time. */
  puzzles: boolean;
  /** `analyze_position`: Stockfish in the Worker. Needs Cloudflare's paid plan (CPU time). */
  engine: boolean;
}

export interface ReadKeyStatus extends ReadKeyOptions {
  active: boolean;
  createdAt: string | null;
  /** Kept to the hour or so. */
  lastUsedAt: string | null;
}

export const readKeyOptions = (sql: SqlStorage): ReadKeyOptions => ({
  puzzles: readMeta(sql, OPTION_KEYS.puzzles) === '1',
  engine: readMeta(sql, OPTION_KEYS.engine) === '1',
});

export function readKeyStatus(sql: SqlStorage): ReadKeyStatus {
  return {
    active: readMeta(sql, READ_KEY_HASH_KEY) !== null,
    createdAt: readMeta(sql, CREATED_KEY),
    lastUsedAt: readMeta(sql, LAST_USED_KEY),
    ...readKeyOptions(sql),
  };
}

export function setReadKeyOptions(sql: SqlStorage, options: Partial<ReadKeyOptions>): void {
  for (const name of OPTION_NAMES) {
    const on = options[name];
    if (on !== undefined) writeMeta(sql, OPTION_KEYS[name], on ? '1' : '0');
  }
}

/** Stores a new key's hash, replacing any key before it. Options not given are off. */
export function storeReadKey(sql: SqlStorage, hash: string, options: Partial<ReadKeyOptions>, now: Date): void {
  deleteReadKey(sql);
  writeMeta(sql, READ_KEY_HASH_KEY, hash);
  writeMeta(sql, CREATED_KEY, isoSeconds(now));
  setReadKeyOptions(sql, options);
}

export function deleteReadKey(sql: SqlStorage): void {
  for (const key of [READ_KEY_HASH_KEY, CREATED_KEY, LAST_USED_KEY, ...Object.values(OPTION_KEYS)]) sql.exec('DELETE FROM _meta WHERE key = ?', key);
}

export function touchReadKey(sql: SqlStorage, now: Date): void {
  const last = readMeta(sql, LAST_USED_KEY);
  if (last === null || now.getTime() - Date.parse(last) >= LAST_USED_EVERY_MS) writeMeta(sql, LAST_USED_KEY, isoSeconds(now));
}

/** `{puzzles?, engine?}`, both booleans; anything else is refused. */
export function validateReadKeyOptions(x: unknown): { ok: true; value: Partial<ReadKeyOptions> } | { ok: false; error: string } {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return { ok: false, error: 'options must be an object' };
  const value: Partial<ReadKeyOptions> = {};
  for (const [k, v] of Object.entries(x)) {
    const name = OPTION_NAMES.find((n) => n === k);
    if (!name) return { ok: false, error: `unknown option ${k}` };
    if (typeof v !== 'boolean') return { ok: false, error: `${k} must be a boolean` };
    value[name] = v;
  }
  return { ok: true, value };
}

/** The app's time zone, so days in an answer are the owner's days. */
export const lastTimeZone = (sql: SqlStorage): string => readMeta(sql, TIME_ZONE_KEY) ?? 'UTC';

export function rememberTimeZone(sql: SqlStorage, timeZone: string): void {
  if (readMeta(sql, TIME_ZONE_KEY) !== timeZone) writeMeta(sql, TIME_ZONE_KEY, timeZone);
}
