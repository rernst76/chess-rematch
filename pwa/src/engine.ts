/**
 * Stockfish in a Web Worker (plan 2.7, spec §6.3), spoken to over UCI.
 *
 * The lite single-threaded build (~1.9 MB) needs no cross-origin isolation,
 * only `'wasm-unsafe-eval'` in the CSP. It's served from `/engine/<version>/`
 * and cached by the service worker, so it downloads once.
 *
 * One search runs at a time; a new `analyse` stops the one before it.
 */

declare const __ENGINE_SCRIPT__: string;

/** UCI score, from the side to move: centipawns, or mate in N full moves (negative: being mated). */
export type Score = { cp: number } | { mate: number };

export interface Analysis {
  score: Score;
  /** Principal variation in UCI, starting with the side to move's best move. Empty when there's no legal move. */
  pv: string[];
  depth: number;
}

export interface Limits {
  depth: number;
  movetimeMs: number;
}

/** Search limits for explaining a wrong move: deep enough for puzzle tactics, short enough for a phone. */
export const EXPLAIN_LIMITS: Limits = { depth: 16, movetimeMs: 3000 };

interface InfoLine {
  depth: number;
  multipv: number;
  score: Score;
  bound: boolean;
  pv: string[];
}

/** Parses a UCI `info` line that carries a score and a PV; null for any other line. */
export function parseInfo(line: string): InfoLine | null {
  if (!line.startsWith('info ')) return null;
  const t = line.split(/\s+/);
  let depth: number | null = null;
  let multipv = 1;
  let score: Score | null = null;
  let bound = false;
  let pv: string[] | null = null;
  for (let i = 1; i < t.length; i++) {
    switch (t[i]) {
      case 'depth':
        depth = Number(t[++i]);
        break;
      case 'multipv':
        multipv = Number(t[++i]);
        break;
      case 'score': {
        const kind = t[++i];
        const n = Number(t[++i]);
        if (kind === 'cp') score = { cp: n };
        else if (kind === 'mate') score = { mate: n };
        if (t[i + 1] === 'lowerbound' || t[i + 1] === 'upperbound') {
          bound = true;
          i++;
        }
        break;
      }
      case 'pv':
        pv = t.slice(i + 1).filter((m) => m !== '');
        i = t.length;
        break;
      case 'string':
        return null;
    }
  }
  if (depth === null || !Number.isFinite(depth) || score === null || !Number.isFinite(Object.values(score)[0])) return null;
  return { depth, multipv, score, bound, pv: pv ?? [] };
}

/**
 * Folds a search's output lines into its result: the deepest exact multipv-1
 * line, with the `bestmove` line as a fallback PV. Null if nothing usable came.
 */
export function resultOf(lines: string[]): Analysis | null {
  let best: InfoLine | null = null;
  let bestmove: string | null = null;
  for (const line of lines) {
    if (line.startsWith('bestmove ')) {
      bestmove = line.split(/\s+/)[1] ?? null;
      continue;
    }
    const info = parseInfo(line);
    if (!info || info.multipv !== 1 || info.bound) continue;
    if (!best || info.depth >= best.depth) best = info;
  }
  if (!best) return null;
  const pv = best.pv.length > 0 ? best.pv : bestmove && bestmove !== '(none)' ? [bestmove] : [];
  return { score: best.score, pv, depth: best.depth };
}

interface Pending {
  lines: string[];
  resolve: (a: Analysis | null) => void;
}

export class Engine {
  private worker: Worker | null;
  private ready: Promise<void>;
  /** The search in progress, if any. */
  private current: Pending | null = null;
  /** Resolves when the previous search has finished (bestmove seen). */
  private idle: Promise<void> = Promise.resolve();
  private failed: Error | null = null;
  private onReady: (() => void) | null = null;

  constructor(script: string = __ENGINE_SCRIPT__) {
    this.worker = new Worker(script);
    this.ready = new Promise<void>((resolve, reject) => {
      this.onReady = resolve;
      this.worker!.onerror = (e) => {
        e.preventDefault();
        this.fail(new Error(`engine failed: ${e.message || 'could not load'}`));
        reject(this.failed);
      };
    });
    this.ready.catch(() => undefined);
    this.worker.onmessage = (e: MessageEvent) => this.receive(String(e.data));
    this.send('uci');
    this.send('isready');
  }

  private send(cmd: string) {
    this.worker?.postMessage(cmd);
  }

  private receive(text: string) {
    for (const line of text.split('\n')) {
      if (line === 'readyok') {
        this.onReady?.();
        this.onReady = null;
      } else if (this.current) {
        this.current.lines.push(line);
        if (line.startsWith('bestmove')) {
          const done = this.current;
          this.current = null;
          done.resolve(resultOf(done.lines));
        }
      }
    }
  }

  private fail(err: Error) {
    this.failed = err;
    this.current?.resolve(null);
    this.current = null;
    this.worker?.terminate();
    this.worker = null;
  }

  /**
   * Analyses `fen` after `moves` (UCI). The score is from the side to move then.
   * A search superseded by a newer one is stopped and resolves with what it had
   * (callers drop stale results). Null if it gave nothing; rejects if the engine can't run.
   */
  async analyse(fen: string, moves: string[], limits: Limits = EXPLAIN_LIMITS): Promise<Analysis | null> {
    if (this.failed) throw this.failed;
    if (this.current) this.send('stop');
    const previous = this.idle;
    let finish!: () => void;
    this.idle = new Promise<void>((r) => (finish = r));
    try {
      await previous;
      await this.ready;
      if (this.failed) throw this.failed;
      return await new Promise<Analysis | null>((resolve) => {
        this.current = { lines: [], resolve };
        this.send(`position fen ${fen}${moves.length > 0 ? ` moves ${moves.join(' ')}` : ''}`);
        this.send(`go depth ${limits.depth} movetime ${limits.movetimeMs}`);
      });
    } finally {
      finish();
    }
  }

  /** Stops the current search; it resolves with what it had. */
  stop() {
    if (this.current) this.send('stop');
  }

  destroy() {
    this.fail(new Error('engine closed'));
  }
}
