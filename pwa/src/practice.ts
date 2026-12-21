/**
 * Visualisation and notation practice (plan V.2, spec §6.5). Level 1,
 * "Notation": the board works as in review, but every move is typed on the
 * notation keypad, and the line so far is written under the board.
 *
 * Practice never touches the review schedule: attempts go to `/api/practice`.
 * Only the first attempt at a puzzle is recorded; after a miss the solver
 * replays it from the start, as in review.
 */
import { Chessground } from 'chessground';
import type { Api as Board } from 'chessground/api';
import type { Key } from 'chessground/types';
import type { Move } from 'chess.js';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.brown.css';
import 'chessground/assets/chessground.cburnett.css';
import type { Api, PracticeInput, PracticeMode, PracticePuzzle } from './api.ts';
import { fill, h, type Child } from './dom.ts';
import { keypad, type Keypad } from './keypad.ts';
import { formatLine, lineMove, parseMove, type LineMove } from './notation.ts';
import { moveUci, parseUci, Player } from './player.ts';

export interface PracticeContext {
  api: Api;
  timeZone: string;
  show: (...children: Child[]) => void;
  errorText: (e: unknown) => string;
  home: () => void;
}

/** The modes the app offers so far (spec §6.5 ladder); later levels join as they're built. */
export const PRACTICE_LEVELS: { mode: PracticeMode; name: string; about: string }[] = [
  { mode: 'notation', name: 'Notation', about: 'The board works as usual, but you type every move in notation, and the line is written out as you go.' },
];

const MODE_KEY = 'rematch:practiceMode';
const PAUSE_MS = 500;
const ANIMATION_MS = 250;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Home's Practice card: pick a level and start. */
export function practiceCard(ctx: PracticeContext & { start: (mode: PracticeMode) => void; drills: () => void }): HTMLElement {
  const saved = localStorage.getItem(MODE_KEY);
  let mode = PRACTICE_LEVELS.find((l) => l.mode === saved)?.mode ?? PRACTICE_LEVELS[0]!.mode;
  const about = h('p', { class: 'note' });
  const describe = () => (about.textContent = PRACTICE_LEVELS.find((l) => l.mode === mode)!.about);
  const picker = h(
    'select',
    {
      onchange: () => {
        mode = picker.value as PracticeMode;
        localStorage.setItem(MODE_KEY, mode);
        describe();
      },
    },
    ...PRACTICE_LEVELS.map((l) => h('option', { value: l.mode, selected: l.mode === mode }, l.name)),
  );
  describe();
  return h(
    'section',
    { class: 'card' },
    h('h2', {}, 'Practice'),
    h('p', {}, 'Puzzles you have already met, to train notation and seeing the board. It never changes your reviews.'),
    PRACTICE_LEVELS.length > 1 ? h('label', {}, 'Level', picker) : null,
    about,
    h(
      'div',
      { class: 'actions' },
      h('button', { type: 'button', onclick: ctx.drills }, 'Drills'),
      h('button', { type: 'button', class: 'primary', onclick: () => ctx.start(mode) }, 'Start practice'),
    ),
  );
}

interface Session {
  board: Board | null;
  pad: Keypad | null;
  /** A first miss held back while it can be taken back as a slip (as in review, spec §6.3): saves it. */
  commitMiss: (() => void) | null;
}

export async function practiceScreen(outer: PracticeContext, mode: PracticeMode): Promise<void> {
  const session: Session = { board: null, pad: null, commitMiss: null };
  // Set when the solver leaves; a load that finishes later must not take the screen back.
  let left = false;
  const onHidden = () => {
    if (document.visibilityState === 'hidden') session.commitMiss?.();
  };
  document.addEventListener('visibilitychange', onHidden);
  const drop = () => {
    session.board?.destroy();
    session.board = null;
    session.pad?.destroy();
    session.pad = null;
  };
  const ctx: PracticeContext = {
    ...outer,
    home: () => {
      left = true;
      session.commitMiss?.();
      document.removeEventListener('visibilitychange', onHidden);
      drop();
      outer.home();
    },
  };
  const level = PRACTICE_LEVELS.find((l) => l.mode === mode)!;
  const header = (...right: Child[]) => h('header', { class: 'bar' }, h('button', { type: 'button', onclick: ctx.home }, '‹ Home'), ...right);

  ctx.show(header(h('h1', {}, level.name)), h('p', { class: 'note' }, 'Loading…'));
  let puzzles: PracticePuzzle[];
  try {
    puzzles = (await ctx.api.practice(mode, ctx.timeZone)).puzzles;
  } catch (e) {
    if (left) return;
    ctx.show(header(h('h1', {}, level.name)), h('p', { class: 'error' }, ctx.errorText(e)));
    return;
  }
  if (left) return;
  if (puzzles.length === 0) {
    ctx.show(
      header(h('h1', {}, level.name)),
      h('p', {}, 'Nothing to practise yet. Puzzles appear here once their pages are captured, and cards due today are kept back until tomorrow.'),
    );
    return;
  }

  let index = 0;
  let solved = 0;
  const next = () => {
    drop();
    if (index >= puzzles.length) {
      ctx.show(
        header(h('h1', {}, level.name)),
        h('p', { class: 'big' }, `${solved} of ${puzzles.length}`),
        h('p', {}, 'solved on the first try.'),
        h('button', { type: 'button', class: 'primary', onclick: () => void practiceScreen(outer, mode) }, 'More'),
      );
      return;
    }
    const p = puzzles[index++]!;
    playPractice(ctx, session, mode, p, `${level.name} · ${index} of ${puzzles.length}`, (firstTry) => {
      if (firstTry) solved++;
      next();
    });
  };
  next();
}

