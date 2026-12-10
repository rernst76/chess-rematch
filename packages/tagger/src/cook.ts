/**
 * Ported from lichess-puzzler `tagger/cook.py`
 * (https://github.com/ornicar/lichess-puzzler, commit 8e24b6d5e2b9618e41581a327926e4ac67c610a2),
 * AGPL-3.0. One function per tag, in the Python's order, with the Python's
 * names in camelCase, so upstream changes are easy to follow. Python quirks
 * (falsy square 0, `values` without a king, a value compared with a piece
 * type number) are kept on purpose: the goal is the same tags as upstream.
 *
 * Not ported: `zugzwang` (needs a deep engine search, zugzwang.py).
 */
import type { Board } from 'chessops/board';
import { SquareSet } from 'chessops/squareSet';
import { flipHorizontal, transformBoard } from 'chessops/transform';
import type { Role } from 'chessops/types';
import { opposite, parseSquare, squareFile, squareRank } from 'chessops/util';
import {
  attackers,
  attacks as boardAttacks,
  between,
  checkers,
  isLegal,
  king,
  legalMoves,
  mirror,
  pieceAt,
  pin,
  pseudoLegalDests,
  square as makeSquare,
  squareDistance,
  SQUARES,
} from './board.ts';
import { asChild, makePuzzle, TaggerError, type ChildNode, type Puzzle, type PuzzleInput, type TagKind } from './model.ts';
import * as util from './util.ts';
import { materialDiff, squaresAreCollinear } from './util.ts';

const F2 = parseSquare('f2');
const F7 = parseSquare('f7');
const E1 = parseSquare('e1');
const E8 = parseSquare('e8');

/** `mainline[1::2]`: the solver's moves. */
const playerNodes = (puzzle: Puzzle): ChildNode[] => puzzle.mainline.filter((_, i) => i % 2 === 1);
/** `mainline[::2]`: the opponent's moves. */
const opponentNodes = (puzzle: Puzzle): ChildNode[] => puzzle.mainline.filter((_, i) => i % 2 === 0);

function evalOf(cp: Exclude<Puzzle['cp'], null>): number {
  return typeof cp === 'number' ? cp : cp.mate > 0 ? Infinity : -Infinity;
}

