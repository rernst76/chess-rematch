/**
 * Visualisation and notation practice (plan V.1, spec §6.5).
 *
 * Practice runs on any stored puzzle with a parsed solution and never touches
 * the review schedule: attempts go to `practice_attempts`, which FSRS, the due
 * queue, the new-card cap and the Rush miss rates never read.
 */
import { isoSeconds, type Validated } from './ingest.ts';
import { localDayStart, MAX_FUTURE_MS, PUZZLE_COLUMNS, puzzleOf, readSettings, type DueCard, type PuzzleRow } from './review.ts';

export const PRACTICE_MODES = ['notation', 'text', 'blindfold', 'readline'] as const;
export type PracticeMode = (typeof PRACTICE_MODES)[number];
export const isPracticeMode = (x: unknown): x is PracticeMode => (PRACTICE_MODES as readonly unknown[]).includes(x);

/**
 * `moves`: play a written move on the board; `find`, `name` and `colour` are about squares.
 * `play` was the first version of `moves`, with harder rules, so its scores don't compare; its rounds are kept.
 */
export const DRILL_KINDS = ['moves', 'play', 'find', 'name', 'colour'] as const;
export type DrillKind = (typeof DRILL_KINDS)[number];

/** The colour at the bottom of the board in a drill round. */
export const SIDES = ['white', 'black'] as const;
export type Side = (typeof SIDES)[number];

/** Rounds per colour that `GET /api/drills` returns, so the comparison shows current form. */
export const SIDE_ROUNDS = 10;

export const PRACTICE_LIMIT = { default: 20, max: 100 };

const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

// ---- The practice queue ----------------------------------------------------------

export interface PracticePuzzle {
  puzzleId: number;
  puzzle: DueCard['puzzle'];
  /** Pieces on the board in `initialFen`. */
  pieces: number;
  /** Moves the solver has to find. */
  solverMoves: number;
  /** The latest attempt in this mode, if any. */
  lastPracticedAt: string | null;
}

export interface PracticeQueue {
  now: string;
  mode: PracticeMode;
  /** Puzzles excluded because they're due before this (the end of the local day). */
  dueBefore: string;
  puzzles: PracticePuzzle[];
  /** Puzzles that qualify for this mode, before `limit`. */
  counts: { pool: number };
}

/** Pieces in a FEN's board field. */
export const pieceCount = (fen: string): number => (fen.split(' ')[0]?.match(/[pnbrqk]/gi) ?? []).length;

/** The solution alternates solver, opponent, solver, … starting with the solver. */
export const solverMoveCount = (solutionUci: readonly string[]): number => Math.max(1, Math.ceil(solutionUci.length / 2));

/** The start of the next local day: one day plus an hour on, back to that day's midnight (safe across DST). */
export function localDayEnd(now: number, tz: string): number {
  return localDayStart(localDayStart(now, tz) + 25 * 60 * 60 * 1000, tz);
}

interface PracticeRow extends PuzzleRow {
  last_practiced_at: string | null;
}

/**
 * Puzzles to practise in `mode`: every stored puzzle with a parsed solution,
 * except cards due before the end of the owner's local day (practice
 * mustn't give away today's reviews). Blindfold takes only small puzzles
 * (settings). Never practised in this mode first, then longest ago; ties in
 * random order.
 */
