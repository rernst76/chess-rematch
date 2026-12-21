/**
 * The notation drills (plan V.4, spec §6.5 level 0): 30-second rounds of
 * playing a written move, or finding, naming or colouring a square. Rounds go
 * to `/api/drills`; like all practice they never touch the review schedule.
 */
import { Chessground } from 'chessground';
import type { Api as Board } from 'chessground/api';
import type { Key } from 'chessground/types';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.brown.css';
import 'chessground/assets/chessground.cburnett.css';
import type { DrillKind, DrillScore, DrillScores, PracticePuzzle } from './api.ts';
import { fill, h, type Child } from './dom.ts';
import { isLight, legalDests, playQuestion, randomSquare, type PlayQuestion } from './drills.ts';
import { squarePad } from './keypad.ts';
import type { PracticeContext } from './practice.ts';

const DRILLS: { kind: DrillKind; name: string; about: string }[] = [
  { kind: 'play', name: 'Play the move', about: 'Read a move and play it on the board, in positions from your own puzzles.' },
  { kind: 'find', name: 'Find the square', about: 'Read a square and tap it.' },
  { kind: 'name', name: 'Name the square', about: 'See a square and type its name.' },
  { kind: 'colour', name: 'Square colour', about: 'Light or dark? No board.' },
];

const ROUND_MS = 30_000;
/** How long the board shows a right answer, and the correction after a wrong one. The clock runs on. */
const RIGHT_MS = 200;
const WRONG_MS = 1100;
const EMPTY_FEN = '8/8/8/8/8/8/8/8';

const scoreText = (s: DrillScore) => `${s.correct} of ${s.total}`;