/** Tag a puzzle. Accepts a built `Puzzle` or `{ fen, moves, cp }` (see `makePuzzle`). */
export function cook(input: Puzzle | PuzzleInput): TagKind[] {
  const puzzle = 'mainline' in input ? input : makePuzzle(input);
  const tags: TagKind[] = [];

  const mateTag = mateIn(puzzle);
  if (mateTag) {
    tags.push(mateTag);
    tags.push('mate');
    if (smotheredMate(puzzle)) tags.push('smotheredMate');
    else if (backRankMate(puzzle)) tags.push('backRankMate');
    else if (anastasiaMate(puzzle)) tags.push('anastasiaMate');
    else if (hookMate(puzzle)) tags.push('hookMate');
    else if (arabianMate(puzzle)) tags.push('arabianMate');
    else {
      const found = bodenOrDoubleBishopMate(puzzle);
      if (found) tags.push(found);
      else if (dovetailMate(puzzle)) tags.push('dovetailMate');
    }
  } else if (puzzle.cp !== null) {
    // Rematch: with no known evaluation (cp null), leave these three out rather than guess.
    const cp = evalOf(puzzle.cp);
    if (cp > 600) tags.push('crushing');
    else if (cp > 200) tags.push('advantage');
    else tags.push('equality');
  }

  if (attraction(puzzle)) tags.push('attraction');

  if (deflection(puzzle)) tags.push('deflection');
  else if (overloading(puzzle)) tags.push('overloading');

  if (advancedPawn(puzzle)) tags.push('advancedPawn');
  if (doubleCheck(puzzle)) tags.push('doubleCheck');
  if (quietMove(puzzle)) tags.push('quietMove');
  if (defensiveMove(puzzle) || checkEscape(puzzle)) tags.push('defensiveMove');
  if (sacrifice(puzzle)) tags.push('sacrifice');
  if (xRay(puzzle)) tags.push('xRayAttack');
  if (fork(puzzle)) tags.push('fork');
  if (hangingPiece(puzzle)) tags.push('hangingPiece');
  if (trappedPiece(puzzle)) tags.push('trappedPiece');
  if (discoveredAttack(puzzle)) tags.push('discoveredAttack');
  if (exposedKing(puzzle)) tags.push('exposedKing');
  if (skewer(puzzle)) tags.push('skewer');
  if (collinear(puzzle)) tags.push('collinearMove');
  if (selfInterference(puzzle) || interference(puzzle)) tags.push('interference');
  if (intermezzo(puzzle)) tags.push('intermezzo');
  if (pinPreventsAttack(puzzle) || pinPreventsEscape(puzzle)) tags.push('pin');
  if (attackingF2F7(puzzle)) tags.push('attackingF2F7');
  if (clearance(puzzle)) tags.push('clearance');
  if (enPassant(puzzle)) tags.push('enPassant');
  if (castling(puzzle)) tags.push('castling');
  if (promotion(puzzle)) tags.push('promotion');
  if (underPromotion(puzzle)) tags.push('underPromotion');
  if (capturingDefender(puzzle)) tags.push('capturingDefender');

  if (pieceEndgame(puzzle, 'pawn')) tags.push('pawnEndgame');
  else if (pieceEndgame(puzzle, 'queen')) tags.push('queenEndgame');
  else if (pieceEndgame(puzzle, 'rook')) tags.push('rookEndgame');
  else if (pieceEndgame(puzzle, 'bishop')) tags.push('bishopEndgame');
  else if (pieceEndgame(puzzle, 'knight')) tags.push('knightEndgame');
  else if (queenRookEndgame(puzzle)) tags.push('queenRookEndgame');

  if (!tags.includes('backRankMate') && !tags.includes('fork')) {
    if (kingsideAttack(puzzle)) tags.push('kingsideAttack');
    else if (queensideAttack(puzzle)) tags.push('queensideAttack');
  }

  const n = puzzle.mainline.length;
  if (n === 2) tags.push('oneMove');
  else if (n === 4) tags.push('short');
  else if (n >= 8) tags.push('veryLong');
  else tags.push('long');

  return tags;
}

export function advancedPawn(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle)) {
    if (util.isVeryAdvancedPawnMove(node)) return true;
  }
  return false;
}

export function doubleCheck(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle)) {
    if (checkers(node.board()).moreThanOne()) return true;
  }
  return false;
}

export function sacrifice(puzzle: Puzzle): boolean {
  // down in material compared to initial position, after moving
  const diffs = puzzle.mainline.map((n) => materialDiff(n.board().board, puzzle.pov));
  const initial = diffs[0]!;
  for (const d of diffs.filter((_, i) => i % 2 === 1).slice(1)) {
    if (d - initial <= -2) return !opponentNodes(puzzle).slice(1).some((n) => n.move.promotion);
  }
  return false;
}

export function xRay(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle).slice(1)) {
    if (!util.isCapture(node)) continue;
    const prevOpNode = asChild(node.parent);
    if (prevOpNode.move.to !== node.move.to || util.movedPieceType(prevOpNode) === 'king') continue;
    const prevPlNode = asChild(prevOpNode.parent);
    if (prevPlNode.move.to !== prevOpNode.move.to) continue;
    if (between(node.move.from, node.move.to).has(prevOpNode.move.from)) return true;
  }
  return false;
}

export function fork(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle).slice(0, -1)) {
    const board = node.board();
    if (util.isInBadSpot(board, node.move.to)) continue;
    let nb = 0;
    for (const [piece, square] of util.attackedOpponentSquares(board, node.move.to, puzzle.pov)) {
      if (piece.role === 'pawn') continue;
      if (
        util.kingValues[piece.role] > util.kingValues[util.movedPieceType(node)] ||
        (util.isHanging(board, piece, square) && !attackers(board, opposite(puzzle.pov), node.move.to).has(square))
      ) {
        nb += 1;
      }
    }
    if (nb > 1) return true;
  }
  return false;
}

