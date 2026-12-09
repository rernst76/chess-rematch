import { describe, expect, it } from 'vitest';
import { parseInfo, resultOf, type Analysis } from '../src/engine.ts';
import { explain, scoreText, solverScore } from '../src/explain.ts';

/**
 * Real Stockfish 19 lite (single-threaded) output at depth 16, recorded in
 * Chromium on 2026-12-09: the position after each wrong (or right) move.
 */
const ENGINE: Record<string, Analysis> = {
  '1471858 c8f8': { score: { mate: -2 }, pv: ['g8f8', 'c1c8', 'd5d8', 'c8d8'], depth: 16 },
  '1471858 e1e8': { score: { cp: 0 }, pv: ['d4f2', 'g1f2', 'd5d4', 'f2f3', 'd4d3', 'f3f2'], depth: 16 },
  '1471858 e1e2': { score: { cp: 467 }, pv: ['d4e5', 'c8c2', 'a2c4', 'c1d1', 'd5e6', 'e2e3', 'e6f6', 'd1e1', 'e5d6', 'c2d1'], depth: 16 },
  '1471858 c1d1': { score: { cp: 1315 }, pv: ['f8c8', 'b2b4', 'd5c4', 'd1c1', 'c4c1', 'e1c1', 'c8c1', 'g1h2', 'c1c6', 'g2g3'], depth: 16 },
  '1471858 c8a6': { score: { cp: 510 }, pv: ['a2c4', 'e1d1', 'd5e5', 'b2b3', 'c4e6', 'b3b4', 'e6c4', 'c1c2', 'e5f4', 'a6c6'], depth: 16 },
  '1471858 e1e3': { score: { cp: 669 }, pv: ['d4e3', 'f2e3', 'a2c4', 'c8g4', 'd5d2', 'c1a1', 'd2e3', 'g1h2', 'e3e5', 'g4g3'], depth: 16 },
  '1471858 g1h2': { score: { cp: 608 }, pv: ['a2c4', 'c1c4', 'b5c4', 'c8a6', 'c4c3', 'b2c3', 'd4c3', 'e1b1', 'd5e4'], depth: 16 },
  '5117752 e4h1': { score: { cp: -724 }, pv: ['f1e2', 'h1a1', 'a4d1', 'f6f5', 'd1c2', 'g7h6', 'h2h3', 'e6e5', 'e2d2', 'a1d4'], depth: 16 },
  '5117752 e4e1': { score: { cp: 1173 }, pv: ['f1e1', 'g7f7', 'a4c2', 'e6e5', 'e1d2', 'f7g7', 'a1a7', 'g7g8', 'c2b3', 'g8h8'], depth: 16 },
  '5117752 e4g2': { score: { cp: 1086 }, pv: ['f1g2', 'g6g5', 'a4c2', 'g5g4', 'a1a7', 'g7f8', 'a7b8', 'f8f7', 'b8c7', 'f7f8'], depth: 16 },
  '5117752 e4a4': { score: { cp: 950 }, pv: ['a1a4', 'f6f5', 'a4d7', 'g7f6', 'd7h7', 'f6e5', 'h7g6', 'e5d4', 'g6e6', 'd4c3'], depth: 16 },
  '5117752 e4c4': { score: { cp: 446 }, pv: ['f1g1', 'c4d3', 'h2h4', 'e6e5', 'a1b2', 'e5e4', 'b2c1', 'd3d4', 'c1c2', 'g7h6'], depth: 16 },
  '5117752 g7f7': { score: { cp: 435 }, pv: ['f1g1', 'f6f5', 'a1d1', 'h7h5', 'a4c2', 'e4b4', 'd1d3', 'h5h4', 'd3d7', 'f7f6'], depth: 16 },
};

/** 1471858 after the setup move ...Qd5 (White to move; the solution starts Qxf8+). */
const P1 = '2Q2rk1/5ppp/p7/1p1q4/3b4/7P/bP3PP1/2R1R1K1 w - - 1 2';
/** 5117752 after the setup move Kf1 (Black to move; the solution starts ...Qh1+). */
const P2 = '8/6kp/4ppp1/8/B3q3/6P1/5P1P/Q4K2 b - - 1 1';
const why1 = (uci: string) => explain(P1, uci, ENGINE[`1471858 ${uci}`]!, ENGINE['1471858 c8f8']!);
const why2 = (uci: string) => explain(P2, uci, ENGINE[`5117752 ${uci}`]!, ENGINE['5117752 e4h1']!);

