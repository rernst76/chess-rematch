/**
 * Theme stats (plan 3.1, spec §6.3 "Theme dashboard"): how often each theme
 * is missed in Rush runs (with the denominator from §5), how many of its cards
 * exist and are due, how review-app reviews go, and a weekly trend.
 *
 * A theme is grouped by its label (`themeKey` in `@rematch/shared`), so
 * Chess.com's `BackRankMate` and the Lichess tagger's `backRankMate` are one
 * theme, and a puzzle tagged by both counts once. Aggregation is done in code:
 * the tables are small (one row per puzzle seen, a few tags each).
 */
import { themeKey, themeKind, themeLabel } from '@rematch/shared';
import { isoSeconds } from './ingest.ts';
import { localDayStart, tzOffset } from './review.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface StatsOptions {
  now: Date;
  timeZone: string;
  /** A theme's miss rate is given only once it has been seen this many times (spec: 5). */
  minSeen: number;
  /** Weeks in the trend, ending with the current local week. */
  weeks: number;
  /** The "recent" window for each theme, in days. */
  recentDays: number;
}

export const STATS_DEFAULTS = { minSeen: 5, weeks: 12, recentDays: 30 } as const;
export const STATS_LIMITS = { minSeen: [1, 1000], weeks: [1, 104], recentDays: [1, 365] } as const;

export interface Rate {
  seen: number;
  missed: number;
  /** missed / seen, rounded to 3 places; null when nothing was seen. */
  missRate: number | null;
}

/**
 * Theme rates count only runs whose puzzles all have their page fetched (or themes): the
 * extension fetches missed puzzles' pages first, so counting a run before its passed puzzles
 * are tagged would make every theme look missed far more often than it is.
 */
export interface ThemeStats extends Rate {
  /** Grouping key: the label, case-folded. */
  key: string;
  label: string;
  /** "motif" for tactics and mate patterns; "puzzle" for Lichess's length and evaluation tags. */
  kind: 'motif' | 'puzzle';
  sources: ('chesscom' | 'lichess')[];
  /** The codes grouped here, e.g. ["BackRankMate", "backRankMate"]. */
  codes: string[];
  /** False while `seen < minSeen`: the miss rate is shown but too thin to rank by. */
  rated: boolean;
  /** This theme's share of all misses counted for themes (`totals.themedMissed`); themes overlap, so shares add up to more than 1. */
  missShare: number | null;
  /** Rush encounters in the last `recentDays` days. */
  recent: Rate;
  /** Cards (not suspended) with this theme, and how many are due now (new cards included, before the daily cap). */
  cards: number;
  due: number;
  /** Review-app reviews of this theme's cards: how many, and how many were right. */
  reviews: { count: number; correct: number };
}

export interface TrendWeek extends Rate {
  /** Local date (YYYY-MM-DD) of the week's Monday. */
  weekStart: string;
  runs: number;
  reviews: number;
  reviewsCorrect: number;
}

export interface Stats {
  now: string;
  timeZone: string;
  minSeen: number;
  recentDays: number;
  totals: Rate & {
    runs: number;
    cards: number;
    due: number;
    /** Encounters of puzzles with no themes yet (page not fetched): they're in the totals but no theme. */
    untaggedSeen: number;
    /** Runs counted in the theme rates (every puzzle's page fetched), and runs still waiting for pages. */
    themedRuns: number;
    pendingRuns: number;
    /** Misses in the themed runs: the denominator of `missShare`. */
    themedMissed: number;
  };
  /** Rated themes first, highest miss rate first; then the rest, most seen first. */
  themes: ThemeStats[];
  /** Oldest week first, every week included. */
  trend: TrendWeek[];
}

const rate = (seen: number, missed: number): Rate => ({ seen, missed, missRate: seen === 0 ? null : Math.round((1000 * missed) / seen) / 1000 });

/** The UTC instant at which the local week (Monday 00:00) containing `t` starts. */
export function localWeekStart(t: number, tz: string): number {
  const day = localDayStart(t, tz);
  const weekday = new Date(day + tzOffset(day, tz)).getUTCDay(); // 0 = Sunday
  const back = (weekday + 6) % 7;
  // Step back by whole days from midday, so a DST change in the week can't skip a day.
  return back === 0 ? day : localDayStart(day - back * DAY_MS + DAY_MS / 2, tz);
}

export const localDate = (t: number, tz: string) => new Date(t + tzOffset(t, tz)).toISOString().slice(0, 10);

interface Group {
  key: string;
  codes: Set<string>;
  sources: Set<'chesscom' | 'lichess'>;
  kinds: Set<'motif' | 'puzzle'>;
  seen: number;
  missed: number;
  recentSeen: number;
  recentMissed: number;
  cards: number;
  due: number;
  reviews: number;
  correct: number;
}

