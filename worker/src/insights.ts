/**
 * What the MCP tools report (spec §6.6), besides the theme stats, which come
 * from `themeStats` as on the Themes screen. Read-only; no tool logic here.
 */
import { Chess, type Move } from 'chess.js';
import { themeKey, themeLabel } from '@rematch/shared';
import { captureHealth } from './health.ts';
import { fromStored, isoSeconds } from './ingest.ts';
import { DRILL_KINDS, localDayEnd, PRACTICE_MODES } from './practice.ts';
import { CONTENT_COLUMNS } from './query.ts';
import { localDayStart, PUZZLE_COLUMNS, puzzleOf, readSettings, stateName, tzOffset, type PuzzleRow } from './review.ts';
import { localDate, localWeekStart } from './stats.ts';
import { APP_VERSION } from './version.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_DAYS = 366;

interface Clock {
  now: Date;
  timeZone: string;
}

const ratio = (part: number, whole: number): number | null => (whole === 0 ? null : Math.round((1000 * part) / whole) / 1000);

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
}

/** Start of the local day `n` days before the one starting at `day` (DST-safe: steps from midday). */
const daysBefore = (day: number, n: number, tz: string): number => (n === 0 ? day : localDayStart(day - n * DAY_MS + DAY_MS / 2, tz));
const nextDay = (day: number, tz: string): number => localDayEnd(day, tz);

/** Midnight in `tz` on a local date (YYYY-MM-DD). */
export function localMidnight(date: string, tz: string): number {
  const noon = Date.parse(`${date}T12:00:00Z`);
  return localDayStart(noon - tzOffset(noon, tz), tz);
}

// ---- get_overview -----------------------------------------------------------------

export function overview(sql: SqlStorage, { now, timeZone, days }: Clock & { days: number }) {
  const today = localDayStart(now.getTime(), timeZone);
  const from = isoSeconds(daysBefore(today, days - 1, timeZone));
  const nowIso = isoSeconds(now);
  const n = (query: string, ...args: SqlStorageValue[]) => sql.exec<{ n: number }>(query, ...args).one().n;

  // Local days with a review in the app, newest first. Days are found by stepping back from each
  // review's own day, so a long history costs one time-zone lookup per day, not per review.
  const times = sql.exec<{ t: string }>("SELECT reviewed_at AS t FROM reviews WHERE source = 'pwa' AND reviewed_at IS NOT NULL ORDER BY reviewed_at DESC").toArray();
  const reviewDays: number[] = [];
  for (const { t } of times) {
    const ms = Date.parse(t);
    if (reviewDays.length === 0 || ms < reviewDays.at(-1)!) reviewDays.push(localDayStart(ms, timeZone));
  }
  let longest = 0;
  let run = 0;
  let current = 0;
  let live = reviewDays.length > 0 && reviewDays[0]! >= daysBefore(today, 1, timeZone);
  reviewDays.forEach((day, i) => {
    if (i > 0 && nextDay(day, timeZone) !== reviewDays[i - 1]) {
      run = 0;
      live = false;
    }
    run++;
    longest = Math.max(longest, run);
    if (live) current = run;
  });

  const rush = sql
    .exec<{ seen: number; missed: number | null }>(
      'SELECT count(*) AS seen, sum(CASE WHEN rp.is_passed = 1 THEN 0 ELSE 1 END) AS missed FROM run_puzzles rp JOIN runs r USING (short_uuid) WHERE r.played_at >= ?',
      from,
    )
    .one();
  const app = sql
    .exec<{ count: number; correct: number | null }>("SELECT count(*) AS count, sum(correct) AS correct FROM reviews WHERE source = 'pwa' AND reviewed_at >= ?", from)
    .one();
  const isNew = "json_extract(fsrs, '$.card.state') = 0";
  const health = captureHealth(sql, now);

  return {
    now: nowIso,
    timeZone,
    window: { days, from },
    cards: {
      total: n('SELECT count(*) AS n FROM cards'),
      suspended: n('SELECT count(*) AS n FROM cards WHERE suspended = 1'),
      neverReviewed: n(`SELECT count(*) AS n FROM cards WHERE suspended = 0 AND ${isNew}`),
      reviewsDueNow: n(`SELECT count(*) AS n FROM cards WHERE suspended = 0 AND NOT ${isNew} AND due <= ?`, nowIso),
    },
    appReviews: {
      inWindow: app.count,
      correct: app.correct ?? 0,
      correctRate: ratio(app.correct ?? 0, app.count),
      allTime: times.length,
      daysWithReviews: reviewDays.filter((d) => isoSeconds(d) >= from).length,
      /** Days in a row with a review, up to today or yesterday. */
      currentStreakDays: current,
      longestStreakDays: longest,
    },
    timedRuns: {
      inWindow: n('SELECT count(*) AS n FROM runs WHERE played_at >= ?', from),
      allTime: n('SELECT count(*) AS n FROM runs'),
      puzzlesSeen: rush.seen,
      puzzlesMissed: rush.missed ?? 0,
      missRate: ratio(rush.missed ?? 0, rush.seen),
      lastPlayedAt: sql.exec<{ t: string | null }>('SELECT max(played_at) AS t FROM runs').one().t,
    },
    practice: {
      attemptsInWindow: n('SELECT count(*) AS n FROM practice_attempts WHERE attempted_at >= ?', from),
      drillRoundsInWindow: n('SELECT count(*) AS n FROM drill_results WHERE finished_at >= ?', from),
    },
    capture: health,
    settings: readSettings(sql),
    appVersion: APP_VERSION,
  };
}

