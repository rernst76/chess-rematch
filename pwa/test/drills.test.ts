import { parsePuzzle } from '@rematch/shared';
import { describe, expect, it } from 'vitest';
import p1471858 from '../../fixtures/puzzles/1471858.json' with { type: 'json' };
import p5117752 from '../../fixtures/puzzles/5117752.json' with { type: 'json' };
import { isLight, legalDests, playQuestion, randomSquare } from '../src/drills.ts';
import { moveUci, type CardPuzzle } from '../src/player.ts';

const card = (fixture: { puzzle: unknown }): CardPuzzle => parsePuzzle(fixture.puzzle as Parameters<typeof parsePuzzle>[0]);

/** A repeatable stream of numbers in [0, 1). */
function seeded(seed: number) {
  let x = seed;
  return () => (x = (x * 16807) % 2147483647) / 2147483647;
}

describe('notation drills (spec §6.5 level 0)', () => {
  it('knows square colours', () => {
    expect(['a1', 'h8', 'f6', 'd4'].map(isLight)).toEqual([false, false, false, false]);
    expect(['h1', 'a8', 'e4', 'd5'].map(isLight)).toEqual([true, true, true, true]);
  });

  it('asks every square, never the same one twice running', () => {
    const random = seeded(7);
    const seen = new Set<string>();
    let last: string | null = null;
    for (let i = 0; i < 2000; i++) {
      const sq = randomSquare(last, random);
      expect(sq).toMatch(/^[a-h][1-8]$/);
      expect(sq).not.toBe(last);
      seen.add((last = sq));
    }
    expect(seen.size).toBe(64);
  });

  it('asks legal moves for both sides, and never gives the solution or a mate away', () => {
    const random = seeded(11);
    // 5117752 is an endgame: only kings, pawns and a queen can move.
    for (const [puzzle, kinds] of [[card(p1471858), 5], [card(p5117752), 3]] as const) {
      const turns = new Set<string>();
      const pieces = new Set<string>();
      for (let i = 0; i < 250; i++) {
        const q = playQuestion(puzzle, random)!;
        turns.add(q.turn);
        pieces.add(q.move.piece);
        expect(legalDests(q.fen).get(q.move.from)).toContain(q.move.to);
        if (q.turn === puzzle.userColor) {
          expect(moveUci(q.move)).not.toBe(puzzle.solutionUci[0]);
          expect(q.move.san).not.toMatch(/#$/);
        }
      }
      expect(turns.size).toBe(2);
      expect(pieces.size).toBeGreaterThanOrEqual(kinds);
    }
  });

  it('has nothing to ask when the only legal move is the solution', () => {
    // White, in check on h1, can only play Kh2; the solver's half gives nothing.
    const puzzle = { initialFen: '6k1/8/8/8/8/5q2/8/7K b - - 0 1', setupMoveUci: 'f3f1', solutionUci: ['h1h2'] };
    expect(playQuestion(puzzle, () => 0)).toBeNull();
  });
});