export function themeStats(sql: SqlStorage, opts: StatsOptions): Stats {
  const nowMs = opts.now.getTime();
  const now = isoSeconds(opts.now);
  const recentFrom = nowMs - opts.recentDays * DAY_MS;

  // Themes per puzzle, grouped by key.
  const groups = new Map<string, Group>();
  const keysOf = new Map<number, Set<string>>();
  for (const row of sql.exec<{ puzzle_id: number; theme: string; source: string }>('SELECT puzzle_id, theme, source FROM puzzle_themes')) {
    if (row.source !== 'chesscom' && row.source !== 'lichess') continue;
    const key = themeKey(row.theme);
    let g = groups.get(key);
    if (!g) {
      g = { key, codes: new Set(), sources: new Set(), kinds: new Set(), seen: 0, missed: 0, recentSeen: 0, recentMissed: 0, cards: 0, due: 0, reviews: 0, correct: 0 };
      groups.set(key, g);
    }
    g.codes.add(row.theme);
    g.sources.add(row.source);
    g.kinds.add(themeKind(row.theme, row.source));
    let keys = keysOf.get(row.puzzle_id);
    if (!keys) keysOf.set(row.puzzle_id, (keys = new Set()));
    keys.add(key);
  }
  const groupsOf = (puzzleId: number): Group[] => [...(keysOf.get(puzzleId) ?? [])].map((k) => groups.get(k)!);

  // Trend buckets: the last `weeks` local weeks, oldest first.
  const starts: number[] = [localWeekStart(nowMs, opts.timeZone)];
  while (starts.length < opts.weeks) starts.unshift(localWeekStart(starts[0]! - 1, opts.timeZone));
  const trend: TrendWeek[] = starts.map((s) => ({ weekStart: localDate(s, opts.timeZone), runs: 0, reviews: 0, reviewsCorrect: 0, ...rate(0, 0) }));
  const bucket = (iso: string | null): TrendWeek | null => {
    if (!iso) return null;
    const t = Date.parse(iso);
    if (!(t >= starts[0]!) || t > nowMs) return null;
    let i = starts.length - 1;
    while (starts[i]! > t) i--;
    return trend[i]!;
  };

  // Runs whose every puzzle is ready for themes: page fetched, or themes already there.
  const themedRunIds = new Set(
    sql
      .exec<{ short_uuid: string }>(
        `SELECT r.short_uuid FROM runs r WHERE NOT EXISTS (
           SELECT 1 FROM run_puzzles rp JOIN puzzles p USING (puzzle_id)
           WHERE rp.short_uuid = r.short_uuid AND p.raw_json IS NULL
             AND NOT EXISTS (SELECT 1 FROM puzzle_themes t WHERE t.puzzle_id = rp.puzzle_id)
         )`,
      )
      .toArray()
      .map((r) => r.short_uuid),
  );

  // Rush encounters (every puzzle seen in a run; unfinished ones have no row, §6.1).
  let seen = 0;
  let missed = 0;
  let untaggedSeen = 0;
  let themedMissed = 0;
  for (const row of sql.exec<{ short_uuid: string; puzzle_id: number; is_passed: number | null; played_at: string | null }>(
    'SELECT rp.short_uuid, rp.puzzle_id, rp.is_passed, r.played_at FROM run_puzzles rp JOIN runs r USING (short_uuid)',
  )) {
    const miss = row.is_passed ? 0 : 1;
    seen++;
    missed += miss;
    const week = bucket(row.played_at);
    if (week) {
      week.seen++;
      week.missed += miss;
    }
    const recent = row.played_at !== null && Date.parse(row.played_at) >= recentFrom;
    const gs = groupsOf(row.puzzle_id);
    if (gs.length === 0) untaggedSeen++;
    if (!themedRunIds.has(row.short_uuid)) continue;
    themedMissed += miss;
    for (const g of gs) {
      g.seen++;
      g.missed += miss;
      if (recent) {
        g.recentSeen++;
        g.recentMissed += miss;
      }
    }
  }

  let runs = 0;
  for (const row of sql.exec<{ played_at: string | null }>('SELECT played_at FROM runs')) {
    runs++;
    const week = bucket(row.played_at);
    if (week) week.runs++;
  }

  let cards = 0;
  let due = 0;
  for (const row of sql.exec<{ puzzle_id: number; due: string | null }>('SELECT puzzle_id, due FROM cards WHERE suspended = 0')) {
    const isDue = row.due !== null && row.due <= now;
    cards++;
    if (isDue) due++;
    for (const g of groupsOf(row.puzzle_id)) {
      g.cards++;
      if (isDue) g.due++;
    }
  }

  for (const row of sql.exec<{ puzzle_id: number; reviewed_at: string | null; correct: number | null }>(
    "SELECT puzzle_id, reviewed_at, correct FROM reviews WHERE source = 'pwa'",
  )) {
    const ok = row.correct ? 1 : 0;
    const week = bucket(row.reviewed_at);
    if (week) {
      week.reviews++;
      week.reviewsCorrect += ok;
    }
    for (const g of groupsOf(row.puzzle_id)) {
      g.reviews++;
      g.correct += ok;
    }
  }

  for (const w of trend) Object.assign(w, rate(w.seen, w.missed));

  const themes: ThemeStats[] = [...groups.values()]
    .filter((g) => g.seen > 0 || g.cards > 0)
    .map((g) => {
      const codes = [...g.codes].sort();
      return {
        key: g.key,
        label: themeLabel(codes[0]!),
        kind: g.kinds.has('motif') ? 'motif' : 'puzzle',
        sources: (['chesscom', 'lichess'] as const).filter((s) => g.sources.has(s)),
        codes,
        rated: g.seen >= opts.minSeen,
        ...rate(g.seen, g.missed),
        missShare: themedMissed === 0 ? null : Math.round((1000 * g.missed) / themedMissed) / 1000,
        recent: rate(g.recentSeen, g.recentMissed),
        cards: g.cards,
        due: g.due,
        reviews: { count: g.reviews, correct: g.correct },
      } satisfies ThemeStats;
    })
    .sort(
      (a, b) =>
        Number(b.rated) - Number(a.rated) ||
        (a.rated ? (b.missRate ?? 0) - (a.missRate ?? 0) : 0) ||
        b.seen - a.seen ||
        b.cards - a.cards ||
        a.label.localeCompare(b.label),
    );

  return {
    now,
    timeZone: opts.timeZone,
    minSeen: opts.minSeen,
    recentDays: opts.recentDays,
    totals: { runs, ...rate(seen, missed), cards, due, untaggedSeen, themedRuns: themedRunIds.size, pendingRuns: runs - themedRunIds.size, themedMissed },
    themes,
    trend,
  };
}
