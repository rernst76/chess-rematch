/**
 * Ported from lichess-puzzler `tagger/model.py`
 * (https://github.com/ornicar/lichess-puzzler, commit 8e24b6d5e2b9618e41581a327926e4ac67c610a2),
 * AGPL-3.0. See this package's README.md.
 *
 * A puzzle is the position BEFORE the opponent's first move, plus the line
 * starting with that move. `pov` is the solver: the side NOT to move in the FEN.
 */
import { Chess, normalizeMove } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import type { Color, NormalMove } from 'chessops/types';
import { opposite, parseUci } from 'chessops/util';

export const TAGS = [
  'advancedPawn',
  'advantage',
  'anastasiaMate',
  'arabianMate',
  'attackingF2F7',
  'attraction',
  'backRankMate',
  'bishopEndgame',
  'bodenMate',
  'capturingDefender',
  'castling',
  'clearance',
  'coercion',
  'collinearMove',
  'crushing',
  'defensiveMove',
  'discoveredAttack',
  'deflection',
  'doubleBishopMate',
  'doubleCheck',
  'dovetailMate',
  'equality',
  'enPassant',
  'exposedKing',
  'fork',
  'hangingPiece',
  'hookMate',
  'interference',
  'intermezzo',
  'kingsideAttack',
  'knightEndgame',
  'long',
  'mate',
  'mateIn5',
  'mateIn4',
  'mateIn3',
  'mateIn2',
  'mateIn1',
  'oneMove',
  'overloading',
  'pawnEndgame',
  'pin',
  'promotion',
  'queenEndgame',
  'queensideAttack',
  'quietMove',
  'rookEndgame',
  'queenRookEndgame',
  'sacrifice',
  'short',
  'simplification',
  'skewer',
  'smotheredMate',
  'trappedPiece',
  'underPromotion',
  'veryLong',
  'xRayAttack',
  // Needs a deep engine search upstream (zugzwang.py); this port never emits it.
  'zugzwang',
] as const;

export type TagKind = (typeof TAGS)[number];

/**
 * The solver-side evaluation. `cp` in centipawns, or a mate (`mate > 0`: the
 * solver mates). `null` means unknown: `cook` then leaves out crushing /
 * advantage / equality instead of guessing (a Rematch addition; upstream
 * always has a number).
 */
export type Cp = number | { mate: number } | null;

/** python-chess `GameNode`: a position in the puzzle line. `board()` returns a fresh copy, like python-chess. */
export abstract class GameNode {
  readonly variations: ChildNode[] = [];
  abstract readonly parent: GameNode | undefined;
  abstract readonly move: NormalMove | undefined;
  protected readonly pos: Chess;
  protected constructor(pos: Chess) {
    this.pos = pos;
  }

  board(): Chess {
    return this.pos.clone();
  }

  /** Side to move in this node's position. */
  turn(): Color {
    return this.pos.turn;
  }

  isEnd(): boolean {
    return this.variations.length === 0;
  }

  /** The last node of the main line. */
  end(): GameNode {
    let node: GameNode = this;
    while (node.variations[0]) node = node.variations[0];
    return node;
  }
}

/** The root: the position before the opponent's first move. */
export class Game extends GameNode {
  readonly parent = undefined;
  readonly move = undefined;
  constructor(pos: Chess) {
    super(pos);
  }
}

export class ChildNode extends GameNode {
  readonly parent: GameNode;
  /** In python-chess encoding: castling is the king's two-square move (e1g1). */
  readonly move: NormalMove;
  constructor(parent: GameNode, move: NormalMove, pos: Chess) {
    super(pos);
    this.parent = parent;
    this.move = move;
  }
}

export class TaggerError extends Error {
  override name = 'TaggerError';
}

/** Python's `assert isinstance(node, ChildNode)`. */
export function asChild(node: GameNode | undefined): ChildNode {
  if (!(node instanceof ChildNode)) throw new TaggerError('expected a move node');
  return node;
}

export interface Puzzle {
  id: string;
  game: Game;
  pov: Color;
  mainline: ChildNode[];
  cp: Cp;
}

export interface PuzzleInput {
  id?: string;
  /** Position before the opponent's first move. */
  fen: string;
  /** UCI moves, starting with the opponent's move (array, or space-separated). */
  moves: readonly string[] | string;
  cp: Cp;
}

/** Upstream `tagger.read()`: build the move tree. Throws TaggerError on a bad FEN or an illegal move. */
export function makePuzzle(input: PuzzleInput): Puzzle {
  const setup = parseFen(input.fen);
  if (setup.isErr) throw new TaggerError(`bad FEN: ${setup.error.message}`);
  const start = Chess.fromSetup(setup.value);
  if (start.isErr) throw new TaggerError(`illegal position: ${start.error.message}`);

  const ucis = typeof input.moves === 'string' ? input.moves.trim().split(/\s+/) : input.moves;
  if (ucis.length < 2) throw new TaggerError('a puzzle needs the opponent move and at least one solver move');

  const game = new Game(start.value);
  let node: GameNode = game;
  let pos = start.value;
  for (const [i, uci] of ucis.entries()) {
    const move = parseUci(uci);
    if (!move || !('from' in move)) throw new TaggerError(`bad UCI move ${JSON.stringify(uci)} at ply ${i + 1}`);
    if (!pos.isLegal(normalizeMove(pos, move))) throw new TaggerError(`illegal move ${uci} at ply ${i + 1}`);
    pos = pos.clone();
    pos.play(move);
    const child: ChildNode = new ChildNode(node, move, pos);
    node.variations.push(child);
    node = child;
  }

  return {
    id: input.id ?? '',
    game,
    pov: opposite(start.value.turn),
    mainline: game.variations[0] ? collectMainline(game) : [],
    cp: input.cp,
  };
}

function collectMainline(game: Game): ChildNode[] {
  const out: ChildNode[] = [];
  for (let node = game.variations[0]; node; node = node.variations[0]) out.push(node);
  return out;
}
