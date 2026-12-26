/**
 * The review screen (plan 2.3, spec §6.3): works through the due queue one card
 * at a time on a chessground board. The rules live in player.ts.
 */
import type { Api as Board } from 'chessground/api';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import { Chess, type Move, type Square } from 'chess.js';
import type { Api, DueCard, ReviewInput } from './api.ts';
import { createBoard } from './board.ts';
import { fill, h, type Child } from './dom.ts';
import { cardBack, themeLabels } from './back.ts';
import { Engine } from './engine.ts';
import { explain, type Explanation } from './explain.ts';
import { DEFAULT_THRESHOLDS, grade, GRADE_NAMES, parseUci, Player, solverMoves, type Outcome, type Thresholds } from './player.ts';
import { playSan } from './sound.ts';

export interface ReviewContext {
  api: Api;
  timeZone: string;
  show: (...children: Child[]) => void;
  errorText: (e: unknown) => string;
  home: () => void;
}

/** Pause before the setup move and the opponent's replies, so they're seen. */
const PAUSE_MS = 500;
const ANIMATION_MS = 250;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** State shared by the cards of one review session. */
interface Session {
  /** The board on screen; destroyed before the next one (chessground binds document listeners). */
  board: Board | null;
  /** The latest review's save, awaited before asking for more cards so a just-reviewed card isn't served again. */
  saving: Promise<void>;
  /** Reviews whose save failed: retried before the next load (reviews are online-only, spec §6.3). */
  unsaved: ReviewInput[];
  /** Grading thresholds, from the latest `/api/due` (settings). */
  thresholds: Thresholds;
  /** Stockfish, started with the review so the first miss is explained quickly (plan 2.7); null if it can't run. */
  engine: Engine | null;
  /**
   * A first miss held back while it can still be taken back as a slip (spec §6.3): saves it.
   * Called on Try again, on leaving, and when the app goes to the background.
   */
  commitMiss: (() => void) | null;
}

function startEngine(): Engine | null {
  try {
    return new Engine();
  } catch {
    return null;
  }
}

