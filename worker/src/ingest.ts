/**
 * Ingest one captured run into the DO (spec §5, §6.1 steps 3-5).
 *
 * The extension forwards raw responses and parses nothing (§3), so this is
 * where payloads are validated and parsed. Everything runs synchronously so
 * the caller can wrap it in one `transactionSync`: a run is ingested whole or
 * not at all.
 *
 * Idempotency: a run/puzzle *encounter* is acted on (card created, or a Rush
 * review recorded) only when its `run_puzzles` row is first inserted. So
 * re-ingesting a run never creates a second card or a second review, and the
 * run that created a card never also reviews it.
 */
import { parsePuzzle, type PuzzlePageObject } from '@rematch/shared';
import { createEmptyCard, fsrs, FSRSVersion, generatorParameters, Rating, type Card, type Grade } from 'ts-fsrs';
import { writeLichessTags } from './tags.ts';

/** Bump when parsing changes derived columns; rows are rebuilt from raw_json (§11.3). */
export const PARSER_VERSION = 1;

/** Bump when FSRS parameters change (§11.3). */
export const FSRS_PARAMS_VERSION = 1;
const FSRS_LIB = `ts-fsrs@${FSRSVersion.replace(/^v/, '')}`;
export const scheduler = fsrs(generatorParameters());

// ---- Payload ---------------------------------------------------------------

/** One entry of `GetPuzzlesStats` → `recentPuzzleRushes` (§4.1). Protobuf-JSON: zero fields are omitted. */
export interface RunListEntry {
  shortUuid: string;
  timestamp: string;
  type?: string;
  result?: number;
  longestStreak?: number;
  highestResolvedRating?: number;
  timePerPuzzle?: number;
}

export interface ViewProblem {
  problemId: number;
  rating?: number;
  initialFen: string;
  userColor: 'white' | 'black';
  isPassed?: boolean;
  isComplete?: boolean;
}

/** `challenge/view` response (§4.2). */
export interface ChallengeView {
  type?: string;
  duration?: number;
  problems: ViewProblem[];
  [key: string]: unknown;
}

export interface IngestPayload {
  run: RunListEntry;
  /** The run's long UUID, extracted by the extension from the run page (§4.2). */
  challengeUuid: string;
  view: ChallengeView;
  /** Signed-in puzzle page objects (§4.4), for any subset of the run's puzzles. */
  puzzles: { id: number; puzzleObj: PuzzlePageObject }[];
}

export type Validated<T> = { ok: true; value: T } | { ok: false; error: string };

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isInt = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x);
const optional = (x: unknown, check: (v: unknown) => boolean) => x === undefined || check(x);

