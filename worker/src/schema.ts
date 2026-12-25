import type { Migration } from './migrations.ts';

/**
 * Forward-only, append-only list of schema migrations (spec §5, §11.2).
 * Never edit a migration that has shipped; add a new one. Each `up` is a
 * frozen snapshot: don't build it from shared constants that may change later.
 */

const V1_SQL = `
CREATE TABLE IF NOT EXISTS _meta (
  key TEXT PRIMARY KEY, value TEXT
);

CREATE TABLE runs (
  short_uuid TEXT PRIMARY KEY,
  challenge_uuid TEXT UNIQUE,
  played_at TEXT, type TEXT,
  score INTEGER, longest_streak INTEGER, highest_resolved_rating INTEGER,
  time_per_puzzle INTEGER, duration_s INTEGER,
  raw_json TEXT,
  parser_version INTEGER,
  captured_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE puzzles (
  puzzle_id INTEGER PRIMARY KEY,
  rating INTEGER, initial_fen TEXT, user_color TEXT,
  setup_move_uci TEXT, solution_uci TEXT,
  pgn TEXT,
  tcn_move_list TEXT,
  cc_goal TEXT,
  target_seconds INTEGER, pass_rate REAL, attempt_count INTEGER,
  raw_json TEXT,
  parser_version INTEGER,
  enriched_at TEXT
);

CREATE TABLE puzzle_themes (
  puzzle_id INTEGER REFERENCES puzzles, theme TEXT, source TEXT DEFAULT 'chesscom',
  PRIMARY KEY (puzzle_id, theme, source)
);

CREATE TABLE run_puzzles (
  short_uuid TEXT REFERENCES runs, puzzle_id INTEGER REFERENCES puzzles,
  position INTEGER, is_passed INTEGER,
  PRIMARY KEY (short_uuid, puzzle_id)
);
CREATE INDEX run_puzzles_puzzle ON run_puzzles(puzzle_id);

CREATE TABLE cards (
  puzzle_id INTEGER PRIMARY KEY REFERENCES puzzles,
  source TEXT DEFAULT 'rush_miss',
  fsrs TEXT,
  due TEXT, suspended INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX cards_due ON cards(due) WHERE suspended = 0;

CREATE TABLE reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT, puzzle_id INTEGER REFERENCES cards,
  reviewed_at TEXT, rating INTEGER,
  source TEXT DEFAULT 'pwa',
  short_uuid TEXT REFERENCES runs,
  solve_ms INTEGER, correct INTEGER, first_wrong_move_uci TEXT,
  UNIQUE (puzzle_id, short_uuid)
);
`;

// Visualisation practice (spec §6.5, plan V.1). Expand only: two new tables.
const V2_SQL = `
CREATE TABLE practice_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  puzzle_id INTEGER REFERENCES puzzles,
  mode TEXT,
  attempted_at TEXT, correct INTEGER, solve_ms INTEGER, first_wrong_move_uci TEXT,
  peeks INTEGER DEFAULT 0, notation_errors INTEGER DEFAULT 0,
  UNIQUE (puzzle_id, mode, attempted_at)
);
CREATE INDEX practice_attempts_mode ON practice_attempts(mode, puzzle_id);

CREATE TABLE drill_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT,
  finished_at TEXT, correct INTEGER, total INTEGER, ms INTEGER,
  UNIQUE (kind, finished_at)
);
`;

// The colour a drill round was played as (spec §6.5 level 0). Null for rounds
// from before this and for drills without a board. Expand only: one nullable column.
const V3_SQL = `
ALTER TABLE drill_results ADD COLUMN side TEXT;
`;

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'v1: §5 schema',
    up(sql) {
      sql.exec(V1_SQL);
    },
  },
  {
    version: 2,
    name: 'v2: practice_attempts, drill_results (§6.5)',
    up(sql) {
      sql.exec(V2_SQL);
    },
  },
  {
    version: 3,
    name: 'v3: drill_results.side (§6.5)',
    up(sql) {
      sql.exec(V3_SQL);
    },
  },
];
