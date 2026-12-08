import { describe, expect, it } from 'vitest';
import { parsePgn, parsePuzzle, PuzzleParseError } from '../src/index.ts';
import { loadPuzzle } from './fixtures.ts';

const fixture = loadPuzzle(1471858);

describe('parsePuzzle', () => {
  it('turns the page object into puzzle fields (spec §5)', () => {
    const p = parsePuzzle(fixture);
    expect(p).toMatchObject({
      puzzleId: 1471858,
      rating: 1349,
      userColor: 'white',
      setupMoveUci: 'e4d5',
      solutionUci: ['c8f8', 'g8f8', 'c1c8', 'd5d8', 'c8d8'],
      themes: ['MateIn3Plus', 'BackRankMate'],
      goals: ['Checkmate'],
      targetSeconds: 36,
      passRate: 70.4,
      attemptCount: 23045,
      tcnMoveList: 'CJ69!9c6J767',
    });
  });

  it('fails loudly when PGN and TCN disagree', () => {
    expect(() => parsePuzzle({ ...fixture, tcnMoveList: 'CJ69!9c6J76' + '8' })).toThrow(/tcnMoveList/);
  });

  it('fails on a signed-out object (no pgn/tcn)', () => {
    const { pgn: _pgn, tcnMoveList: _tcn, ...signedOut } = fixture;
    expect(() => parsePuzzle(signedOut)).toThrow(PuzzleParseError);
  });

  it('fails when initialFen and the PGN FEN differ', () => {
    expect(() => parsePuzzle({ ...fixture, initialFen: '8/8/8/8/8/8/8/K6k b - - 0 1' })).toThrow(/FEN/);
  });

  it('ignores move counters when comparing FENs', () => {
    expect(parsePuzzle({ ...fixture, initialFen: '2Q2rk1/5ppp/p7/1p6/3bq3/7P/bP3PP1/2R1R1K1 b - -' }).puzzleId).toBe(1471858);
  });

  it('fails when colorOfUser is the side to move', () => {
    expect(() => parsePuzzle({ ...fixture, colorOfUser: 'black' })).toThrow(PuzzleParseError);
  });
});

describe('parsePuzzle on a real capture: 5117752 (black to solve, material goal)', () => {
  const real = loadPuzzle(5117752);

  it('parses setup move, solution, themes and goal', () => {
    expect(parsePuzzle(real)).toMatchObject({
      puzzleId: 5117752,
      userColor: 'black',
      setupMoveUci: 'g2f1',
      solutionUci: ['e4h1', 'f1e2', 'h1a1'],
      themes: ['EndgameTactics', 'Skewer'],
      goals: ['WinMaterialQueen'],
      targetSeconds: 26,
    });
  });

  it('keeps quality and alternatives; result is "*" for a non-mate puzzle', () => {
    const parsed = parsePgn(real.pgn!);
    expect(parsed.result).toBe('*');
    expect(parsed.moves.map((m) => m.quality)).toEqual(['blunder', 'greatFind', 'forced', 'best']);
    // Evals are from White's point of view: Black's winning Qh1+ is negative.
    expect(parsed.moves[1]!.alternatives).toEqual([
      { san: 'Qh1+', raw: '-7.28', eval: { cp: -728 } },
      { san: 'Qc4+', raw: '4.4', eval: { cp: 440 } },
    ]);
  });
});
