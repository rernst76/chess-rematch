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
import type { DrillKind, DrillScore, DrillScores, PracticePuzzle, Side, SideRounds } from './api.ts';
import { fill, h, type Child } from './dom.ts';
import { isLight, moveTypes, playPosition, randomSquare, refusal, sideSummaries, timings, tryableDests, withRound, type PlayPosition } from './drills.ts';
import { squarePad } from './keypad.ts';
import type { PracticeContext } from './practice.ts';

const DRILLS: { kind: DrillKind; name: string; about: string }[] = [
  { kind: 'moves', name: 'Play the move', about: 'Read a move and play it on the board, in positions from your own puzzles. You play one colour all round.' },
  { kind: 'find', name: 'Find the square', about: 'Read a square and tap it.' },
  { kind: 'name', name: 'Name the square', about: 'See a square and type its name.' },
  { kind: 'colour', name: 'Square colour', about: 'Light or dark? No board.' },
];

const ROUND_MS = 30_000;
/** How long a right answer shows, and in the square drills the correction after a wrong one. The clock runs on. */
const RIGHT_MS = 200;
const WRONG_MS = 1100;
const EMPTY_FEN = '8/8/8/8/8/8/8/8';

const SIDE_NAMES: Record<Side, string> = { white: 'White', black: 'Black' };

const scoreText = (s: DrillScore) => `${s.correct} of ${s.total}`;

