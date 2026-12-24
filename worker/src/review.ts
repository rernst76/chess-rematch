/**
 * Review queue and review recording (plan 2.1, spec §6.3).
 *
 * Reviews from the PWA follow the same rule as Rush encounters (§6.1 step 5):
 * FSRS needs reviews in time order, so a review older than the card's latest
 * review (an offline phone syncing late) is stored but not applied.
 */
import { State, type Grade } from 'ts-fsrs';
import { fromStored, isoSeconds, scheduler, toStored, type Validated } from './ingest.ts';
import { readMeta, writeMeta } from './migrations.ts';

export type StateName = 'New' | 'Learning' | 'Review' | 'Relearning';
const STATE_NAMES: readonly StateName[] = ['New', 'Learning', 'Review', 'Relearning'];
export const stateName = (s: State): StateName => STATE_NAMES[s] ?? 'New';

// ---- Settings -------------------------------------------------------------------

export const NEW_CARDS_PER_DAY_KEY = 'setting_new_cards_per_day';
export const EASY_UNDER_SEC_KEY = 'setting_easy_under_sec';
export const HARD_OVER_SEC_KEY = 'setting_hard_over_sec';
export const EASY_PER_MOVE_SEC_KEY = 'setting_easy_per_move_sec';
export const HARD_PER_MOVE_SEC_KEY = 'setting_hard_per_move_sec';
export const BLINDFOLD_SHOW_SEC_KEY = 'setting_blindfold_show_sec';
export const BLINDFOLD_MAX_PIECES_KEY = 'setting_blindfold_max_pieces';
export const BLINDFOLD_MAX_MOVES_KEY = 'setting_blindfold_max_moves';
export const LEARN_AHEAD_MIN_KEY = 'setting_learn_ahead_min';
export const DEFAULT_SETTINGS: Settings = {
  newCardsPerDay: 10,
  easyUnderSec: 5,
  hardOverSec: 15,
  easyPerMoveSec: 2,
  hardPerMoveSec: 5,
  blindfoldShowSec: 10,
  blindfoldMaxPieces: 12,
  blindfoldMaxMoves: 3,
  learnAheadMin: 20,
};
export const MAX_NEW_CARDS_PER_DAY = 1000;
/** Upper bound for the grading thresholds, in seconds. */
export const MAX_THRESHOLD_SEC = 600;

export interface Settings {
  /** Cards never reviewed that are introduced per local day (spec §6.3). */
  newCardsPerDay: number;
  /** Grading (spec §6.3): a correct solve faster than this many seconds is Easy. */
  easyUnderSec: number;
  /** A correct solve slower than this many seconds is Hard; in between is Good. */
  hardOverSec: number;
  /** Seconds added to the Easy time for each solver move after the first. */
  easyPerMoveSec: number;
  /** Seconds added to the Hard time for each solver move after the first. */
  hardPerMoveSec: number;
  /** Blindfold practice (spec §6.5): seconds the position is shown before the pieces disappear. */
  blindfoldShowSec: number;
  /** Blindfold practice only offers puzzles with at most this many pieces… */
  blindfoldMaxPieces: number;
  /** …and at most this many solver moves. */
  blindfoldMaxMoves: number;
  /** When nothing is due, cards due within this many minutes are shown early (spec §6.3); 0 turns it off. */
  learnAheadMin: number;
}

/** Pairs that must stay in order (easy ≤ hard), so the cutoffs are ordered for any puzzle length. */
const ORDERED_PAIRS = [
  ['easyUnderSec', 'hardOverSec'],
  ['easyPerMoveSec', 'hardPerMoveSec'],
] as const;

const SETTINGS: { [K in keyof Settings]: { key: string; min: number; max: number } } = {
  newCardsPerDay: { key: NEW_CARDS_PER_DAY_KEY, min: 0, max: MAX_NEW_CARDS_PER_DAY },
  easyUnderSec: { key: EASY_UNDER_SEC_KEY, min: 1, max: MAX_THRESHOLD_SEC },
  hardOverSec: { key: HARD_OVER_SEC_KEY, min: 1, max: MAX_THRESHOLD_SEC },
  easyPerMoveSec: { key: EASY_PER_MOVE_SEC_KEY, min: 0, max: MAX_THRESHOLD_SEC },
  hardPerMoveSec: { key: HARD_PER_MOVE_SEC_KEY, min: 0, max: MAX_THRESHOLD_SEC },
  blindfoldShowSec: { key: BLINDFOLD_SHOW_SEC_KEY, min: 1, max: 120 },
  blindfoldMaxPieces: { key: BLINDFOLD_MAX_PIECES_KEY, min: 3, max: 32 },
  blindfoldMaxMoves: { key: BLINDFOLD_MAX_MOVES_KEY, min: 1, max: 10 },
  learnAheadMin: { key: LEARN_AHEAD_MIN_KEY, min: 0, max: 120 },
};
const SETTING_NAMES = Object.keys(SETTINGS) as (keyof Settings)[];

