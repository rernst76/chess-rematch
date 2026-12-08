/**
 * Turns the signed-in puzzle page's `puzzle: {...}` object (spec §4.4) into
 * the fields of the `puzzles` table (spec §5), cross-checking the PGN
 * mainline against `tcnMoveList`. Any disagreement throws: per spec §6.1 an
 * unexpected shape is breakage, not something to guess around.
 */
import { decodeTcnToUci } from './tcn.ts';
import { parsePgn, splitList, type PgnMove } from './pgn.ts';

/** The page's puzzle object, as captured. Signed-out pages lack tcnMoveList and pgn. */
export interface PuzzlePageObject {
  id: number;
  initialFen: string;
  colorOfUser: 'white' | 'black';
  tcnMoveList?: string;
  pgn?: string;
  rating?: number;
  passRate?: number;
  attemptCount?: number;
  targetSeconds?: number;
}

export interface ParsedPuzzle {
  puzzleId: number;
  rating: number | null;
  /** Position before the opponent's setup move. */
  initialFen: string;
  userColor: 'white' | 'black';
  setupMoveUci: string;
  /** Every ply after the setup move: user, opponent reply, user, … */
  solutionUci: string[];
  /** All plies including the setup move, with quality and alternatives. */
  moves: PgnMove[];
  themes: string[];
  goals: string[];
  pgn: string;
  tcnMoveList: string;
  targetSeconds: number | null;
  passRate: number | null;
  attemptCount: number | null;
}

export class PuzzleParseError extends Error {
  override name = 'PuzzleParseError';
}

/** Piece placement, side to move, castling, en passant; ignores move counters. */
export function fenKey(fen: string): string {
  return fen.trim().split(/\s+/).slice(0, 4).join(' ');
}

export function parsePuzzle(obj: PuzzlePageObject): ParsedPuzzle {
  const fail = (msg: string): never => {
    throw new PuzzleParseError(`puzzle ${obj.id}: ${msg}`);
  };
  if (!obj.pgn || !obj.tcnMoveList) {
    fail('no pgn/tcnMoveList (signed-out page?)');
  }
  const pgn = obj.pgn!;
  const tcnMoveList = obj.tcnMoveList!;
  if (obj.colorOfUser !== 'white' && obj.colorOfUser !== 'black') {
    fail(`unexpected colorOfUser ${JSON.stringify(obj.colorOfUser)}`);
  }

  const parsed = parsePgn(pgn);
  if (fenKey(parsed.fen) !== fenKey(obj.initialFen)) {
    fail(`PGN FEN ${JSON.stringify(parsed.fen)} != initialFen ${JSON.stringify(obj.initialFen)}`);
  }

  const userSide = obj.colorOfUser === 'white' ? 'w' : 'b';
  const sideToMove = fenKey(obj.initialFen).split(' ')[1];
  if (sideToMove === userSide) fail('initialFen has the solver to move; expected the opponent (setup move first)');

  const { moves } = parsed;
  if (moves.length < 2) fail(`expected a setup move and a solution, got ${moves.length} plies`);
  if (moves[1]!.color !== userSide) fail('first solution move is not the solver\'s');

  const pgnUci = moves.map((m) => m.uci);
  const tcnUci = decodeTcnToUci(tcnMoveList);
  if (pgnUci.join(' ') !== tcnUci.join(' ')) {
    fail(`PGN mainline [${pgnUci.join(' ')}] != tcnMoveList [${tcnUci.join(' ')}]`);
  }

  return {
    puzzleId: obj.id,
    rating: obj.rating ?? null,
    initialFen: obj.initialFen,
    userColor: obj.colorOfUser,
    setupMoveUci: pgnUci[0]!,
    solutionUci: pgnUci.slice(1),
    moves,
    themes: splitList(parsed.headers['PuzzleThemes']),
    goals: splitList(parsed.headers['PuzzleGoals']),
    pgn,
    tcnMoveList,
    targetSeconds: obj.targetSeconds ?? null,
    passRate: obj.passRate ?? null,
    attemptCount: obj.attemptCount ?? null,
  };
}
