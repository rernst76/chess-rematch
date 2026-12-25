/**
 * The questions of the notation drills (plan V.4, spec §6.5 level 0), free of
 * the DOM: which square to find or name, its colour, and which move to play.
 */
import { Chess, type Move, type PieceSymbol, type Square } from 'chess.js';
import type { DrillScore, Side, SideRounds } from './api.ts';
import { moveUci, parseUci, type CardPuzzle } from './player.ts';

export type Random = () => number;

const pick = <T>(xs: readonly T[], random: Random): T => xs[Math.min(xs.length - 1, Math.floor(random() * xs.length))]!;

const SQUARES: readonly string[] = 'abcdefgh'.split('').flatMap((f) => '12345678'.split('').map((r) => f + r));

/** A random square, never the one just asked. */
export const randomSquare = (previous: string | null, random: Random = Math.random): string => pick(SQUARES.filter((s) => s !== previous), random);

/** a1 is dark. */
export const isLight = (square: string): boolean => (square.charCodeAt(0) - 97 + Number(square[1]) - 1) % 2 === 1;

export interface PlayPosition {
  fen: string;
  /** The side that plays every one of `moves`. */
  turn: Side;
  inCheck: boolean;
  /** Different moves to ask one after another, each from this same position. */
  moves: Move[];
}

/** Moves asked in one position, so the solver scans the board once. */
export const MOVES_PER_POSITION = 5;

/**
 * A position of `puzzle` with `side` to move, and moves to play from their
 * notation: before the setup move if `side` is the opponent, after it if it's
 * the solver. For the solver the solution's move and every checkmate are left
 * out, so the drill never gives a puzzle away. The kind of piece is chosen
 * first, then its move: otherwise most questions would be queen moves. Null
 * when there's nothing to ask.
 */
export function playPosition(
  puzzle: Pick<CardPuzzle, 'initialFen' | 'setupMoveUci' | 'solutionUci' | 'userColor'>,
  side: Side,
  random: Random = Math.random,
): PlayPosition | null {
  const chess = new Chess(puzzle.initialFen);
  const solver = side === puzzle.userColor;
  if (solver) chess.move(parseUci(puzzle.setupMoveUci));
  let pool = chess
    .moves({ verbose: true })
    .filter((m) => !solver || (moveUci(m) !== puzzle.solutionUci[0] && !m.san.endsWith('#')));
  const moves: Move[] = [];
  while (pool.length > 0 && moves.length < MOVES_PER_POSITION) {
    const piece = pick([...new Set(pool.map((m) => m.piece))] as PieceSymbol[], random);
    const move = pick(pool.filter((m) => m.piece === piece), random);
    moves.push(move);
    // By squares, so the four promotions of one pawn move count as one.
    pool = pool.filter((m) => m.from !== move.from || m.to !== move.to);
  }
  if (moves.length === 0) return null;
  return { fen: chess.fen(), turn: chess.turn() === 'w' ? 'white' : 'black', inCheck: chess.inCheck(), moves };
}

/**
 * Where each of the mover's pieces may be put on the board: any square its own
 * side doesn't hold, legal or not, so an illegal try can be explained instead
 * of ignored.
 */
export function tryableDests(fen: string): Map<string, string[]> {
  const chess = new Chess(fen);
  const own = SQUARES.filter((s) => chess.get(s as Square)?.color === chess.turn());
  const free = SQUARES.filter((s) => !own.includes(s));
  return new Map(own.map((s) => [s, free]));
}

const PIECE_NAMES: Record<PieceSymbol, string> = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

/** Why the mover's piece on `from` can't go to `to`; null if it can. */
export function refusal(fen: string, from: string, to: string): string | null {
  const chess = new Chess(fen);
  if (chess.moves({ verbose: true }).some((m) => m.from === from && m.to === to)) return null;
  const piece = chess.get(from as Square);
  const name = piece ? PIECE_NAMES[piece.type] : 'piece';
  // `attackers` ignores pins and checks, so a piece it names reaches the square but may not go there.
  const reaches = piece && chess.get(to as Square)?.color !== piece.color && chess.attackers(to as Square, piece.color).includes(from as Square);
  if (reaches && piece.type === 'k') return `The king would be in check on ${to}.`;
  if (reaches && (piece.type !== 'p' || chess.get(to as Square))) return `That ${name} can't go to ${to}: it would leave your king in check.`;
  return `That ${name} can't reach ${to}.`;
}

/** The kinds of move a timing counts towards: its piece (or castling), and captures. */
export function moveTypes(move: Pick<Move, 'piece' | 'san'>): string[] {
  if (move.san.startsWith('O-O')) return ['Castling'];
  const name = PIECE_NAMES[move.piece];
  return [`${name[0]!.toUpperCase()}${name.slice(1)} moves`, ...(move.san.includes('x') ? ['Captures'] : [])];
}

export interface Timing {
  type: string;
  averageMs: number;
  count: number;
}

/** Average time per kind of move, slowest first. */
export function timings(answers: readonly { types: string[]; ms: number }[]): Timing[] {
  const sums = new Map<string, { ms: number; count: number }>();
  for (const a of answers) {
    for (const type of a.types) {
      const s = sums.get(type) ?? { ms: 0, count: 0 };
      sums.set(type, { ms: s.ms + a.ms, count: s.count + 1 });
    }
  }
  return [...sums].map(([type, s]) => ({ type, averageMs: s.ms / s.count, count: s.count })).sort((a, b) => b.averageMs - a.averageMs);
}

/** Rounds per colour in the comparison: enough to average, few enough to show current form. The Worker sends as many. */
const SIDE_ROUNDS = 10;

/** `sides` with a round just played as `side` added. */
export function withRound(sides: SideRounds | undefined, side: Side, round: DrillScore): SideRounds {
  const now = sides ?? { white: [], black: [] };
  return { ...now, [side]: [round, ...now[side]].slice(0, SIDE_ROUNDS) };
}

export interface SideSummary {
  side: Side;
  rounds: number;
  /** Right answers per round. */
  perRound: number;
  /** Share of answers that were right, 0-1. */
  accuracy: number;
}

/** How the recent rounds went as each colour; a colour with no rounds is left out. */
export function sideSummaries(sides: SideRounds | undefined): SideSummary[] {
  return (['white', 'black'] as const).flatMap((side) => {
    const rounds = sides?.[side] ?? [];
    if (rounds.length === 0) return [];
    const correct = rounds.reduce((n, r) => n + r.correct, 0);
    const total = rounds.reduce((n, r) => n + r.total, 0);
    return [{ side, rounds: rounds.length, perRound: correct / rounds.length, accuracy: correct / total }];
  });
}