/** Check the shape of an untrusted payload. Unknown extra fields are kept (they go into raw_json). */
export function validateIngestPayload(x: unknown): Validated<IngestPayload> {
  const fail = (error: string): Validated<IngestPayload> => ({ ok: false, error });
  if (!isObject(x)) return fail('payload must be an object');
  const { run, challengeUuid, view, puzzles } = x;

  if (!isObject(run)) return fail('run must be an object');
  if (typeof run.shortUuid !== 'string' || !/^[A-Za-z0-9]{1,32}$/.test(run.shortUuid)) return fail('run.shortUuid is missing or malformed');
  if (typeof run.timestamp !== 'string' || Number.isNaN(Date.parse(run.timestamp))) return fail('run.timestamp must be an ISO-8601 time');
  for (const k of ['result', 'longestStreak', 'highestResolvedRating', 'timePerPuzzle'] as const) {
    if (!optional(run[k], isInt)) return fail(`run.${k} must be an integer`);
  }
  if (!optional(run.type, (v) => typeof v === 'string')) return fail('run.type must be a string');

  if (typeof challengeUuid !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(challengeUuid)) {
    return fail('challengeUuid must be a lowercase UUID');
  }

  if (!isObject(view) || !Array.isArray(view.problems)) return fail('view.problems must be an array');
  if (!optional(view.duration, isInt)) return fail('view.duration must be an integer');
  const ids = new Set<number>();
  for (const [i, p] of view.problems.entries()) {
    if (!isObject(p)) return fail(`view.problems[${i}] must be an object`);
    if (!isInt(p.problemId) || p.problemId <= 0) return fail(`view.problems[${i}].problemId must be a positive integer`);
    if (typeof p.initialFen !== 'string' || p.initialFen.split(' ').length < 4) return fail(`view.problems[${i}].initialFen is malformed`);
    if (p.userColor !== 'white' && p.userColor !== 'black') return fail(`view.problems[${i}].userColor must be white or black`);
    if (!optional(p.isPassed, (v) => typeof v === 'boolean')) return fail(`view.problems[${i}].isPassed must be a boolean`);
    if (!optional(p.rating, isInt)) return fail(`view.problems[${i}].rating must be an integer`);
    if (ids.has(p.problemId)) return fail(`view.problems has puzzle ${p.problemId} twice`);
    ids.add(p.problemId);
  }

  if (!Array.isArray(puzzles)) return fail('puzzles must be an array');
  for (const [i, p] of puzzles.entries()) {
    if (!isObject(p) || !isInt(p.id) || !isObject(p.puzzleObj)) return fail(`puzzles[${i}] must be {id, puzzleObj}`);
    if (!ids.has(p.id)) return fail(`puzzles[${i}]: puzzle ${p.id} is not in this run`);
    if (p.puzzleObj.id !== p.id) return fail(`puzzles[${i}]: puzzleObj.id ${String(p.puzzleObj.id)} does not match id ${p.id}`);
  }

  return { ok: true, value: x as unknown as IngestPayload };
}

// ---- Ingest ------------------------------------------------------------------

export interface IngestSummary {
  shortUuid: string;
  /** 'unchanged' when the run was already stored with identical raw data. */
  run: 'inserted' | 'updated' | 'unchanged';
  /** Encounters seen for the first time in this ingest. */
  newEncounters: number;
  /** Puzzles left unfinished when time ran out: stored, but not encounters. */
  unfinished: number[];
  cardsCreated: number[];
  rushReviews: { puzzleId: number; rating: 'again' | 'good'; applied: boolean }[];
  puzzlesEnriched: number[];
  /** Puzzle objects stored raw but not parsed; reprocessing retries them after a parser fix (§11.3). */
  puzzleErrors: { puzzleId: number; error: string }[];
  /** Parsed puzzles the Lichess tagger rejected: stored without lichess themes. */
  tagErrors: { puzzleId: number; error: string }[];
}

