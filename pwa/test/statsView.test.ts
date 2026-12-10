import { describe, expect, it } from 'vitest';
import type { Stats, ThemeStats } from '../src/api.ts';
import { direction, groups, homeWeakest, missedOf, pct, trendBars, weekLabel } from '../src/statsView.ts';

const rate = (seen: number, missed: number) => ({ seen, missed, missRate: seen === 0 ? null : Math.round((1000 * missed) / seen) / 1000 });

function theme(key: string, seen: number, missed: number, extra: Partial<ThemeStats> = {}): ThemeStats {
  return {
    key,
    label: key.charAt(0).toUpperCase() + key.slice(1),
    kind: 'motif',
    sources: ['lichess'],
    codes: [key],
    rated: seen >= 5,
    ...rate(seen, missed),
    recent: rate(0, 0),
    cards: missed > 0 ? 1 : 0,
    due: 0,
    reviews: { count: 0, correct: 0 },
    ...extra,
  };
}

/** Shaped like `GET /api/stats` on the test data of worker/test/stats.test.ts (already ranked). */
const STATS: Stats = {
  now: '2026-12-09T15:00:00Z',
  timeZone: 'America/Chicago',
  minSeen: 5,
  recentDays: 30,
  totals: { runs: 3, ...rate(48, 7), cards: 6, due: 5, untaggedSeen: 27 },
  themes: [
    theme('fork', 16, 4, { recent: rate(16, 4) }),
    theme('skewer', 6, 1, { recent: rate(4, 2) }),
    theme('pin', 4, 1),
    theme('long', 1, 1, { kind: 'puzzle', label: 'Long puzzle' }),
    theme('crushing', 0, 0, { kind: 'puzzle', cards: 1 }),
  ],
  trend: [
    { weekStart: '2026-11-23', runs: 0, reviews: 0, reviewsCorrect: 0, ...rate(0, 0) },
    { weekStart: '2026-11-30', runs: 1, reviews: 0, reviewsCorrect: 0, ...rate(16, 1) },
    { weekStart: '2026-12-07', runs: 2, reviews: 2, reviewsCorrect: 1, ...rate(32, 6) },
  ],
};

describe('theme dashboard view (plan 3.2)', () => {
  it('formats rates', () => {
    expect(pct(rate(16, 4))).toBe('25%');
    expect(pct(rate(3, 2))).toBe('67%');
    expect(pct(rate(0, 0))).toBe('–');
    expect(missedOf(rate(16, 4))).toBe('4 of 16 missed');
  });

  it('splits rated motifs, thin motifs and puzzle traits', () => {
    const g = groups(STATS);
    expect(g.weakest.map((t) => t.key)).toEqual(['fork', 'skewer']);
    expect(g.thin.map((t) => t.key)).toEqual(['pin']);
    // A trait never seen in a run (only a card) is left out.
    expect(g.traits.map((t) => t.key)).toEqual(['long']);
    expect(homeWeakest(STATS, 1).map((t) => t.key)).toEqual(['fork']);
    expect(homeWeakest({ ...STATS, themes: [theme('pin', 4, 1)] })).toEqual([]);
  });

  it('compares the recent window with all time only with enough recent data', () => {
    expect(direction(theme('a', 20, 10, { recent: rate(10, 2) }))).toBe('better');
    expect(direction(theme('a', 20, 2, { recent: rate(10, 5) }))).toBe('worse');
    expect(direction(theme('a', 20, 6, { recent: rate(10, 3) }))).toBe('same'); // 30% both
    expect(direction(theme('a', 50, 15, { recent: rate(50, 17) }))).toBe('same'); // 30% vs 34%: under 5 points
    expect(direction(theme('a', 20, 5, { recent: rate(2, 2) }))).toBeNull();
    expect(direction(theme('a', 20, 5))).toBeNull();
  });

  it('scales trend bars to the worst week and leaves empty weeks empty', () => {
    expect(trendBars(STATS)).toEqual([null, 0.063 / 0.188, 1]);
    expect(trendBars({ ...STATS, trend: [{ ...STATS.trend[1]!, ...rate(10, 0) }] })).toEqual([0]);
    expect(weekLabel('2026-12-07')).toBe('Dec 7');
  });
});
