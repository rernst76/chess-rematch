/**
 * The questions of the notation drills (plan V.4, spec §6.5 level 0), free of
 * the DOM: which square to find or name, its colour, and which move to play.
 */
import { Chess, type Move, type PieceSymbol } from 'chess.js';
import { moveUci, parseUci, type CardPuzzle } from './player.ts';

export type Random = () => number;

const pick = <T>(xs: readonly T[], random: Random): T => xs[Math.min(xs.length - 1, Math.floor(random() * xs.length))]!;

const SQUARES: readonly string[] = 'abcdefgh'.split('').flatMap((f) => '12345678'.split('').map((r) => f + r));

/** A random square, never the one just asked. */
export const randomSquare = (previous: string | null, random: Random = Math.random): string => pick(SQUARES.filter((s) => s !== previous), random);

/** a1 is dark. */
export const isLight = (square: string): boolean => (square.charCodeAt(0) - 97 + Number(square[1]) - 1) % 2 === 1;

export interface PlayQuestion {
  fen: string;
  /** The side that plays `move`: the solver or, half the time, the opponent. */
  turn: 'white' | 'black';
  inCheck: boolean;
  move: Move;
}

/**
 * A move to play from its notation, in a position of `puzzle`: before the
 * setup move (the opponent plays) or after it (the solver plays). For the
 * solver's side the solution's move and every checkmate are left out, so the
 * drill never gives a puzzle away. The piece is chosen first, then its move:
 * otherwise most questions would be queen moves. Null when there's nothing to ask.
 */
export function playQuestion(puzzle: Pick<CardPuzzle, 'initialFen' | 'setupMoveUci' | 'solutionUci'>, random: Random = Math.random): PlayQuestion | null {
  const chess = new Chess(puzzle.initialFen);
  const solver = random() < 0.5;
  if (solver) chess.move(parseUci(puzzle.setupMoveUci));
  const moves = chess
    .moves({ verbose: true })
    .filter((m) => !solver || (moveUci(m) !== puzzle.solutionUci[0] && !m.san.endsWith('#')));
  if (moves.length === 0) return null;
  const piece = pick([...new Set(moves.map((m) => m.piece))] as PieceSymbol[], random);
  return {
    fen: chess.fen(),
    turn: chess.turn() === 'w' ? 'white' : 'black',
    inCheck: chess.inCheck(),
    move: pick(moves.filter((m) => m.piece === piece), random),
  };
}

/** Every legal move by origin, for the board. */
export function legalDests(fen: string): Map<string, string[]> {
  const dests = new Map<string, string[]>();
  for (const m of new Chess(fen).moves({ verbose: true })) {
    const to = dests.get(m.from);
    if (!to) dests.set(m.from, [m.to]);
    else if (!to.includes(m.to)) to.push(m.to);
  }
  return dests;
}
