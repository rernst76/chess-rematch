/**
 * Theme codes as people read them (plans 2.4, 3.1, 3.4): Chess.com's
 * `PuzzleThemes` codes and the Lichess tagger's tags. Shared by the card back
 * (PWA) and the theme stats (Worker), which group a theme by its label so
 * Chess.com's `BackRankMate` and Lichess's `backRankMate` count as one.
 */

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
export const NOT_ON_CARD = new Set(['oneMove', 'short', 'long', 'veryLong', 'crushing', 'advantage', 'equality']);

/** The key a theme is grouped by in stats: its label, case-folded. */
export function themeKey(code: string): string {
  return themeLabel(code).toLowerCase();
}

/**
 * A mate count, from either source: Lichess's `mateIn1`…`mateIn5`, Chess.com's
 * `MateIn2`, `MateIn3Plus`. It says how long the mate is, not which tactic.
 */
export const isMateCount = (code: string): boolean => /^mateIn\d+(Plus)?$/i.test(code);

/**
 * "motif" for tactics and mate patterns; "puzzle" for what describes the
 * puzzle rather than the tactic: mate counts and Lichess's length and
 * evaluation tags.
 */
export function themeKind(code: string, source: string): 'motif' | 'puzzle' {
  return isMateCount(code) || (source === 'lichess' && NOT_ON_CARD.has(code)) ? 'puzzle' : 'motif';
}