export function readSettings(sql: SqlStorage): Settings {
  const out = { ...DEFAULT_SETTINGS };
  for (const name of SETTING_NAMES) {
    const { key, min, max } = SETTINGS[name];
    const raw = readMeta(sql, key);
    const n = raw === null ? NaN : Number(raw);
    if (Number.isInteger(n) && n >= min && n <= max) out[name] = n;
  }
  // A stored pair that no longer makes sense falls back to the defaults for both.
  for (const [easy, hard] of ORDERED_PAIRS) {
    if (out[easy] > out[hard]) {
      out[easy] = DEFAULT_SETTINGS[easy];
      out[hard] = DEFAULT_SETTINGS[hard];
    }
  }
  return out;
}

/** Partial update against the `current` settings; unknown keys are rejected. */
export function validateSettings(x: unknown, current: Settings): Validated<Partial<Settings>> {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return { ok: false, error: 'settings must be an object' };
  const out: Partial<Settings> = {};
  for (const [k, v] of Object.entries(x)) {
    if (!(SETTING_NAMES as string[]).includes(k)) return { ok: false, error: `unknown setting ${k}` };
    const name = k as keyof Settings;
    const { min, max } = SETTINGS[name];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
      return { ok: false, error: `${name} must be an integer ${min}-${max}` };
    }
    out[name] = v;
  }
  const merged = { ...current, ...out };
  for (const [easy, hard] of ORDERED_PAIRS) {
    if (merged[easy] > merged[hard]) return { ok: false, error: `${easy} must not be more than ${hard}` };
  }
  return { ok: true, value: out };
}

export function writeSettings(sql: SqlStorage, patch: Partial<Settings>): Settings {
  for (const name of SETTING_NAMES) {
    const v = patch[name];
    if (v !== undefined) writeMeta(sql, SETTINGS[name].key, String(v));
  }
  return readSettings(sql);
}

// ---- Local day -------------------------------------------------------------------

/** True if `tz` is an IANA time zone this runtime knows. */
export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Offset of `tz` from UTC at instant `t`, in ms (local wall time minus UTC). */
export function tzOffset(t: number, tz: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(new Date(t))
      .map((p) => [p.type, p.value]),
  );
  const wall = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return wall - Math.floor(t / 1000) * 1000;
}

/** The UTC instant of the most recent local midnight in `tz` (DST-safe). */
export function localDayStart(now: number, tz: string): number {
  const local = new Date(now + tzOffset(now, tz));
  const midnightWall = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  // The offset at midnight can differ from the offset now (DST change during the day).
  let start = midnightWall - tzOffset(midnightWall, tz);
  start = midnightWall - tzOffset(start, tz);
  return start <= now ? start : start - 24 * 60 * 60 * 1000;
}

// ---- Queue -----------------------------------------------------------------------

export interface DueCard {
  puzzleId: number;
  due: string;
  /** Never reviewed (FSRS state New). */
  isNew: boolean;
  /** FSRS state: New, Learning, Review or Relearning. */
  state: StateName;
  reps: number;
  lapses: number;
  puzzle: {
    rating: number | null;
    /** Position before the opponent's setup move (§4.2). */
    initialFen: string;
    userColor: 'white' | 'black';
    setupMoveUci: string;
    /** Solver's and opponent's moves alternating, starting with the solver's (§4.4). */
    solutionUci: string[];
    /** Annotated PGN for the card back (§6.2). */
    pgn: string | null;
    goal: string | null;
    /** Every theme, Chess.com's first, then the Lichess tagger's (plan 3.4); each list sorted. Kept for older app versions. */
    themes: string[];
    /** Chess.com's `PuzzleThemes` codes, sorted. */
    chesscomThemes: string[];
    /** The Lichess tagger's tags (plan 3.4), sorted. */
    lichessThemes: string[];
  };
}

