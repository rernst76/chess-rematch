/**
 * The notation keypad (plan V.2, spec §6.5): piece letters, files, ranks and
 * marks, laid out for a phone, plus a physical keyboard. Every key is always
 * enabled, so the keypad never hints at legal moves. It only edits text; the
 * caller reads it as a move (notation.ts).
 */
import { h } from './dom.ts';

export interface Keypad {
  /** The keys. */
  el: HTMLElement;
  /** What's been typed (or the placeholder); the caller places it. */
  display: HTMLElement;
  setPlaceholder(text: string): void;
  /** Clears the text. */
  clear(): void;
  setEnabled(enabled: boolean): void;
  /** Stops listening to the physical keyboard. */
  destroy(): void;
}

type Key = { label: string; insert?: string; action?: 'back' | 'clear' | 'enter'; span?: number; aria?: string; class?: string };

const ROWS: Key[][] = [
  [...'KQRBN'.split('').map((p) => ({ label: p, class: 'piece' })), { label: 'x' }, { label: '=' }, { label: '⌫', action: 'back', aria: 'Delete' }],
  'abcdefgh'.split('').map((f) => ({ label: f })),
  '12345678'.split('').map((r) => ({ label: r })),
  [
    { label: 'O-O', insert: 'O-O', class: 'castle' },
    { label: 'O-O-O', insert: 'O-O-O', class: 'castle' },
    { label: '+' },
    { label: '#' },
    { label: 'Clear', action: 'clear', span: 2, class: 'word' },
    { label: 'Enter', action: 'enter', span: 2, class: 'word enter' },
  ],
];

/** Lowercase letters that can only mean a piece (b is a file, so the bishop needs B). */
const PIECE_KEYS: Record<string, string> = { k: 'K', q: 'Q', r: 'R', n: 'N' };

export function keypad(onSubmit: (text: string) => void): Keypad {
  let text = '';
  let enabled = true;
  let placeholder = 'Your move';
  const display = h('output', { class: 'entry', ariaLive: 'polite' });
  const render = () => {
    display.textContent = text || placeholder;
    display.classList.toggle('empty', text === '');
  };

  const press = (k: Key) => {
    if (!enabled) return;
    if (k.action === 'back') text = text.slice(0, -1);
    else if (k.action === 'clear') text = '';
    else if (k.action === 'enter') {
      onSubmit(text);
      return;
    } else text = (text + (k.insert ?? k.label)).slice(0, 12);
    render();
  };

  const buttons: HTMLButtonElement[] = [];
  const grid = h(
    'div',
    { class: 'keypad' },
    ...ROWS.flat().map((k) => {
      const b = h('button', { type: 'button', class: `key${k.class ? ` ${k.class}` : ''}${k.span ? ` span${k.span}` : ''}`, onclick: () => press(k) }, k.label);
      if (k.aria) b.ariaLabel = k.aria;
      buttons.push(b);
      return b;
    }),
  );

  const onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
    // Disabled (solved, or waiting on Try again): leave Enter to whatever button has focus.
    if (!enabled) return;
    let k = e.key;
    // Space on a key that had focus from a tap would type it again.
    if (k === ' ' && target && grid.contains(target)) return void e.preventDefault();
    // Enter on a focused button outside the pad (Home) is that button's.
    if (k === 'Enter' && target?.tagName === 'BUTTON' && !grid.contains(target)) return;
    if (k === 'Backspace') return void (e.preventDefault(), press({ label: '', action: 'back' }));
    if (k === 'Escape') return void (e.preventDefault(), press({ label: '', action: 'clear' }));
    if (k === 'Enter') return void (e.preventDefault(), press({ label: '', action: 'enter' }));
    k = PIECE_KEYS[k] ?? k;
    if (k === 'o' || k === '0') k = 'O';
    if (/^[KQRBNa-h1-8x=+#O-]$/.test(k)) {
      e.preventDefault();
      press({ label: k });
    }
  };
  document.addEventListener('keydown', onKey);
  render();

  return {
    el: grid,
    display,
    setPlaceholder(t: string) {
      placeholder = t;
      render();
    },
    clear() {
      text = '';
      render();
    },
    setEnabled(on: boolean) {
      enabled = on;
      for (const b of buttons) b.disabled = !on;
    },
    destroy() {
      document.removeEventListener('keydown', onKey);
    },
  };
}

/** Files and ranks only, for naming squares: a file, then a rank, which answers at once. */
export function squarePad(onSquare: (square: string) => void): Pick<Keypad, 'el' | 'display' | 'destroy'> {
  let file = '';
  const display = h('output', { class: 'entry', ariaLive: 'polite' });
  const render = () => {
    display.textContent = file || 'File, then rank';
    display.classList.toggle('empty', file === '');
  };
  const press = (k: string) => {
    if (/[a-h]/.test(k)) file = k;
    else if (file) {
      const square = file + k;
      file = '';
      onSquare(square);
    }
    render();
  };
  const el = h('div', { class: 'keypad' }, ...[...'abcdefgh12345678'].map((k) => h('button', { type: 'button', class: 'key', onclick: () => press(k) }, k)));
  const onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || !/^[a-h1-8]$/.test(e.key)) return;
    e.preventDefault();
    press(e.key);
  };
  document.addEventListener('keydown', onKey);
  render();
  return { el, display, destroy: () => document.removeEventListener('keydown', onKey) };
}