// ---- get_review_history -----------------------------------------------------------

export interface HistoryOptions extends Clock {
  /** Local dates, YYYY-MM-DD, both included. */
  from?: string | undefined;
  to?: string | undefined;
  groupBy: 'day' | 'week';
  theme?: string | undefined;
}

const GRADES = ['again', 'hard', 'good', 'easy'] as const;

export function reviewHistory(sql: SqlStorage, opts: HistoryOptions) {
  const { now, timeZone: tz, groupBy } = opts;
  const last = opts.to ? localMidnight(opts.to, tz) : localDayStart(now.getTime(), tz);
  const first = opts.from ? localMidnight(opts.from, tz) : daysBefore(last, 29, tz);
  if (first > last) return { ok: false as const, message: 'from must not be after to' };
  if (last - first > MAX_DAYS * DAY_MS) return { ok: false as const, message: `At most ${MAX_DAYS} days at a time.` };

  const themesOf = themeMap(sql);
  let wanted: string | null = null;
  if (opts.theme !== undefined) {
    // A label ("Back rank mate") or either source's code ("backRankMate").
    const key = themeKey(opts.theme.trim());
    if (![...themesOf.values()].some((m) => m.has(key))) return { ok: false as const, message: `No theme "${opts.theme}". get_theme_stats lists them.` };
    wanted = key;
  }
  const included = (puzzleId: number) => wanted === null || (themesOf.get(puzzleId)?.has(wanted) ?? false);

  const starts: number[] = [];
  for (let d = groupBy === 'week' ? localWeekStart(first, tz) : first; d <= last; ) {
    starts.push(d);
    d = groupBy === 'week' ? localDayStart(d + 7 * DAY_MS + DAY_MS / 2, tz) : nextDay(d, tz);
  }
  const end = nextDay(last, tz);
  const buckets = starts.map(() => ({ grades: [0, 0, 0, 0], correct: 0, ms: [] as number[], rushMissed: 0, rushPassed: 0 }));
  const misses = new Map<number, number>();

  let i = 0;
  for (const r of sql.exec<{ puzzle_id: number; reviewed_at: string; rating: number; source: string; solve_ms: number | null; correct: number | null }>(
    'SELECT puzzle_id, reviewed_at, rating, source, solve_ms, correct FROM reviews WHERE reviewed_at >= ? AND reviewed_at < ? ORDER BY reviewed_at',
    isoSeconds(first),
    isoSeconds(end),
  )) {
    if (!included(r.puzzle_id)) continue;
    const t = Date.parse(r.reviewed_at);
    while (i + 1 < starts.length && starts[i + 1]! <= t) i++;
    const b = buckets[i]!;
    if (r.rating === 1) misses.set(r.puzzle_id, (misses.get(r.puzzle_id) ?? 0) + 1);
    if (r.source === 'rush') {
      if (r.rating === 1) b.rushMissed++;
      else b.rushPassed++;
      continue;
    }
    b.grades[r.rating - 1] = (b.grades[r.rating - 1] ?? 0) + 1;
    b.correct += r.correct ? 1 : 0;
    if (r.solve_ms !== null && r.correct) b.ms.push(r.solve_ms);
  }

  const lapsing = sql
    .exec<{ puzzle_id: number; fsrs: string; due: string; rating: number | null }>('SELECT c.puzzle_id, c.fsrs, c.due, p.rating FROM cards c JOIN puzzles p USING (puzzle_id) WHERE c.suspended = 0')
    .toArray()
    .filter((c) => included(c.puzzle_id))
    .map((c) => {
      const card = fromStored(c.fsrs);
      return {
        puzzleId: c.puzzle_id,
        puzzleRating: c.rating,
        missesInPeriod: misses.get(c.puzzle_id) ?? 0,
        lapses: card.lapses,
        reps: card.reps,
        due: c.due,
        themes: [...(themesOf.get(c.puzzle_id)?.values() ?? [])],
      };
    })
    .filter((c) => c.missesInPeriod >= 2)
    .sort((a, b) => b.missesInPeriod - a.missesInPeriod || b.lapses - a.lapses || a.puzzleId - b.puzzleId)
    .slice(0, 15);

  return {
    ok: true as const,
    timeZone: tz,
    from: localDate(first, tz),
    to: localDate(last, tz),
    groupBy,
    theme: opts.theme ?? null,
    periods: starts.map((s, k) => {
      const b = buckets[k]!;
      const reviews = b.grades.reduce((a, x) => a + x, 0);
      return {
        start: localDate(s, tz),
        app: {
          reviews,
          ...Object.fromEntries(GRADES.map((g, j) => [g, b.grades[j]!])),
          correctRate: ratio(b.correct, reviews),
          medianSolveMsWhenCorrect: median(b.ms),
        },
        timedRuns: { missed: b.rushMissed, passed: b.rushPassed },
      };
    }),
    /** Cards missed at least twice in the period, most first. */
    keepMissing: lapsing,
  };
}

