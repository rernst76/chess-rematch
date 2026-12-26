/** Settings' Board card (spec §6.3): board colours, piece set and move sounds, applied as soon as they're tapped. */
import { h } from './dom.ts';
import { BOARDS, PIECE_SETS, prefs, setPrefs } from './prefs.ts';
import { playMove } from './sound.ts';

function choices<T extends string>(label: string, options: readonly { id: T; name: string }[], chosen: T, swatch: (id: T) => HTMLElement, pick: (id: T) => void): HTMLElement {
  const buttons = options.map((o) => {
    const button = h('button', { type: 'button', class: 'choice', ariaPressed: String(o.id === chosen), onclick: () => {
      pick(o.id);
      for (const b of buttons) b.ariaPressed = String(b === button);
    } }, swatch(o.id), o.name);
    return button;
  });
  return h('div', { class: 'choices', role: 'group', ariaLabel: label }, ...buttons);
}

const piece = (cls: string) => h('piece' as 'span', { class: cls });

export function lookCard(): HTMLElement {
  const { board, pieces, sound } = prefs();
  const soundBox = h('input', { type: 'checkbox', checked: sound, onchange: () => {
    setPrefs({ sound: soundBox.checked });
    playMove(false); // Silent when just turned off.
  } });
  return h(
    'section',
    { class: 'card' },
    h('h2', {}, 'Board'),
    choices('Board colours', BOARDS, board, (id) => {
      const el = h('span', { class: 'board-swatch' });
      el.dataset.board = id;
      return el;
    }, (id) => setPrefs({ board: id })),
    h('h2', {}, 'Pieces'),
    choices('Pieces', PIECE_SETS, pieces, (id) => {
      const el = h('span', { class: 'piece-swatch' }, piece('knight white'), piece('queen black'));
      el.dataset.pieces = id;
      return el;
    }, (id) => setPrefs({ pieces: id })),
    h('label', { class: 'check' }, soundBox, 'Sound when a piece moves'),
    h('p', { class: 'note' }, 'Saved on this device only.'),
  );
}
