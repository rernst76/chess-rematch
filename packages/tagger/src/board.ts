/**
 * The python-chess `Board` methods that lichess-puzzler's tagger uses, on top
 * of chessops. Part of the port of lichess-puzzler `tagger/`
 * (https://github.com/ornicar/lichess-puzzler, commit 8e24b6d5e2b9618e41581a327926e4ac67c610a2),
 * AGPL-3.0. Semantics follow python-chess 1.3 (the version upstream pins).
 */
import { attacks as pieceAttacks, between, bishopAttacks, ray } from 'chessops/attacks';
import type { Board } from 'chessops/board';
import { castlingSide, pseudoDests, type Chess } from 'chessops/chess';
import { SquareSet } from 'chessops/squareSet';
import { flipVertical, transformBoard } from 'chessops/transform';
import type { Color, NormalMove, Piece, Role, Square } from 'chessops/types';
import { kingCastlesTo, opposite, squareFile, squareRank } from 'chessops/util';

export { between };

/** python-chess `chess.square_distance`: Chebyshev distance. */
export const squareDistance = (a: Square, b: Square): number =>
  Math.max(Math.abs(squareFile(a) - squareFile(b)), Math.abs(squareRank(a) - squareRank(b)));

export const square = (file: number, rank: number): Square => rank * 8 + file;

/** `chess.SQUARES`. */
export const SQUARES: readonly Square[] = Array.from({ length: 64 }, (_, i) => i);

export const pieceAt = (pos: Chess, sq: Square): Piece | undefined => pos.board.get(sq);

/** `board.attacks(square)`: squares attacked by the piece on `sq` (empty if none). */
export function attacks(pos: Chess, sq: Square): SquareSet {
  const piece = pos.board.get(sq);
  return piece ? pieceAttacks(piece, sq, pos.board.occupied) : SquareSet.empty();
}

/** `board.attackers(color, square)`: pieces of `color` attacking `sq`. */
export const attackers = (pos: Chess, color: Color, sq: Square): SquareSet => pos.kingAttackers(sq, color, pos.board.occupied);

/** `board.king(color)`. */
export const king = (pos: Chess, color: Color): Square | undefined => pos.board.kingOf(color);

/** `board.checkers()`. */
export function checkers(pos: Chess): SquareSet {
  const k = king(pos, pos.turn);
  return k === undefined ? SquareSet.empty() : attackers(pos, opposite(pos.turn), k);
}

const FILE_RAYS = (k: Square) => SquareSet.fromFile(squareFile(k)).without(k);
const RANK_RAYS = (k: Square) => SquareSet.fromRank(squareRank(k)).without(k);
const DIAG_RAYS = (k: Square) => bishopAttacks(k, SquareSet.empty());

/**
 * `board.pin(color, square)` (python-chess `pin_mask`): the line through the
 * king and the pinner if the piece on `sq` is pinned to `color`'s king, else
 * the full board.
 */
export function pin(pos: Chess, color: Color, sq: Square): SquareSet {
  const k = king(pos, color);
  if (k === undefined) return SquareSet.full();
  const b = pos.board;
  const lines: [SquareSet, SquareSet][] = [
    [FILE_RAYS(k), b.rooksAndQueens()],
    [RANK_RAYS(k), b.rooksAndQueens()],
    [DIAG_RAYS(k), b.bishopsAndQueens()],
  ];
  for (const [rays, sliders] of lines) {
    if (rays.has(sq)) {
      const snipers = rays.intersect(sliders).intersect(b[opposite(color)]);
      for (const sniper of snipers.reversed()) {
        if (between(sniper, k).intersect(b.occupied.with(sq)).equals(SquareSet.fromSquare(sq))) return ray(k, sniper);
      }
      break;
    }
  }
  return SquareSet.full();
}

/** `board.is_pinned(color, square)`. */
export const isPinned = (pos: Chess, color: Color, sq: Square): boolean => !pin(pos, color, sq).equals(SquareSet.full());

const PROMOTIONS: Role[] = ['queen', 'rook', 'bishop', 'knight'];

/** `board.legal_moves`, encoded like python-chess: castling as the king's two-square move, one move per promotion piece. */
export function legalMoves(pos: Chess): NormalMove[] {
  const out: NormalMove[] = [];
  for (const [from, dests] of pos.allDests()) {
    const role = pos.board.getRole(from);
    for (const to of dests) {
      if (role === 'king') {
        const side = castlingSide(pos, { from, to });
        out.push({ from, to: side ? kingCastlesTo(pos.turn, side) : to });
      } else if (role === 'pawn' && (squareRank(to) === 0 || squareRank(to) === 7)) {
        for (const promotion of PROMOTIONS) out.push({ from, to, promotion });
      } else {
        out.push({ from, to });
      }
    }
  }
  return out;
}

/** `move in board.legal_moves`. */
export const isLegal = (pos: Chess, move: NormalMove): boolean =>
  legalMoves(pos).some((m) => m.from === move.from && m.to === move.to && m.promotion === move.promotion);

/** Destination squares of `board.pseudo_legal_moves` from `sq` (side to move only, as in python-chess). */
export const pseudoLegalDests = (pos: Chess, sq: Square): SquareSet => pseudoDests(pos, sq, pos.ctx());

/** `board.is_capture(move)`, including en passant. */
export function isCapture(pos: Chess, move: NormalMove): boolean {
  if (pos.board[opposite(pos.turn)].has(move.to)) return true;
  return pos.board.pawn.has(move.from) && squareFile(move.from) !== squareFile(move.to) && !pos.board.occupied.has(move.to);
}

/** `board.mirror()` (board only): flip vertically and swap colours. */
export function mirror(board: Board): Board {
  const m = transformBoard(board, flipVertical);
  [m.white, m.black] = [m.black, m.white];
  return m;
}
