/**
 * Read-only SQL for the MCP `query` tool (spec §6.6).
 *
 * The guarantee is the rollback: the statement runs in a transaction that is
 * always aborted, so nothing it does lasts. The checks before it are for clear
 * messages, for keeping `_meta` (hashes, restore bookmarks) private, and for
 * keeping bulk puzzle content out of conversations.
 */

export const MAX_ROWS = 200;
export const MAX_CHARS = 50_000;
const MAX_CELL_CHARS = 2000;

/** `puzzles` and `runs` columns that hold puzzle content; `get_puzzle` gives one puzzle at a time instead. */
export const CONTENT_COLUMNS = ['raw_json', 'pgn', 'tcn_move_list', 'initial_fen', 'setup_move_uci', 'solution_uci'] as const;
const isContentColumn = (name: string) => (CONTENT_COLUMNS as readonly string[]).includes(name.toLowerCase());

export interface QueryResult {
  columns: string[];
  rows: (string | number | null)[][];
  /** Rows were left out: more than MAX_ROWS, or MAX_CHARS of text. */
  truncated: boolean;
  /** Puzzle-content columns dropped from the result. */
  omittedColumns?: string[];
}

/** Why a statement is refused before running; null if it may run. */
export function refuseStatement(sql: string): string | null {
  const start = sql.replace(/^(\s+|--[^\n]*(\n|$)|\/\*[\s\S]*?\*\/)+/, '');
  if (!/^(select|with|explain)\b/i.test(start)) return 'Only one SELECT, WITH or EXPLAIN statement can be run.';
  // Identifiers can't be built at run time in SQL, so naming the table is the only way to it, however it's quoted.
  if (/_meta/i.test(sql)) return 'The _meta table is private.';
  if (/sqlite_dbpage/i.test(sql)) return 'Raw database pages are private.';
  const column = CONTENT_COLUMNS.find((c) => new RegExp(`\\b${c}\\b`, 'i').test(sql));
  if (column) return `${column} holds puzzle content, which this tool leaves out. Use get_puzzle for one puzzle (if it's listed).`;
  return null;
}

class Rollback extends Error {}

export function runQuery(storage: DurableObjectStorage, sql: string): { ok: true; result: QueryResult } | { ok: false; message: string } {
  const refused = refuseStatement(sql);
  if (refused) return { ok: false, message: refused };
  let result: QueryResult | null = null;
  let wrote = false;
  try {
    storage.transactionSync(() => {
      const cursor = storage.sql.exec(sql);
      const names = cursor.columnNames;
      const keep = names.map((_, i) => i).filter((i) => !isContentColumn(names[i]!));
      const omitted = names.filter(isContentColumn);
      const rows: QueryResult['rows'] = [];
      let chars = 0;
      let truncated = false;
      for (const raw of cursor.raw()) {
        const row = keep.map((i) => cell(raw[i]!));
        chars += JSON.stringify(row).length;
        if (rows.length === MAX_ROWS || chars > MAX_CHARS) {
          truncated = true;
          break;
        }
        rows.push(row);
      }
      wrote = cursor.rowsWritten > 0;
      result = { columns: keep.map((i) => names[i]!), rows, truncated, ...(omitted.length ? { omittedColumns: omitted } : {}) };
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) return { ok: false, message: `SQL error: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (wrote) return { ok: false, message: 'That statement writes. It was undone: this connection is read-only.' };
  return { ok: true, result: result! };
}

function cell(v: SqlStorageValue): string | number | null {
  if (v instanceof ArrayBuffer) return `[${v.byteLength} bytes]`;
  if (typeof v === 'string' && v.length > MAX_CELL_CHARS) return `${v.slice(0, MAX_CELL_CHARS)}…`;
  return v;
}
