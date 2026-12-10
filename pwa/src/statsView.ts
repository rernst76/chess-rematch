/**
 * What the theme dashboard shows (plan 3.2, spec §6.3), worked out from
 * `GET /api/stats` without the DOM, so it can be tested.
 */
import type { Rate, Stats, ThemeStats } from './api.ts';

/** "25%", or "–" when nothing was seen. */
export function pct(r: Rate): string {
  return r.missRate === null ? '–' : `${Math.round(r.missRate * 100)}%`;
}

/** "4 of 16 missed". */
export function missedOf(r: Rate): string {
  return `${r.missed} of ${r.seen} missed`;
}

/** Fewest recent encounters before the recent rate is compared with the all-time one. */
export const MIN_RECENT = 3;
/** A change smaller than this (in miss rate) reads as "about the same". */
const SAME_WITHIN = 0.05;

/**
 * The last `recentDays` against all time: better (missing less), worse, about
 * the same, or null when there's too little recent data to say.
 */
export function direction(t: ThemeStats): 'better' | 'worse' | 'same' | null {
  if (t.recent.seen < MIN_RECENT || t.recent.missRate === null || t.missRate === null) return null;
  const d = t.recent.missRate - t.missRate;
  if (Math.abs(d) < SAME_WITHIN) return 'same';
  return d < 0 ? 'better' : 'worse';
}

export interface DashboardGroups {
  /** Tactics and mate patterns seen often enough to rank, highest miss rate first. */
  weakest: ThemeStats[];
  /** Tactics and mate patterns not seen `minSeen` times yet, most seen first. */
  thin: ThemeStats[];
  /** Lichess's length and evaluation tags (short, crushing, …): about the puzzle, not the tactic. */
  traits: ThemeStats[];
}

/** Splits the API's themes (already ranked) for the dashboard's sections. */
export function groups(s: Stats): DashboardGroups {
  const motifs = s.themes.filter((t) => t.kind === 'motif');
  return {
    weakest: motifs.filter((t) => t.rated),
    thin: motifs.filter((t) => !t.rated),
    traits: s.themes.filter((t) => t.kind === 'puzzle' && t.seen > 0),
  };
}

/** The few weakest themes for the home screen, or none while nothing is rated. */
export function homeWeakest(s: Stats, n = 3): ThemeStats[] {
  return groups(s).weakest.slice(0, n);
}

/** Bar heights (0–1) for the weekly trend, scaled to the worst week so small rates still show; null for an empty week. */
export function trendBars(s: Stats): (number | null)[] {
  const max = Math.max(0, ...s.trend.map((w) => w.missRate ?? 0));
  return s.trend.map((w) => (w.missRate === null ? null : max === 0 ? 0 : w.missRate / max));
}

/** "Dec 7" for a week's Monday (YYYY-MM-DD, a local date). */
export function weekLabel(weekStart: string): string {
  const [y, m, d] = weekStart.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}