export interface DueQueue {
  now: string;
  dayStart: string;
  timeZone: string;
  newCardsPerDay: number;
  /** Grading thresholds (settings), so the app grades without a separate settings call. */
  easyUnderSec: number;
  hardOverSec: number;
  easyPerMoveSec: number;
  hardPerMoveSec: number;
  /** New cards first reviewed in the review app since local midnight. */
  newIntroducedToday: number;
  /** Minutes looked ahead when nothing is due now (setting `learnAheadMin`). */
  learnAheadMin: number;
  /**
   * Totals before `limit`: reviews due now, new cards still allowed today, and (only when both
   * are 0) cards due within `learnAheadMin` minutes, which are then the queue.
   */
  counts: { review: number; new: number; ahead: number };
  /** Reviews due now (oldest due first), then today's new cards (oldest first); or, when there are none, cards due within `learnAheadMin` (soonest first). */
  cards: DueCard[];
  /** When the next card not in this queue falls due (e.g. a learning step), if any. */
  nextDueAt: string | null;
}

/** The `puzzles` columns the board needs, plus `themes` (`THEMES_OF`). */
export interface PuzzleRow {
  puzzle_id: number;
  rating: number | null;
  initial_fen: string;
  user_color: 'white' | 'black';
  setup_move_uci: string;
  solution_uci: string;
  pgn: string | null;
  cc_goal: string | null;
  themes: string | null;
  [key: string]: SqlStorageValue;
}

interface CardRow extends PuzzleRow {
  due: string;
  fsrs: string;
}

// Only cards whose puzzle page has been fetched can be played.
const PLAYABLE = `
  FROM cards c JOIN puzzles p USING (puzzle_id)
  WHERE c.suspended = 0 AND p.solution_uci IS NOT NULL AND p.setup_move_uci IS NOT NULL`;
const IS_NEW = `json_extract(c.fsrs, '$.card.state') = ${State.New}`;
/** Columns of `puzzles p` that `puzzleOf` reads. */
export const PUZZLE_COLUMNS = `p.rating, p.initial_fen, p.user_color, p.setup_move_uci, p.solution_uci, p.pgn, p.cc_goal,
         (SELECT json_group_array(json_array(source, theme)) FROM puzzle_themes t WHERE t.puzzle_id = p.puzzle_id) AS themes`;
const SELECT_CARD = `SELECT c.puzzle_id, c.due, c.fsrs, ${PUZZLE_COLUMNS}`;

/** Splits `[[source, theme], …]` by source and sorts in code (SQLite doesn't promise json_group_array's order). */
function themeLists(json: string | null): Pick<DueCard['puzzle'], 'themes' | 'chesscomThemes' | 'lichessThemes'> {
  const pairs = json ? (JSON.parse(json) as [string, string][]) : [];
  const of = (source: string) => [...new Set(pairs.filter(([s]) => s === source).map(([, t]) => t))].sort();
  const chesscomThemes = of('chesscom');
  const lichessThemes = of('lichess');
  return { themes: [...new Set([...chesscomThemes, ...lichessThemes])], chesscomThemes, lichessThemes };
}

/** The puzzle as the board needs it, from a `puzzles` row (with `themes` from `THEMES_OF`). Shared by the due queue and practice (§6.5). */
export function puzzleOf(row: PuzzleRow): DueCard['puzzle'] {
  return {
    rating: row.rating,
    initialFen: row.initial_fen,
    userColor: row.user_color,
    setupMoveUci: row.setup_move_uci,
    solutionUci: JSON.parse(row.solution_uci) as string[],
    pgn: row.pgn,
    goal: row.cc_goal,
    ...themeLists(row.themes),
  };
}

function toDueCard(row: CardRow): DueCard {
  const card = fromStored(row.fsrs);
  return {
    puzzleId: row.puzzle_id,
    due: row.due,
    isNew: card.state === State.New,
    state: stateName(card.state),
    reps: card.reps,
    lapses: card.lapses,
    puzzle: puzzleOf(row),
  };
}

/** New cards introduced today: cards whose first review of any kind is a review-app review since `dayStart`. */
function newIntroducedSince(sql: SqlStorage, dayStart: string): number {
  return sql
    .exec<{ n: number }>(
      `SELECT count(*) AS n FROM (
         SELECT puzzle_id, min(reviewed_at) AS first FROM reviews GROUP BY puzzle_id
       ) f
       WHERE f.first >= ? AND EXISTS (SELECT 1 FROM reviews r WHERE r.puzzle_id = f.puzzle_id AND r.reviewed_at = f.first AND r.source = 'pwa')`,
      dayStart,
    )
    .one().n;
}

