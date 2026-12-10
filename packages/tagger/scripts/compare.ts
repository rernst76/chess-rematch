/**
 * Differential check: tag every case in a JSON file made by `fuzz.py` (or
 * `answer_key.py`) and report where this port and the Python tagger differ.
 * usage: node scripts/compare.ts <cases.json>
 */
import { readFileSync } from 'node:fs';
import { cook } from '../src/index.ts';

type Case = { fen: string; moves: string; cp?: number; tags?: string[]; error?: string };
const cases = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as Case[] | Record<string, Case>;
const list = Array.isArray(cases) ? cases : Object.values(cases);
let same = 0;
const diffs: unknown[] = [];
const t0 = performance.now();
for (const c of list) {
  let got: string[] | { error: string };
  try {
    got = cook({ fen: c.fen, moves: c.moves, cp: c.cp ?? 999999998 });
  } catch (e) {
    got = { error: (e as Error).message };
  }
  const ok = c.error ? !Array.isArray(got) : JSON.stringify(got) === JSON.stringify(c.tags);
  if (ok) same++;
  else diffs.push({ ...c, got });
}
const ms = performance.now() - t0;
console.log(`${same}/${list.length} identical, ${(ms / list.length).toFixed(2)} ms per puzzle`);
for (const d of diffs.slice(0, 20)) console.log(JSON.stringify(d));
process.exitCode = diffs.length ? 1 : 0;
