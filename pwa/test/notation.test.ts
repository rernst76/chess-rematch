import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import { formatLine, lineMove, moveLabel, normalize, parseMove } from '../src/notation.ts';

// 1471858 after the setup move 1…Qd5: White to play Qxf8+ (c8f8).
const P1471858 = (() => {
  const c = new Chess('2Q2rk1/5ppp/p7/1p6/3bq3/7P/bP3PP1/2R1R1K1 b - - 0 1');
  c.move('Qd5');
  return c;
})();

const uci = (chess: Chess, text: string) => {
  const r = parseMove(chess, text);
  return r.ok ? `${r.move.from}${r.move.to}${r.move.promotion ?? ''}` : r.kind;
};

describe('normalize', () => {
  it('drops marks and spaces, spells castling with O, and puts = before a promotion piece', () => {
    expect(normalize(' Qxf8+ ')).toBe('Qxf8');
    expect(normalize('Rxd8#')).toBe('Rxd8');
    expect(normalize('0-0')).toBe('O-O');
    expect(normalize('o-o-o')).toBe('O-O-O');
    expect(normalize('OO')).toBe('O-O');
    expect(normalize('e8Q')).toBe('e8=Q');
    expect(normalize('exd8N')).toBe('exd8=N');
    expect(normalize('e8=Q+')).toBe('e8=Q');
  });
});