/** ISO-8601 UTC to the second, the format SQLite defaults use (`strftime('%Y-%m-%dT%H:%M:%SZ')`). */
export function isoSeconds(d: Date | string | number): string {
  return new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

interface StoredFsrs {
  fsrs_lib: string;
  params_version: number;
  card: Omit<Card, 'due' | 'last_review'> & { due: string; last_review?: string };
}

export function toStored(card: Card): StoredFsrs {
  const { due, last_review, ...rest } = card;
  return {
    fsrs_lib: FSRS_LIB,
    params_version: FSRS_PARAMS_VERSION,
    card: { ...rest, due: isoSeconds(due), ...(last_review ? { last_review: isoSeconds(last_review) } : {}) },
  };
}

export function fromStored(json: string): Card {
  const { card } = JSON.parse(json) as StoredFsrs;
  const { due, last_review, ...rest } = card;
  return { ...rest, due: new Date(due), ...(last_review ? { last_review: new Date(last_review) } : {}) } as Card;
}

/** Ingest a validated payload. Call inside `transactionSync`. */
export function ingestRun(sql: SqlStorage, payload: IngestPayload): IngestSummary {
  const { run, challengeUuid, view } = payload;
  const playedAt = isoSeconds(run.timestamp);
  const summary: IngestSummary = {
    shortUuid: run.shortUuid,
    run: 'unchanged',
    newEncounters: 0,
    unfinished: [],
    cardsCreated: [],
    rushReviews: [],
    puzzlesEnriched: [],
    puzzleErrors: [],
    tagErrors: [],
  };

  // 1. The run (parent of run_puzzles and rush reviews).
  const runRaw = JSON.stringify({ run, challengeUuid, view });
  const existing = sql.exec<{ raw_json: string }>('SELECT raw_json FROM runs WHERE short_uuid = ?', run.shortUuid).toArray()[0];
  if (!existing || existing.raw_json !== runRaw) {
    sql.exec(
      `INSERT INTO runs (short_uuid, challenge_uuid, played_at, type, score, longest_streak, highest_resolved_rating,
                         time_per_puzzle, duration_s, raw_json, parser_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (short_uuid) DO UPDATE SET
         challenge_uuid = excluded.challenge_uuid, played_at = excluded.played_at, type = excluded.type,
         score = excluded.score, longest_streak = excluded.longest_streak,
         highest_resolved_rating = excluded.highest_resolved_rating, time_per_puzzle = excluded.time_per_puzzle,
         duration_s = excluded.duration_s, raw_json = excluded.raw_json, parser_version = excluded.parser_version`,
      run.shortUuid,
      challengeUuid,
      playedAt,
      run.type ?? null,
      run.result ?? 0,
      run.longestStreak ?? 0,
      run.highestResolvedRating ?? null,
      run.timePerPuzzle ?? null,
      view.duration ?? null,
      runRaw,
      PARSER_VERSION,
    );
    summary.run = existing ? 'updated' : 'inserted';
  }

  // 2. Puzzles: a bare row from the run for every puzzle, then enrichment from any puzzle objects.
  for (const p of view.problems) {
    sql.exec(
      'INSERT INTO puzzles (puzzle_id, rating, initial_fen, user_color) VALUES (?, ?, ?, ?) ON CONFLICT (puzzle_id) DO NOTHING',
      p.problemId,
      p.rating ?? null,
      p.initialFen,
      p.userColor,
    );
  }
  for (const { id, puzzleObj } of payload.puzzles) {
    if (enrichPuzzle(sql, id, puzzleObj, summary)) summary.puzzlesEnriched.push(id);
  }

  // 3. Encounters, cards and Rush reviews (§6.1 step 5).
  view.problems.forEach((p, position) => {
    const passed = p.isPassed === true;
    // Still on screen when time ran out (decided 2026-12-08): keep the puzzle row and the raw
    // run, but it isn't an encounter, so no card, no review and no effect on miss rates.
    if (p.isComplete === false && !passed) {
      summary.unfinished.push(p.problemId);
      return;
    }
    const inserted = sql.exec(
      'INSERT OR IGNORE INTO run_puzzles (short_uuid, puzzle_id, position, is_passed) VALUES (?, ?, ?, ?)',
      run.shortUuid,
      p.problemId,
      position,
      passed ? 1 : 0,
    ).rowsWritten;
    if (inserted === 0) return; // already processed in an earlier ingest
    summary.newEncounters++;

    const card = sql.exec<{ fsrs: string; created_at: string }>('SELECT fsrs, created_at FROM cards WHERE puzzle_id = ?', p.problemId).toArray()[0];
    if (!card) {
      if (passed) return; // a pass on a puzzle without a card is just a statistic
      const fresh = createEmptyCard(new Date(playedAt));
      sql.exec(
        'INSERT INTO cards (puzzle_id, fsrs, due, created_at) VALUES (?, ?, ?, ?)',
        p.problemId,
        JSON.stringify(toStored(fresh)),
        isoSeconds(fresh.due),
        playedAt,
      );
      summary.cardsCreated.push(p.problemId);
      return;
    }

    // A later Rush encounter is an FSRS review: miss = Again, pass = Good.
    const grade: Grade = passed ? Rating.Good : Rating.Again;
    const state = fromStored(card.fsrs);
    const anchor = state.last_review ? state.last_review.getTime() : Date.parse(card.created_at);
    // FSRS needs reviews in time order: an encounter older than the card's latest review is stored, not applied.
    const applied = Date.parse(playedAt) > anchor;
    sql.exec(
      `INSERT OR IGNORE INTO reviews (puzzle_id, reviewed_at, rating, source, short_uuid, solve_ms, correct)
       VALUES (?, ?, ?, 'rush', ?, NULL, ?)`,
      p.problemId,
      playedAt,
      grade,
      run.shortUuid,
      passed ? 1 : 0,
    );
    if (applied) {
      const next = scheduler.next(state, new Date(playedAt), grade).card;
      sql.exec('UPDATE cards SET fsrs = ?, due = ? WHERE puzzle_id = ?', JSON.stringify(toStored(next)), isoSeconds(next.due), p.problemId);
    }
    summary.rushReviews.push({ puzzleId: p.problemId, rating: passed ? 'good' : 'again', applied });
  });

  return summary;
}

/** Store the puzzle object and its parsed fields. Returns false if nothing changed or it failed to parse. */
function enrichPuzzle(
  sql: SqlStorage,
  id: number,
  puzzleObj: PuzzlePageObject,
  summary: Pick<IngestSummary, 'puzzleErrors' | 'tagErrors'>,
): boolean {
  const raw = JSON.stringify(puzzleObj);
  const current = sql.exec<{ raw_json: string | null; parser_version: number | null }>(
    'SELECT raw_json, parser_version FROM puzzles WHERE puzzle_id = ?',
    id,
  ).one();
  if (current.raw_json === raw && current.parser_version === PARSER_VERSION) return false;

  let parsed;
  try {
    parsed = parsePuzzle(puzzleObj);
  } catch (e) {
    // Keep the raw object so a later parser fix can rebuild it (§11.3).
    sql.exec('UPDATE puzzles SET raw_json = ?, parser_version = ? WHERE puzzle_id = ?', raw, PARSER_VERSION, id);
    summary.puzzleErrors.push({ puzzleId: id, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) });
    return false;
  }

  sql.exec(
    `UPDATE puzzles SET rating = coalesce(?, rating), initial_fen = ?, user_color = ?, setup_move_uci = ?, solution_uci = ?,
       pgn = ?, tcn_move_list = ?, cc_goal = ?, target_seconds = ?, pass_rate = ?, attempt_count = ?,
       raw_json = ?, parser_version = ?, enriched_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
     WHERE puzzle_id = ?`,
    parsed.rating,
    parsed.initialFen,
    parsed.userColor,
    parsed.setupMoveUci,
    JSON.stringify(parsed.solutionUci),
    parsed.pgn,
    parsed.tcnMoveList,
    parsed.goals.join(',') || null,
    parsed.targetSeconds,
    parsed.passRate,
    parsed.attemptCount,
    raw,
    PARSER_VERSION,
    id,
  );
  sql.exec("DELETE FROM puzzle_themes WHERE puzzle_id = ? AND source = 'chesscom'", id);
  for (const theme of new Set(parsed.themes)) {
    sql.exec("INSERT INTO puzzle_themes (puzzle_id, theme, source) VALUES (?, ?, 'chesscom')", id, theme);
  }
  // Lichess motifs from the moves themselves (plan 3.4); TAGGER_VERSION re-tags old rows.
  const tagged = writeLichessTags(sql, id, parsed);
  if (!tagged.ok) summary.tagErrors.push({ puzzleId: id, error: tagged.error });
  return true;
}