export async function reviewScreen(outer: ReviewContext): Promise<void> {
  let cards: DueCard[] = [];
  let index = 0;
  let done = 0;
  /** Cards shown in earlier batches of this session, so the count runs on ("11 of 15"). */
  let shownBefore = 0;
  /** Puzzles already shown this session, to say when a batch brings them back. */
  const seen = new Set<number>();
  /** Said above the first card of a later batch. */
  let batchNote: string | null = null;
  /** Cards that can't be played: they stay due, so leave them out of later batches. */
  const skipped = new Set<number>();
  const session: Session = { board: null, saving: Promise.resolve(), unsaved: [], thresholds: DEFAULT_THRESHOLDS, engine: startEngine(), commitMiss: null };
  // Backgrounding (or closing) the app with a miss held back saves it: no slip after that.
  const onHidden = () => {
    if (document.visibilityState === 'hidden') session.commitMiss?.();
  };
  document.addEventListener('visibilitychange', onHidden);
  const dropBoard = () => {
    session.board?.destroy();
    session.board = null;
  };
  const stopEngine = () => {
    session.engine?.destroy();
    session.engine = null;
  };
  const ctx: ReviewContext = {
    ...outer,
    home: async () => {
      if (session.commitMiss) {
        session.commitMiss();
        await session.saving;
      }
      document.removeEventListener('visibilitychange', onHidden);
      const n = session.unsaved.length;
      if (n > 0 && !confirm(`${n} review${n === 1 ? ' is' : 's are'} not saved yet and will be lost. Leave anyway?`)) return;
      dropBoard();
      stopEngine();
      outer.home();
    },
  };

  /** Retries failed saves; true when none are left. */
  async function flushUnsaved(): Promise<boolean> {
    for (const r of [...session.unsaved]) {
      try {
        await ctx.api.review(r);
        const i = session.unsaved.indexOf(r);
        if (i >= 0) session.unsaved.splice(i, 1);
      } catch (e) {
        dropBoard();
        const n = session.unsaved.length;
        ctx.show(
          h('header', { class: 'bar' }, h('button', { type: 'button', onclick: ctx.home }, '‹ Home'), h('h1', {}, 'Review')),
          h('p', { class: 'error' }, `${n} review${n === 1 ? '' : 's'} not saved: ${ctx.errorText(e)}`),
          h('button', { type: 'button', class: 'primary', onclick: () => void next() }, 'Try again'),
        );
        return false;
      }
    }
    return true;
  }

  const loading = h('p', { class: 'note' }, 'Loading…');
  ctx.show(h('header', { class: 'bar' }, h('button', { type: 'button', onclick: ctx.home }, '‹ Home'), h('h1', {}, 'Review')), loading);

  async function load(): Promise<boolean> {
    await session.saving;
    if (!(await flushUnsaved())) return false;
    try {
      const q = await ctx.api.due(ctx.timeZone);
      session.thresholds = {
        easyUnderSec: q.easyUnderSec,
        hardOverSec: q.hardOverSec,
        // A queue from an older Worker has no per-move times.
        easyPerMoveSec: q.easyPerMoveSec ?? DEFAULT_THRESHOLDS.easyPerMoveSec,
        hardPerMoveSec: q.hardPerMoveSec ?? DEFAULT_THRESHOLDS.hardPerMoveSec,
      };
      shownBefore += index;
      cards = q.cards.filter((c) => !skipped.has(c.puzzleId));
      index = 0;
      batchNote = null;
      if (shownBefore > 0 && cards.length > 0) {
        const back = cards.filter((c) => seen.has(c.puzzleId)).length;
        const n = cards.length;
        // Cards looked ahead were due in a few minutes: say so, since they're shown before their time.
        const early = (q.counts.ahead ?? 0) > 0 ? ' (a few minutes early)' : '';
        batchNote =
          back === n
            ? `Second look at ${n === 1 ? 'a card' : `${n} cards`} from earlier${early}.`
            : `${n} more card${n === 1 ? ' is' : 's are'} due${early}.`;
      }
      if (cards.length === 0) finished(q.nextDueAt);
      return cards.length > 0;
    } catch (e) {
      dropBoard();
      ctx.show(
        h('header', { class: 'bar' }, h('button', { type: 'button', onclick: ctx.home }, '‹ Home'), h('h1', {}, 'Review')),
        h('p', { class: 'error' }, ctx.errorText(e)),
        h('button', { type: 'button', onclick: () => void next() }, 'Try again'),
      );
      return false;
    }
  }

  function finished(nextDueAt: string | null) {
    dropBoard();
    stopEngine();
    ctx.show(
      h('header', { class: 'bar' }, h('h1', {}, 'All done')),
      h(
        'section',
        { class: 'card' },
        h('p', {}, done === 0 ? 'Nothing is due right now.' : `You reviewed ${done} card${done === 1 ? '' : 's'}.`),
        h('p', {}, nextDueAt ? `Next card due ${new Date(nextDueAt).toLocaleString()}.` : 'No more cards are scheduled.'),
      ),
      h('button', { type: 'button', class: 'primary', onclick: ctx.home }, 'Home'),
    );
  }

  async function next() {
    if (index >= cards.length && !(await load())) return;
    const card = cards[index++]!;
    seen.add(card.puzzleId);
    dropBoard();
    const note = index === 1 ? batchNote : null;
    playCard(ctx, session, card, `${shownBefore + index} of ${shownBefore + cards.length}`, note, (reviewed) => {
      if (reviewed) {
        done++;
      } else {
        skipped.add(card.puzzleId);
      }
      void next();
    });
  }

  await next();
}

