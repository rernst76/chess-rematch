/**
 * Stockfish in the Worker, for the MCP `analyze_position` tool (spec §6.6).
 * The app has its own copy in the browser; this one answers Claude.
 *
 * - One engine per isolate, kept between requests: a fresh one each time could
 *   pile up copies of its memory before the old ones are collected.
 * - Searches are limited by nodes, never by time: a Worker's clock stands still
 *   while it computes.
 */
import { Chess, validateFen, type Move } from 'chess.js';
import { parseInfo, type InfoLine, type Score } from '@rematch/shared';
import factory, { type StockfishModule } from './engine/stockfish.js';
import wasm from './engine/stockfish.wasm';

/** Positions searched. The deep one took about 3.5 s of CPU on a development machine. */
export const EFFORT = { quick: 200_000, normal: 600_000, deep: 2_000_000 } as const;
export type Effort = keyof typeof EFFORT;
export const MAX_LINES = 3;
export const MAX_MOVES = 60;
const HASH_MB = 4;
/** Moves shown of each line. */
const LINE_LENGTH = 10;

let engine: { module: StockfishModule; memory: () => number } | null = null;
/** When the running search began. A request killed partway never clears it, so it lapses after `ABANDONED_MS`. */
let busySince: number | null = null;
const ABANDONED_MS = 60_000;
let output: string[] = [];
let onBestMove: (() => void) | null = null;

async function load() {
  let memory: WebAssembly.Memory | undefined;
  let failed: unknown = null;
  const module = {
    listener(line: string) {
      output.push(line);
      if (line.startsWith('bestmove')) onBestMove?.();
    },
    locateFile: (file: string) => file,
    instantiateWasm(imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance) => void) {
      WebAssembly.instantiate(wasm, imports).then(
        (instance) => {
          memory = Object.values(instance.exports).find((x) => x instanceof WebAssembly.Memory);
          done(instance);
        },
        (e: unknown) => (failed = e),
      );
      return {};
    },
  };
  // The factory never settles if the WASM can't start, so watch for that beside it.
  await Promise.race([
    factory(module),
    (async () => {
      for (let i = 0; i < 200 && !failed; i++) await new Promise((r) => setTimeout(r, 25));
      throw failed ?? new Error('the engine did not start');
    })(),
  ]);
  const sf = module as unknown as StockfishModule;
  for (let i = 0; sf._isReady && !sf._isReady(); i++) {
    if (i > 200) throw new Error('the engine did not get ready');
    await new Promise((r) => setTimeout(r, 25));
  }
  command(sf, 'uci');
  command(sf, `setoption name Hash value ${HASH_MB}`);
  return { module: sf, memory: () => memory?.buffer.byteLength ?? 0 };
}

const command = (sf: StockfishModule, text: string) => sf.ccall('command', null, ['string'], [text], { async: text.startsWith('go') });

async function search(fen: string, lines: number, nodes: number): Promise<{ lines: InfoLine[]; memoryMb: number }> {
  engine ??= await load();
  const sf = engine.module;
  output = [];
  command(sf, 'ucinewgame');
  command(sf, `setoption name MultiPV value ${lines}`);
  command(sf, `position fen ${fen}`);
  const done = new Promise<void>((resolve) => (onBestMove = resolve));
  await command(sf, `go nodes ${nodes}`);
  await done;
  return { lines: finalLines(output), memoryMb: Math.round(engine.memory() / 1048576) };
}

/** The last exact report for each line, best first. */
export function finalLines(out: readonly string[]): InfoLine[] {
  const last = new Map<number, InfoLine>();
  for (const text of out) {
    const info = parseInfo(text);
    if (info && !info.bound && info.pv.length > 0) last.set(info.multipv, info);
  }
  return [...last.values()].sort((a, b) => a.multipv - b.multipv);
}

/** `+1.3 for White`, `mate in 3 for Black`. */
export function describeScore(score: Score, toMove: 'white' | 'black'): string {
  const other = toMove === 'white' ? 'black' : 'white';
  const name = (side: string) => (side === 'white' ? 'White' : 'Black');
  if ('mate' in score) return `mate in ${Math.abs(score.mate)} for ${name(score.mate > 0 ? toMove : other)}`;
  if (Math.abs(score.cp) < 10) return 'about equal';
  return `+${(Math.abs(score.cp) / 100).toFixed(1)} for ${name(score.cp > 0 ? toMove : other)}`;
}

