import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BOARDS, DEFAULT_PREFS, parsePrefs, PIECE_SETS } from '../src/prefs.ts';

describe('board look and sound (spec §6.3)', () => {
  it('keeps valid choices', () => {
    const chosen = { board: 'green', pieces: 'merida', sound: false };
    expect(parsePrefs(JSON.stringify(chosen))).toEqual(chosen);
  });

  it('falls back to the default for each missing or unknown value', () => {
    for (const raw of [null, '', 'not json', 'null', '7', '[]']) expect(parsePrefs(raw)).toEqual(DEFAULT_PREFS);
    expect(parsePrefs('{"board":"plaid","pieces":"merida","sound":"yes"}')).toEqual({ ...DEFAULT_PREFS, pieces: 'merida' });
  });

  it('every choice has its colours and all 12 pieces', () => {
    const css = readFileSync(new URL('../src/board.css', import.meta.url), 'utf8');
    for (const b of BOARDS) expect(css).toContain(`[data-board="${b.id}"]`);
    for (const p of PIECE_SETS) {
      expect(css).toContain(`[data-pieces="${p.id}"]`);
      const files = readdirSync(new URL(`../src/pieces/${p.id}/`, import.meta.url)).filter((f) => f.endsWith('.svg'));
      expect(files).toHaveLength(12);
      for (const f of files) expect(css).toContain(`./pieces/${p.id}/${f}`);
    }
  });
});
