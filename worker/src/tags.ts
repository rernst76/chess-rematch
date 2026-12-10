/**
 * Lichess themes for captured puzzles (plan 3.4, spec §6.2): run the ported
 * lichess-puzzler tagger (`@rematch/tagger`) on each puzzle and store its tags
 * in `puzzle_themes` with `source = 'lichess'`, next to Chess.com's.
 *
 * Versioned like the parser (spec §11.3): when `TAGGER_VERSION` changes, every
 * stored puzzle is re-tagged from its `raw_json`, in batches from the DO
 * alarm. Progress lives in `_meta`, so no schema change is needed.
 */
import { parsePuzzle, type ParsedPuzzle, type PuzzlePageObject } from '@rematch/shared';
import { cook, type Cp, type TagKind } from '@rematch/tagger';
import { readMeta, writeMeta } from './migrations.ts';

/** Bump when the tagger (or how its input is built) changes; every puzzle is re-tagged (§11.3). */
export const TAGGER_VERSION = 1;

/** `_meta`: the tagger version every stored puzzle has been tagged with. */
export const TAGGER_VERSION_KEY = 'lichess_tagger_version';
/** `_meta`: during a re-tag, the last puzzle_id done. */
export const RETAG_CURSOR_KEY = 'lichess_retag_after';
export const RETAG_BATCH = 200;
/** Batches per `POST /api/admin/retag` call (5,000 puzzles). */
export const RETAG_MAX_BATCHES = 25;

/**
 * The solver-side evaluation for `cook`. Only needed when the line doesn't end
 * in checkmate (the tagger finds mates from the board). Taken from Chess.com's
 * evaluation of the solver's first move in the PGN alternatives, which is from
 * White's side; null when the PGN has none, so the tagger leaves out
 * crushing/advantage/equality instead of guessing.
 */
export function solverCp(parsed: ParsedPuzzle): Cp {
  const first = parsed.moves[1];
  const alt = first?.alternatives?.find((a) => a.san === first.san);
  if (!alt?.eval) return null;
  const sign = parsed.userColor === 'white' ? 1 : -1;
  return 'mate' in alt.eval ? { mate: alt.eval.mate * sign } : alt.eval.cp * sign;
}

export function lichessTags(parsed: ParsedPuzzle): TagKind[] {
  return cook({ fen: parsed.initialFen, moves: [parsed.setupMoveUci, ...parsed.solutionUci], cp: solverCp(parsed) });
}

export type TagResult = { ok: true; tags: TagKind[] } | { ok: false; error: string };

/** Replace this puzzle's lichess rows. A tagger error leaves it with none and is returned, not thrown. */
export function writeLichessTags(sql: SqlStorage, puzzleId: number, parsed: ParsedPuzzle): TagResult {
  sql.exec("DELETE FROM puzzle_themes WHERE puzzle_id = ? AND source = 'lichess'", puzzleId);
  let tags: TagKind[];
  try {
    tags = lichessTags(parsed);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) };
  }
  for (const tag of new Set(tags)) {
    sql.exec("INSERT INTO puzzle_themes (puzzle_id, theme, source) VALUES (?, ?, 'lichess')", puzzleId, tag);
  }
  return { ok: true, tags };
}

export function retagPending(sql: SqlStorage): boolean {
  return readMeta(sql, TAGGER_VERSION_KEY) !== String(TAGGER_VERSION);
}

/**
 * At startup: is there re-tagging for the alarm to do? With no stored puzzle
 * objects (a new instance) there's nothing to re-tag, so the version is just
 * recorded.
 */
export function needsRetag(sql: SqlStorage): boolean {
  if (!retagPending(sql)) return false;
  if (sql.exec('SELECT 1 FROM puzzles WHERE raw_json IS NOT NULL LIMIT 1').toArray().length > 0) return true;
  writeMeta(sql, TAGGER_VERSION_KEY, String(TAGGER_VERSION));
  sql.exec('DELETE FROM _meta WHERE key = ?', RETAG_CURSOR_KEY);
  return false;
}

export interface RetagSummary {
  tagged: number;
  /** Stored raw but not parseable (the parser reports these at ingest) or rejected by the tagger. */
  failed: { puzzleId: number; error: string }[];
  /** True when every stored puzzle is now tagged with TAGGER_VERSION. */
  done: boolean;
}

/**
 * Re-tag the next `limit` stored puzzles (those with a puzzle object) from
 * their raw_json. Call inside `transactionSync`. Puzzles without a puzzle
 * object have no moves yet; they're tagged when it arrives.
 */
export function retagBatch(sql: SqlStorage, limit = RETAG_BATCH): RetagSummary {
  const after = Number(readMeta(sql, RETAG_CURSOR_KEY) ?? 0);
  const rows = sql
    .exec<{ puzzle_id: number; raw_json: string }>(
      'SELECT puzzle_id, raw_json FROM puzzles WHERE raw_json IS NOT NULL AND puzzle_id > ? ORDER BY puzzle_id LIMIT ?',
      after,
      limit,
    )
    .toArray();
  const summary: RetagSummary = { tagged: 0, failed: [], done: false };
  for (const { puzzle_id, raw_json } of rows) {
    let parsed: ParsedPuzzle;
    try {
      parsed = parsePuzzle(JSON.parse(raw_json) as PuzzlePageObject);
    } catch (e) {
      // No moves to tag: drop the old version's tags rather than keep them as if current.
      sql.exec("DELETE FROM puzzle_themes WHERE puzzle_id = ? AND source = 'lichess'", puzzle_id);
      summary.failed.push({ puzzleId: puzzle_id, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) });
      continue;
    }
    const result = writeLichessTags(sql, puzzle_id, parsed);
    if (result.ok) summary.tagged++;
    else summary.failed.push({ puzzleId: puzzle_id, error: result.error });
  }
  if (rows.length < limit) {
    writeMeta(sql, TAGGER_VERSION_KEY, String(TAGGER_VERSION));
    sql.exec('DELETE FROM _meta WHERE key = ?', RETAG_CURSOR_KEY);
    summary.done = true;
  } else {
    writeMeta(sql, RETAG_CURSOR_KEY, String(rows.at(-1)!.puzzle_id));
  }
  return summary;
}

/** Start a fresh re-tag of every puzzle, whatever the stored version. */
export function forceRetag(sql: SqlStorage): void {
  sql.exec('DELETE FROM _meta WHERE key IN (?, ?)', TAGGER_VERSION_KEY, RETAG_CURSOR_KEY);
}