export function dueQueue(sql: SqlStorage, opts: { now: Date; timeZone: string; limit: number }): DueQueue {
  const now = isoSeconds(opts.now);
  const dayStart = isoSeconds(localDayStart(opts.now.getTime(), opts.timeZone));
  const { newCardsPerDay, easyUnderSec, hardOverSec, easyPerMoveSec, hardPerMoveSec, learnAheadMin } = readSettings(sql);
  const newIntroducedToday = newIntroducedSince(sql, dayStart);
  const newAllowed = Math.max(0, newCardsPerDay - newIntroducedToday);

  const reviewCount = sql.exec<{ n: number }>(`SELECT count(*) AS n ${PLAYABLE} AND NOT ${IS_NEW} AND c.due <= ?`, now).one().n;
  const newAvailable = sql.exec<{ n: number }>(`SELECT count(*) AS n ${PLAYABLE} AND ${IS_NEW} AND c.due <= ?`, now).one().n;
  const newCount = Math.min(newAllowed, newAvailable);

  const reviews = sql.exec<CardRow>(`${SELECT_CARD} ${PLAYABLE} AND NOT ${IS_NEW} AND c.due <= ? ORDER BY c.due, c.puzzle_id LIMIT ?`, now, opts.limit).toArray();
  const newLimit = Math.min(newCount, opts.limit - reviews.length);
  const fresh = newLimit > 0 ? sql.exec<CardRow>(`${SELECT_CARD} ${PLAYABLE} AND ${IS_NEW} AND c.due <= ? ORDER BY c.due, c.puzzle_id LIMIT ?`, now, newLimit).toArray() : [];

  // Learn ahead (spec §6.3): with nothing due now, cards due in the next few minutes (a learning
  // step after a miss, usually) are shown early, so a session doesn't end just before they come back.
  // Never new cards: they're due as soon as they exist, so none is "ahead".
  let ahead: CardRow[] = [];
  let aheadCount = 0;
  let horizon = now;
  if (reviews.length === 0 && fresh.length === 0 && learnAheadMin > 0) {
    horizon = isoSeconds(new Date(opts.now.getTime() + learnAheadMin * 60_000));
    aheadCount = sql.exec<{ n: number }>(`SELECT count(*) AS n ${PLAYABLE} AND NOT ${IS_NEW} AND c.due <= ?`, horizon).one().n;
    ahead = sql.exec<CardRow>(`${SELECT_CARD} ${PLAYABLE} AND NOT ${IS_NEW} AND c.due <= ? ORDER BY c.due, c.puzzle_id LIMIT ?`, horizon, opts.limit).toArray();
  }

  // Next card due later: a non-new card due after the queue's horizon, or (if today's new allowance isn't used up) a new one.
  const nextDueAt =
    sql
      .exec<{ t: string | null }>(`SELECT min(c.due) AS t ${PLAYABLE} AND c.due > ? AND (NOT ${IS_NEW} OR ?)`, horizon, newAllowed > newAvailable ? 1 : 0)
      .one().t ?? null;

  return {
    now,
    dayStart,
    timeZone: opts.timeZone,
    newCardsPerDay,
    easyUnderSec,
    hardOverSec,
    easyPerMoveSec,
    hardPerMoveSec,
    newIntroducedToday,
    learnAheadMin,
    counts: { review: reviewCount, new: newCount, ahead: aheadCount },
    cards: [...reviews, ...fresh, ...ahead].map(toDueCard),
    nextDueAt,
  };
}

// ---- Recording a review ----------------------------------------------------------

export interface ReviewInput {
  puzzleId: number;
  /** When the review finished (ISO-8601). */
  reviewedAt: string;
  /** 1 Again, 2 Hard, 3 Good, 4 Easy. Graded by the app from correctness and time (§6.3). */
  rating: 1 | 2 | 3 | 4;
  /** Time to solve, or to the first wrong move. */
  solveMs: number | null;
  correct: boolean;
  /** The first wrong move, if any. */
  firstWrongMoveUci: string | null;
}

/** Clock skew allowed for a review time in the future. */
export const MAX_FUTURE_MS = 5 * 60 * 1000;