export function hangingPiece(puzzle: Puzzle): boolean {
  const [first, second] = [puzzle.mainline[0]!, puzzle.mainline[1]!];
  const to = second.move.to;
  const captured = pieceAt(first.board(), to);
  if (first.board().isCheck() && (!captured || captured.role === 'pawn')) return false;
  if (captured && captured.role !== 'pawn') {
    if (util.isHanging(first.board(), captured, to)) {
      const opMove = first.move;
      const opCapture = pieceAt(puzzle.game.board(), opMove.to);
      if (opCapture && util.values(opCapture.role) >= util.values(captured.role) && opMove.to === to) return false;
      if (puzzle.mainline.length < 4) return true;
      if (materialDiff(puzzle.mainline[3]!.board().board, puzzle.pov) >= materialDiff(second.board().board, puzzle.pov)) return true;
    }
  }
  return false;
}

export function trappedPiece(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle).slice(1)) {
    let square = node.move.to;
    const captured = pieceAt(node.parent.board(), square);
    if (captured && captured.role !== 'pawn') {
      const prev = asChild(node.parent);
      if (prev.move.to === square) square = prev.move.from;
      if (util.isTrapped(prev.parent.board(), square)) return true;
    }
  }
  return false;
}

export function overloading(_puzzle: Puzzle): boolean {
  return false;
}

export function discoveredAttack(puzzle: Puzzle): boolean {
  if (discoveredCheck(puzzle)) return true;
  for (const node of playerNodes(puzzle).slice(1)) {
    if (util.isCapture(node)) {
      const betweenSquares = between(node.move.from, node.move.to);
      if (asChild(node.parent).move.to === node.move.to) return false;
      const prev = asChild(node.parent.parent);
      if (
        betweenSquares.has(prev.move.from) &&
        node.move.to !== prev.move.to &&
        node.move.from !== prev.move.to &&
        !util.isCastling(prev)
      ) {
        return true;
      }
    }
  }
  return false;
}

export function discoveredCheck(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle)) {
    const c = checkers(node.board());
    if (c.nonEmpty() && !c.has(node.move.to)) return true;
  }
  return false;
}

export function quietMove(puzzle: Puzzle): boolean {
  for (const node of puzzle.mainline) {
    if (
      // on player move, not the last move of the puzzle
      node.turn() !== puzzle.pov &&
      !node.isEnd() &&
      // no check given or escaped
      !node.board().isCheck() &&
      !node.parent.board().isCheck() &&
      // no capture made or threatened
      !util.isCapture(node) &&
      util.attackedOpponentPieces(node.board(), node.move.to, puzzle.pov).length === 0 &&
      // no advanced pawn push
      !util.isAdvancedPawnMove(node) &&
      util.movedPieceType(node) !== 'king'
    ) {
      return true;
    }
  }
  return false;
}

export function defensiveMove(puzzle: Puzzle): boolean {
  // like quietMove, but on last move
  // at least 3 legal moves
  if (legalMoves(puzzle.mainline.at(-2)!.board()).length < 3) return false;
  const node = puzzle.mainline.at(-1)!;
  // no check given, no piece taken
  if (node.board().isCheck() || util.isCapture(node)) return false;
  // no piece attacked
  if (util.attackedOpponentPieces(node.board(), node.move.to, puzzle.pov).length > 0) return false;
  // no advanced pawn push
  return !util.isAdvancedPawnMove(node);
}

export function checkEscape(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle)) {
    if (node.board().isCheck() || util.isCapture(node)) return false;
    if (legalMoves(node.parent.board()).length < 3) return false;
    if (node.parent.board().isCheck()) return true;
  }
  return false;
}

export function attraction(puzzle: Puzzle): boolean {
  for (const node of puzzle.mainline.slice(1)) {
    if (node.turn() === puzzle.pov) continue;
    // 1. player moves to a square
    const firstMoveTo = node.move.to;
    const opponentReply = util.nextNode(node);
    // 2. opponent captures on that square
    if (opponentReply && opponentReply.move.to === firstMoveTo) {
      const attractedPiece = util.movedPieceType(opponentReply);
      if (attractedPiece === 'king' || attractedPiece === 'queen' || attractedPiece === 'rook') {
        const attractedToSquare = opponentReply.move.to;
        const next = util.nextNode(opponentReply);
        if (next) {
          const attackerSquares = attackers(next.board(), puzzle.pov, attractedToSquare);
          // 3. player attacks that square
          if (attackerSquares.has(next.move.to)) {
            // 4. player checks on that square
            if (attractedPiece === 'king') return true;
            const n3 = util.nextNextNode(next);
            // 4. or player later captures on that square
            if (n3 && n3.move.to === attractedToSquare) return true;
          }
        }
      }
    }
  }
  return false;
}