/** Per puzzle: theme key → label. */
function themeMap(sql: SqlStorage): Map<number, Map<string, string>> {
  const out = new Map<number, Map<string, string>>();
  for (const r of sql.exec<{ puzzle_id: number; theme: string }>('SELECT puzzle_id, theme FROM puzzle_themes ORDER BY source, theme')) {
    let m = out.get(r.puzzle_id);
    if (!m) out.set(r.puzzle_id, (m = new Map()));
    const key = themeKey(r.theme);
    if (!m.has(key)) m.set(key, themeLabel(r.theme));
  }
  return out;
}

// ---- get_practice_stats (and V.7) ---------------------------------------------------

const MAX_ROUNDS = 100;

export function practiceStats(sql: SqlStorage, { now, timeZone, days }: Clock & { days: number }) {
  const from = isoSeconds(daysBefore(localDayStart(now.getTime(), timeZone), days - 1, timeZone));
  const rows = sql
    .exec<{ mode: string; attempted_at: string; correct: number; solve_ms: number | null; peeks: number; notation_errors: number }>(
      'SELECT mode, attempted_at, correct, solve_ms, peeks, notation_errors FROM practice_attempts',
    )
    .toArray();
  const summary = (xs: typeof rows) => {
    const solved = xs.filter((x) => x.correct);
    return {
      attempts: xs.length,
      solved: solved.length,
      solvedWithoutPeek: solved.filter((x) => x.peeks === 0).length,
      solveRate: ratio(solved.length, xs.length),
      notationErrorsPerAttempt: xs.length === 0 ? null : Math.round((100 * xs.reduce((a, x) => a + x.notation_errors, 0)) / xs.length) / 100,
      medianSolveMsWhenSolved: median(solved.flatMap((x) => (x.solve_ms === null ? [] : [x.solve_ms]))),
    };
  };
  const drills = sql.exec<{ kind: string; finished_at: string; correct: number; total: number; ms: number }>('SELECT kind, finished_at, correct, total, ms FROM drill_results ORDER BY finished_at').toArray();
  return {
    timeZone,
    window: { days, from },
    modes: PRACTICE_MODES.map((mode) => {
      const mine = rows.filter((r) => r.mode === mode);
      return { mode, allTime: summary(mine), inWindow: summary(mine.filter((r) => r.attempted_at >= from)) };
    }).filter((m) => m.allTime.attempts > 0),
    drills: DRILL_KINDS.map((kind) => {
      const mine = drills.filter((d) => d.kind === kind);
      const recent = mine.filter((d) => d.finished_at >= from);
      return {
        kind,
        roundsAllTime: mine.length,
        mostCorrect: mine.reduce<number | null>((a, d) => Math.max(a ?? 0, d.correct), null),
        /** Oldest first; the latest MAX_ROUNDS in the window. */
        rounds: recent.slice(-MAX_ROUNDS).map((d) => ({ finishedAt: d.finished_at, correct: d.correct, answered: d.total, ms: d.ms })),
      };
    }).filter((d) => d.roundsAllTime > 0),
  };
}

