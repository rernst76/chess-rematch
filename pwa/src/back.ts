/**
 * The card back (plan 2.4, spec §6.3): Chess.com's annotated solution line,
 * from the puzzle's PGN, laid out for the solver. Pure, so it can be tested.
 *
 * Each move carries its quality (brilliant, mistake, …) and the engine's
 * candidates at that ply with their evaluations. Chess.com writes evaluations
 * from White's point of view; here they're turned to the solver's, so plus is
 * good for you whichever colour you play.
 */
import { parsePgn, type Eval } from '@rematch/shared';
import { Chess } from 'chess.js';

export interface BackAlternative {
  san: string;
  /** Evaluation from the solver's point of view, e.g. "Mate in 3", "+7.3", "−0.5"; null when Chess.com's value wasn't readable. */
  evalText: string | null;
  /** True when `evalText` is the in-app engine's (plan 2.7), because Chess.com didn't rate the move. */
  engine?: boolean;
}

export interface BackMove {
  /** e.g. "1…" or "2." (the PGN's own numbering). */
  number: string;
  san: string;
  /** True for the solver's moves, false for the opponent's (the setup move and replies). */
  solver: boolean;
  /** Chess.com's label, e.g. "Brilliant", "Great find", "Mistake"; null when there is none. */
  quality: string | null;
  /** Evaluation of the move played, when Chess.com listed it among the candidates. */
  evalText: string | null;
  /** The other candidates Chess.com considered at this ply. */
  others: BackAlternative[];
  /** The solver's first wrong move, when it was made here: its SAN, and its evaluation if Chess.com listed it. */
  yours: BackAlternative | null;
  /** Position after this move, and the move's squares, to show it on the board. */
  fenAfter: string;
  from: string;
  to: string;
}

export interface CardBack {
  /** Position before the setup move. */
  startFen: string;
  moves: BackMove[];
}

const QUALITY_LABELS: Record<string, string> = { greatFind: 'Great find' };