export function deflection(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle).slice(1)) {
    const capturedPiece = pieceAt(node.parent.board(), node.move.to);
    if (capturedPiece || node.move.promotion) {
      const capturingPiece = util.movedPieceType(node);
      if (capturedPiece && util.kingValues[capturedPiece.role] > util.kingValues[capturingPiece]) continue;
      const square = node.move.to;
      const prevOpMove = asChild(node.parent).move;
      const grandpa = asChild(node.parent.parent);
      const prevPlayerMove = grandpa.move;
      const prevPlayerCapture = pieceAt(grandpa.parent.board(), prevPlayerMove.to);
      const grandpaAttacks = boardAttacks(grandpa.board(), prevOpMove.from);
      if (
        // upstream compares a value with a piece TYPE number here; kept as is
        (!prevPlayerCapture || util.values(prevPlayerCapture.role) < util.PIECE_TYPE[util.movedPieceType(grandpa)]) &&
        square !== prevOpMove.to &&
        square !== prevPlayerMove.to &&
        (prevOpMove.to === prevPlayerMove.to || grandpa.board().isCheck()) &&
        (grandpaAttacks.has(square) ||
          (!!node.move.promotion &&
            squareFile(node.move.to) === squareFile(prevOpMove.from) &&
            grandpaAttacks.has(node.move.from))) &&
        !boardAttacks(node.parent.board(), prevOpMove.to).has(square)
      ) {
        return true;
      }
    }
  }
  return false;
}

export function exposedKing(puzzle: Puzzle): boolean {
  const b = puzzle.mainline[0]!.board().board;
  // upstream mirrors the board for a Black solver, so the solver is always White here
  const board: Board = puzzle.pov === 'white' ? b : mirror(b);
  const pov = 'white';
  const kingSq = board.kingOf(opposite(pov));
  if (kingSq === undefined) throw new TaggerError('no king');
  if (squareRank(kingSq) < 5) return false;
  let squares = SquareSet.fromSquare(kingSq - 8);
  if (squareFile(kingSq) > 0) squares = squares.with(kingSq - 1).with(kingSq - 9);
  if (squareFile(kingSq) < 7) squares = squares.with(kingSq + 1).with(kingSq - 7);
  for (const sq of squares) {
    const p = board.get(sq);
    if (p && p.role === 'pawn' && p.color === opposite(pov)) return false;
  }
  for (const node of playerNodes(puzzle).slice(1, -1)) {
    if (node.board().isCheck()) return true;
  }
  return false;
}

export function skewer(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle).slice(1)) {
    const prev = asChild(node.parent);
    const capture = pieceAt(prev.board(), node.move.to);
    if (capture && util.rayPieceTypes.includes(util.movedPieceType(node)) && !node.board().isCheckmate()) {
      const betweenSquares = between(node.move.from, node.move.to);
      const opMove = prev.move;
      if (opMove.to === node.move.to || !betweenSquares.has(opMove.from)) continue;
      if (
        util.kingValues[util.movedPieceType(prev)] > util.kingValues[capture.role] &&
        util.isInBadSpot(prev.board(), node.move.to)
      ) {
        return true;
      }
    }
  }
  return false;
}

/** Interference by an opponent piece. */
export function selfInterference(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle).slice(1)) {
    const prevBoard = node.parent.board();
    const square = node.move.to;
    const capture = pieceAt(prevBoard, square);
    if (capture && util.isHanging(prevBoard, capture, square)) {
      const grandpa = node.parent.parent!;
      const initBoard = grandpa.board();
      const defenders = attackers(initBoard, capture.color, square);
      const defender = defenders.nonEmpty() ? defenders.first() : undefined; // SquareSet.pop(): lowest square
      const defenderPiece = defender ? pieceAt(initBoard, defender) : undefined; // python: square 0 is falsy
      if (defender && defenderPiece && util.rayPieceTypes.includes(defenderPiece.role)) {
        const parentMove = node.parent.move;
        if (parentMove && between(square, defender).has(parentMove.to)) return true;
      }
    }
  }
  return false;
}

