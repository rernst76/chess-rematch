/**
 * The card player's rules (plan 2.3, spec §6.3), free of the DOM so they can be
 * unit-tested: start from `initialFen`, play the opponent's setup move, then
 * check the solver's moves against `solutionUci`, answering with the
 * opponent's replies. A wrong move ends the attempt; the review records the
 * first attempt, and the app then has the solver restart until it's right.
 *
 * A move other than the expected one still counts as correct if it gives
 * checkmate: Chess.com accepts any mating move, so we do too.
 */
import { Chess, type Move, type Square } from 'chess.js';

export interface CardPuzzle {
  initialFen: string;
  userColor: 'white' | 'black';
  setupMoveUci: string;
  solutionUci: string[];
}

export type Outcome =
  /** Right move; `reply` is the opponent's answer to auto-play, if any. */
  | { kind: 'continue'; move: Move; reply: Move | null }
  /** Right move, and the puzzle is solved. `alternative` marks a mate other than the stored move. */
  | { kind: 'solved'; move: Move; alternative: boolean; reply: Move | null }
  /** Wrong move. The position is left as it was before it; `expectedUci` is what was wanted. */
  | { kind: 'wrong'; uci: string; expectedUci: string }
  /** Not a legal move here; nothing changed. */
  | { kind: 'illegal' };

export function parseUci(uci: string): { from: Square; to: Square; promotion?: string } {
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) throw new Error(`bad UCI move ${JSON.stringify(uci)}`);
  const from = uci.slice(0, 2) as Square;
  const to = uci.slice(2, 4) as Square;
  const promotion = uci[4];
  return promotion ? { from, to, promotion } : { from, to };
}

export const moveUci = (m: Move): string => `${m.from}${m.to}${m.promotion ?? ''}`;

export class Player {
  readonly chess: Chess;
  /** Index into `solutionUci` of the solver's next move. */
  private ply = 0;
  private started = false;
  private over = false;

  constructor(readonly puzzle: CardPuzzle) {
    this.chess = new Chess(puzzle.initialFen);
    const solverToMove = (this.chess.turn() === 'w') === (puzzle.userColor === 'white');
    if (solverToMove) throw new Error('initialFen has the solver to move; expected the setup move first');
    if (puzzle.solutionUci.length === 0) throw new Error('empty solution');
    // Replay the whole line once, so a corrupt stored move fails here (the card can be skipped)
    // rather than halfway through, when an opponent reply is auto-played.
    const check = new Chess(puzzle.initialFen);
    for (const uci of [puzzle.setupMoveUci, ...puzzle.solutionUci]) {
      try {
        check.move(parseUci(uci));
      } catch {
        throw new Error(`stored move ${JSON.stringify(uci)} is not legal in this line`);
      }
    }
  }

  /** Plays the opponent's setup move. */
  start(): Move {
    if (this.started) throw new Error('already started');
    this.started = true;
    return this.chess.move(parseUci(this.puzzle.setupMoveUci));
  }

  /** After a wrong move: back to the start, with the setup move played again. */
  restart(): Move {
    this.chess.load(this.puzzle.initialFen);
    this.ply = 0;
    this.over = false;
    this.started = false;
    return this.start();
  }

  /** Index into `solutionUci` of the solver's next move. */
  /**
   * Undoes the last wrong move (it was never kept on the board here: `play` takes it back), so
   * the solver carries on from the same position: the slip take-back (spec §6.3).
   */
  takeBack(): void {
    if (!this.started) return;
    this.over = false;
  }

  get plyIndex(): number {
    return this.ply;
  }

  get done(): boolean {
    return this.over;
  }

  get expectedUci(): string | null {
    return this.over ? null : (this.puzzle.solutionUci[this.ply] ?? null);
  }

  /** Legal destinations per origin square, for the board. Empty unless it's the solver's turn. */
  dests(): Map<Square, Square[]> {
    const dests = new Map<Square, Square[]>();
    if (!this.started || this.over) return dests;
    for (const m of this.chess.moves({ verbose: true })) {
      const list = dests.get(m.from);
      if (list) {
        if (!list.includes(m.to)) list.push(m.to);
      } else {
        dests.set(m.from, [m.to]);
      }
    }
    return dests;
  }

  /** True when a move from `from` to `to` is a pawn promotion, so the board must ask which piece. */
  isPromotion(from: Square, to: Square): boolean {
    return this.chess.moves({ verbose: true }).some((m) => m.from === from && m.to === to && m.promotion !== undefined);
  }

  /** The solver plays `uci`. */
  play(uci: string): Outcome {
    if (!this.started || this.over) return { kind: 'illegal' };
    const expected = this.puzzle.solutionUci[this.ply]!;
    let parsed;
    try {
      parsed = parseUci(uci);
    } catch {
      return { kind: 'illegal' };
    }
    let move: Move;
    try {
      move = this.chess.move(parsed);
    } catch {
      return { kind: 'illegal' };
    }
    const played = moveUci(move);
    const last = this.ply === this.puzzle.solutionUci.length - 1;

    if (played !== expected) {
      if (this.chess.isCheckmate()) {
        this.over = true;
        return { kind: 'solved', move, alternative: true, reply: null };
      }
      this.chess.undo();
      this.over = true;
      return { kind: 'wrong', uci: played, expectedUci: expected };
    }
    if (last || this.chess.isCheckmate()) {
      this.over = true;
      return { kind: 'solved', move, alternative: false, reply: null };
    }
    const replyUci = this.puzzle.solutionUci[this.ply + 1]!;
    const reply = this.chess.move(parseUci(replyUci));
    this.ply += 2;
    // A solution that ends on the opponent's move (not seen in real data): nothing left to find.
    if (this.ply >= this.puzzle.solutionUci.length) {
      this.over = true;
      return { kind: 'solved', move, alternative: false, reply };
    }
    return { kind: 'continue', move, reply };
  }
}

/** Grading thresholds in seconds (settings, spec §6.3). */
export interface Thresholds {
  /** For the first solver move. */
  easyUnderSec: number;
  hardOverSec: number;
  /** Added for each solver move after the first. */
  easyPerMoveSec: number;
  hardPerMoveSec: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = { easyUnderSec: 5, hardOverSec: 15, easyPerMoveSec: 2, hardPerMoveSec: 5 };

/** Moves the solver has to find: the solution alternates solver, opponent, solver, … */
export const solverMoves = (solutionUci: readonly string[]): number => Math.max(1, Math.ceil(solutionUci.length / 2));

/** The Easy and Hard cutoffs in seconds for a puzzle with `moves` solver moves. */
export function cutoffs(t: Thresholds, moves: number): { easySec: number; hardSec: number } {
  const extra = Math.max(0, moves - 1);
  return { easySec: t.easyUnderSec + extra * t.easyPerMoveSec, hardSec: t.hardOverSec + extra * t.hardPerMoveSec };
}

/**
 * The grade sent with a review (spec §6.3): wrong → Again (1); correct in
 * more than the Hard cutoff → Hard (2), under the Easy cutoff → Easy (4),
 * and anything in between (both ends included) → Good (3). The cutoffs grow
 * with the number of solver moves (`cutoffs`).
 */
export function grade(correct: boolean, solveMs: number, t: Thresholds, moves = 1): 1 | 2 | 3 | 4 {
  if (!correct) return 1;
  const { easySec, hardSec } = cutoffs(t, moves);
  if (solveMs < easySec * 1000) return 4;
  if (solveMs > hardSec * 1000) return 2;
  return 3;
}

export const GRADE_NAMES = { 1: 'Again', 2: 'Hard', 3: 'Good', 4: 'Easy' } as const;