// ---- Puzzle objects sent after the run (spec §6.1 step 4) --------------------

export type PuzzleObjectList = { id: number; puzzleObj: PuzzlePageObject }[];

export function validatePuzzleObjects(x: unknown): Validated<PuzzleObjectList> {
  if (!isObject(x) || !Array.isArray(x.puzzles)) return { ok: false, error: 'body must be {puzzles: [{id, puzzleObj}]}' };
  if (x.puzzles.length > 100) return { ok: false, error: 'at most 100 puzzles per request' };
  for (const [i, p] of x.puzzles.entries()) {
    if (!isObject(p) || !isInt(p.id) || !isObject(p.puzzleObj)) return { ok: false, error: `puzzles[${i}] must be {id, puzzleObj}` };
    if (p.puzzleObj.id !== p.id) return { ok: false, error: `puzzles[${i}]: puzzleObj.id ${String(p.puzzleObj.id)} does not match id ${p.id}` };
  }
  return { ok: true, value: x.puzzles as PuzzleObjectList };
}

export interface PuzzleObjectsSummary {
  enriched: number[];
  /** Already stored with identical raw data. */
  unchanged: number[];
  /** Not in any stored run; ignored (puzzles only enter through runs). */
  unknown: number[];
  puzzleErrors: { puzzleId: number; error: string }[];
  tagErrors: { puzzleId: number; error: string }[];
}