export function validateReview(x: unknown, now: Date): Validated<ReviewInput> {
  const fail = (error: string): Validated<ReviewInput> => ({ ok: false, error });
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return fail('review must be an object');
  const r = x as Record<string, unknown>;
  if (typeof r.puzzleId !== 'number' || !Number.isInteger(r.puzzleId) || r.puzzleId <= 0) return fail('puzzleId must be a positive integer');
  if (typeof r.reviewedAt !== 'string' || Number.isNaN(Date.parse(r.reviewedAt))) return fail('reviewedAt must be an ISO-8601 time');
  if (Date.parse(r.reviewedAt) > now.getTime() + MAX_FUTURE_MS) return fail('reviewedAt is in the future');
  if (r.rating !== 1 && r.rating !== 2 && r.rating !== 3 && r.rating !== 4) return fail('rating must be 1-4');
  if (typeof r.correct !== 'boolean') return fail('correct must be a boolean');
  // Wrong move → Again; a correct solve is Hard, Good or Easy (§6.3).
  if (r.correct !== (r.rating !== 1)) return fail('rating must be 1 (Again) exactly when correct is false');
  const solveMs = r.solveMs ?? null;
  if (solveMs !== null && (typeof solveMs !== 'number' || !Number.isInteger(solveMs) || solveMs < 0)) return fail('solveMs must be a non-negative integer or null');
  const wrong = r.firstWrongMoveUci ?? null;
  if (wrong !== null && (typeof wrong !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(wrong))) return fail('firstWrongMoveUci must be a UCI move or null');
  if (wrong !== null && r.correct) return fail('firstWrongMoveUci must be null when correct');
  return {
    ok: true,
    value: { puzzleId: r.puzzleId, reviewedAt: r.reviewedAt, rating: r.rating, solveMs, correct: r.correct, firstWrongMoveUci: wrong },
  };
}

export type ReviewResult =
  | {
      ok: true;
      /** False if this exact review was already stored (a retry). */
      recorded: boolean;
      /** False if it was older than the card's latest review: stored, not applied. */
      applied: boolean;
      card: { puzzleId: number; due: string; state: StateName; reps: number; lapses: number };
    }
  | { ok: false; error: 'not_found'; message: string };

/** Record one review from the app. Call inside `transactionSync`. */
export function recordReview(sql: SqlStorage, input: ReviewInput): ReviewResult {
  const row = sql.exec<{ fsrs: string; created_at: string }>('SELECT fsrs, created_at FROM cards WHERE puzzle_id = ?', input.puzzleId).toArray()[0];
  if (!row) return { ok: false, error: 'not_found', message: `no card for puzzle ${input.puzzleId}` };
  const reviewedAt = isoSeconds(input.reviewedAt);
  const summarize = (fsrsJson: string) => {
    const c = fromStored(fsrsJson);
    return { puzzleId: input.puzzleId, due: isoSeconds(c.due), state: stateName(c.state), reps: c.reps, lapses: c.lapses };
  };

  // A retry of a review already stored (the app's outbox resending after a lost response).
  const dup = sql.exec("SELECT 1 FROM reviews WHERE puzzle_id = ? AND reviewed_at = ? AND source = 'pwa'", input.puzzleId, reviewedAt).toArray();
  if (dup.length > 0) return { ok: true, recorded: false, applied: false, card: summarize(row.fsrs) };

  const state = fromStored(row.fsrs);
  const anchor = state.last_review ? state.last_review.getTime() : Date.parse(row.created_at);
  const applied = Date.parse(reviewedAt) > anchor;
  sql.exec(
    `INSERT INTO reviews (puzzle_id, reviewed_at, rating, source, short_uuid, solve_ms, correct, first_wrong_move_uci)
     VALUES (?, ?, ?, 'pwa', NULL, ?, ?, ?)`,
    input.puzzleId,
    reviewedAt,
    input.rating,
    input.solveMs,
    input.correct ? 1 : 0,
    input.firstWrongMoveUci,
  );
  if (!applied) return { ok: true, recorded: true, applied: false, card: summarize(row.fsrs) };

  const next = scheduler.next(state, new Date(reviewedAt), input.rating as Grade).card;
  const json = JSON.stringify(toStored(next));
  sql.exec('UPDATE cards SET fsrs = ?, due = ? WHERE puzzle_id = ?', json, isoSeconds(next.due), input.puzzleId);
  return { ok: true, recorded: true, applied: true, card: summarize(json) };
}
