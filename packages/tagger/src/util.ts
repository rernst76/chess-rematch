/**
 * Ported from lichess-puzzler `tagger/util.py`
 * (https://github.com/ornicar/lichess-puzzler, commit 8e24b6d5e2b9618e41581a327926e4ac67c610a2),
 * AGPL-3.0. Function names follow the Python in camelCase.
 */
import type { Chess } from 'chessops/chess';
import type { Board } from 'chessops/board';
import type { Color, Piece, Role, Square } from 'chessops/types';
import { opposite, squareFile, squareRank } from 'chessops/util';
import { attackers, attacks, isCapture as boardIsCapture, isPinned, legalMoves, pieceAt, squareDistance } from './board.ts';
import { TaggerError, type ChildNode } from './model.ts';

export function movedPieceType(node: ChildNode): Role {
  const pt = pieceAt(node.board(), node.move.to);
  if (!pt) throw new TaggerError('no piece on the destination square');
  return pt.role;
}

export function isAdvancedPawnMove(node: ChildNode): boolean {
  if (node.move.promotion) return true;
  if (movedPieceType(node) !== 'pawn') return false;
  const toRank = squareRank(node.move.to);
  return node.turn() === 'white' ? toRank < 3 : toRank > 4;
}

export function isVeryAdvancedPawnMove(node: ChildNode): boolean {
  if (!isAdvancedPawnMove(node)) return false;
  const toRank = squareRank(node.move.to);
  return node.turn() === 'white' ? toRank < 2 : toRank > 5;
}

export const isKingMove = (node: ChildNode): boolean => movedPieceType(node) === 'king';

export const isCastling = (node: ChildNode): boolean => isKingMove(node) && squareDistance(node.move.from, node.move.to) > 1;

export const isCapture = (node: ChildNode): boolean => boardIsCapture(node.parent.board(), node.move);

export const nextNode = (node: ChildNode): ChildNode | undefined => node.variations[0];

export function nextNextNode(node: ChildNode): ChildNode | undefined {
  const nn = nextNode(node);
  return nn ? nextNode(nn) : undefined;
}

/** `values`. Python's dict has no king: looking one up is a KeyError there, so it throws here too. */
const VALUES: Partial<Record<Role, number>> = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9 };
export const kingValues: Record<Role, number> = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: 99 };
export const rayPieceTypes: readonly Role[] = ['queen', 'rook', 'bishop'];

/** `values[piece_type]` / `piece_value()`. */
export function values(role: Role): number {
  const v = VALUES[role];
  if (v === undefined) throw new TaggerError(`no value for ${role}`);
  return v;
}
export const pieceValue = values;

/** python-chess piece type numbers (PAWN = 1 … KING = 6). Upstream compares one with a value once (`deflection`). */
export const PIECE_TYPE: Record<Role, number> = { pawn: 1, knight: 2, bishop: 3, rook: 4, queen: 5, king: 6 };

export function materialCount(board: Board, side: Color): number {
  let sum = 0;
  for (const role of ['pawn', 'knight', 'bishop', 'rook', 'queen'] as const) sum += board.pieces(side, role).size() * values(role);
  return sum;
}

export const materialDiff = (board: Board, side: Color): number => materialCount(board, side) - materialCount(board, opposite(side));

export const attackedOpponentPieces = (board: Chess, fromSquare: Square, pov: Color): Piece[] =>
  attackedOpponentSquares(board, fromSquare, pov).map(([piece]) => piece);

export function attackedOpponentSquares(board: Chess, fromSquare: Square, pov: Color): [Piece, Square][] {
  const pieces: [Piece, Square][] = [];
  for (const attackedSquare of attacks(board, fromSquare)) {
    const attackedPiece = pieceAt(board, attackedSquare);
    if (attackedPiece && attackedPiece.color !== pov) pieces.push([attackedPiece, attackedSquare]);
  }
  return pieces;
}

export function isDefended(board: Chess, piece: Piece, square: Square): boolean {
  if (attackers(board, piece.color, square).nonEmpty()) return true;
  // ray defense https://lichess.org/editor/6k1/3q1pbp/2b1p1p1/1BPp4/rp1PnP2/4PRNP/4Q1P1/4B1K1_w_-_-_0_1
  for (const attacker of attackers(board, opposite(piece.color), square)) {
    const attackerPiece = pieceAt(board, attacker);
    if (!attackerPiece) throw new TaggerError('attacker vanished');
    if (rayPieceTypes.includes(attackerPiece.role)) {
      const bc = board.clone();
      bc.board.take(attacker);
      if (attackers(bc, piece.color, square).nonEmpty()) return true;
    }
  }
  return false;
}

export const isHanging = (board: Chess, piece: Piece, square: Square): boolean => !isDefended(board, piece, square);

export function canBeTakenByLowerPiece(board: Chess, piece: Piece, square: Square): boolean {
  for (const attackerSquare of attackers(board, opposite(piece.color), square)) {
    const attacker = pieceAt(board, attackerSquare);
    if (!attacker) throw new TaggerError('attacker vanished');
    if (attacker.role !== 'king' && values(attacker.role) < values(piece.role)) return true;
  }
  return false;
}

/** Hanging or takeable by a lower piece. */
export function isInBadSpot(board: Chess, square: Square): boolean {
  const piece = pieceAt(board, square);
  if (!piece) throw new TaggerError('no piece to check');
  return (
    attackers(board, opposite(piece.color), square).nonEmpty() &&
    (isHanging(board, piece, square) || canBeTakenByLowerPiece(board, piece, square))
  );
}

export function isTrapped(board: Chess, square: Square): boolean {
  if (board.isCheck() || isPinned(board, board.turn, square)) return false;
  const piece = pieceAt(board, square);
  if (!piece) throw new TaggerError('no piece to check');
  if (piece.role === 'pawn' || piece.role === 'king') return false;
  if (!isInBadSpot(board, square)) return false;
  for (const escape of legalMoves(board)) {
    if (escape.from === square) {
      const capturing = pieceAt(board, escape.to);
      if (capturing && values(capturing.role) >= values(piece.role)) return false;
      const after = board.clone(); // python: board.push(escape) … board.pop()
      after.play(escape);
      if (!isInBadSpot(after, escape.to)) return false;
    }
  }
  return true;
}

export function attackerPieces(board: Chess, color: Color, square: Square): Piece[] {
  return [...attackers(board, color, square)].map((s) => pieceAt(board, s)).filter((p): p is Piece => p !== undefined);
}

export function squaresAreCollinear(sq1: Square, sq2: Square, sq3: Square): boolean {
  const [r1, f1] = [squareRank(sq1), squareFile(sq1)];
  const [r2, f2] = [squareRank(sq2), squareFile(sq2)];
  const [r3, f3] = [squareRank(sq3), squareFile(sq3)];
  if (r1 === r2 && r2 === r3) return true;
  if (f1 === f2 && f2 === f3) return true;
  if (r1 - f1 === r2 - f2 && r2 - f2 === r3 - f3) return true;
  if (r1 + f1 === r2 + f2 && r2 + f2 === r3 + f3) return true;
  return false;
}
