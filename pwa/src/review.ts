/**
 * The review screen (plan 2.3, spec §6.3): works through the due queue one card
 * at a time on a chessground board. The rules live in player.ts.
 */
import { Chessground } from 'chessground';
import type { Api as Board } from 'chessground/api';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import type { Move, Square } from 'chess.js';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.brown.css';
import 'chessground/assets/chessground.cburnett.css';
import type { Api, DueCard } from './api.ts';
import { fill, h, type Child } from './dom.ts';
import { grade, parseUci, Player, type Outcome } from './player.ts';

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

/** "WinMaterialQueen" → "Win material queen". */
export function goalText(goal: string | null): string | null {
  if (!goal) return null;
  const words = goal.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export async function reviewScreen(ctx: ReviewContext): Promise<void> {
  let cards: DueCard[] = [];
  let index = 0;
  let done = 0;

  const loading = h('p', { class: 'note' }, 'Loading…');
  ctx.show(h('header', { class: 'bar' }, h('button', { type: 'button', onclick: ctx.home }, '‹ Home'), h('h1', {}, 'Review')), loading);

  async function load(): Promise<boolean> {
    try {
      const q = await ctx.api.due(ctx.timeZone);
      cards = q.cards;
      index = 0;
      if (cards.length === 0) finished(q.nextDueAt);
      return cards.length > 0;
    } catch (e) {
      ctx.show(
        h('header', { class: 'bar' }, h('button', { type: 'button', onclick: ctx.home }, '‹ Home'), h('h1', {}, 'Review')),
        h('p', { class: 'error' }, ctx.errorText(e)),
        h('button', { type: 'button', onclick: () => void reviewScreen(ctx) }, 'Try again'),
      );
      return false;
    }
  }

  function finished(nextDueAt: string | null) {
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
    playCard(ctx, card, `${index} of ${cards.length}`, () => {
      done++;
      void next();
    });
  }

  await next();
}

function playCard(ctx: ReviewContext, card: DueCard, progress: string, onNext: () => void) {
  const { puzzle } = card;
  let player: Player;
  try {
    player = new Player(puzzle);
  } catch (e) {
    ctx.show(
      h('header', { class: 'bar' }, h('button', { type: 'button', onclick: ctx.home }, '‹ Home'), h('span', { class: 'note' }, progress)),
      h('p', { class: 'error' }, `Puzzle ${card.puzzleId} can't be played: ${ctx.errorText(e)}`),
      h('button', { type: 'button', class: 'primary', onclick: onNext }, 'Skip'),
    );
    return;
  }

  const side = puzzle.userColor === 'white' ? 'White' : 'Black';
  const prompt = h('p', { class: 'prompt' }, `${side} to move`, goalText(puzzle.goal) ? ` · ${goalText(puzzle.goal)}` : '');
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
    prompt,
    h('div', { class: 'board-wrap' }, boardEl, promo),
    status,
  );

  const cg: Board = Chessground(boardEl, {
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

  let startedAt = 0;

  /** Show the position after `move` (handles castling, en passant and promotion). */
  function showMove(move: Move) {
    cg.set({
      fen: move.after,
      lastMove: [move.from as Key, move.to as Key],
      turnColor: move.color === 'w' ? 'black' : 'white',
      check: /[+#]$/.test(move.san),
    });
  }

  function enableInput() {
    const dests = player.dests() as unknown as Map<Key, Key[]>;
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
    cg.move(move.from as Key, move.to as Key);
    await sleep(ANIMATION_MS);
    showMove(move);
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
        if (outcome.reply) await animate(outcome.reply);
        enableInput();
        return;
      case 'solved':
        showMove(outcome.move);
        if (outcome.reply) await animate(outcome.reply);
        finish(true, null, outcome.alternative ? 'Solved: a different mate than the stored one, which counts.' : 'Solved.');
        return;
      case 'wrong': {
        const wrong = parseUci(outcome.uci);
        const right = parseUci(outcome.expectedUci);
        cg.set({ fen: player.chess.fen(), check: player.chess.inCheck() });
        const shapes: DrawShape[] = [
          { orig: wrong.from as Key, dest: wrong.to as Key, brush: 'red' },
          { orig: right.from as Key, dest: right.to as Key, brush: 'green' },
        ];
        cg.setAutoShapes(shapes);
        finish(false, outcome.uci, `Not that one. The move was ${sanOf(outcome.expectedUci)} (green).`);
        return;
      }
    }
  }

  function sanOf(uci: string): string {
    try {
      const m = player.chess.move(parseUci(uci));
      player.chess.undo();
      return m.san;
    } catch {
      return uci;
    }
  }

  function finish(correct: boolean, firstWrongMoveUci: string | null, message: string) {
    const solveMs = Math.max(0, Math.round(performance.now() - startedAt));
    const review = { puzzleId: card.puzzleId, reviewedAt: new Date().toISOString(), rating: grade(correct), solveMs, correct, firstWrongMoveUci };
    const saving = h('p', { class: 'note' }, 'Saving…');
    const nextBtn = h('button', { type: 'button', class: 'primary', onclick: onNext }, 'Next');
    fill(status, h('p', { class: correct ? 'ok' : 'error' }, message, correct ? ` ${(solveMs / 1000).toFixed(1)} s.` : ''), saving, nextBtn);
    nextBtn.focus();

    const save = async () => {
      fill(saving, 'Saving…');
      try {
        await ctx.api.review(review);
        fill(saving, '');
      } catch (e) {
        // 2.5 adds an offline outbox; until then, offer a retry (resends are no-ops on the server).
        fill(saving, h('span', { class: 'error' }, `Not saved: ${ctx.errorText(e)} `), h('button', { type: 'button', onclick: () => void save() }, 'Retry'));
      }
    };
    void save();
  }

  void (async () => {
    const setup = player.start();
    await animate(setup);
    startedAt = performance.now();
    enableInput();
  })();
}