/** Interference by a player piece. */
export function interference(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle).slice(1)) {
    const prevBoard = node.parent.board();
    const square = node.move.to;
    const capture = pieceAt(prevBoard, square);
    const parentMove = asChild(node.parent).move;
    if (capture && square !== parentMove.to && util.isHanging(prevBoard, capture, square)) {
      const initBoard = node.parent.parent!.parent!.board();
      const defenders = attackers(initBoard, capture.color, square);
      const defender = defenders.nonEmpty() ? defenders.first() : undefined;
      const defenderPiece = defender ? pieceAt(initBoard, defender) : undefined;
      if (defender && defenderPiece && util.rayPieceTypes.includes(defenderPiece.role)) {
        const interfering = node.parent.parent!;
        if (interfering.move && between(square, defender).has(interfering.move.to)) return true;
      }
    }
  }
  return false;
}

export function intermezzo(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle).slice(1)) {
    if (util.isCapture(node)) {
      const captureMove = node.move;
      const captureSquare = node.move.to;
      const opNode = asChild(node.parent);
      const prevPovNode = asChild(node.parent.parent);
      if (!attackers(prevPovNode.board(), opposite(puzzle.pov), captureSquare).has(opNode.move.from)) {
        if (prevPovNode.move.to !== captureSquare) {
          const prevOpNode = asChild(prevPovNode.parent);
          return (
            prevOpNode.move.to === captureSquare && util.isCapture(prevOpNode) && isLegal(prevOpNode.board(), captureMove)
          );
        }
      }
    }
  }
  return false;
}

