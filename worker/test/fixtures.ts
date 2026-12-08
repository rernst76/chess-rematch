import type { PuzzlePageObject } from '@rematch/shared';
import type { IngestPayload } from '../src/ingest.ts';
import p1471858 from '../../fixtures/puzzles/1471858.json' with { type: 'json' };
import p5117752 from '../../fixtures/puzzles/5117752.json' with { type: 'json' };
import r3EMh8i from '../../fixtures/runs/3EMh8i.json' with { type: 'json' };
import r68LKoL from '../../fixtures/runs/68LKoL.json' with { type: 'json' };
import retVUz from '../../fixtures/runs/etVUz.json' with { type: 'json' };

const puzzles: Record<number, { puzzle: unknown }> = { 1471858: p1471858, 5117752: p5117752 };
const runs: Record<string, { listEntry: unknown; challengeUuid: string; view: unknown }> = { etVUz: retVUz, '3EMh8i': r3EMh8i, '68LKoL': r68LKoL };

const clone = <T>(x: unknown): T => JSON.parse(JSON.stringify(x)) as T;

export function loadPuzzle(id: number): PuzzlePageObject {
  const entry = puzzles[id];
  if (!entry) throw new Error(`no fixture for puzzle ${id}`);
  return clone(entry.puzzle);
}

/**
 * A real captured run as an ingest payload, with puzzle objects for every
 * puzzle of the run that has a fixture (deep copy: safe to modify).
 */
export function loadRunPayload(shortUuid: string): IngestPayload {
  const entry = runs[shortUuid];
  if (!entry) throw new Error(`no fixture for run ${shortUuid}`);
  const payload: IngestPayload = {
    run: clone(entry.listEntry),
    challengeUuid: entry.challengeUuid,
    view: clone(entry.view),
    puzzles: [],
  };
  for (const p of payload.view.problems) {
    if (puzzles[p.problemId]) payload.puzzles.push({ id: p.problemId, puzzleObj: loadPuzzle(p.problemId) });
  }
  return payload;
}
