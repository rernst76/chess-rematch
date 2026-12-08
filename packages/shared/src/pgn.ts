/**
 * Parser for the annotated puzzle PGN embedded in the signed-in puzzle page
 * (spec §4.4). Example movetext:
 *
 *   1... Qd5 { mistake } { Qxf8+: M5, Re8: 0 } 2. Qxf8+ { brilliant } { Kxf8: M4 } … 1-0
 *
 * Each move may be followed by two comments: the move's quality, then the
 * engine's candidate moves for the NEXT ply with their evaluations. We attach
 * those candidates to the move they are candidates for (`alternatives`).
 *
 * chess.js is only used to replay SAN and produce UCI; the movetext is
 * tokenized here so consecutive comments are kept intact.
 */
import { Chess } from 'chess.js';

export type Eval = { mate: number } | { cp: number };

export interface Alternative {
  san: string;
  /** Raw text as Chess.com wrote it, e.g. "M5" or "-6.47". */
  raw: string;
  /**
   * Parsed value, from White's point of view (positive = good for White), whoever is to move.
   * Observed in 1471858 (White mates: `M5`) and 5117752 (Black wins the queen: `-7.28`).
   */
  eval: Eval | null;
}

export interface PgnMove {
  san: string;
  uci: string;
  color: 'w' | 'b';
  /** e.g. mistake, brilliant, greatFind, forced, best. */
  quality?: string;
  /** Engine candidates at this ply, including the move actually played. */
  alternatives?: Alternative[];
}

export interface ParsedPgn {
  headers: Record<string, string>;
  /** Position before the setup move (from the FEN header). */
  fen: string;
  moves: PgnMove[];
  result?: string;
}

export class PgnError extends Error {
  override name = 'PgnError';
}

const HEADER_RE = /^\s*\[(\w+)\s+"((?:[^"\\]|\\.)*)"\]\s*$/;
const RESULT_RE = /^(1-0|0-1|1\/2-1\/2|\*)$/;
const MOVE_NUMBER_RE = /^\d+\.(\.\.)?$/;

type Token = { kind: 'san'; text: string } | { kind: 'comment'; text: string } | { kind: 'result'; text: string };

function tokenize(movetext: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < movetext.length) {
    const ch = movetext[i]!;
    if (/\s/.test(ch)) {
      i++;
    } else if (ch === '{') {
      const end = movetext.indexOf('}', i);
      if (end < 0) throw new PgnError('unterminated comment');
      tokens.push({ kind: 'comment', text: movetext.slice(i + 1, end).trim() });
      i = end + 1;
    } else if (ch === '(' || ch === ';' || ch === '$') {
      throw new PgnError(`unsupported PGN construct ${JSON.stringify(ch)} (variation/NAG)`);
    } else {
      let j = i;
      while (j < movetext.length && !/[\s{]/.test(movetext[j]!)) j++;
      const word = movetext.slice(i, j);
      i = j;
      // "1..." and "2." may be glued to the move ("1...Qd5"); split them off.
      const glued = /^(\d+\.(?:\.\.)?)([^.\s]\S*)$/.exec(word);
      const text = glued ? glued[2]! : word;
      if (MOVE_NUMBER_RE.test(text)) continue;
      tokens.push(RESULT_RE.test(text) ? { kind: 'result', text } : { kind: 'san', text });
    }
  }
  return tokens;
}

const EVAL_SOURCE = String.raw`[+-]?(?:M\d+|\d+(?:\.\d+)?)`;
const EVAL_RE = new RegExp(`^${EVAL_SOURCE}$`);
// One "SAN: eval" entry, e.g. "Qxf8+: M5" or "Rcd1: -6.47". SAN has no spaces, commas or colons.
const ALTERNATIVE_RE = new RegExp(String.raw`^([^\s,:]+):\s*(${EVAL_SOURCE})$`);

/** "M5", "-M3", "+M1", "0", "-6.47", "+4.34". Returns null for anything else. */
export function parseEval(raw: string): Eval | null {
  if (!EVAL_RE.test(raw)) return null;
  const sign = raw.startsWith('-') ? -1 : 1;
  const body = raw.replace(/^[+-]/, '');
  if (body.startsWith('M')) return { mate: sign * Number(body.slice(1)) };
  return { cp: sign * Math.round(Number(body) * 100) };
}

/**
 * Parses an engine-candidates comment ("Qxf8+: M5, Re8: 0"). Returns null
 * unless EVERY entry has the "SAN: eval" shape, so free text that happens to
 * contain a colon is not mistaken for alternatives.
 */
function parseAlternatives(comment: string): Alternative[] | null {
  const parts = comment.split(',').map((p) => p.trim());
  const alternatives: Alternative[] = [];
  for (const part of parts) {
    const m = ALTERNATIVE_RE.exec(part);
    if (!m) return null;
    alternatives.push({ san: m[1]!, raw: m[2]!, eval: parseEval(m[2]!) });
  }
  return alternatives;
}

export function parsePgn(pgn: string): ParsedPgn {
  const lines = pgn.split(/\r?\n/);
  const headers: Record<string, string> = {};
  let i = 0;
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === '') {
      if (Object.keys(headers).length > 0) break;
      continue;
    }
    const m = HEADER_RE.exec(line);
    if (!m) break;
    headers[m[1]!] = m[2]!.replace(/\\(["\\])/g, '$1');
  }
  const fen = headers['FEN'];
  if (!fen) throw new PgnError('missing FEN header');

  const chess = new Chess(fen);
  const moves: PgnMove[] = [];
  let pendingAlternatives: Alternative[] | undefined;
  let result: string | undefined;

  for (const token of tokenize(lines.slice(i).join('\n'))) {
    if (token.kind === 'result') {
      result = token.text;
    } else if (token.kind === 'san') {
      if (result) throw new PgnError('moves after the result');
      let played;
      try {
        played = chess.move(token.text);
      } catch {
        throw new PgnError(`illegal move ${JSON.stringify(token.text)} at ply ${moves.length + 1}`);
      }
      const move: PgnMove = {
        san: played.san,
        uci: `${played.from}${played.to}${played.promotion ?? ''}`,
        color: played.color,
      };
      if (pendingAlternatives) move.alternatives = pendingAlternatives;
      pendingAlternatives = undefined;
      moves.push(move);
    } else {
      const last = moves.at(-1);
      const alternatives = parseAlternatives(token.text);
      if (alternatives) pendingAlternatives = alternatives;
      else if (last && last.quality === undefined) last.quality = token.text;
      // Any other free-text comment is ignored; the raw PGN is stored verbatim anyway.
    }
  }

  return result ? { headers, fen, moves, result } : { headers, fen, moves };
}

/** Split a comma-separated header such as PuzzleThemes ("MateIn3Plus,BackRankMate"). */
export function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}