function playPractice(ctx: PracticeContext, session: Session, mode: PracticeMode, item: PracticePuzzle, progress: string, onNext: (firstTry: boolean) => void) {
  const { puzzle } = item;
  let player: Player;
  try {
    player = new Player(puzzle);
  } catch (e) {
    ctx.show(
      h('header', { class: 'bar' }, h('button', { type: 'button', onclick: ctx.home }, '‹ Home'), h('span', { class: 'note' }, progress)),
      h('p', { class: 'error' }, `Puzzle ${item.puzzleId} can't be played: ${ctx.errorText(e)}`),
      h('button', { type: 'button', class: 'primary', onclick: () => onNext(false) }, 'Skip'),
    );
    return;
  }

  const side = puzzle.userColor === 'white' ? 'White' : 'Black';
  const boardEl = h('div', { class: 'board' });
  const lineText = h('span', { ariaLive: 'polite' });
  const message = h('p', { class: 'entry-msg', role: 'status' });
  const status = h('div', { class: 'status' });
  const saveNote = h('p', { class: 'note' });
  const pad = keypad((text) => submit(text));
  session.pad = pad;
  pad.setEnabled(false);
  pad.setPlaceholder(`${side} to move`);
  const lineEl = h('p', { class: 'line' }, lineText, ' ', pad.display);

  ctx.show(
    h(
      'header',
      { class: 'bar' },
      h('button', { type: 'button', onclick: ctx.home }, '‹ Home'),
      h('span', { class: 'note' }, `${progress}${puzzle.rating ? ` · ${puzzle.rating}` : ''}`),
    ),
    h('div', { class: 'board-wrap practice-board' }, boardEl),
    lineEl,
    message,
    pad.el,
    status,
  );

  const cg: Board = Chessground(boardEl, {
    fen: puzzle.initialFen,
    orientation: puzzle.userColor,
    coordinates: false, // no file and rank letters: reading squares without them is part of the training (spec §6.5)
    viewOnly: true,
    animation: { enabled: true, duration: ANIMATION_MS },
    highlight: { lastMove: true, check: true },
    drawable: { enabled: false },
  });
  session.board = cg;
  const live = () => session.board === cg;

  let line: LineMove[] = [];
  let startedAt = 0;
  let pausedMs = 0;
  let firstAttempt = true;
  /** The slip take-back is spent (once per puzzle). */
  let slipUsed = false;
  /** Whether the first attempt solved it (the batch's score); replays don't change it. */
  let solvedFirstTry = false;
  let notationErrors = 0;
  let accepting = false;
  /** Wrong moves per solution index, across attempts: from the second miss on, the move is named. */
  const misses = new Map<number, number>();

  const renderLine = () => (lineText.textContent = formatLine(line));
  const say = (text: string, cls: 'error' | 'note' | 'ok' = 'note') => {
    message.className = `entry-msg ${cls}`;
    message.textContent = text;
  };

  function showMove(move: Move) {
    // The side in check is the one to move next. A view-only board never updates its turn,
    // so `check: true` would mark the king of whoever moved first; name the colour instead.
    const toMove = move.color === 'w' ? 'black' : 'white';
    cg.set({ fen: move.after, turnColor: toMove, lastMove: [move.from as Key, move.to as Key], check: /[+#]$/.test(move.san) ? toMove : false });
  }

  async function animate(move: Move) {
    await sleep(PAUSE_MS);
    if (!live()) return;
    cg.move(move.from as Key, move.to as Key);
    await sleep(ANIMATION_MS);
    if (live()) showMove(move);
  }

  function accept() {
    accepting = true;
    pad.setEnabled(true);
    const expected = player.expectedUci;
    if (expected && (misses.get(player.plyIndex) ?? 0) >= 2) {
      const m = player.chess.moves({ verbose: true }).find((x) => moveUci(x) === expected);
      if (m) say(`Hint: the move is ${m.san}.`);
    }
  }

  /** The slip take-back: once per puzzle, the first wrong move is undone; the clock kept running. */
  function takeBack(ply: number) {
    if (!session.commitMiss) return;
    session.commitMiss = null;
    slipUsed = true;
    misses.set(ply, (misses.get(ply) ?? 1) - 1);
    cg.setAutoShapes([]);
    pad.el.hidden = false;
    pad.display.hidden = false;
    player.takeBack();
    fill(status, saveNote);
    say('Taken back. The clock kept running.');
    accept();
  }

  /** Starts the puzzle over from the opponent's setup move: after a miss, or to play a solved one again. */
  function replayButton(label: string, cls: string) {
    const btn = h('button', { type: 'button', class: cls, onclick: () => {
      if (btn.disabled) return;
      btn.disabled = true;
      session.commitMiss?.();
      fill(status, saveNote);
      say('');
      cg.setAutoShapes([]);
      pad.el.hidden = false;
      pad.display.hidden = false;
      const setup = player.restart();
      cg.set({ fen: puzzle.initialFen, lastMove: [], check: false });
      void begin(setup);
    } }, label);
    return btn;
  }

  async function begin(setup: Move) {
    line = [lineMove(setup)];
    renderLine();
    await animate(setup);
    if (!live()) return;
    if (firstAttempt) {
      startedAt = performance.now();
      pausedMs = 0;
    }
    accept();
  }

  async function submit(text: string) {
    if (!accepting) return;
    const parsed = parseMove(player.chess, text);
    if (!parsed.ok) {
      if (parsed.kind === 'empty') return;
      if (firstAttempt) notationErrors++;
      say(parsed.message, 'error');
      return;
    }
    accepting = false;
    pad.setEnabled(false);
    pad.clear();
    say('');
    const ply = player.plyIndex;
    const outcome = player.play(moveUci(parsed.move));
    switch (outcome.kind) {
      case 'illegal':
        say(`${parsed.move.san} isn't a legal move here.`, 'error');
        accept();
        return;
      case 'continue': {
        showMove(outcome.move);
        line.push(lineMove(outcome.move));
        renderLine();
        if (outcome.reply) {
          const t = performance.now();
          await animate(outcome.reply);
          pausedMs += performance.now() - t;
          if (!live()) return;
          line.push(lineMove(outcome.reply));
          renderLine();
        }
        accept();
        return;
      }
      case 'solved': {
        const solvedAt = performance.now();
        showMove(outcome.move);
        line.push(lineMove(outcome.move));
        if (outcome.reply) line.push(lineMove(outcome.reply));
        renderLine();
        pad.el.hidden = true;
        pad.display.hidden = true;
        let result: string;
        if (firstAttempt) {
          solvedFirstTry = true;
          // Only the first attempt is recorded; a replay from here is just practice.
          firstAttempt = false;
          const solveMs = record(solvedAt, true, null);
          result = `Solved in ${(solveMs / 1000).toFixed(0)} s${notationErrors ? ` · ${notationErrors} notation error${notationErrors === 1 ? '' : 's'}` : ''}.`;
          if (outcome.alternative) result += ' A different mate than the stored one, which counts.';
        } else {
          result = 'Got it.';
        }
        fill(
          status,
          h('p', { class: 'ok' }, result),
          saveNote,
          h('div', { class: 'actions' }, replayButton('Play again', ''), h('button', { type: 'button', class: 'primary', onclick: () => onNext(solvedFirstTry) }, 'Next')),
        );
        return;
      }
      case 'wrong': {
        misses.set(ply, (misses.get(ply) ?? 0) + 1);
        // The first miss can be taken back once as a slip; it's saved when the solver moves on.
        let slip: HTMLButtonElement | null = null;
        if (firstAttempt) {
          const missedAt = performance.now();
          const uci = outcome.uci;
          const commit = () => {
            session.commitMiss = null;
            record(missedAt, false, uci);
            firstAttempt = false;
          };
          if (slipUsed) {
            commit();
          } else {
            session.commitMiss = commit;
            slip = h('button', { type: 'button', onclick: () => takeBack(ply) }, 'Slip, take it back');
          }
        }
        const wrong = parseUci(outcome.uci);
        cg.setAutoShapes([{ orig: wrong.from as Key, dest: wrong.to as Key, brush: 'red' }]);
        say(`${parsed.move.san} is legal, but not the solution. Play it again from the start.`, 'error');
        pad.el.hidden = true;
        pad.display.hidden = true;
        const again = replayButton('Try again', 'primary');
        fill(status, saveNote, slip ? h('div', { class: 'actions' }, slip, again) : again);
        return;
      }
    }
  }

  /** Saves the first attempt; returns its solve time. Retries on request if the save fails. */
  function record(endedAt: number, correct: boolean, firstWrongMoveUci: string | null): number {
    const solveMs = Math.max(0, Math.round(endedAt - startedAt - pausedMs));
    const attempt: PracticeInput = {
      puzzleId: item.puzzleId,
      attemptedAt: new Date().toISOString(),
      mode,
      correct,
      solveMs,
      firstWrongMoveUci,
      peeks: 0,
      notationErrors,
    };
    const save = async () => {
      fill(saveNote, 'Saving…');
      try {
        await ctx.api.recordPractice(attempt);
        fill(saveNote);
      } catch (e) {
        fill(saveNote, `Not saved: ${ctx.errorText(e)} `, h('button', { type: 'button', onclick: () => void save() }, 'Retry'));
      }
    };
    void save();
    return solveMs;
  }

  void begin(player.start());
}