// ---- get_puzzle -------------------------------------------------------------------

const parseUci = (uci: string) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci[4] ? { promotion: uci[4] } : {}) });

/** `1…Qd5 2.Qxf8+ Kxf8`. */
function numbered(moves: Move[]): string {
  return moves
    .map((m, i) => {
      const no = m.before.split(' ')[5];
      return m.color === 'w' ? `${no}.${m.san}` : i === 0 ? `${no}…${m.san}` : m.san;
    })
    .join(' ');
}

/** `White: Kg1 Qc8 …; Black: …`, easier to read right than a FEN. */
function pieceList(chess: Chess): { white: string; black: string } {
  const order = 'kqrbnp';
  const all = chess.board().flat().filter((p) => p !== null).sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || a.square.localeCompare(b.square));
  const side = (c: 'w' | 'b') => all.filter((p) => p.color === c).map((p) => (p.type === 'p' ? '' : p.type.toUpperCase()) + p.square).join(' ');
  return { white: side('w'), black: side('b') };
}

export function puzzleDetails(sql: SqlStorage, { now, timeZone, puzzleId }: Clock & { puzzleId: number }) {
  const row = sql
    .exec<PuzzleRow & { pass_rate: number | null; initial_fen: string | null; solution_uci: string | null }>(
      `SELECT p.puzzle_id, p.pass_rate, ${PUZZLE_COLUMNS} FROM puzzles p WHERE p.puzzle_id = ?`,
      puzzleId,
    )
    .toArray()[0];
  if (!row) return { ok: false as const, message: `No puzzle ${puzzleId}.` };

  const card = sql.exec<{ due: string; fsrs: string; suspended: number }>('SELECT due, fsrs, suspended FROM cards WHERE puzzle_id = ?', puzzleId).toArray()[0];
  const dueToday = card !== undefined && !card.suspended && card.due < isoSeconds(localDayEnd(now.getTime(), timeZone));
  const labels = [...(themeMap(sql).get(puzzleId)?.values() ?? [])];

  let position = null;
  /** Each position where the solver had to move, with the right move. */
  const turns: { fen: string; expected: string; solverMove: number }[] = [];
  if (row.initial_fen && row.setup_move_uci && row.solution_uci) {
    const p = puzzleOf(row);
    const chess = new Chess(p.initialFen);
    const line = [chess.move(parseUci(p.setupMoveUci))];
    const fen = chess.fen();
    const pieces = pieceList(chess);
    p.solutionUci.forEach((uci, i) => {
      if (i % 2 === 0) turns.push({ fen: chess.fen(), expected: uci, solverMove: i / 2 + 1 });
      line.push(chess.move(parseUci(uci)));
    });
    position = {
      solver: p.userColor,
      beforeSetupMove: p.initialFen,
      setupMove: line[0]!.san,
      /** What the solver sees, with the solver to move. */
      fen,
      pieces,
      /** The setup move, then the solution. */
      solution: numbered(line),
      solverMoves: turns.length,
      finalFen: chess.fen(),
      endsInCheckmate: chess.isCheckmate(),
    };
  }

  /** The move isn't stored with its place in the line, so give every solver turn where it was legal and wrong. */
  const wrongMove = (uci: string | null) => {
    if (uci === null) return null;
    const could = turns.flatMap((t) => {
      if (t.expected === uci) return [];
      const m = new Chess(t.fen).moves({ verbose: true }).find((x) => x.from + x.to + (x.promotion ?? '') === uci);
      return m ? [{ move: m.san, atSolverMove: t.solverMove }] : [];
    });
    return { uci, playedAs: could };
  };

  return {
    ok: true as const,
    puzzleId,
    rating: row.rating,
    passRate: row.pass_rate,
    goal: row.cc_goal,
    themes: labels,
    dueToday,
    ...(dueToday ? { spoiler: 'This card is due for review today. Warn the owner and ask before showing or discussing the solution.' } : {}),
    position,
    ...(position ? {} : { note: "This puzzle's page hasn't been captured, so its solution isn't stored." }),
    card: card ? { state: stateName(fromStored(card.fsrs).state), due: card.due, suspended: card.suspended === 1, reps: fromStored(card.fsrs).reps, lapses: fromStored(card.fsrs).lapses } : null,
    timedRuns: sql
      .exec<{ played_at: string | null; is_passed: number | null }>('SELECT r.played_at, rp.is_passed FROM run_puzzles rp JOIN runs r USING (short_uuid) WHERE rp.puzzle_id = ? ORDER BY r.played_at', puzzleId)
      .toArray()
      .map((r) => ({ playedAt: r.played_at, passed: r.is_passed === 1 })),
    appReviews: sql
      .exec<{ reviewed_at: string; rating: number; solve_ms: number | null; first_wrong_move_uci: string | null }>(
        "SELECT reviewed_at, rating, solve_ms, first_wrong_move_uci FROM reviews WHERE puzzle_id = ? AND source = 'pwa' ORDER BY reviewed_at",
        puzzleId,
      )
      .toArray()
      .map((r) => ({ at: r.reviewed_at, grade: GRADES[r.rating - 1] ?? null, solveMs: r.solve_ms, firstWrongMove: wrongMove(r.first_wrong_move_uci) })),
    practice: sql
      .exec<{ attempted_at: string; mode: string; correct: number; solve_ms: number | null; first_wrong_move_uci: string | null }>(
        'SELECT attempted_at, mode, correct, solve_ms, first_wrong_move_uci FROM practice_attempts WHERE puzzle_id = ? ORDER BY attempted_at',
        puzzleId,
      )
      .toArray()
      .map((r) => ({ at: r.attempted_at, mode: r.mode, solved: r.correct === 1, solveMs: r.solve_ms, firstWrongMove: wrongMove(r.first_wrong_move_uci) })),
  };
}

