import type { PuzzlePageObject } from '../src/index.ts';
import p1471858 from '../../../fixtures/puzzles/1471858.json' with { type: 'json' };
import p5117752 from '../../../fixtures/puzzles/5117752.json' with { type: 'json' };

const puzzles: Record<number, { puzzle: unknown }> = { 1471858: p1471858, 5117752: p5117752 };

export function loadPuzzle(id: number): PuzzlePageObject {
  const entry = puzzles[id];
  if (!entry) throw new Error(`no fixture for puzzle ${id}`);
  return JSON.parse(JSON.stringify(entry.puzzle)) as PuzzlePageObject;
}
