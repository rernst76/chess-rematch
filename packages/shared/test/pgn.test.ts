import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import { parseEval, parsePgn, PgnError } from '../src/index.ts';
import { loadPuzzle } from './fixtures.ts';

const fixture = loadPuzzle(1471858);

describe('parsePgn on puzzle 1471858', () => {
  const parsed = parsePgn(fixture.pgn!);

  it('reads headers', () => {
    expect(parsed.headers['PuzzleThemes']).toBe('MateIn3Plus,BackRankMate');
    expect(parsed.headers['PuzzleGoals']).toBe('Checkmate');
    expect(parsed.fen).toBe(fixture.initialFen);
    expect(parsed.result).toBe('1-0');
  });

  it('replays the mainline to UCI', () => {
    expect(parsed.moves.map((m) => m.san)).toEqual(['Qd5', 'Qxf8+', 'Kxf8', 'Rc8+', 'Qd8', 'Rxd8#']);
    expect(parsed.moves.map((m) => m.uci)).toEqual(['e4d5', 'c8f8', 'g8f8', 'c1c8', 'd5d8', 'c8d8']);
    expect(parsed.moves.map((m) => m.color)).toEqual(['b', 'w', 'b', 'w', 'b', 'w']);
  });

  it('ends in checkmate', () => {
    const chess = new Chess(parsed.fen);
    for (const m of parsed.moves) chess.move(m.san);
    expect(chess.isCheckmate()).toBe(true);
  });

  it('keeps move quality', () => {
    expect(parsed.moves.map((m) => m.quality)).toEqual(['mistake', 'brilliant', 'forced', 'greatFind', 'forced', 'best']);
  });

  it('attaches engine candidates to the ply they are candidates for', () => {
    expect(parsed.moves[0]!.alternatives).toBeUndefined();
    expect(parsed.moves[1]!.alternatives).toEqual([
      { san: 'Qxf8+', raw: 'M5', eval: { mate: 5 } },
      { san: 'Re8', raw: '0', eval: { cp: 0 } },
    ]);
    expect(parsed.moves[3]!.alternatives).toEqual([
      { san: 'Rc8+', raw: 'M3', eval: { mate: 3 } },
      { san: 'Rcd1', raw: '-6.47', eval: { cp: -647 } },
    ]);
    expect(parsed.moves[5]!.alternatives?.map((a) => a.san)).toEqual(['Rxd8#', 'Rec1']);
  });
});

describe('parsePgn edge cases', () => {
  const head = '[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/8/4K2R w K - 0 1"]\n\n';

  it('accepts move numbers glued to moves', () => {
    expect(parsePgn(`${head}1.Rh8# 1-0`).moves.map((m) => m.uci)).toEqual(['h1h8']);
  });

  it('rejects illegal moves, variations and a missing FEN', () => {
    expect(() => parsePgn(`${head}1. Rh9 *`)).toThrow(PgnError);
    expect(() => parsePgn(`${head}1. Rh8# (1. Kd1) 1-0`)).toThrow(PgnError);
    expect(() => parsePgn('1. e4 *')).toThrow(/FEN/);
  });

  it('parses evals, including a leading plus sign', () => {
    expect(parseEval('-M3')).toEqual({ mate: -3 });
    expect(parseEval('+M1')).toEqual({ mate: 1 });
    expect(parseEval('1.5')).toEqual({ cp: 150 });
    expect(parseEval('+4.34')).toEqual({ cp: 434 });
    expect(parseEval('-0.5')).toEqual({ cp: -50 });
    expect(parseEval('??')).toBeNull();
    expect(parseEval('M')).toBeNull();
    expect(parseEval('1.')).toBeNull();
  });

  it('treats a comment with a colon but no SAN: eval shape as free text, not alternatives', () => {
    const pgn = `${head}1. Rh7 { best } { Idea: trap the king } 1... Kd8 { forced } 2. Rh8# 1-0`;
    const moves = parsePgn(pgn).moves;
    expect(moves.map((m) => m.alternatives)).toEqual([undefined, undefined, undefined]);
    const clk = `${head}1. Rh7 { [%clk 0:00:09] } { Kd8: 0, Kf8: +1.2 } 1... Kd8 2. Rh8# 1-0`;
    expect(parsePgn(clk).moves[1]!.alternatives).toEqual([
      { san: 'Kd8', raw: '0', eval: { cp: 0 } },
      { san: 'Kf8', raw: '+1.2', eval: { cp: 120 } },
    ]);
  });
});