/** The pinned piece can't attack a player piece. */
export function pinPreventsAttack(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle)) {
    const board = node.board();
    for (const [square, piece] of board.board) {
      if (piece.color === puzzle.pov) continue;
      const pinDir = pin(board, piece.color, square);
      if (pinDir.equals(SquareSet.full())) continue;
      for (const attack of boardAttacks(board, square)) {
        const attacked = pieceAt(board, attack);
        if (
          attacked &&
          attacked.color === puzzle.pov &&
          !pinDir.has(attack) &&
          (util.values(attacked.role) > util.values(piece.role) || util.isHanging(board, attacked, attack))
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

/** The pinned piece can't escape the attack. */
export function pinPreventsEscape(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle)) {
    const board = node.board();
    for (const [pinnedSquare, pinnedPiece] of board.board) {
      if (pinnedPiece.color === puzzle.pov) continue;
      const pinDir = pin(board, pinnedPiece.color, pinnedSquare);
      if (pinDir.equals(SquareSet.full())) continue;
      for (const attackerSquare of attackers(board, puzzle.pov, pinnedSquare)) {
        if (pinDir.has(attackerSquare)) {
          const attacker = pieceAt(board, attackerSquare)!;
          if (util.values(pinnedPiece.role) > util.values(attacker.role)) return true;
          if (
            util.isHanging(board, pinnedPiece, pinnedSquare) &&
            !attackers(board, opposite(puzzle.pov), attackerSquare).has(pinnedSquare) &&
            pseudoLegalDests(board, pinnedSquare).diff(pinDir).nonEmpty()
          ) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

export function attackingF2F7(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle)) {
    const square = node.move.to;
    if (pieceAt(node.parent.board(), node.move.to) && (square === F2 || square === F7)) {
      const k = pieceAt(node.board(), square === F7 ? E8 : E1);
      return k !== undefined && k.role === 'king' && k.color !== puzzle.pov;
    }
  }
  return false;
}

export const kingsideAttack = (puzzle: Puzzle): boolean => sideAttack(puzzle, 7, [6, 7], 20);

export const queensideAttack = (puzzle: Puzzle): boolean => sideAttack(puzzle, 0, [0, 1, 2], 18);

export function sideAttack(puzzle: Puzzle, cornerFile: number, kingFiles: number[], nbPieces: number): boolean {
  const backRank = puzzle.pov === 'white' ? 7 : 0;
  const initBoard = puzzle.mainline[0]!.board();
  const kingSquare = king(initBoard, opposite(puzzle.pov));
  if (
    !kingSquare || // python: a king on a1 (square 0) is falsy too
    squareRank(kingSquare) !== backRank ||
    !kingFiles.includes(squareFile(kingSquare)) ||
    initBoard.board.occupied.size() < nbPieces || // no endgames
    !playerNodes(puzzle).some((node) => node.board().isCheck())
  ) {
    return false;
  }
  let score = 0;
  const corner = makeSquare(cornerFile, backRank);
  for (const node of playerNodes(puzzle)) {
    const cornerDist = squareDistance(corner, node.move.to);
    if (node.board().isCheck()) score += 1;
    if (util.isCapture(node) && cornerDist <= 3) score += 1;
    else if (cornerDist >= 5) score -= 1;
  }
  return score >= 2;
}

export function clearance(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle).slice(1)) {
    const board = node.board();
    if (!pieceAt(node.parent.board(), node.move.to)) {
      const piece = pieceAt(board, node.move.to);
      if (piece && util.rayPieceTypes.includes(piece.role)) {
        const prev = asChild(node.parent.parent);
        const prevMove = prev.move;
        const parent = asChild(node.parent);
        if (
          !prevMove.promotion &&
          prevMove.to !== node.move.from &&
          prevMove.to !== node.move.to &&
          !parent.board().isCheck() &&
          (!board.isCheck() || util.movedPieceType(parent) !== 'king')
        ) {
          if (prevMove.from === node.move.to || between(node.move.from, node.move.to).has(prevMove.from)) {
            if (!pieceAt(prev.parent.board(), prevMove.to) || util.isInBadSpot(prev.board(), prevMove.to)) return true;
          }
        }
      }
    }
  }
  return false;
}

export function enPassant(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle)) {
    if (
      util.movedPieceType(node) === 'pawn' &&
      squareFile(node.move.from) !== squareFile(node.move.to) &&
      !pieceAt(node.parent.board(), node.move.to)
    ) {
      return true;
    }
  }
  return false;
}

export function collinear(puzzle: Puzzle): boolean {
  // 1. player moves a ray piece without capturing
  for (const node of playerNodes(puzzle)) {
    const movingPiece = util.movedPieceType(node);
    if (!util.rayPieceTypes.includes(movingPiece)) continue;
    const prevBoard = node.parent.board();
    if (util.isCapture(node)) continue;
    const fromSq = node.move.from;
    const toSq = node.move.to;
    for (const sq of boardAttacks(prevBoard, fromSq)) {
      const piece = pieceAt(prevBoard, sq);
      if (!piece || piece.color === puzzle.pov || !util.rayPieceTypes.includes(piece.role)) continue;
      // 2. from, opponent piece, and destination are all on the same line
      if (!squaresAreCollinear(fromSq, sq, toSq)) continue;
      // 3. opponent piece can also move along this line type
      const isOrthogonal = squareRank(fromSq) === squareRank(sq) || squareFile(fromSq) === squareFile(sq);
      if (isOrthogonal && piece.role === 'bishop') continue;
      if (!isOrthogonal && piece.role === 'rook') continue;
      // 4. capture was legal but player chose to stay on the line
      if (isLegal(prevBoard, { from: fromSq, to: sq })) return true;
    }
  }
  return false;
}

export function castling(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle)) {
    if (util.isCastling(node)) return true;
  }
  return false;
}

export function promotion(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle)) {
    if (node.move.promotion) return true;
  }
  return false;
}

export function underPromotion(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle)) {
    if (node.board().isCheckmate()) return node.move.promotion === 'knight';
    else if (node.move.promotion && node.move.promotion !== 'queen') return true;
  }
  return false;
}

