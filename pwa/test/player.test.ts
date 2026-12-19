import { parsePuzzle } from '@rematch/shared';
import { describe, expect, it } from 'vitest';
import p1471858 from '../../fixtures/puzzles/1471858.json' with { type: 'json' };
import p5117752 from '../../fixtures/puzzles/5117752.json' with { type: 'json' };
import { cutoffs, DEFAULT_THRESHOLDS, grade, moveUci, Player, solverMoves, type CardPuzzle } from '../src/player.ts';

const card = (fixture: { puzzle: unknown }): CardPuzzle => parsePuzzle(fixture.puzzle as Parameters<typeof parsePuzzle>[0]);

describe('card player (spec §6.3)', () => {
  it('plays 1471858 end to end: setup e4d5, solution ends in mate', () => {
    const puzzle = card(p1471858);
    expect(puzzle.setupMoveUci).toBe('e4d5');
    expect(puzzle.solutionUci).toEqual(['c8f8', 'g8f8', 'c1c8', 'd5d8', 'c8d8']);
    const p = new Player(puzzle);
    expect(p.dests().size).toBe(0); // nothing to move before the setup move
    expect(moveUci(p.start())).toBe('e4d5');
    expect(p.chess.turn()).toBe('w');

    const first = p.play('c8f8');
    expect(first.kind).toBe('continue');
    if (first.kind === 'continue') expect(moveUci(first.reply!)).toBe('g8f8');
    const second = p.play('c1c8');
    expect(second.kind).toBe('continue');
    if (second.kind === 'continue') expect(moveUci(second.reply!)).toBe('d5d8');
    const last = p.play('c8d8');
    expect(last).toMatchObject({ kind: 'solved', alternative: false });
    expect(p.chess.isCheckmate()).toBe(true);
    expect(p.done).toBe(true);
    expect(p.dests().size).toBe(0);
  });

  it('plays 5117752 (black to solve, not a mate)', () => {
    const p = new Player(card(p5117752));
    expect(moveUci(p.start())).toBe('g2f1');
    expect(p.play('e4h1')).toMatchObject({ kind: 'continue' });
    expect(p.play('h1a1')).toMatchObject({ kind: 'solved', alternative: false });
  });

  it('stops at the first wrong move and leaves the position as it was', () => {
    const p = new Player(card(p1471858));
    p.start();
    const fen = p.chess.fen();
    expect(p.play('e1e8')).toEqual({ kind: 'wrong', uci: 'e1e8', expectedUci: 'c8f8' });
    expect(p.chess.fen()).toBe(fen);
    expect(p.done).toBe(true);
    expect(p.play('c8f8')).toEqual({ kind: 'illegal' });
  });

  it('a slip is taken back: the same position, the same move to find', () => {
    const p = new Player(card(p1471858));
    p.start();
    expect(p.play('c8f8').kind).toBe('continue');
    const fen = p.chess.fen();
    expect(p.play('e1e8')).toMatchObject({ kind: 'wrong', expectedUci: 'c1c8' });
    expect(p.play('c1c8')).toEqual({ kind: 'illegal' }); // over until taken back
    p.takeBack();
    expect(p.chess.fen()).toBe(fen);
    expect(p.plyIndex).toBe(2);
    expect(p.play('c1c8').kind).toBe('continue');
    expect(p.play('c8d8')).toMatchObject({ kind: 'solved' });
  });

  it('restarts from the setup move after a wrong move', () => {
    const p = new Player(card(p1471858));
    p.start();
    p.play('c8f8');
    expect(p.plyIndex).toBe(2);
    expect(p.play('e1e8')).toMatchObject({ kind: 'wrong', expectedUci: 'c1c8' });
    expect(moveUci(p.restart())).toBe('e4d5');
    expect(p.plyIndex).toBe(0);
    expect(p.done).toBe(false);
    for (const m of ['c8f8', 'c1c8']) expect(p.play(m).kind).toBe('continue');
    expect(p.play('c8d8')).toMatchObject({ kind: 'solved' });
  });

  it('ignores illegal moves', () => {
    const p = new Player(card(p1471858));
    p.start();
    expect(p.play('a1a8')).toEqual({ kind: 'illegal' });
    expect(p.play('nonsense')).toEqual({ kind: 'illegal' });
    expect(p.done).toBe(false);
    expect(p.expectedUci).toBe('c8f8');
  });

  it('accepts a different move that also gives checkmate', () => {
    // After ...Kg8 both rooks mate on the back rank; the stored answer is Ra8#.
    const p = new Player({ initialFen: '7k/5ppp/8/8/8/8/5PPP/RR4K1 b - - 0 1', userColor: 'white', setupMoveUci: 'h8g8', solutionUci: ['a1a8'] });
    p.start();
    expect(p.play('b1b8')).toMatchObject({ kind: 'solved', alternative: true });
    expect(p.chess.isCheckmate()).toBe(true);
  });

  it('a non-mating alternative is still wrong', () => {
    const p = new Player({ initialFen: '7k/5ppp/8/8/8/8/5PPP/RR4K1 b - - 0 1', userColor: 'white', setupMoveUci: 'h8g8', solutionUci: ['a1a8'] });
    p.start();
    expect(p.play('b1b7')).toMatchObject({ kind: 'wrong', expectedUci: 'a1a8' });
  });

  it('promotions: the board asks for a piece, and the piece must match', () => {
    const puzzle: CardPuzzle = { initialFen: '7k/2P5/8/8/8/8/8/K7 b - - 0 1', userColor: 'white', setupMoveUci: 'h8h7', solutionUci: ['c7c8q'] };
    const p = new Player(puzzle);
    p.start();
    expect(p.isPromotion('c7', 'c8')).toBe(true);
    expect(p.isPromotion('a1', 'a2')).toBe(false);
    expect(p.dests().get('c7')).toEqual(['c8']); // one destination, not one per piece
    expect(p.play('c7c8n')).toMatchObject({ kind: 'wrong', uci: 'c7c8n', expectedUci: 'c7c8q' });

    const again = new Player(puzzle);
    again.start();
    expect(again.play('c7c8q')).toMatchObject({ kind: 'solved' });
  });

  it('rejects a puzzle that starts with the solver to move', () => {
    expect(() => new Player({ initialFen: '7k/8/8/8/8/8/8/K7 w - - 0 1', userColor: 'white', setupMoveUci: 'a1a2', solutionUci: ['a2a3'] })).toThrow();
  });

  it('rejects a stored line with an illegal move up front, not halfway through', () => {
    const puzzle = card(p1471858);
    expect(() => new Player({ ...puzzle, solutionUci: ['c8f8', 'g8g1', 'c1c8'] })).toThrow(/g8g1/);
    expect(() => new Player({ ...puzzle, setupMoveUci: 'zz' })).toThrow();
  });

  it('grades by time: Again / >15 s Hard / 5–15 s Good / <5 s Easy', () => {
    const t = DEFAULT_THRESHOLDS;
    expect(grade(false, 1000, t)).toBe(1);
    expect(grade(false, 60_000, t)).toBe(1);
    expect(grade(true, 0, t)).toBe(4);
    expect(grade(true, 4999, t)).toBe(4);
    expect(grade(true, 5000, t)).toBe(3);
    expect(grade(true, 15_000, t)).toBe(3);
    expect(grade(true, 15_001, t)).toBe(2);
    expect(grade(true, 120_000, t)).toBe(2);
  });

  it('uses configured thresholds', () => {
    const t = { easyUnderSec: 3, hardOverSec: 8, easyPerMoveSec: 0, hardPerMoveSec: 0 };
    expect(grade(true, 2999, t)).toBe(4);
    expect(grade(true, 3000, t)).toBe(3);
    expect(grade(true, 8000, t)).toBe(3);
    expect(grade(true, 8001, t)).toBe(2);
    // Equal thresholds leave Good only at that exact time.
    expect(grade(true, 10_000, { easyUnderSec: 10, hardOverSec: 10, easyPerMoveSec: 0, hardPerMoveSec: 0 })).toBe(3);
  });

  it('scales the cutoffs with the moves the solver has to find', () => {
    // 1471858: Qxf8+ Kxf8 Rc8+ Qd8 Rxd8# is three solver moves.
    const p = parsePuzzle(p1471858.puzzle as Parameters<typeof parsePuzzle>[0]);
    expect(p.solutionUci).toEqual(['c8f8', 'g8f8', 'c1c8', 'd5d8', 'c8d8']);
    expect(solverMoves(p.solutionUci)).toBe(3);
    expect(solverMoves(['a1a2'])).toBe(1);
    expect(solverMoves(['a1a2', 'a7a6'])).toBe(1);
    expect(solverMoves([])).toBe(1);
    const t = DEFAULT_THRESHOLDS;
    expect(cutoffs(t, 1)).toEqual({ easySec: 5, hardSec: 15 });
    expect(cutoffs(t, 3)).toEqual({ easySec: 9, hardSec: 25 });
    // 8 s is Good for one move but Easy for three; 20 s is Hard for one but Good for three.
    expect(grade(true, 8000, t, 1)).toBe(3);
    expect(grade(true, 8000, t, 3)).toBe(4);
    expect(grade(true, 20_000, t, 1)).toBe(2);
    expect(grade(true, 20_000, t, 3)).toBe(3);
    expect(grade(true, 25_001, t, 3)).toBe(2);
    expect(grade(false, 1000, t, 3)).toBe(1);
  });
});
