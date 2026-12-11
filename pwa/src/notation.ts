/**
 * Moves typed in algebraic notation (plan V.2, spec §6.5), free of the DOM.
 *
 * Lenient on form, strict on meaning: `Qxf8+`, `Qxf8`, `Qf8`, `Qc5f8`, `exd5`,
 * `ed5`, `e8=Q`, `e8Q`, `0-0` and `c1c8` are all read; check and mate marks
 * and a missing or extra `x` are ignored. What's refused is text that isn't a
 * move, a move that isn't legal here, a move that could be more than one
 * piece's, and a promotion without its piece. Pieces are uppercase only, so
 * `b` is always a file. A pawn move without a capture file is a push (`d6`
 * never means `exd6`), and castling is written `O-O` (or `e1g1`), never `Kg1`.
 */
import { Chess, type Move, type PieceSymbol } from 'chess.js';

export type Parsed =
  | { ok: true; move: Move }
  | { ok: false; kind: 'empty' }
  | { ok: false; kind: 'syntax' | 'illegal' | 'ambiguous' | 'promotion' | 'castling'; message: string };

const PIECE_NAMES: Record<PieceSymbol, [string, string]> = {
  k: ['king', 'kings'],
  q: ['queen', 'queens'],
  r: ['rook', 'rooks'],
  b: ['bishop', 'bishops'],
  n: ['knight', 'knights'],
  p: ['pawn', 'pawns'],
};
const NUMBERS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

/** Turns what was typed into a canonical shape: no spaces or marks, `O` for castling, `=` before a promotion piece. */
export function normalize(text: string): string {
  let s = text.replace(/\s+/g, '').replace(/[+#!?]+$/, '');
  s = s.replace(/0/g, 'O').replace(/^o-o(-o)?$/i, (m) => m.toUpperCase());
  if (/^O-?O(-?O)?$/.test(s)) return s.replace(/-/g, '').length === 3 ? 'O-O-O' : 'O-O';
  // A promotion piece straight after the rank: e8Q → e8=Q, exd8Q → exd8=Q.
  s = s.replace(/^([a-h]x?[a-h]?[18])([QRBN])$/, '$1=$2');
  return s;
}

interface Pattern {
  piece: PieceSymbol | null;
  fromFile: string | null;
  fromRank: string | null;
  to: string | null;
  promotion: PieceSymbol | null;
  castle: 'k' | 'q' | null;
}

function pattern(s: string): Pattern | null {
  const none = { piece: null, fromFile: null, fromRank: null, to: null, promotion: null, castle: null };
  if (s === 'O-O') return { ...none, castle: 'k' };
  if (s === 'O-O-O') return { ...none, castle: 'q' };
  const promo = (p: string | undefined) => (p ? (p.toLowerCase() as PieceSymbol) : null);
  // Coordinates, for any piece: c1c8, c1-c8, e7e8Q, e7-e8=Q.
  let m = /^([a-h])([1-8])[-x]?([a-h][1-8])(?:=?([QRBN]))?$/.exec(s);
  if (m) return { ...none, fromFile: m[1]!, fromRank: m[2]!, to: m[3]!, promotion: promo(m[4]) };
  // A piece: Nf3, Nxf3, Nbd2, N1d2, Qc5f8.
  m = /^([KQRBN])([a-h])?([1-8])?x?([a-h][1-8])$/.exec(s);
  if (m) return { ...none, piece: m[1]!.toLowerCase() as PieceSymbol, fromFile: m[2] ?? null, fromRank: m[3] ?? null, to: m[4]! };
  // A pawn: e4, exd5, ed5, e8=Q, exd8=Q.
  m = /^([a-h])(?:x?([a-h]))?([1-8])(?:=([QRBN]))?$/.exec(s);
  if (m) {
    const to = `${m[2] ?? m[1]}${m[3]}`;
    // No capture file means a push, which stays on its file: d6 is never exd6.
    return { ...none, piece: 'p', fromFile: m[1]!, to, promotion: promo(m[4]) };
  }
  return null;
}

/** Reads `text` as a move in the position of `chess` (which isn't changed). */
export function parseMove(chess: Chess, text: string): Parsed {
  const s = normalize(text);
  if (s === '') return { ok: false, kind: 'empty' };
  const p = pattern(s);
  if (!p) return { ok: false, kind: 'syntax', message: `"${text.trim()}" isn't a move. Write it like Nf3, exd5, O-O or e8=Q.` };

  const legal = chess.moves({ verbose: true });
  const castles = (m: Move) => m.isKingsideCastle() || m.isQueensideCastle();
  // chess.js gives castling as the king's move to g1/c1; in SAN that's O-O, never Kg1.
  if (p.piece === 'k' && legal.some((m) => castles(m) && m.to === p.to && (!p.fromFile || m.from[0] === p.fromFile))) {
    const side = p.to![0] === 'g' ? 'O-O' : 'O-O-O';
    return { ok: false, kind: 'castling', message: `Castling is written ${side}, not ${s}.` };
  }
  let found = legal.filter((m) => {
    if (p.castle) return m.isKingsideCastle() ? p.castle === 'k' : m.isQueensideCastle() ? p.castle === 'q' : false;
    if (p.piece && m.piece !== p.piece) return false;
    if (p.to && m.to !== p.to) return false;
    if (p.fromFile && m.from[0] !== p.fromFile) return false;
    if (p.fromRank && m.from[1] !== p.fromRank) return false;
    return true;
  });
  // Without a promotion piece, a pawn reaching the last rank still matches all four; say which is needed.
  if (found.some((m) => m.promotion)) {
    if (!p.promotion) return { ok: false, kind: 'promotion', message: `Which piece? Add it after the square, e.g. ${found[0]!.to}=Q.` };
    found = found.filter((m) => m.promotion === p.promotion);
  } else if (p.promotion) {
    found = [];
  }

  if (found.length === 1) return { ok: true, move: found[0]! };
  if (found.length === 0) return { ok: false, kind: 'illegal', message: `${s} isn't a legal move here.` };
  const [one, many] = PIECE_NAMES[found[0]!.piece];
  const sans = found.map((m) => m.san.replace(/[+#]$/, '')).sort();
  const list = sans.length === 2 ? `${sans[0]} or ${sans[1]}` : `${sans.slice(0, -1).join(', ')} or ${sans.at(-1)}`;
  return {
    ok: false,
    kind: 'ambiguous',
    message: `${NUMBERS[found.length] ?? found.length} ${found.length === 1 ? one : many} can go to ${found[0]!.to}: ${list}.`,
  };
}

export interface LineMove {
  san: string;
  color: 'w' | 'b';
  /** Full-move number of the position the move was played in. */
  number: number;
}

/** A move as written in a line, numbered: "2.Qxf8+" for White, "1…Qd5" for Black. */
export const moveLabel = (m: LineMove): string => (m.color === 'w' ? `${m.number}.${m.san}` : `${m.number}…${m.san}`);

/** The move from chess.js as a `LineMove` (its number from the position before it). */
export const lineMove = (m: Move): LineMove => ({ san: m.san, color: m.color, number: Number(m.before.split(' ')[5] ?? '1') });

/**
 * A line as written: "1…Qd5 2.Qxf8+ Kxf8 3.Rc8+ Qd8 4.Rxd8#". Black's move
 * carries its number only when it doesn't follow White's move of the same number.
 */
export function formatLine(moves: readonly LineMove[]): string {
  return moves
    .map((m, i) => {
      const prev = moves[i - 1];
      if (m.color === 'b' && prev && prev.color === 'w' && prev.number === m.number) return m.san;
      return moveLabel(m);
    })
    .join(' ');
}
