/**
 * Why a move was wrong (plan 2.7, spec §6.3): turns two engine searches (after
 * the wrong move, and after the solution's move) into a short reason, the
 * evaluations from the solver's side, and the refutation line to play out.
 * Pure, so it can be tested without the engine.
 */
import { Chess, type Color, type PieceSymbol } from 'chess.js';
import type { Analysis, Score } from './engine.ts';

/** Seen from the solver, counting from the position before their move: mate > 0 is the solver mating in that many moves (their move included), mate < 0 is being mated in that many of the opponent's moves. */
export type SolverScore = { cp: number } | { mate: number };

export interface RefutationMove {
  uci: string;
  san: string;
  /** Position after this move, and its squares, to show it on the board. */
  fenAfter: string;
  from: string;
  to: string;
  check: boolean;
}

export interface Explanation {
  /** One short sentence, e.g. "Allows mate in 2." or "Loses the queen." */
  reason: string;
  /** The opponent's best answer, e.g. "Black answers Bxf2+." Null when there's none. */
  answer: string | null;
  /** The wrong move's evaluation, e.g. "−4.6". */
  wrongEval: string;
  /** The solution move's evaluation, when it was analysed. */
  bestEval: string | null;
  /** The wrong move, then the engine's line after it (at most `REFUTATION_PLIES` replies). */
  line: RefutationMove[];
}

/** How much of the engine's line to play out on the board. */
export const REFUTATION_PLIES = 6;
/** How far down the engine's line to look for lost material. */
const MATERIAL_PLIES = 10;
const VALUES: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const NAMES: Record<PieceSymbol, string> = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

/** An engine score for the side to move AFTER the solver's move, turned to the solver's side. */
export function solverScore(afterMove: Score): SolverScore {
  if ('cp' in afterMove) return { cp: -afterMove.cp };
  // Opponent to move: mate > 0 means they mate; mate < 0 means they're mated, by the solver's next moves plus this one.
  if (afterMove.mate > 0) return { mate: -afterMove.mate };
  return { mate: -afterMove.mate + 1 };
}

export function scoreText(s: SolverScore): string {
  if ('mate' in s) return s.mate > 0 ? `Mate in ${s.mate}` : `Mated in ${-s.mate}`;
  const pawns = s.cp / 100;
  if (Math.abs(pawns) < 0.05) return '0.0';
  return `${pawns > 0 ? '+' : '−'}${Math.abs(pawns).toFixed(1)}`;
}

/** Comparable value: any mate for the solver beats any centipawn score, and sooner is better. */
function rank(s: SolverScore): number {
  if ('mate' in s) return s.mate > 0 ? 100_000 - s.mate : -100_000 - s.mate;
  return s.cp;
}

function material(chess: Chess, color: Color): number {
  let sum = 0;
  for (const row of chess.board()) for (const sq of row) if (sq && sq.color === color) sum += VALUES[sq.type];
  return sum;
}

