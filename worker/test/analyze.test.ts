import { describe, expect, it } from 'vitest';
import { analyzePosition, describeScore, engineSelfTest, finalLines, type AnalyzeInput } from '../src/analyze.ts';

// 1471858 (spec §4.4) before the opponent's setup move Qd5, and 5117752.
const BACK_RANK = '2Q2rk1/5ppp/p7/1p6/3bq3/7P/bP3PP1/2R1R1K1 b - - 0 1';
const ask = (extra: Partial<AnalyzeInput>) => analyzePosition({ fen: BACK_RANK, moves: [], lines: 1, effort: 'quick', ...extra });
const lines = async (extra: Partial<AnalyzeInput>) => {
  const r = await ask(extra);
  if (!r.ok) throw new Error(r.message);
  return r;
};

describe('the engine in the Worker (spec §6.6)', () => {
  it('finds the mate in 1471858, whichever notation the setup move comes in', async () => {
    for (const setup of ['Qd5', 'e4d5']) {
      const r = await lines({ moves: [setup] });
      expect(r).toMatchObject({ played: ['Qd5'], toMove: 'white', over: null });
      expect(r.lines).toEqual([{ score: 'mate in 3 for White', moves: expect.stringMatching(/^1?\d*\.Qxf8\+ Kxf8 \d+\.Rc8\+ Qd8 \d+\.Rxd8#$/) }]);
    }
  });

  it('gives several lines, best first, and keeps its memory in bounds over many calls', async () => {
    const seen: number[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await lines({ moves: ['Qd5'], lines: 3 });
      expect(r.lines).toHaveLength(3);
      expect(r.lines[0]!.score).toBe('mate in 3 for White');
      if ('memoryMb' in r) seen.push(r.memoryMb!);
    }
    expect(Math.max(...seen)).toBeLessThan(80);
    expect(seen.at(-1)).toBe(seen[0]);
  });

  it('refuses a second search while one runs, then works again', async () => {
    const both = await Promise.all([ask({ moves: ['Qd5'] }), ask({ moves: ['Qd5'] })]);
    expect(both.map((r) => r.ok).sort()).toEqual([false, true]);
    expect((await ask({ moves: ['Qd5'] })).ok).toBe(true);
  });

  it('answers finished games without searching', async () => {
    expect(await ask({ moves: ['Qd5', 'Qxf8+', 'Kxf8', 'Rc8+', 'Qd8', 'Rxd8#'] })).toMatchObject({ ok: true, over: 'checkmate, White won', lines: [] });
    expect(await ask({ fen: '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1' })).toMatchObject({ ok: true, over: 'stalemate' });
    expect(await ask({ fen: '7k/8/6K1/8/8/8/8/8 b - - 0 1' })).toMatchObject({ ok: true, over: expect.stringMatching(/^draw/) });
  });

  it('refuses what is not a position or a legal move, before the engine sees it', async () => {
    expect(await ask({ fen: 'nonsense' })).toMatchObject({ ok: false, message: expect.stringContaining('Not a valid FEN') });
    expect(await ask({ fen: '4k3/8/8/8/8/8/8/4K2r b - - 0 1' })).toMatchObject({ ok: false, message: expect.stringContaining('in check') });
    expect(await ask({ moves: ['Qd5', 'Qxa1'] })).toMatchObject({ ok: false, message: expect.stringMatching(/Qxa1 isn't a legal move after Qd5\. Legal: .*Qxf8\+/) });
    expect(await ask({ fen: `${BACK_RANK}\nquit` })).toMatchObject({ ok: false });
  });

  it('passes its own test at full effort', async () => {
    expect(await engineSelfTest()).toMatchObject({ ok: true, depth: expect.any(Number) });
  }, 30_000);
});

describe('reading its output', () => {
  it('keeps the last exact line of each rank', () => {
    const got = finalLines([
      'info depth 9 multipv 2 score cp 10 pv e2e4',
      'info depth 10 multipv 1 score cp 40 pv d2d4 d7d5',
      'info depth 11 multipv 1 score cp 55 lowerbound pv c2c4',
      'info depth 10 multipv 2 score cp 20 pv e2e4 e7e5',
      'bestmove d2d4',
    ]);
    expect(got.map((l) => [l.depth, l.pv[0]])).toEqual([[10, 'd2d4'], [10, 'e2e4']]);
  });

  it('says who is better, not just by how much', () => {
    expect(describeScore({ cp: 134 }, 'white')).toBe('+1.3 for White');
    expect(describeScore({ cp: -470 }, 'white')).toBe('+4.7 for Black');
    expect(describeScore({ cp: 470 }, 'black')).toBe('+4.7 for Black');
    expect(describeScore({ cp: 4 }, 'black')).toBe('about equal');
    expect(describeScore({ mate: -2 }, 'white')).toBe('mate in 2 for Black');
  });
});