// ---- describe_data ----------------------------------------------------------------

/** Table → what it is, and its columns. A test checks this against the real schema. */
export const DATA_GUIDE: Record<string, { about: string; columns: Record<string, string> }> = {
  runs: {
    about: 'One timed puzzle run.',
    columns: {
      short_uuid: 'Key.',
      challenge_uuid: "The run's long id.",
      played_at: 'When it was played.',
      type: 'Kind of run.',
      score: 'Puzzles solved.',
      longest_streak: 'Most solved in a row.',
      highest_resolved_rating: 'Highest-rated puzzle solved.',
      time_per_puzzle: 'As reported by the site.',
      duration_s: 'Length in seconds.',
      parser_version: 'Internal.',
      captured_at: 'When it reached Rematch.',
    },
  },
  puzzles: {
    about: 'Every puzzle met in a run, passed or missed.',
    columns: {
      puzzle_id: 'Key.',
      rating: "The puzzle's rating.",
      user_color: "The solver's side, white or black.",
      cc_goal: 'What the puzzle asks for, when given.',
      target_seconds: 'As reported by the site.',
      pass_rate: 'How often everyone solves it.',
      attempt_count: 'Attempts by everyone.',
      parser_version: 'Internal.',
      enriched_at: 'When its page was captured; null means no solution stored yet.',
    },
  },
  puzzle_themes: {
    about: 'Themes per puzzle, from two sources that name them differently (BackRankMate, backRankMate).',
    columns: { puzzle_id: 'Puzzle.', theme: 'Theme code.', source: "'chesscom' or 'lichess'." },
  },
  run_puzzles: {
    about: 'Which puzzles were met in which run. A puzzle left unfinished when time ran out has no row.',
    columns: { short_uuid: 'Run.', puzzle_id: 'Puzzle.', position: 'Order in the run.', is_passed: '1 solved, 0 missed.' },
  },
  cards: {
    about: 'Puzzles being reviewed. The first miss in a run creates the card.',
    columns: {
      puzzle_id: 'Key.',
      source: 'Why the card exists.',
      fsrs: 'Scheduler state, JSON: $.card.state (0 new, 1 learning, 2 review, 3 relearning), $.card.reps, $.card.lapses, $.card.stability, $.card.difficulty.',
      due: 'When it is next due.',
      suspended: '1 if never shown.',
      created_at: 'When the card was made.',
    },
  },
  reviews: {
    about: 'Every review of a card.',
    columns: {
      id: 'Key.',
      puzzle_id: 'Card.',
      reviewed_at: 'When.',
      rating: '1 Again (missed), 2 Hard, 3 Good, 4 Easy.',
      source: "'pwa' for a review in the app; 'rush' for meeting the card again in a timed run (Again or Good only).",
      short_uuid: 'The run, for rush reviews.',
      solve_ms: 'Thinking time; app reviews only.',
      correct: '1 if solved on the first try; app reviews only.',
      first_wrong_move_uci: 'The first wrong move, if any.',
    },
  },
  practice_attempts: {
    about: 'Practice on known puzzles. Never affects reviews.',
    columns: {
      id: 'Key.',
      puzzle_id: 'Puzzle.',
      mode: 'notation, text, blindfold or readline.',
      attempted_at: 'When.',
      correct: '1 if solved on the first try.',
      solve_ms: 'Thinking time, typing included.',
      first_wrong_move_uci: 'The first wrong move, if any.',
      peeks: 'Times the real board was shown.',
      notation_errors: 'Entries refused as bad notation.',
    },
  },
  drill_results: {
    about: 'Timed notation drill rounds.',
    columns: {
      id: 'Key.',
      kind: "'moves' (play a written move), 'find', 'name', 'colour' (squares); 'play' is the harder first version of 'moves'.",
      finished_at: 'When.',
      correct: 'Right answers.',
      total: 'Answers.',
      ms: 'Length of the round.',
    },
  },
};