export function practiceQueue(
  sql: SqlStorage,
  opts: { now: Date; timeZone: string; mode: PracticeMode; limit: number; random?: (() => number) | undefined },
): PracticeQueue {
  const random = opts.random ?? Math.random;
  const dueBefore = isoSeconds(localDayEnd(opts.now.getTime(), opts.timeZone));
  const rows = sql
    .exec<PracticeRow>(
      `SELECT p.puzzle_id, ${PUZZLE_COLUMNS},
              (SELECT max(a.attempted_at) FROM practice_attempts a WHERE a.puzzle_id = p.puzzle_id AND a.mode = ?) AS last_practiced_at
       FROM puzzles p
       WHERE p.solution_uci IS NOT NULL AND p.setup_move_uci IS NOT NULL AND p.initial_fen IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM cards c WHERE c.puzzle_id = p.puzzle_id AND c.suspended = 0 AND c.due < ?)`,
      opts.mode,
      dueBefore,
    )
    .toArray();

  const settings = readSettings(sql);
  const pool = rows
    .map((row) => {
      const puzzle = puzzleOf(row);
      return {
        puzzleId: row.puzzle_id,
        puzzle,
        pieces: pieceCount(puzzle.initialFen),
        solverMoves: solverMoveCount(puzzle.solutionUci),
        lastPracticedAt: row.last_practiced_at,
        tie: random(),
      };
    })
    .filter((p) => p.puzzle.solutionUci.length > 0)
    .filter((p) => opts.mode !== 'blindfold' || (p.pieces <= settings.blindfoldMaxPieces && p.solverMoves <= settings.blindfoldMaxMoves));

  pool.sort((a, b) => {
    if (a.lastPracticedAt !== b.lastPracticedAt) {
      if (a.lastPracticedAt === null) return -1;
      if (b.lastPracticedAt === null) return 1;
      return a.lastPracticedAt < b.lastPracticedAt ? -1 : 1;
    }
    return a.tie - b.tie;
  });

  return {
    now: isoSeconds(opts.now),
    mode: opts.mode,
    dueBefore,
    puzzles: pool.slice(0, opts.limit).map(({ tie: _tie, ...p }) => p),
    counts: { pool: pool.length },
  };
}

/** Whether the last INSERT OR IGNORE added a row (`rowsWritten` also counts work on an ignored insert). */
const inserted = (sql: SqlStorage): boolean => sql.exec<{ n: number }>('SELECT changes() AS n').one().n > 0;

// ---- Recording an attempt --------------------------------------------------------

export interface PracticeInput {
  puzzleId: number;
  /** When the attempt ended (ISO-8601). */
  attemptedAt: string;
  mode: PracticeMode;
  correct: boolean;
  solveMs: number | null;
  firstWrongMoveUci: string | null;
  peeks: number;
  notationErrors: number;
}

const count = (x: unknown): number | null => (x === undefined || x === null ? 0 : typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= 10_000 ? x : null);

export function validatePractice(x: unknown, now: Date): Validated<PracticeInput> {
  const fail = (error: string): Validated<PracticeInput> => ({ ok: false, error });
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return fail('attempt must be an object');
  const r = x as Record<string, unknown>;
  if (typeof r.puzzleId !== 'number' || !Number.isInteger(r.puzzleId) || r.puzzleId <= 0) return fail('puzzleId must be a positive integer');
  if (typeof r.attemptedAt !== 'string' || Number.isNaN(Date.parse(r.attemptedAt))) return fail('attemptedAt must be an ISO-8601 time');
  if (Date.parse(r.attemptedAt) > now.getTime() + MAX_FUTURE_MS) return fail('attemptedAt is in the future');
  if (!isPracticeMode(r.mode)) return fail(`mode must be one of ${PRACTICE_MODES.join(', ')}`);
  if (typeof r.correct !== 'boolean') return fail('correct must be a boolean');
  const solveMs = r.solveMs ?? null;
  if (solveMs !== null && (typeof solveMs !== 'number' || !Number.isInteger(solveMs) || solveMs < 0)) return fail('solveMs must be a non-negative integer or null');
  const wrong = r.firstWrongMoveUci ?? null;
  if (wrong !== null && (typeof wrong !== 'string' || !UCI.test(wrong))) return fail('firstWrongMoveUci must be a UCI move or null');
  if (wrong !== null && r.correct) return fail('firstWrongMoveUci must be null when correct');
  const peeks = count(r.peeks);
  if (peeks === null) return fail('peeks must be a whole number 0-10000');
  const notationErrors = count(r.notationErrors);
  if (notationErrors === null) return fail('notationErrors must be a whole number 0-10000');
  return { ok: true, value: { puzzleId: r.puzzleId, attemptedAt: r.attemptedAt, mode: r.mode, correct: r.correct, solveMs, firstWrongMoveUci: wrong, peeks, notationErrors } };
}

export type PracticeResult = { ok: true; recorded: boolean } | { ok: false; error: 'unknown_puzzle'; message: string };