export function capturingDefender(puzzle: Puzzle): boolean {
  for (const node of playerNodes(puzzle).slice(1)) {
    const board = node.board();
    const capture = pieceAt(node.parent.board(), node.move.to);
    const parent = asChild(node.parent);
    if (
      board.isCheckmate() ||
      (capture &&
        util.movedPieceType(node) !== 'king' &&
        util.values(capture.role) <= util.values(util.movedPieceType(node)) &&
        util.isHanging(node.parent.board(), capture, node.move.to) &&
        parent.move.to !== node.move.to)
    ) {
      const prev = asChild(node.parent.parent);
      if (!prev.board().isCheck() && prev.move.to !== node.move.from) {
        const initBoard = prev.parent.board();
        const defenderSquare = prev.move.to;
        const defender = pieceAt(initBoard, defenderSquare);
        if (
          defender &&
          attackers(initBoard, defender.color, node.move.to).has(defenderSquare) &&
          !initBoard.isCheck()
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

/** The last node of the line and the defending king's square. */
function endOf(puzzle: Puzzle) {
  const node = asChild(puzzle.game.end());
  const board = node.board();
  const kingSq = king(board, opposite(puzzle.pov));
  if (kingSq === undefined) throw new TaggerError('no king');
  return { node, board, king: kingSq };
}

export function backRankMate(puzzle: Puzzle): boolean {
  const { board, king: k } = endOf(puzzle);
  const white = puzzle.pov === 'white';
  const backRank = white ? 7 : 0;
  if (board.isCheckmate() && squareRank(k) === backRank) {
    let squares = SquareSet.fromSquare(k + (white ? -8 : 8));
    if (white) {
      if (squareFile(k) < 7) squares = squares.with(k - 7);
      if (squareFile(k) > 0) squares = squares.with(k - 9);
    } else {
      if (squareFile(k) < 7) squares = squares.with(k + 9);
      if (squareFile(k) > 0) squares = squares.with(k + 7);
    }
    for (const sq of squares) {
      const piece = pieceAt(board, sq);
      if (piece === undefined || piece.color === puzzle.pov || attackers(board, puzzle.pov, sq).nonEmpty()) return false;
    }
    return [...checkers(board)].some((checker) => squareRank(checker) === backRank);
  }
  return false;
}

export function anastasiaMate(puzzle: Puzzle): boolean {
  const { node, board, king: k } = endOf(puzzle);
  if ((squareFile(k) === 0 || squareFile(k) === 7) && squareRank(k) !== 0 && squareRank(k) !== 7) {
    const moved = util.movedPieceType(node);
    if (squareFile(node.move.to) === squareFile(k) && (moved === 'queen' || moved === 'rook')) {
      let b = board.board;
      if (squareFile(k) !== 0) b = transformBoard(b, flipHorizontal);
      const k2 = b.kingOf(opposite(puzzle.pov))!;
      const blocker = b.get(k2 + 1);
      if (blocker !== undefined && blocker.color !== puzzle.pov) {
        const knight = b.get(k2 + 3);
        if (knight !== undefined && knight.color === puzzle.pov && knight.role === 'knight') return true;
      }
    }
  }
  return false;
}

export function hookMate(puzzle: Puzzle): boolean {
  const { node, board, king: k } = endOf(puzzle);
  if (util.movedPieceType(node) === 'rook' && squareDistance(node.move.to, k) === 1) {
    for (const rookDefenderSquare of attackers(board, puzzle.pov, node.move.to)) {
      const defender = pieceAt(board, rookDefenderSquare);
      if (defender && defender.role === 'knight' && squareDistance(rookDefenderSquare, k) === 1) {
        for (const knightDefenderSquare of attackers(board, puzzle.pov, rookDefenderSquare)) {
          const pawn = pieceAt(board, knightDefenderSquare);
          if (pawn && pawn.role === 'pawn') return true;
        }
      }
    }
  }
  return false;
}

export function arabianMate(puzzle: Puzzle): boolean {
  const { node, board, king: k } = endOf(puzzle);
  if (
    (squareFile(k) === 0 || squareFile(k) === 7) &&
    (squareRank(k) === 0 || squareRank(k) === 7) &&
    util.movedPieceType(node) === 'rook' &&
    squareDistance(node.move.to, k) === 1
  ) {
    for (const knightSquare of attackers(board, puzzle.pov, node.move.to)) {
      const knight = pieceAt(board, knightSquare);
      if (
        knight &&
        knight.role === 'knight' &&
        Math.abs(squareRank(knightSquare) - squareRank(k)) === 2 &&
        Math.abs(squareFile(knightSquare) - squareFile(k)) === 2
      ) {
        return true;
      }
    }
  }
  return false;
}

export function bodenOrDoubleBishopMate(puzzle: Puzzle): 'bodenMate' | 'doubleBishopMate' | undefined {
  const { board, king: k } = endOf(puzzle);
  const bishopSquares = [...board.board.pieces(puzzle.pov, 'bishop')];
  if (bishopSquares.length < 2) return undefined;
  for (const sq of SQUARES.filter((s) => squareDistance(s, k) < 2)) {
    if (!util.attackerPieces(board, puzzle.pov, sq).every((p) => p.role === 'bishop')) return undefined;
  }
  if ((squareFile(bishopSquares[0]!) < squareFile(k)) === (squareFile(bishopSquares[1]!) > squareFile(k))) return 'bodenMate';
  return 'doubleBishopMate';
}

export function dovetailMate(puzzle: Puzzle): boolean {
  const { node, board, king: k } = endOf(puzzle);
  if (squareFile(k) === 0 || squareFile(k) === 7 || squareRank(k) === 0 || squareRank(k) === 7) return false;
  const queenSquare = node.move.to;
  if (
    util.movedPieceType(node) !== 'queen' ||
    squareFile(queenSquare) === squareFile(k) ||
    squareRank(queenSquare) === squareRank(k) ||
    squareDistance(queenSquare, k) > 1
  ) {
    return false;
  }
  for (const sq of SQUARES.filter((s) => squareDistance(s, k) === 1)) {
    if (sq === queenSquare) continue;
    const attackerSquares = [...attackers(board, puzzle.pov, sq)];
    if (attackerSquares.length === 1 && attackerSquares[0] === queenSquare) {
      if (pieceAt(board, sq)) return false;
    } else if (attackerSquares.length > 0) {
      return false;
    }
  }
  return true;
}

export function pieceEndgame(puzzle: Puzzle, pieceType: Role): boolean {
  for (const board of [puzzle.mainline[0]!.board().board, puzzle.mainline[1]!.board().board]) {
    if (board.pieces('white', pieceType).isEmpty() && board.pieces('black', pieceType).isEmpty()) return false;
    for (const [, piece] of board) {
      if (piece.role !== 'king' && piece.role !== 'pawn' && piece.role !== pieceType) return false;
    }
  }
  return true;
}

export function queenRookEndgame(puzzle: Puzzle): boolean {
  const test = (board: Board): boolean => {
    const pieces = [...board].map(([, p]) => p);
    return (
      pieces.filter((p) => p.role === 'queen').length === 1 &&
      pieces.some((p) => p.role === 'rook') &&
      pieces.every((p) => p.role === 'queen' || p.role === 'rook' || p.role === 'pawn' || p.role === 'king')
    );
  };
  return [0, 1].every((i) => test(puzzle.mainline[i]!.board().board));
}

export function smotheredMate(puzzle: Puzzle): boolean {
  const { board, king: kingSquare } = endOf(puzzle);
  for (const checkerSquare of checkers(board)) {
    const piece = pieceAt(board, checkerSquare)!;
    if (piece.role === 'knight') {
      for (const escapeSquare of SQUARES.filter((s) => squareDistance(s, kingSquare) === 1)) {
        const blocker = pieceAt(board, escapeSquare);
        if (!blocker || blocker.color === puzzle.pov) return false;
      }
      return true;
    }
  }
  return false;
}

export function mateIn(puzzle: Puzzle): TagKind | undefined {
  if (!puzzle.game.end().board().isCheckmate()) return undefined;
  const movesToMate = Math.floor(puzzle.mainline.length / 2);
  if (movesToMate === 1) return 'mateIn1';
  if (movesToMate === 2) return 'mateIn2';
  if (movesToMate === 3) return 'mateIn3';
  if (movesToMate === 4) return 'mateIn4';
  return 'mateIn5';
}