export function describeData(sql: SqlStorage) {
  const count = (t: string) => sql.exec<{ n: number }>(`SELECT count(*) AS n FROM ${t}`).one().n;
  return {
    about: 'Rematch: spaced repetition (FSRS) of the tactics its owner misses in timed puzzle runs.',
    rules: [
      'Times are ISO-8601 UTC strings, so they compare as text. Days in the other tools are the owner\'s local days.',
      'A miss rate needs run_puzzles (every puzzle met), not cards or reviews (only puzzles once missed).',
      "For theme rates use get_theme_stats: it groups the two theme sources by label and counts only runs whose puzzle pages are all captured. Missed puzzles' pages are captured first, so a plain join overstates misses.",
      "reviews mixes app reviews (source 'pwa') and timed-run encounters ('rush'); solve_ms and correct exist only for 'pwa'.",
      "The app's grade comes from solve time and the settings in get_overview: easyUnderSec and hardOverSec for one move, plus easyPerMoveSec and hardPerMoveSec for each extra move. A miss is Again.",
      "Drill kind 'play' had different rules from 'moves': don't compare their scores.",
      `Puzzle content (${CONTENT_COLUMNS.join(', ')}) can't be queried.`,
    ],
    tables: Object.entries(DATA_GUIDE).map(([name, t]) => ({ name, rows: count(name), ...t })),
  };
}
