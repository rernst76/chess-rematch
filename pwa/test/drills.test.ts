import { parsePuzzle } from '@rematch/shared';
import { describe, expect, it } from 'vitest';
import p1471858 from '../../fixtures/puzzles/1471858.json' with { type: 'json' };
import p5117752 from '../../fixtures/puzzles/5117752.json' with { type: 'json' };
import { isLight, MOVES_PER_POSITION, moveTypes, playPosition, randomSquare, refusal, sideSummaries, timings, tryableDests, withRound } from '../src/drills.ts';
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

  it('asks different legal moves for the side given, and never gives the solution or a mate away', () => {
    const random = seeded(11);
    // 5117752 is an endgame: only kings, pawns and a queen can move.
    for (const [puzzle, kinds] of [[card(p1471858), 5], [card(p5117752), 3]] as const) {
      const pieces = new Set<string>();
      for (let i = 0; i < 60; i++) {
        const side = i % 2 ? 'white' : 'black';
        const q = playPosition(puzzle, side, random)!;
        expect(q.turn).toBe(side);
        expect(q.moves.length).toBeGreaterThan(0);
        expect(q.moves.length).toBeLessThanOrEqual(MOVES_PER_POSITION);
        expect(new Set(q.moves.map((m) => m.from + m.to)).size).toBe(q.moves.length);
        for (const m of q.moves) {
          pieces.add(m.piece);
          expect(m.before).toBe(q.fen);
          if (side === puzzle.userColor) {
            expect(moveUci(m)).not.toBe(puzzle.solutionUci[0]);
            expect(m.san).not.toMatch(/#$/);
          }
        }
      }
      expect(pieces.size).toBeGreaterThanOrEqual(kinds);
    }
  });

  it('has nothing to ask when the only legal move is the solution', () => {
    // White, in check on h1, can only play Kh2.
    const puzzle = { initialFen: '6k1/8/8/8/8/5q2/8/7K b - - 0 1', setupMoveUci: 'f3f1', solutionUci: ['h1h2'], userColor: 'white' as const };
    expect(playPosition(puzzle, 'white')).toBeNull();
    expect(playPosition(puzzle, 'black')!.moves).toHaveLength(MOVES_PER_POSITION);
  });

  it('says why a move is refused', () => {
    // The knight on e2 is pinned by the rook on e8.
    const fen = '4r1k1/8/8/8/8/8/P3N3/4K3 w - - 0 1';
    expect(refusal(fen, 'a2', 'a4')).toBeNull();
    expect(refusal(fen, 'e2', 'e5')).toBe("That knight can't reach e5.");
    expect(refusal(fen, 'e2', 'c3')).toBe("That knight can't go to c3: it would leave your king in check.");
    expect(refusal(fen, 'a2', 'b3')).toBe("That pawn can't reach b3.");
    expect(refusal('4r1k1/8/8/8/8/8/8/3K4 w - - 0 1', 'd1', 'e1')).toBe('The king would be in check on e1.');
  });

  it('lets a piece be tried anywhere but on its own side', () => {
    const dests = tryableDests('4r1k1/8/8/8/8/8/P3N3/4K3 w - - 0 1');
    expect([...dests.keys()].sort()).toEqual(['a2', 'e1', 'e2']);
    expect(dests.get('e2')).toHaveLength(61);
    expect(dests.get('e2')).toContain('e8');
    expect(dests.get('e2')).not.toContain('a2');
  });

  it('averages times per kind of move, slowest first', () => {
    expect(moveTypes({ piece: 'k', san: 'O-O' })).toEqual(['Castling']);
    const knight = { types: moveTypes({ piece: 'n', san: 'Nxe5' }), ms: 5000 };
    expect(knight.types).toEqual(['Knight moves', 'Captures']);
    expect(timings([knight, { types: ['Pawn moves'], ms: 1000 }, { types: ['Knight moves'], ms: 2000 }])).toEqual([
      { type: 'Captures', averageMs: 5000, count: 1 },
      { type: 'Knight moves', averageMs: 3500, count: 2 },
      { type: 'Pawn moves', averageMs: 1000, count: 1 },
    ]);
  });
});

describe('White against Black', () => {
  const round = (correct: number, total: number) => ({ finishedAt: '2026-12-25T10:00:00Z', correct, total, ms: 30_000 });

  it('averages right answers per round, and weighs accuracy by answers', () => {
    expect(sideSummaries({ white: [round(10, 10), round(5, 10)], black: [round(1, 1), round(4, 9)] })).toEqual([
      { side: 'white', rounds: 2, perRound: 7.5, accuracy: 0.75 },
      { side: 'black', rounds: 2, perRound: 2.5, accuracy: 0.5 },
    ]);
  });

  it('leaves out a colour with no rounds, and copes with a Worker that sends none', () => {
    expect(sideSummaries({ white: [], black: [round(3, 4)] }).map((s) => s.side)).toEqual(['black']);
    expect(sideSummaries(undefined)).toEqual([]);
  });

  it('adds a round to its own colour, newest first, keeping 10', () => {
    let sides = withRound(undefined, 'white', round(99, 99));
    for (let i = 0; i < 11; i++) sides = withRound(sides, 'black', round(i, 20));
    expect(sides.white.map((r) => r.correct)).toEqual([99]);
    expect(sides.black.map((r) => r.correct)).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  });
});