/** Stores one attempt. A resend (same puzzle, mode and second) changes nothing. Never touches cards or reviews. */
export function recordPractice(sql: SqlStorage, input: PracticeInput): PracticeResult {
  if (sql.exec('SELECT 1 FROM puzzles WHERE puzzle_id = ?', input.puzzleId).toArray().length === 0) {
    return { ok: false, error: 'unknown_puzzle', message: `no puzzle ${input.puzzleId}` };
  }
  sql.exec(
    `INSERT OR IGNORE INTO practice_attempts (puzzle_id, mode, attempted_at, correct, solve_ms, first_wrong_move_uci, peeks, notation_errors)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    input.puzzleId,
    input.mode,
    isoSeconds(input.attemptedAt),
    input.correct ? 1 : 0,
    input.solveMs,
    input.firstWrongMoveUci,
    input.peeks,
    input.notationErrors,
  );
  return { ok: true, recorded: inserted(sql) };
}

// ---- Notation drills -----------------------------------------------------------

export interface DrillInput {
  kind: DrillKind;
  finishedAt: string;
  correct: number;
  total: number;
  ms: number;
  /** Null for a drill without a board, or from an app older than this field. */
  side: Side | null;
}

export function validateDrill(x: unknown, now: Date): Validated<DrillInput> {
  const fail = (error: string): Validated<DrillInput> => ({ ok: false, error });
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return fail('drill result must be an object');
  const r = x as Record<string, unknown>;
  if (!(DRILL_KINDS as readonly unknown[]).includes(r.kind)) return fail(`kind must be one of ${DRILL_KINDS.join(', ')}`);
  if (typeof r.finishedAt !== 'string' || Number.isNaN(Date.parse(r.finishedAt))) return fail('finishedAt must be an ISO-8601 time');
  if (Date.parse(r.finishedAt) > now.getTime() + MAX_FUTURE_MS) return fail('finishedAt is in the future');
  const int = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
  if (!int(r.total, 1, 10_000)) return fail('total must be a whole number 1-10000');
  if (!int(r.correct, 0, r.total as number)) return fail('correct must be a whole number from 0 to total');
  if (!int(r.ms, 0, 3_600_000)) return fail('ms must be a whole number 0-3600000');
  const side = r.side ?? null;
  if (side !== null && !(SIDES as readonly unknown[]).includes(side)) return fail(`side must be one of ${SIDES.join(', ')}, or null`);
  return {
    ok: true,
    value: { kind: r.kind as DrillKind, finishedAt: r.finishedAt, correct: r.correct as number, total: r.total as number, ms: r.ms as number, side: side as Side | null },
  };
}

/** Stores one drill round. A resend (same kind and second) changes nothing. */
export function recordDrill(sql: SqlStorage, input: DrillInput): { recorded: boolean } {
  sql.exec(
    'INSERT OR IGNORE INTO drill_results (kind, finished_at, correct, total, ms, side) VALUES (?, ?, ?, ?, ?, ?)',
    input.kind,
    isoSeconds(input.finishedAt),
    input.correct,
    input.total,
    input.ms,
    input.side,
  );
  return { recorded: inserted(sql) };
}

export interface DrillScore {
  finishedAt: string;
  correct: number;
  total: number;
  ms: number;
}

export interface DrillKindScores {
  last: DrillScore | null;
  best: DrillScore | null;
  rounds: number;
  /** The latest rounds played as each colour, newest first, at most `SIDE_ROUNDS`. */
  sides: Record<Side, DrillScore[]>;
}

/** Per kind: the latest round, the best (most correct; on a tie, the earlier), and recent rounds per colour. */
export function drillScores(sql: SqlStorage): Record<DrillKind, DrillKindScores> {
  const out = {} as Record<DrillKind, DrillKindScores>;
  for (const kind of DRILL_KINDS) {
    const pick = (order: string, limit: number, side: Side | null = null): DrillScore[] =>
      sql
        .exec<{ finished_at: string; correct: number; total: number; ms: number }>(
          `SELECT finished_at, correct, total, ms FROM drill_results WHERE kind = ?1 AND (?2 IS NULL OR side = ?2) ORDER BY ${order} LIMIT ?3`,
          kind,
          side,
          limit,
        )
        .toArray()
        .map((r) => ({ finishedAt: r.finished_at, correct: r.correct, total: r.total, ms: r.ms }));
    const newest = 'finished_at DESC';
    out[kind] = {
      last: pick(newest, 1)[0] ?? null,
      best: pick('correct DESC, finished_at ASC', 1)[0] ?? null,
      rounds: sql.exec<{ n: number }>('SELECT count(*) AS n FROM drill_results WHERE kind = ?', kind).one().n,
      sides: { white: pick(newest, SIDE_ROUNDS, 'white'), black: pick(newest, SIDE_ROUNDS, 'black') },
    };
  }
  return out;
}