/** Material the solver is down, net, along the engine's line, and a name for it if one fits. */
function materialLoss(fenBefore: string, uci: string[], solver: Color): string | null {
  const chess = new Chess(fenBefore);
  const balance = () => material(chess, solver) - material(chess, solver === 'w' ? 'b' : 'w');
  const start = balance();
  const lost: PieceSymbol[] = [];
  const won: PieceSymbol[] = [];
  let end = start;
  let settled: { balance: number; lost: PieceSymbol[]; won: PieceSymbol[] } | null = null;
  for (let i = 0; i < Math.min(uci.length, MATERIAL_PLIES); i++) {
    let move;
    try {
      move = chess.move(toMove(uci[i]!));
    } catch {
      break;
    }
    if (move.captured) (move.color === solver ? won : lost).push(move.captured);
    end = balance();
    // Judge at the first quiet point after the opponent has answered: no capture next, nobody in check.
    const next = uci[i + 1];
    const nextCaptures = next !== undefined && chess.get(next.slice(2, 4) as never) !== undefined;
    if (i >= 1 && !nextCaptures && !chess.inCheck()) {
      settled = { balance: end, lost: [...lost], won: [...won] };
      break;
    }
  }
  const at = settled ?? { balance: end, lost, won };
  const net = start - at.balance;
  if (net < 1) return null;

  // Cancel like for like (bishop and knight count as the same), then name what's left.
  const minor = (p: PieceSymbol) => (p === 'n' || p === 'b' ? 'm' : p);
  const restLost = [...at.lost];
  const restWon = [...at.won];
  for (let i = restLost.length - 1; i >= 0; i--) {
    const j = restWon.findIndex((w) => minor(w) === minor(restLost[i]!));
    if (j >= 0) {
      restLost.splice(i, 1);
      restWon.splice(j, 1);
    }
  }
  const has = (p: PieceSymbol) => restLost.includes(p);
  if (has('q') && net >= 5) return 'Loses the queen.';
  if (has('r') && net <= 3 && restWon.some((w) => w === 'n' || w === 'b')) return 'Loses the exchange.';
  if (has('r') && net >= 3) return 'Loses a rook.';
  const piece = restLost.find((p) => p === 'n' || p === 'b');
  if (piece && net >= 2) return `Loses a ${NAMES[piece]}.`;
  if (net < 2.5 && restLost.every((p) => p === 'p')) return net < 1.5 ? 'Loses a pawn.' : `Loses ${Math.round(net)} pawns.`;
  return 'Loses material.';
}

function toMove(uci: string): { from: string; to: string; promotion?: string } {
  const promotion = uci[4];
  return promotion ? { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion } : { from: uci.slice(0, 2), to: uci.slice(2, 4) };
}

/**
 * Explains `wrongUci`, played from `fenBefore` (the solver to move).
 * `afterWrong` is the engine's search of the position after it; `afterBest`
 * of the position after the solution's move (null if it wasn't searched).
 */
export function explain(fenBefore: string, wrongUci: string, afterWrong: Analysis, afterBest: Analysis | null): Explanation {
  const chess = new Chess(fenBefore);
  const solver = chess.turn();
  const opponentName = solver === 'w' ? 'Black' : 'White';

  // The wrong move and the engine's line after it, as far as it's legal.
  const line: RefutationMove[] = [];
  for (const uci of [wrongUci, ...afterWrong.pv].slice(0, REFUTATION_PLIES + 1)) {
    try {
      const m = chess.move(toMove(uci));
      line.push({ uci, san: m.san, fenAfter: m.after, from: m.from, to: m.to, check: chess.inCheck() });
    } catch {
      break;
    }
  }
  const afterWrongMove = new Chess(fenBefore);
  afterWrongMove.move(toMove(wrongUci));

  const wrong = solverScore(afterWrong.score);
  const best = afterBest ? solverScore(afterBest.score) : null;
  const answer = line[1] ? `${opponentName} answers ${line[1].san}.` : null;
  const result = (reason: string): Explanation => ({ reason, answer, wrongEval: scoreText(wrong), bestEval: best ? scoreText(best) : null, line });

  if (afterWrongMove.isStalemate()) return { ...result('Stalemate: the game is drawn.'), wrongEval: '0.0' };
  if (afterWrongMove.isDraw()) return { ...result('The game is drawn.'), wrongEval: '0.0' };
  if ('mate' in wrong && wrong.mate < 0) return result(`Allows mate in ${-wrong.mate}.`);
  const loss = materialLoss(fenBefore, [wrongUci, ...afterWrong.pv], solver);
  if (loss) return result(loss);
  if (best && 'mate' in best && best.mate > 0) {
    if ('mate' in wrong && wrong.mate > 0) return result(`Still mates, but in ${wrong.mate} instead of ${best.mate}.`);
    return result(`Misses mate in ${best.mate}.`);
  }
  if (best && rank(best) - rank(wrong) >= 150) {
    return result('cp' in wrong && wrong.cp <= 50 ? 'Lets the advantage go.' : 'Wins less than the solution.');
  }
  return result('Not the puzzle’s move, though the engine rates it close at this depth.');
}