export async function drillsScreen(outer: PracticeContext): Promise<void> {
  let left = false;
  /** Stops whatever round is running. */
  let stop: (() => void) | null = null;
  let scores: DrillScores = {};
  let puzzles: PracticePuzzle[] | null = null;
  /** Right answers in Play the move since the drills were opened: one round is too few to average. */
  const answered: { types: string[]; ms: number }[] = [];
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
          sidesLine(s?.sides),
          h('button', { type: 'button', class: 'primary', onclick: () => void start(d.kind) }, 'Start'),
        );
      }),
    );
  }

  async function start(kind: DrillKind) {
    halt();
    const { name } = DRILLS.find((d) => d.kind === kind)!;
    if (kind === 'moves' && !puzzles) {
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
    if (kind === 'moves' && puzzles!.length === 0) {
      puzzles = null;
      menu(h('p', { class: 'warn' }, 'No positions to play yet. They come from your captured puzzles, and cards due today are kept back until tomorrow.'));
      return;
    }
    round(kind, name);
  }

  function round(kind: DrillKind, name: string) {
    const orientation: Side = (scores[kind]?.rounds ?? 0) % 2 === 0 ? 'white' : 'black';
    const sideName = SIDE_NAMES[orientation];
    let correct = 0;
    let total = 0;
    let over = false;
    /** Showing the last answer: input is ignored. */
    let busy = true;
    let answer: (given: string) => void = () => {};
    let resume: () => void = () => {};
    let feedback: ReturnType<typeof setTimeout> | undefined;
    // The clock, stopped while a correction waits for a tap (and, in Play the move, until Start).
    let ranMs = 0;
    let runningSince: number | null = null;
    const elapsed = () => ranMs + (runningSince === null ? 0 : performance.now() - runningSince);
    const pause = () => {
      ranMs = elapsed();
      runningSince = null;
    };
    const run = () => (runningSince ??= performance.now());

    const prompt = h('p', { class: 'drill-prompt', ariaLive: 'polite' });
    const message = h('p', { class: 'entry-msg', role: 'status' });
    const clock = h('span', { class: 'note' });
    const barFill = h('div', { class: 'meter-fill drill-time' });
    /** Start, then Continue after a correction (Play the move only). */
    const go = h('button', { type: 'button', class: 'primary', hidden: true });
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
      header('Drills', () => menu(), kind === 'colour' ? h('span', { class: 'note' }, name) : h('strong', {}, `You’re ${sideName}`), clock),
      h('div', { class: 'meter' }, barFill),
      prompt,
      boardEl ? h('div', { class: 'board-wrap practice-board drill-board' }, boardEl) : null,
      message,
      go,
      pad ? h('p', { class: 'line' }, pad.display) : null,
      pad?.el ?? colours,
    );

    let cg: Board | null = null;
    if (boardEl) {
      cg = Chessground(boardEl, {
        fen: EMPTY_FEN,
        orientation,
        coordinates: false,
        viewOnly: kind !== 'moves',
        animation: { enabled: false },
        highlight: { lastMove: true, check: true },
        drawable: { enabled: false },
        premovable: { enabled: false },
        // No dots for legal squares: reading the target is the exercise.
        movable: { free: false, color: orientation, showDests: false, events: { after: (from, to) => answer(from + to) } },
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
      if (right || kind !== 'moves') {
        feedback = setTimeout(ask, right ? RIGHT_MS : WRONG_MS);
        return;
      }
      pause();
      waitForTap('Continue');
    };

    let square: string | null = null;
    const ask = () => {
      if (over) return;
      message.textContent = '';
      busy = false;
      if (kind === 'moves') return askMove();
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

    let position: PlayPosition | null = null;
    let asked = 0;
    let lastPuzzle: number | null = null;

    /** Shows the button and holds the round until it, or the board, is tapped. */
    function waitForTap(label: string) {
      const next = () => {
        if (over || go.hidden) return;
        go.hidden = true;
        run();
        ask();
      };
      go.textContent = label;
      go.onclick = next;
      go.hidden = false;
      resume = next;
    }

    if (kind === 'moves' && boardEl) {
      // A tap that began while waiting; the one that made the wrong move must not dismiss its correction.
      let tapped = false;
      boardEl.addEventListener('pointerdown', (e) => {
        tapped = !go.hidden;
        if (tapped || busy || over || cg!.state.selected) return;
        const key = cg!.getKeyAtDomPos([e.clientX, e.clientY]);
        const piece = key && cg!.state.pieces.get(key);
        if (piece && piece.color !== orientation) say(`You’re ${sideName} this round.`);
      });
      boardEl.addEventListener('pointerup', () => {
        if (tapped) resume();
        tapped = false;
      });
    }
    const say = (text: string) => {
      message.className = 'entry-msg note';
      message.textContent = text;
    };

    const askMove = () => {
      const fresh = !position || asked >= position.moves.length;
      if (fresh) {
        const got = nextPosition(puzzles!, orientation, lastPuzzle);
        if (!got) {
          menu(h('p', { class: 'error' }, 'No playable position found in your puzzles.'));
          return;
        }
        position = got.position;
        lastPuzzle = got.puzzleId;
        asked = 0;
      }
      const q = position!;
      const move = q.moves[asked++]!;
      const askedAt = elapsed();
      prompt.textContent = move.san;
      const place = (movable: boolean) =>
        cg!.set({
          fen: q.fen,
          turnColor: q.turn,
          lastMove: [],
          check: q.inCheck ? q.turn : false,
          movable: { dests: movable ? (tryableDests(q.fen) as Map<Key, Key[]>) : new Map() },
        });
      cg!.setAutoShapes([]);
      cg!.selectSquare(null);
      place(true);
      answer = (given) => {
        if (busy || over) return;
        const from = given.slice(0, 2);
        const to = given.slice(2);
        const refused = refusal(q.fen, from, to);
        if (refused) {
          place(true);
          say(refused);
          return;
        }
        // A promotion is judged by its squares; the piece isn't asked.
        const right = given === move.from + move.to;
        // The first move in a position includes scanning the board, so it isn't timed.
        if (right && !fresh) answered.push({ types: moveTypes(move), ms: elapsed() - askedAt });
        if (!right) {
          place(false);
          cg!.setAutoShapes([
            { orig: from as Key, dest: to as Key, brush: 'red' },
            { orig: move.from as Key, dest: move.to as Key, brush: 'green' },
          ]);
        }
        judge(right, `You played ${from} to ${to}. ${move.san} is ${move.from} to ${move.to}.`);
      };
    };

    const tick = () => {
      const remaining = Math.max(0, ROUND_MS - elapsed());
      clock.textContent = `${Math.ceil(remaining / 1000)} s · ${correct} right`;
      barFill.style.width = `${(remaining / ROUND_MS) * 100}%`;
      if (remaining === 0) {
        halt();
        finish(kind, name, kind === 'colour' ? null : orientation, correct, total);
      }
    };
    const timer = setInterval(tick, 100);
    if (kind === 'moves') {
      // The pieces stay hidden until Start, so scanning them is on the clock.
      prompt.textContent = `You’re ${sideName}`;
      message.className = 'entry-msg note';
      message.textContent = 'You move the pieces nearest you all round.';
      waitForTap('Start');
    } else {
      run();
      ask();
    }
    tick();
  }

  function finish(kind: DrillKind, name: string, side: Side | null, correct: number, total: number) {
    const saveNote = h('p', { class: 'note' });
    const before = scores[kind];
    const result: DrillScore = { finishedAt: new Date().toISOString(), correct, total, ms: ROUND_MS };
    const best = !before?.best || correct > before.best.correct;
    const sides = side && total > 0 ? withRound(before?.sides, side, result) : before?.sides;
    outer.show(
      header('Drills', () => menu(), h('h1', {}, name)),
      h('p', { class: 'big' }, `${correct} of ${total}${side ? ` as ${SIDE_NAMES[side]}` : ''}`),
      h('p', {}, total === 0 ? 'No answers, so this round isn’t counted.' : !before?.best ? 'Your first round.' : best ? `A new best. It was ${scoreText(before.best)}.` : `Your best is ${scoreText(before.best)}.`),
      side ? sidesCard(sides) : null,
      kind === 'moves' && answered.length > 0 ? timingList(timings(answered)) : null,
      saveNote,
      h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => menu() }, 'Other drills'), h('button', { type: 'button', class: 'primary', onclick: () => void start(kind) }, 'Again')),
    );
    if (total === 0) return;
    scores[kind] = { last: result, best: best ? result : before!.best, rounds: (before?.rounds ?? 0) + 1, ...(sides ? { sides } : {}) };
    const save = async () => {
      fill(saveNote, 'Saving…');
      try {
        await outer.api.recordDrill({ kind, side, ...result });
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

/** A position with `side` to move from a random puzzle other than `last`, skipping any with nothing to ask or that can't be played. */
function nextPosition(puzzles: PracticePuzzle[], side: Side, last: number | null): { puzzleId: number; position: PlayPosition } | null {
  for (let tries = 0; tries < 30; tries++) {
    const p = puzzles[Math.floor(Math.random() * puzzles.length)]!;
    if (p.puzzleId === last && puzzles.length > 1) continue;
    try {
      const position = playPosition(p.puzzle, side);
      if (position) return { puzzleId: p.puzzleId, position };
    } catch {
      // A malformed puzzle: try another.
    }
  }
  return null;
}

const sideText = (s: { perRound: number; accuracy: number }) => `${s.perRound.toFixed(1)} right, ${Math.round(s.accuracy * 100)}%`;

/** One line for the menu: how the recent rounds went as White and as Black. */
function sidesLine(sides: SideRounds | undefined): HTMLElement | null {
  const rows = sideSummaries(sides);
  return rows.length > 0 ? h('p', { class: 'note' }, rows.map((s) => `${SIDE_NAMES[s.side]} ${sideText(s)}`).join(' · ')) : null;
}

function sidesCard(sides: SideRounds | undefined): HTMLElement | null {
  const rows = sideSummaries(sides);
  if (rows.length === 0) return null;
  return h(
    'section',
    { class: 'card' },
    h('h2', {}, 'White and Black'),
    h('p', { class: 'note' }, 'Right answers per round and accuracy, over your last 10 rounds as each colour.'),
    ...rows.map((s) => h('div', { class: 'theme-compact' }, h('span', {}, `${SIDE_NAMES[s.side]} (${s.rounds})`), h('span', {}, sideText(s)))),
  );
}

function timingList(rows: ReturnType<typeof timings>): HTMLElement {
  return h(
    'section',
    { class: 'card' },
    h('h2', {}, 'Your time per move'),
    h('p', { class: 'note' }, 'Right answers since you opened the drills, slowest first. The first move in each new position isn’t timed.'),
    ...rows.map((r) => h('div', { class: 'theme-compact' }, h('span', {}, `${r.type} (${r.count})`), h('span', {}, `${(r.averageMs / 1000).toFixed(1)} s`))),
  );
}
