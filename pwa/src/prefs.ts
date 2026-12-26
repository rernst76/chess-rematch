/**
 * How the board looks and sounds (spec §6.3). Kept in localStorage: a choice
 * for this device, so a quiet phone and a loud desktop can differ.
 */
export const BOARDS = [
  { id: 'brown', name: 'Brown' },
  { id: 'green', name: 'Green' },
  { id: 'blue', name: 'Blue' },
  { id: 'purple', name: 'Purple' },
  { id: 'grey', name: 'Grey' },
] as const;

export const PIECE_SETS = [
  { id: 'cburnett', name: 'Cburnett' },
  { id: 'merida', name: 'Merida' },
  { id: 'chessnut', name: 'Chessnut' },
  { id: 'mpchess', name: 'MPChess' },
  { id: 'rhosgfx', name: 'RhosGFX' },
  { id: 'celtic', name: 'Celtic' },
  { id: 'papercut', name: 'Papercut' },
  { id: 'pixel', name: 'Pixel' },
  { id: 'kiwen-suwi', name: 'Kiwen-suwi' },
] as const;

export interface Prefs {
  board: (typeof BOARDS)[number]['id'];
  pieces: (typeof PIECE_SETS)[number]['id'];
  sound: boolean;
}

export const DEFAULT_PREFS: Prefs = { board: 'brown', pieces: 'cburnett', sound: true };

/** Reads stored preferences; anything missing or unknown (a set since removed, say) falls back to its default. */
export function parsePrefs(raw: string | null): Prefs {
  let stored: Partial<Record<keyof Prefs, unknown>> | null = null;
  try {
    stored = JSON.parse(raw ?? 'null');
  } catch {
    // Not ours: use the defaults.
  }
  return {
    board: BOARDS.find((b) => b.id === stored?.board)?.id ?? DEFAULT_PREFS.board,
    pieces: PIECE_SETS.find((p) => p.id === stored?.pieces)?.id ?? DEFAULT_PREFS.pieces,
    sound: typeof stored?.sound === 'boolean' ? stored.sound : DEFAULT_PREFS.sound,
  };
}

const KEY = 'rematch:look';
let current: Prefs | null = null;

export const prefs = (): Prefs => (current ??= parsePrefs(localStorage.getItem(KEY)));

/** Puts the chosen board and pieces on the page (board.css). */
export function applyLook() {
  const { board, pieces } = prefs();
  document.documentElement.dataset.board = board;
  document.documentElement.dataset.pieces = pieces;
}

export function setPrefs(change: Partial<Prefs>) {
  current = { ...prefs(), ...change };
  localStorage.setItem(KEY, JSON.stringify(current));
  applyLook();
}