export async function drillsScreen(outer: PracticeContext): Promise<void> {
  let left = false;
  /** Stops whatever round is running. */
  let stop: (() => void) | null = null;
  let scores: DrillScores = {};
  let puzzles: PracticePuzzle[] | null = null;
  const halt = () => {
    stop?.();
    stop = null;
  };
  const home = () => {
    left = true;
    halt();
    outer.home();
  };
  const header = (label: string, back: () => void, ...right: Child[]) =>
    h('header', { class: 'bar' }, h('button', { type: 'button', onclick: back }, `‹ ${label}`), ...right);

  function menu(note?: Child) {
    halt();
    outer.show(
      header('Home', home, h('h1', {}, 'Drills')),
      h('p', { class: 'note' }, 'As many as you can in 30 seconds. The board turns around every round.'),
      note ?? null,
      ...DRILLS.map((d) => {
        const s = scores[d.kind];
        return h(
          'section',
          { class: 'card' },
          h('h2', {}, d.name),
          h('p', {}, d.about),
          s?.last && s.best ? h('p', { class: 'note' }, `Last ${scoreText(s.last)} · best ${scoreText(s.best)}`) : null,
          h('button', { type: 'button', class: 'primary', onclick: () => void start(d.kind) }, 'Start'),
        );
      }),
    );
  }

  async function start(kind: DrillKind) {
    halt();
    const { name } = DRILLS.find((d) => d.kind === kind)!;
    if (kind === 'play' && !puzzles) {
      outer.show(header('Drills', () => menu(), h('h1', {}, name)), h('p', { class: 'note' }, 'Loading…'));
      let cancelled = false;
      stop = () => (cancelled = true);
      try {
        // The practice queue already keeps back cards due today.
        const got = (await outer.api.practice('notation', outer.timeZone, 100)).puzzles;
        if (left || cancelled) return;
        puzzles = got;
      } catch (e) {
        if (!left && !cancelled) menu(h('p', { class: 'error' }, outer.errorText(e)));
        return;
      }
    }
    if (kind === 'play' && puzzles!.length === 0) {
      puzzles = null;
      menu(h('p', { class: 'warn' }, 'No positions to play yet. They come from your captured puzzles, and cards due today are kept back until tomorrow.'));
      return;
    }
    round(kind, name);
  }

  function round(kind: DrillKind, name: string) {
    const orientation = (scores[kind]?.rounds ?? 0) % 2 === 0 ? 'white' : 'black';
    let correct = 0;
    let total = 0;
    let over = false;
    /** Showing the last answer: input is ignored. */
    let busy = true;
    let answer: (given: string) => void = () => {};
    let feedback: ReturnType<typeof setTimeout> | undefined;

    const prompt = h('p', { class: 'drill-prompt', ariaLive: 'polite' });
    const message = h('p', { class: 'entry-msg', role: 'status' });
    const clock = h('span', { class: 'note' });
    const barFill = h('div', { class: 'meter-fill drill-time' });
    const boardEl = kind === 'colour' ? null : h('div', { class: 'board' });
    const pad = kind === 'name' ? squarePad((sq) => answer(sq)) : null;
    const colours =
      kind === 'colour'
        ? h(
            'div',
            { class: 'drill-colours' },
            h('button', { type: 'button', class: 'light', onclick: () => answer('light') }, 'Light'),
            h('button', { type: 'button', class: 'dark', onclick: () => answer('dark') }, 'Dark'),
          )
        : null;

    outer.show(
      header('Drills', () => menu(), h('span', { class: 'note' }, name), clock),
      h('div', { class: 'meter' }, barFill),
      prompt,
      boardEl ? h('div', { class: 'board-wrap practice-board drill-board' }, boardEl) : null,
      message,
      pad ? h('p', { class: 'line' }, pad.display) : null,
      pad?.el ?? colours,
    );

    let cg: Board | null = null;
    if (boardEl) {
      cg = Chessground(boardEl, {
        fen: EMPTY_FEN,
        orientation,
        coordinates: false,
        viewOnly: kind !== 'play',
        animation: { enabled: false },
        highlight: { lastMove: true, check: true },
        drawable: { enabled: false },
        premovable: { enabled: false },
        // No dots for legal squares: reading the target is the exercise.
        movable: { free: false, showDests: false, events: { after: (from, to) => answer(from + to) } },
      });
      if (kind === 'find') {
        boardEl.addEventListener('pointerdown', (e) => {
          const key = cg?.getKeyAtDomPos([e.clientX, e.clientY]);
          if (key) answer(key);
        });
      }
    }
    const mark = (squares: [string, string][]) => cg?.set({ highlight: { custom: new Map(squares.map(([sq, cls]) => [sq as Key, cls])) } });

    const cleanUp = () => {
      over = true;
      clearInterval(timer);
      clearTimeout(feedback);
      document.removeEventListener('visibilitychange', onHidden);
      pad?.destroy();
      cg?.destroy();
    };
    const onHidden = () => {
      if (document.visibilityState === 'hidden') menu(h('p', { class: 'note' }, 'The round stopped because the app went to the background. It isn’t counted.'));
    };
    document.addEventListener('visibilitychange', onHidden);
    stop = cleanUp;

    /** Counts an answer, shows the outcome, then asks the next question. */
    const judge = (right: boolean, correction: string) => {
      busy = true;
      total++;
      if (right) correct++;
      message.className = `entry-msg ${right ? 'ok' : 'error'}`;
      message.textContent = right ? 'Right' : correction;
      feedback = setTimeout(ask, right ? RIGHT_MS : WRONG_MS);
    };

    let square: string | null = null;
    const ask = () => {
      if (over) return;
      message.textContent = '';
      busy = false;
      if (kind === 'play') return askMove();
      const asked = (square = randomSquare(square));
      prompt.textContent = kind === 'name' ? 'Which square?' : kind === 'find' ? asked : `${asked}?`;
      mark(kind === 'name' ? [[asked, 'drill-ask']] : []);
      answer = (given) => {
        if (busy || over) return;
        if (kind === 'colour') {
          const colour = isLight(asked) ? 'light' : 'dark';
          judge(given === colour, `${asked} is ${colour}`);
          return;
        }
        const right = given === asked;
        if (kind === 'find') mark(right ? [[asked, 'drill-right']] : [[given, 'drill-wrong'], [asked, 'drill-right']]);
        else mark([[asked, right ? 'drill-right' : 'drill-ask']]);
        judge(right, kind === 'find' ? `That was ${given}` : `That's ${asked}, not ${given}`);
      };
    };

    const askMove = () => {
      const q = nextMove(puzzles!);
      if (!q) {
        menu(h('p', { class: 'error' }, 'No playable position found in your puzzles.'));
        return;
      }
      const side = q.turn === 'white' ? 'White' : 'Black';
      prompt.textContent = `${side}: ${q.move.san}`;
      const place = (movable: boolean) =>
        cg!.set({
          fen: q.fen,
          turnColor: q.turn,
          lastMove: [],
          check: q.inCheck ? q.turn : false,
          movable: { color: q.turn, dests: movable ? (legalDests(q.fen) as Map<Key, Key[]>) : new Map() },
        });
      cg!.setAutoShapes([]);
      cg!.selectSquare(null);
      place(true);
      answer = (given) => {
        if (busy || over) return;
        // A promotion is judged by its squares; the piece isn't asked.
        const right = given === q.move.from + q.move.to;
        if (!right) {
          place(false);
          cg!.setAutoShapes([{ orig: q.move.from as Key, dest: q.move.to as Key, brush: 'green' }]);
        }
        judge(right, `That was ${given.slice(0, 2)} to ${given.slice(2)}. This is ${q.move.san}`);
      };
    };

    const startedAt = performance.now();
    const tick = () => {
      const remaining = Math.max(0, ROUND_MS - (performance.now() - startedAt));
      clock.textContent = `${Math.ceil(remaining / 1000)} s · ${correct} right`;
      barFill.style.width = `${(remaining / ROUND_MS) * 100}%`;
      if (remaining === 0) {
        halt();
        finish(kind, name, correct, total);
      }
    };
    const timer = setInterval(tick, 100);
    tick();
    ask();
  }

  function finish(kind: DrillKind, name: string, correct: number, total: number) {
    const saveNote = h('p', { class: 'note' });
    const before = scores[kind];
    const result: DrillScore = { finishedAt: new Date().toISOString(), correct, total, ms: ROUND_MS };
    const best = !before?.best || correct > before.best.correct;
    outer.show(
      header('Drills', () => menu(), h('h1', {}, name)),
      h('p', { class: 'big' }, `${correct} of ${total}`),
      h('p', {}, total === 0 ? 'No answers, so this round isn’t counted.' : !before?.best ? 'Your first round.' : best ? `A new best. It was ${scoreText(before.best)}.` : `Your best is ${scoreText(before.best)}.`),
      saveNote,
      h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => menu() }, 'Other drills'), h('button', { type: 'button', class: 'primary', onclick: () => void start(kind) }, 'Again')),
    );
    if (total === 0) return;
    scores[kind] = { last: result, best: best ? result : before!.best, rounds: (before?.rounds ?? 0) + 1 };
    const save = async () => {
      fill(saveNote, 'Saving…');
      try {
        await outer.api.recordDrill({ kind, ...result });
        fill(saveNote);
      } catch (e) {
        fill(saveNote, `Not saved: ${outer.errorText(e)} `, h('button', { type: 'button', onclick: () => void save() }, 'Retry'));
      }
    };
    void save();
  }

  outer.show(header('Home', home, h('h1', {}, 'Drills')), h('p', { class: 'note' }, 'Loading…'));
  try {
    scores = await outer.api.drills();
    if (!left) menu();
  } catch (e) {
    if (!left) menu(h('p', { class: 'error' }, `Your scores didn't load: ${outer.errorText(e)}`));
  }
}

/** A question from a random puzzle, skipping any with nothing to ask or that can't be played. */
function nextMove(puzzles: PracticePuzzle[]): PlayQuestion | null {
  for (let tries = 0; tries < 30; tries++) {
    try {
      const q = playQuestion(puzzles[Math.floor(Math.random() * puzzles.length)]!.puzzle);
      if (q) return q;
    } catch {
      // A malformed puzzle: try another.
    }
  }
  return null;
}