/** Store puzzle objects for puzzles already known from a run. Call inside `transactionSync`. */
export function addPuzzleObjects(sql: SqlStorage, list: PuzzleObjectList): PuzzleObjectsSummary {
  const out: PuzzleObjectsSummary = { enriched: [], unchanged: [], unknown: [], puzzleErrors: [], tagErrors: [] };
  for (const { id, puzzleObj } of list) {
    if (sql.exec('SELECT 1 FROM puzzles WHERE puzzle_id = ?', id).toArray().length === 0) {
      out.unknown.push(id);
      continue;
    }
    const errorsBefore = out.puzzleErrors.length;
    if (enrichPuzzle(sql, id, puzzleObj, out)) out.enriched.push(id);
    else if (out.puzzleErrors.length === errorsBefore) out.unchanged.push(id);
  }
  return out;
}

/** Puzzles with no puzzle object yet, missed ones (with a card) first. */
export function pendingPuzzles(sql: SqlStorage, limit: number): number[] {
  return sql
    .exec<{ puzzle_id: number }>(
      `SELECT p.puzzle_id FROM puzzles p LEFT JOIN cards c USING (puzzle_id)
       WHERE p.raw_json IS NULL ORDER BY c.puzzle_id IS NULL, p.puzzle_id LIMIT ?`,
      limit,
    )
    .toArray()
    .map((r) => r.puzzle_id);
}

/** Which of these runs are stored, and the newest stored run's time (for the §6.1 gap check). */
export function knownRuns(sql: SqlStorage, shortUuids: string[]): { known: string[]; newestPlayedAt: string | null } {
  const known = shortUuids.filter((u) => sql.exec('SELECT 1 FROM runs WHERE short_uuid = ?', u).toArray().length > 0);
  const newest = sql.exec<{ t: string | null }>('SELECT max(played_at) AS t FROM runs').one().t;
  return { known, newestPlayedAt: newest };
}

const EXPORT_TABLES = ['runs', 'puzzles', 'puzzle_themes', 'run_puzzles', 'cards', 'reviews', 'practice_attempts', 'drill_results', '_meta'] as const;
/** `_meta` keys never exported. */
const PRIVATE_META = new Set(['pairing_secret_sha256', 'read_key_sha256']);

/** Every table, verbatim (spec §11.6 "Export before major upgrades"). */
export function exportTables(sql: SqlStorage): Record<(typeof EXPORT_TABLES)[number], Record<string, SqlStorageValue>[]> {
  const out = {} as Record<(typeof EXPORT_TABLES)[number], Record<string, SqlStorageValue>[]>;
  for (const t of EXPORT_TABLES) {
    const rows = sql.exec(`SELECT * FROM ${t}`).toArray();
    out[t] = t === '_meta' ? rows.filter((r) => !PRIVATE_META.has(String(r.key))) : rows;
  }
  return out;
}