export function qualityLabel(raw: string): string {
  const known = QUALITY_LABELS[raw];
  if (known) return known;
  const words = raw.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Lichess tags whose camelCase split doesn't read well; names as Lichess shows them. */
const LICHESS_LABELS: Record<string, string> = {
  anastasiaMate: 'Anastasia’s mate',
  attackingF2F7: 'Attacking f2 or f7',
  bodenMate: 'Boden’s mate',
  // mateIn5 is any mate in five moves or more (cook.py mate_in).
  mateIn5: 'Mate in 5+',
  capturingDefender: 'Capture the defender',
  mate: 'Checkmate',
  oneMove: 'One-move puzzle',
  short: 'Short puzzle',
  long: 'Long puzzle',
  veryLong: 'Very long puzzle',
  queenRookEndgame: 'Queen and rook endgame',
  underPromotion: 'Underpromotion',
  xRayAttack: 'X-ray attack',
};

/**
 * A theme code as a label. Chess.com codes are PascalCase ("MateIn3Plus" →
 * "Mate in 3+", "BackRankMate" → "Back rank mate"); the Lichess tagger's are
 * camelCase ("backRankMate" → "Back rank mate", "mateIn3" → "Mate in 3").
 */
export function themeLabel(code: string): string {
  const known = LICHESS_LABELS[code];
  if (known) return known;
  const words = code
    .replace(/Plus\b/g, '+')
    .replace(/([a-z])([A-Z0-9])/g, '$1 $2')
    .replace(/([0-9])([A-Z])/g, '$1 $2')
    .split(' ')
    .map((w, i) => (i === 0 ? w : w.toLowerCase()));
  const label = words.join(' ').replace(/ \+/g, '+');
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Lichess tags about the puzzle rather than the tactic (length, evaluation): kept for stats, not shown on the card. */
const NOT_ON_CARD = new Set(['oneMove', 'short', 'long', 'veryLong', 'crushing', 'advantage', 'equality']);
const isMateIn = (label: string) => label.startsWith('Mate in ');

/**
 * The labels to show on the card back, each theme once: Chess.com's first,
 * then the Lichess tagger's (both lists from the due queue). A Lichess tag
 * that says the same as a Chess.com theme is dropped (backRankMate next to
 * BackRankMate), as is Lichess's "mate in N" when Chess.com already gives a
 * mate count, and its plain "Checkmate" next to any mate count.
 */
export function themeLabels(chesscom: readonly string[], lichess: readonly string[]): string[] {
  const chesscomMateIn = chesscom.some((t) => isMateIn(themeLabel(t)));
  const anyMateIn = chesscomMateIn || lichess.some((t) => isMateIn(themeLabel(t)));
  const seen = new Set<string>();
  const out: string[] = [];
  const all = [...chesscom.map((code) => ({ code, fromLichess: false })), ...lichess.map((code) => ({ code, fromLichess: true }))];
  for (const { code, fromLichess } of all) {
    if (fromLichess && NOT_ON_CARD.has(code)) continue;
    const label = themeLabel(code);
    if (fromLichess && isMateIn(label) && chesscomMateIn) continue;
    if (fromLichess && code === 'mate' && anyMateIn) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
  }
  return out;
}

/**
 * An evaluation as the solver should read it. Chess.com's mate counts are in
 * half-moves (1471858: `M5` before Qxf8+ Kxf8 Rc8+ Qd8 Rxd8#), so they're
 * turned into full moves.
 */
export function evalText(e: Eval, solver: 'white' | 'black'): string {
  const sign = solver === 'white' ? 1 : -1;
  if ('mate' in e) {
    const n = e.mate * sign;
    const moves = Math.ceil(Math.abs(n) / 2);
    if (moves === 0) return 'Mate';
    return n > 0 ? `Mate in ${moves}` : `Mated in ${moves}`;
  }
  const pawns = (e.cp * sign) / 100;
  if (Math.abs(pawns) < 0.05) return '0.0';
  return `${pawns > 0 ? '+' : '−'}${Math.abs(pawns).toFixed(1)}`;
}

/**
 * Builds the card back, or null when there's no PGN or it can't be read (the
 * card still works without it).
 *
 * `wrong` is the solver's first wrong move (with the engine's evaluation of
 * it, used when Chess.com didn't rate it): `ply` is its index into the
 * solution (as `Player.plyIndex`), which is PGN move `ply + 1` (move 0 is
 * the opponent's setup move).
 */
export function cardBack(
  pgn: string | null,
  solver: 'white' | 'black',
  wrong: { ply: number; uci: string; engineEval?: string | null } | null = null,
): CardBack | null {
  if (!pgn) return null;
  let parsed;
  try {
    parsed = parsePgn(pgn);
  } catch {
    return null;
  }
  const solverColor = solver === 'white' ? 'w' : 'b';
  const chess = new Chess(parsed.fen);
  const moves: BackMove[] = [];
  parsed.moves.forEach((m, i) => {
    const fullMove = chess.moveNumber();
    const before = chess.fen();
    const played = chess.move(m.san);
    const alternatives = m.alternatives ?? [];
    const textOf = (san: string) => {
      const alt = alternatives.find((a) => a.san === san);
      return alt?.eval ? evalText(alt.eval, solver) : null;
    };
    let yours: BackAlternative | null = null;
    if (wrong && i === wrong.ply + 1) {
      const san = sanOf(before, wrong.uci);
      if (san && san !== m.san) {
        const rated = textOf(san);
        yours = rated !== null ? { san, evalText: rated } : wrong.engineEval ? { san, evalText: wrong.engineEval, engine: true } : { san, evalText: null };
      }
    }
    moves.push({
      number: m.color === 'w' ? `${fullMove}.` : `${fullMove}…`,
      san: m.san,
      solver: m.color === solverColor,
      quality: m.quality ? qualityLabel(m.quality) : null,
      evalText: textOf(m.san),
      others: alternatives
        .filter((a) => a.san !== m.san && a.san !== yours?.san)
        .map((a) => ({ san: a.san, evalText: a.eval ? evalText(a.eval, solver) : null })),
      yours,
      fenAfter: played.after,
      from: played.from,
      to: played.to,
    });
  });
  return { startFen: parsed.fen, moves };
}

function sanOf(fen: string, uci: string): string | null {
  try {
    const chess = new Chess(fen);
    const promotion = uci[4];
    return chess.move(promotion ? { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion } : { from: uci.slice(0, 2), to: uci.slice(2, 4) }).san;
  } catch {
    return null;
  }
}