describe('parseMove (spec §6.5)', () => {
  it('reads the solution of 1471858 in every lenient form', () => {
    for (const text of ['Qxf8+', 'Qxf8', 'Qf8', 'Qcf8', 'Q8f8', 'Qc8f8', 'Qc8xf8', 'c8f8', 'c8-f8', 'Qxf8!']) expect(uci(P1471858, text), text).toBe('c8f8');
    const r = parseMove(P1471858, 'Qf8');
    expect(r.ok && r.move.san).toBe('Qxf8+');
  });

  it('leaves the position unchanged', () => {
    const fen = P1471858.fen();
    parseMove(P1471858, 'Qxf8+');
    expect(P1471858.fen()).toBe(fen);
  });

  it('refuses what is not a move, or not legal here', () => {
    expect(parseMove(P1471858, '')).toEqual({ ok: false, kind: 'empty' });
    expect(parseMove(P1471858, 'hello')).toMatchObject({ ok: false, kind: 'syntax' });
    expect(parseMove(P1471858, 'qxf8')).toMatchObject({ ok: false, kind: 'syntax' }); // pieces are uppercase
    expect(parseMove(P1471858, 'Qxf9')).toMatchObject({ ok: false, kind: 'syntax' });
    expect(parseMove(P1471858, 'Nf3')).toMatchObject({ ok: false, kind: 'illegal', message: "Nf3 isn't a legal move here." });
    expect(parseMove(P1471858, 'e4')).toMatchObject({ ok: false, kind: 'illegal' });
    expect(parseMove(P1471858, 'O-O')).toMatchObject({ ok: false, kind: 'illegal' });
  });

  it('asks which piece when two can make the move', () => {
    const c = new Chess('4k3/8/8/8/8/8/8/1N2K1N1 w - - 0 1'); // knights b1 and g1: only b1 reaches d2
    const two = new Chess('4k3/8/8/8/8/8/8/1N1K1N2 w - - 0 1'); // knights b1 and f1: both reach d2
    expect(parseMove(two, 'Nd2')).toEqual({ ok: false, kind: 'ambiguous', message: 'Two knights can go to d2: Nbd2 or Nfd2.' });
    expect(uci(two, 'Nbd2')).toBe('b1d2');
    expect(uci(two, 'Nfd2')).toBe('f1d2');
    expect(uci(c, 'Nd2')).toBe('b1d2');
    const rooks = new Chess('4k3/8/8/R7/8/8/8/R3K3 w - - 0 1'); // rooks a1 and a5: both reach a3
    expect(parseMove(rooks, 'Ra3')).toMatchObject({ kind: 'ambiguous', message: 'Two rooks can go to a3: R1a3 or R5a3.' });
    expect(uci(rooks, 'R1a3')).toBe('a1a3');
    // Pawn captures: exd5 vs cxd5.
    const pawns = new Chess('4k3/8/8/3p4/2P1P3/8/8/4K3 w - - 0 1');
    expect(parseMove(pawns, 'xd5')).toMatchObject({ ok: false, kind: 'syntax' });
    expect(uci(pawns, 'exd5')).toBe('e4d5');
    expect(uci(pawns, 'ed5')).toBe('e4d5');
    expect(uci(pawns, 'cxd5')).toBe('c4d5');
    expect(uci(pawns, 'e5')).toBe('e4e5');
  });

  it('needs the piece for a promotion', () => {
    const c = new Chess('3r3k/4P3/8/8/8/8/8/4K3 w - - 0 1');
    expect(parseMove(c, 'e8')).toMatchObject({ ok: false, kind: 'promotion', message: 'Which piece? Add it after the square, e.g. e8=Q.' });
    expect(uci(c, 'e8=Q')).toBe('e7e8q');
    expect(uci(c, 'e8N')).toBe('e7e8n');
    expect(uci(c, 'exd8=R')).toBe('e7d8r');
    expect(uci(c, 'e7e8q')).toBe('syntax'); // coordinates take the piece in uppercase too
    expect(uci(c, 'e7e8Q')).toBe('e7e8q');
    expect(parseMove(c, 'Ke2=Q')).toMatchObject({ ok: false, kind: 'syntax' });
    const plain = new Chess('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1');
    expect(parseMove(plain, 'e4=Q')).toMatchObject({ ok: false, kind: 'illegal' });
  });

  it('reads castling with O or zero, or as coordinates, but not as Kg1', () => {
    const c = new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
    expect(uci(c, 'O-O')).toBe('e1g1');
    expect(uci(c, '0-0-0')).toBe('e1c1');
    expect(uci(c, 'e1g1')).toBe('e1g1');
    expect(parseMove(c, 'Kg1')).toEqual({ ok: false, kind: 'castling', message: 'Castling is written O-O, not Kg1.' });
    expect(parseMove(c, 'Kc1')).toMatchObject({ ok: false, kind: 'castling', message: 'Castling is written O-O-O, not Kc1.' });
    // A plain king step is still a king move.
    expect(uci(c, 'Kf1')).toBe('e1f1');
  });

  it('refuses a pawn capture written without its file', () => {
    const push = new Chess('4k3/8/8/2pP4/8/8/8/4K3 w - c6 0 1');
    expect(uci(push, 'd6')).toBe('d5d6');
    expect(uci(push, 'dxc6')).toBe('d5c6');
    expect(parseMove(push, 'c6')).toMatchObject({ ok: false, kind: 'illegal' });
    const cap = new Chess('4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1');
    expect(parseMove(cap, 'd5')).toMatchObject({ ok: false, kind: 'illegal' });
    expect(uci(cap, 'exd5')).toBe('e4d5');
  });
});

describe('writing a line', () => {
  it('numbers moves as in the card back: 1…Qd5 2.Qxf8+ Kxf8 3.Rc8+ Qd8 4.Rxd8#', () => {
    const c = new Chess('2Q2rk1/5ppp/p7/1p6/3bq3/7P/bP3PP1/2R1R1K1 b - - 0 1');
    const line = ['e4d5', 'c8f8', 'g8f8', 'c1c8', 'd5d8', 'c8d8'].map((u) => lineMove(c.move({ from: u.slice(0, 2), to: u.slice(2, 4) })));
    expect(formatLine(line)).toBe('1…Qd5 2.Qxf8+ Kxf8 3.Rc8+ Qd8 4.Rxd8#');
    expect(moveLabel(line[0]!)).toBe('1…Qd5');
    expect(moveLabel(line[2]!)).toBe('2…Kxf8');
    expect(formatLine(line.slice(2))).toBe('2…Kxf8 3.Rc8+ Qd8 4.Rxd8#');
    expect(formatLine([])).toBe('');
  });
});