/** `onNext(reviewed)`: false when the card was skipped without a review. Called at most once. */
function playCard(ctx: ReviewContext, session: Session, card: DueCard, progress: string, note: string | null, onNext: (reviewed: boolean) => void) {
  const { puzzle } = card;
  /** A button that moves on once, however often it's tapped. */
  const nextButton = (label: string, reviewed: boolean) => {
    const btn = h('button', { type: 'button', class: 'primary', onclick: () => {
      if (btn.disabled) return;
      btn.disabled = true;
      onNext(reviewed);
    } }, label);
    return btn;
  };
  let player: Player;
  try {
    player = new Player(puzzle);
  } catch (e) {
    ctx.show(
      h('header', { class: 'bar' }, h('button', { type: 'button', onclick: ctx.home }, '‹ Home'), h('span', { class: 'note' }, progress)),
      h('p', { class: 'error' }, `Puzzle ${card.puzzleId} can't be played: ${ctx.errorText(e)}`),
      nextButton('Skip', false),
    );
    return;
  }

  const side = puzzle.userColor === 'white' ? 'White' : 'Black';
  // No goal or themes here: Puzzle Rush doesn't give that hint either.
  const prompt = h('p', { class: 'prompt' }, `${side} to move`);
  const boardEl = h('div', { class: 'board' });
  const promo = h('div', { class: 'promo', hidden: true });
  const status = h('div', { class: 'status', role: 'status' });
  ctx.show(
    h(
      'header',
      { class: 'bar' },
      h('button', { type: 'button', onclick: ctx.home }, '‹ Home'),
      h('span', { class: 'note' }, `${progress}${card.isNew ? ' · new' : ''}${puzzle.rating ? ` · ${puzzle.rating}` : ''}`),
    ),
    note ? h('p', { class: 'note batch-note' }, note) : null,
    prompt,
    h('div', { class: 'board-wrap' }, boardEl, promo),
    status,
  );

  const cg: Board = createBoard(boardEl, {
    fen: puzzle.initialFen,
    orientation: puzzle.userColor,
    turnColor: player.chess.turn() === 'w' ? 'white' : 'black',
    coordinates: true,
    animation: { enabled: true, duration: ANIMATION_MS },
    highlight: { lastMove: true, check: true },
    movable: { free: false, dests: new Map(), showDests: true },
    premovable: { enabled: false },
    draggable: { enabled: true, showGhost: true },
    drawable: { enabled: false },
  });
  session.board = cg;
  /** False once the board was replaced or the user left: stop driving it. */
  const live = () => session.board === cg;

  let startedAt = 0;
  /** The review records the first attempt only; later attempts are practice. */
  let firstAttempt = true;
  /** Whether the graded first attempt solved it; a replay doesn't change the grade. */
  let solvedFirstTry = false;
  /** The slip take-back is spent (once per card). */
  let slipUsed = false;
  /** The last move shown on the board, put back as the highlight after a take-back. */
  let lastShown: Key[] = [];
  /** The first attempt's wrong move, for the card back; `engineEval` once the engine has rated it. */
  let firstWrong: { ply: number; uci: string; engineEval: string | null } | null = null;
  /** Bumped on each attempt, so a late engine result for an earlier miss is dropped. */
  let attempt = 0;
  /** Wrong moves per solution index, across attempts: from the second miss on, the move is shown. */
  const misses = new Map<number, number>();
  const saveNote = h('p', { class: 'note' });
  /** Time spent on the app's own pauses and reply animations after the clock started (spec §6.3). */
  let pausedMs = 0;

  /** Whose turn it is and, if they're in check, that colour: chessground marks the king of the colour named. */
  const checkOf = (chess: Chess) => {
    const turnColor = chess.turn() === 'w' ? ('white' as const) : ('black' as const);
    return { turnColor, check: chess.inCheck() ? turnColor : false };
  };

  /** Show the position after `move` (handles castling, en passant and promotion). */
  function showMove(move: Move) {
    lastShown = [move.from as Key, move.to as Key];
    cg.set({
      fen: move.after,
      lastMove: [move.from as Key, move.to as Key],
      turnColor: move.color === 'w' ? 'black' : 'white',
      check: /[+#]$/.test(move.san),
    });
  }

  function enableInput() {
    const dests = player.dests() as unknown as Map<Key, Key[]>;
    const expected = player.expectedUci;
    if (expected && (misses.get(player.plyIndex) ?? 0) >= 2) {
      const m = parseUci(expected);
      cg.setAutoShapes([{ orig: m.from as Key, dest: m.to as Key, brush: 'green' }]);
      fill(status, h('p', { class: 'note' }, 'Hint: play the green move.'), saveNote);
    } else {
      cg.setAutoShapes([]);
    }
    cg.set({
      turnColor: player.chess.turn() === 'w' ? 'white' : 'black',
      check: player.chess.inCheck(),
      movable: { color: puzzle.userColor, dests, events: { after: onUserMove } },
    });
  }

  function disableInput() {
    cg.set({ movable: { dests: new Map() } });
  }

  async function animate(move: Move) {
    await sleep(PAUSE_MS);
    if (!live()) return;
    cg.move(move.from as Key, move.to as Key);
    await sleep(ANIMATION_MS);
    if (live()) showMove(move);
  }

  /** Auto-plays an opponent reply without counting it against the solver's time. */
  async function reply(move: Move) {
    const t = performance.now();
    await animate(move);
    pausedMs += performance.now() - t;
  }

  function onUserMove(orig: Key, dest: Key) {
    disableInput();
    if (player.isPromotion(orig as Square, dest as Square)) {
      askPromotion(orig, dest);
      return;
    }
    void handle(player.play(`${orig}${dest}`));
  }

  function askPromotion(orig: Key, dest: Key) {
    const color = puzzle.userColor;
    const choose = (piece: string) => {
      promo.hidden = true;
      void handle(player.play(`${orig}${dest}${piece}`));
    };
    const pieces: [string, string][] = [['q', 'queen'], ['r', 'rook'], ['b', 'bishop'], ['n', 'knight']];
    fill(
      promo,
      h('p', {}, 'Promote to'),
      h(
        'div',
        { class: 'promo-row' },
        ...pieces.map(([letter, role]) =>
          h('button', { type: 'button', class: 'promo-piece cg-wrap', ariaLabel: role, onclick: () => choose(letter) }, h('piece' as 'div', { class: `${role} ${color}` })),
        ),
      ),
      h('button', { type: 'button', onclick: () => {
        promo.hidden = true;
        cg.set({ fen: player.chess.fen() });
        enableInput();
      } }, 'Cancel'),
    );
    promo.hidden = false;
  }

  async function handle(outcome: Outcome) {
    switch (outcome.kind) {
      case 'illegal':
        cg.set({ fen: player.chess.fen() });
        enableInput();
        return;
      case 'continue':
        showMove(outcome.move);
        if (outcome.reply) await reply(outcome.reply);
        if (live()) enableInput();
        return;
      case 'solved':
        const solvedAt = performance.now();
        showMove(outcome.move);
        if (outcome.reply) await reply(outcome.reply);
        if (!live()) return;
        cg.setAutoShapes([]);
        // Replaying a solved card is practice: only the first attempt is graded.
        const actions = h('div', { class: 'actions' }, replayButton('Play again', ''), nextButton('Next', true));
        if (firstAttempt) {
          firstAttempt = false;
          solvedFirstTry = true;
          const { solveMs, rating } = record(solvedAt, true, null);
          const how = outcome.alternative ? 'Solved: a different mate than the stored one, which counts.' : 'Solved.';
          fill(status, h('p', { class: 'ok' }, `${how} ${(solveMs / 1000).toFixed(1)} s · ${GRADE_NAMES[rating]}.`), saveNote, actions, back());
        } else {
          const note = solvedFirstTry ? 'Solved again.' : 'Got it. This one still counts as a miss, so it comes back soon.';
          fill(status, h('p', { class: 'ok' }, note), saveNote, actions, back());
        }
        return;
      case 'wrong': {
        const ply = player.plyIndex;
        misses.set(ply, (misses.get(ply) ?? 0) + 1);
        // The first miss can be taken back once as a slip, so it's saved only when the solver
        // moves on (Try again, leaving, backgrounding the app). A second miss is saved at once.
        let slip: HTMLButtonElement | null = null;
        if (firstAttempt) {
          const missedAt = performance.now();
          firstWrong = { ply, uci: outcome.uci, engineEval: null };
          const commit = () => {
            session.commitMiss = null;
            record(missedAt, false, outcome.uci);
            firstAttempt = false;
          };
          if (slipUsed) {
            commit();
          } else {
            session.commitMiss = commit;
            slip = h('button', { type: 'button', onclick: () => takeBack(ply) }, 'Slip, take it back');
          }
        }
        // The wrong move stays on the board (red arrow); the engine's answer is played after it
        // once it's known (explainMiss), so the solver sees what the move runs into.
        const after = new Chess(player.chess.fen());
        const played = after.move(parseUci(outcome.uci));
        cg.set({ fen: played.after, lastMove: [played.from as Key, played.to as Key], ...checkOf(after) });
        cg.setAutoShapes([arrow(played, 'red')]);
        const again = replayButton('Try again', 'primary');
        const why = h('div', { class: 'why' });
        fill(status, h('p', { class: 'error' }, 'Not that one. Play it again from the start.'), why, saveNote, slip ? h('div', { class: 'actions' }, slip, again) : again);
        void explainMiss(why, player.chess.fen(), outcome.uci, outcome.expectedUci, firstWrong?.uci === outcome.uci && firstWrong.ply === ply);
        return;
      }
    }
  }

  /**
   * Asks the engine why `uci` was wrong (plan 2.7) and shows the reason, with a
   * button that plays the refutation out on the board. Quietly says so if the
   * engine can't run. `forBack` also keeps the move's evaluation for the card back.
   */
  async function explainMiss(box: HTMLElement, fenBefore: string, uci: string, expectedUci: string, forBack: boolean) {
    const engine = session.engine;
    if (!engine) return;
    const mine = attempt;
    const current = () => live() && attempt === mine;
    fill(box, h('p', { class: 'note' }, 'Asking the engine why…'));
    let e: Explanation;
    try {
      const afterWrong = await engine.analyse(fenBefore, [uci]);
      if (!current()) return;
      if (!afterWrong) throw new Error('no result');
      const afterBest = await engine.analyse(fenBefore, [expectedUci]);
      if (!current()) return;
      e = explain(fenBefore, uci, afterWrong, afterBest);
    } catch (err) {
      if (current()) fill(box, h('p', { class: 'note' }, `The engine couldn't explain this one (${ctx.errorText(err)}).`));
      return;
    }
    if (forBack && firstWrong) firstWrong.engineEval = e.wrongEval;
    await showAnswer(e, true, current);
    if (!current()) return;
    const show = h('button', { type: 'button', onclick: () => void playLine(e, show) }, 'Show me');
    fill(
      box,
      h('p', { class: 'why-reason' }, e.reason, e.answer ? ` ${e.answer}` : ''),
      h('p', { class: 'note' }, `Engine: this move ${e.wrongEval}${e.bestEval ? ` · solution ${e.bestEval}` : ''}`),
      e.line.length > 2 ? show : null,
    );
  }

  const arrow = (m: { from: string; to: string }, brush: string): DrawShape => ({ orig: m.from as Key, dest: m.to as Key, brush });

  /**
   * The position after the wrong move and the engine's answer to it: the wrong move as a red
   * arrow, the answer as a blue one. `animate` plays the answer in; otherwise it's just set.
   */
  async function showAnswer(e: Explanation, animate: boolean, current: () => boolean) {
    const [wrong, answer] = e.line;
    if (!wrong || !answer || !current()) return;
    if (animate) {
      await sleep(PAUSE_MS);
      if (!current()) return;
      cg.move(answer.from as Key, answer.to as Key);
      await sleep(ANIMATION_MS);
      if (!current()) return;
    }
    const pos = new Chess(answer.fenAfter);
    cg.set({ fen: answer.fenAfter, lastMove: [answer.from as Key, answer.to as Key], ...checkOf(pos) });
    cg.setAutoShapes([arrow(wrong, 'red'), arrow(answer, 'blue')]);
  }

  /** Plays the wrong move and the engine's line after it on the board, then goes back to the answer. */
  async function playLine(e: Explanation, button: HTMLButtonElement) {
    const mine = attempt;
    const current = () => live() && attempt === mine;
    button.disabled = true;
    cg.setAutoShapes([]);
    // From the position before the wrong move, so the whole line plays.
    cg.set({ fen: player.chess.fen(), lastMove: [], ...checkOf(player.chess) });
    for (const m of e.line) {
      await sleep(PAUSE_MS + ANIMATION_MS);
      if (!current()) return;
      cg.set({ fen: m.fenAfter, lastMove: [m.from as Key, m.to as Key], ...checkOf(new Chess(m.fenAfter)) });
      playSan(m.san);
    }
    await sleep(1500);
    if (!current()) return;
    // Back to where the line is shown from: after the wrong move and its answer.
    await showAnswer(e, false, current);
    button.disabled = false;
  }

  /** Starts the card over from the setup move: after a miss, or to play a solved card again. */
  function replayButton(label: string, cls: string) {
    const btn = h('button', { type: 'button', class: cls, onclick: () => {
      if (btn.disabled) return;
      btn.disabled = true;
      void restart();
    } }, label);
    return btn;
  }

  /**
   * The slip take-back (spec §6.3): once per card, the first wrong move is undone as if it
   * hadn't been played. The clock kept running, so the slip still costs its time.
   */
  function takeBack(ply: number) {
    if (!session.commitMiss) return;
    session.commitMiss = null;
    slipUsed = true;
    misses.set(ply, (misses.get(ply) ?? 1) - 1);
    firstWrong = null;
    attempt++;
    session.engine?.stop();
    cg.setAutoShapes([]);
    player.takeBack();
    cg.set({ fen: player.chess.fen(), lastMove: lastShown, ...checkOf(player.chess) });
    fill(status, h('p', { class: 'note' }, 'Taken back. The clock kept running.'), saveNote);
    enableInput();
  }

  async function restart() {
    session.commitMiss?.();
    attempt++;
    session.engine?.stop();
    cg.setAutoShapes([]);
    fill(status, saveNote);
    const setup = player.restart();
    cg.set({ fen: puzzle.initialFen, lastMove: [], check: false, turnColor: setup.color === 'w' ? 'white' : 'black' });
    await animate(setup);
    if (live()) enableInput();
  }

  /**
   * The card back (spec §6.3): Chess.com's annotated line. Tapping a move, or
   * the arrows, shows that position on the board. Null when the PGN can't be read.
   */
  function back(): HTMLElement | null {
    const line = cardBack(puzzle.pgn, puzzle.userColor, firstWrong);
    if (!line) return null;
    const positions = [
      { fen: line.startFen, lastMove: [] as Key[], check: false },
      ...line.moves.map((m) => ({ fen: m.fenAfter, lastMove: [m.from as Key, m.to as Key], check: /[+#]$/.test(m.san) })),
    ];
    let at = positions.length - 1;
    const buttons: HTMLButtonElement[] = [];
    const prev = h('button', { type: 'button', ariaLabel: 'Previous move', onclick: () => go(at - 1) }, '‹');
    const nextMove = h('button', { type: 'button', ariaLabel: 'Next move', onclick: () => go(at + 1) }, '›');
    const start = h('button', { type: 'button', onclick: () => go(0) }, 'Start');
    function mark(i: number) {
      at = i;
      buttons.forEach((b, j) => b.classList.toggle('current', j === i - 1));
      prev.disabled = i === 0;
      nextMove.disabled = i === positions.length - 1;
    }
    function go(i: number) {
      if (!live() || i < 0 || i >= positions.length) return;
      // Going back is silent: no move is played.
      if (i > at) playSan(line!.moves[i - 1]!.san);
      mark(i);
      const pos = positions[i]!;
      cg.setAutoShapes([]);
      cg.set({ fen: pos.fen, lastMove: pos.lastMove, check: pos.check, turnColor: pos.fen.split(' ')[1] === 'w' ? 'white' : 'black' });
    }
    const items = line.moves.map((m, i) => {
      const btn = h('button', { type: 'button', class: 'move', onclick: () => go(i + 1) }, `${m.number} ${m.san}`);
      buttons.push(btn);
      const extra = m.others.map((o) => `${o.san}${o.evalText ? ` ${o.evalText}` : ''}`).join(' · ');
      return h(
        'li',
        { class: m.solver ? 'solver' : 'opponent' },
        h('div', { class: 'move-row' }, btn, m.quality ? h('span', { class: `quality q-${m.quality.toLowerCase().replace(/\s+/g, '-')}` }, m.quality) : null, m.evalText ? h('span', { class: 'eval' }, m.evalText) : null),
        m.yours ? h('p', { class: 'yours' }, `You played ${m.yours.san} ${m.yours.evalText ? `(${m.yours.evalText}${m.yours.engine ? ', engine' : ''})` : '(not rated by Chess.com)'}`) : null,
        extra ? h('p', { class: 'note' }, `Also considered: ${extra}`) : null,
      );
    });
    // The board already shows the end of the line (or the solver's own mate, which is left as it is).
    mark(at);
    const themes = themeLabels(puzzle.chesscomThemes ?? puzzle.themes, puzzle.lichessThemes ?? []);
    return h(
      'section',
      { class: 'card back' },
      h('h2', {}, 'Solution'),
      // Themes only here, after the line is solved: during the puzzle they'd be a hint the Rush doesn't give.
      themes.length > 0 ? h('p', { class: 'themes' }, ...themes.map((label) => h('span', { class: 'theme' }, label))) : null,
      h('ol', { class: 'moves' }, ...items),
      h('div', { class: 'row' }, start, prev, nextMove),
      h('p', { class: 'note' }, 'Notes and evaluations from Chess.com; plus is good for you.'),
    );
  }

  /** Posts the review of the first attempt; returns its solve time and grade. */
  function record(endedAt: number, correct: boolean, firstWrongMoveUci: string | null): { solveMs: number; rating: ReviewInput['rating'] } {
    const solveMs = Math.max(0, Math.round(endedAt - startedAt - pausedMs));
    const rating = grade(correct, solveMs, session.thresholds, solverMoves(card.puzzle.solutionUci));
    const review: ReviewInput = { puzzleId: card.puzzleId, reviewedAt: new Date().toISOString(), rating, solveMs, correct, firstWrongMoveUci };
    const saving = saveNote;

    // A failed save stays in session.unsaved, which is retried before the next batch is loaded
    // (resends are no-ops on the server). There's no offline outbox: reviews are online-only (spec §6.3).
    session.unsaved.push(review);
    const save = async () => {
      fill(saving, 'Saving…');
      try {
        await ctx.api.review(review);
        const i = session.unsaved.indexOf(review);
        if (i >= 0) session.unsaved.splice(i, 1);
        fill(saving, '');
      } catch (e) {
        fill(saving, h('span', { class: 'error' }, `Not saved: ${ctx.errorText(e)} `), h('button', { type: 'button', onclick: () => void (session.saving = save()) }, 'Retry'));
      }
    };
    session.saving = save();
    return { solveMs, rating };
  }

  void (async () => {
    const setup = player.start();
    await animate(setup);
    if (!live()) return;
    startedAt = performance.now();
    enableInput();
  })();
}