export interface AnalyzeInput {
  fen: string;
  /** Played from `fen` first; SAN or UCI. */
  moves: string[];
  lines: number;
  effort: Effort;
}

function setUp(fen: string, moves: readonly string[]): { ok: true; chess: Chess; played: Move[] } | { ok: false; message: string } {
  const valid = validateFen(fen);
  if (!valid.ok) return { ok: false, message: `Not a valid FEN: ${valid.error}` };
  const chess = new Chess(fen);
  // The engine can crash on a position that couldn't arise; chess.js lets this one through.
  const waiting = chess.turn() === 'w' ? 'b' : 'w';
  const king = chess.findPiece({ type: 'k', color: waiting })[0];
  if (king && chess.isAttacked(king, chess.turn())) return { ok: false, message: 'Not a possible position: the side that just moved is in check.' };
  const played: Move[] = [];
  for (const m of moves) {
    try {
      const uci = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(m);
      played.push(chess.move(uci ? { from: uci[1]!, to: uci[2]!, ...(uci[3] ? { promotion: uci[3] } : {}) } : m));
    } catch {
      return { ok: false, message: `${m} isn't a legal move${played.length ? ` after ${played.map((p) => p.san).join(' ')}` : ' here'}. Legal: ${chess.moves().join(' ')}` };
    }
  }
  return { ok: true, chess, played };
}

function sanLine(fen: string, pv: readonly string[]): string {
  const chess = new Chess(fen);
  return pv
    .slice(0, LINE_LENGTH)
    .map((uci, i) => {
      const m = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci[4] ? { promotion: uci[4] } : {}) });
      const no = m.before.split(' ')[5];
      return m.color === 'w' ? `${no}.${m.san}` : i === 0 ? `${no}…${m.san}` : m.san;
    })
    .join(' ');
}

export async function analyzePosition(input: AnalyzeInput) {
  const position = setUp(input.fen, input.moves);
  if (!position.ok) return position;
  const { chess, played } = position;
  const fen = chess.fen();
  const toMove = chess.turn() === 'w' ? ('white' as const) : ('black' as const);
  const base = { ok: true as const, fen, played: played.map((m) => m.san), toMove };
  if (chess.isCheckmate()) return { ...base, over: `checkmate, ${toMove === 'white' ? 'Black' : 'White'} won`, lines: [] };
  if (chess.isStalemate()) return { ...base, over: 'stalemate', lines: [] };
  if (chess.isInsufficientMaterial()) return { ...base, over: 'draw: neither side can mate', lines: [] };

  if (busySince !== null && Date.now() - busySince < ABANDONED_MS) return { ok: false as const, message: 'The engine is busy with another position. Try again in a few seconds.' };
  // Left over from a killed request: that engine may have stopped mid-search.
  if (busySince !== null) engine = null;
  const mine = (busySince = Date.now());
  try {
    const found = await search(fen, input.lines, EFFORT[input.effort]);
    return {
      ...base,
      over: null,
      depth: found.lines[0]?.depth ?? 0,
      lines: found.lines.map((l) => ({ score: describeScore(l.score, toMove), moves: sanLine(fen, l.pv) })),
      memoryMb: found.memoryMb,
    };
  } catch (e) {
    // Its state is unknown now, so start a new one next time.
    engine = null;
    console.error('engine failed', e);
    return { ok: false as const, message: `The engine failed: ${String(e)}` };
  } finally {
    if (busySince === mine) {
      busySince = null;
      onBestMove = null;
    }
  }
}

/** Runs the hardest search Claude can ask for, so a pass means the account can carry the engine. */
export async function engineSelfTest(): Promise<{ ok: true; depth: number; memoryMb: number } | { ok: false; message: string }> {
  const r = await analyzePosition({ fen: 'r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P1B2/2PBPN2/PP1N1PPP/R2QK2R w KQ - 0 8', moves: [], lines: MAX_LINES, effort: 'deep' });
  if (!r.ok) return r;
  if (!('memoryMb' in r) || r.lines.length !== MAX_LINES) return { ok: false, message: 'The engine gave no answer.' };
  return { ok: true, depth: r.depth, memoryMb: r.memoryMb };
}