describe('engine output', () => {
  it('parses info lines', () => {
    expect(parseInfo('info depth 16 seldepth 6 multipv 1 score mate 3 nodes 5108 nps 200000 time 25 pv c8f8 g8f8 c1c8')).toEqual({
      depth: 16, multipv: 1, score: { mate: 3 }, bound: false, pv: ['c8f8', 'g8f8', 'c1c8'],
    });
    expect(parseInfo('info depth 9 seldepth 12 multipv 1 score cp -35 upperbound nodes 1 pv e2e4')).toMatchObject({ score: { cp: -35 }, bound: true });
    expect(parseInfo('info string NNUE evaluation using nn-61e7af4bb97d.nnue')).toBeNull();
    expect(parseInfo('info depth 3 currmove e2e4 currmovenumber 1')).toBeNull();
    expect(parseInfo('bestmove e2e4')).toBeNull();
  });

  it('keeps the deepest exact line, falling back to bestmove for the PV', () => {
    expect(
      resultOf([
        'info depth 1 seldepth 1 multipv 1 score cp 20 pv d2d4',
        'info depth 2 seldepth 2 multipv 1 score cp 35 pv e2e4 e7e5',
        'info depth 3 seldepth 3 multipv 1 score cp 90 lowerbound pv g1f3',
        'info depth 2 seldepth 2 multipv 2 score cp 10 pv c2c4',
        'bestmove e2e4 ponder e7e5',
      ]),
    ).toEqual({ score: { cp: 35 }, pv: ['e2e4', 'e7e5'], depth: 2 });
    expect(resultOf(['info depth 0 score mate 0', 'bestmove (none)'])).toEqual({ score: { mate: 0 }, pv: [], depth: 0 });
    expect(resultOf(['info depth 5 score cp 12', 'bestmove g1f3'])).toEqual({ score: { cp: 12 }, pv: ['g1f3'], depth: 5 });
    expect(resultOf(['bestmove e2e4'])).toBeNull();
  });
});

describe('explaining a wrong move (spec §6.3, plan 2.7)', () => {
  it('turns scores after the move to the solver’s side', () => {
    expect(solverScore({ cp: 467 })).toEqual({ cp: -467 });
    expect(solverScore({ mate: 2 })).toEqual({ mate: -2 }); // the opponent mates in 2
    expect(solverScore({ mate: -2 })).toEqual({ mate: 3 }); // Qxf8+ then two more moves
    expect(scoreText({ mate: 3 })).toBe('Mate in 3');
    expect(scoreText({ mate: -1 })).toBe('Mated in 1');
    expect(scoreText({ cp: -467 })).toBe('−4.7');
    expect(scoreText({ cp: 4 })).toBe('0.0');
  });

  it('1471858 Re8: misses the mate; Black answers Bxf2+', () => {
    const e = why1('e1e8');
    expect(e).toMatchObject({ reason: 'Misses mate in 3.', answer: 'Black answers Bxf2+.', wrongEval: '0.0', bestEval: 'Mate in 3' });
    expect(e.line.map((m) => m.san)).toEqual(['Re8', 'Bxf2+', 'Kxf2', 'Qd4+', 'Kf3', 'Qd3+', 'Kf2']);
    expect(e.line[1]).toMatchObject({ from: 'd4', to: 'f2', check: true });
  });

  it('names lost material: the queen, the exchange', () => {
    expect(why1('c1d1')).toMatchObject({ reason: 'Loses the queen.', answer: 'Black answers Rxc8.', wrongEval: '−13.2' });
    expect(why1('e1e3').reason).toBe('Loses the exchange.');
    expect(why1('g1h2').reason).toBe('Loses the exchange.');
    expect(why2('e4e1')).toMatchObject({ reason: 'Loses the queen.', answer: 'White answers Kxe1.' });
    expect(why2('e4g2').reason).toBe('Loses the queen.');
    expect(why2('e4a4').reason).toBe('Loses the queen.'); // takes a bishop, then Qxa4
  });

  it('falls back to the missed mate or the lost advantage', () => {
    expect(why1('e1e2')).toMatchObject({ reason: 'Misses mate in 3.', wrongEval: '−4.7' });
    expect(why1('c8a6').reason).toBe('Misses mate in 3.'); // wins a pawn first, so no material is lost
    expect(why2('e4c4')).toMatchObject({ reason: 'Lets the advantage go.', wrongEval: '−4.5', bestEval: '+7.2' });
    expect(why2('g7f7').reason).toBe('Lets the advantage go.');
  });

  it('caps the line played out on the board', () => {
    expect(why1('e1e2').line).toHaveLength(7); // the wrong move and six replies
  });

  it('explains mates allowed, slower mates and stalemate', () => {
    const allowsMate: Analysis = { score: { mate: 2 }, pv: ['d5d1', 'e1d1', 'd4f2'], depth: 10 };
    expect(explain(P1, 'g1h2', allowsMate, ENGINE['1471858 c8f8']!).reason).toBe('Allows mate in 2.');
    const slower: Analysis = { score: { mate: -4 }, pv: [], depth: 10 };
    expect(explain(P1, 'g1h2', slower, ENGINE['1471858 c8f8']!).reason).toBe('Still mates, but in 5 instead of 3.');
    // Qf7 leaves the black king on h8 no move, without check.
    const stalemate = explain('7k/8/6K1/8/8/8/8/5Q2 w - - 0 1', 'f1f7', { score: { cp: 0 }, pv: [], depth: 0 }, null);
    expect(stalemate).toMatchObject({ reason: 'Stalemate: the game is drawn.', answer: null, wrongEval: '0.0' });
  });
});
