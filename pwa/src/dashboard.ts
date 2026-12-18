/**
 * The theme dashboard (plan 3.2, spec §6.3): miss rate by theme from Rush runs,
 * cards due by theme, and a weekly trend, from `GET /api/stats`.
 */
import type { Api, Stats, ThemeStats } from './api.ts';
import { fill, h, type Child } from './dom.ts';
import { direction, groups, homeWeakest, missedOf, pct, trendBars, weekLabel } from './statsView.ts';

export interface DashboardContext {
  api: Api;
  timeZone: string;
  show: (...children: Child[]) => void;
  errorText: (e: unknown) => string;
  home: () => void;
}

const SVG = 'http://www.w3.org/2000/svg';

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, ...children: Node[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...children);
  return el;
}

/** A horizontal bar for a miss rate. The width is set from script, which the CSP allows (no style attribute in markup). */
function meter(rate: number | null): HTMLElement {
  const fillEl = h('div', { class: 'meter-fill' });
  fillEl.style.width = `${Math.round((rate ?? 0) * 100)}%`;
  return h('div', { class: 'meter', role: 'presentation' }, fillEl);
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function cardsLine(t: ThemeStats): string | null {
  if (t.cards === 0) return null;
  const parts = [`${plural(t.cards, 'card')}, ${t.due} due`];
  if (t.reviews.count > 0) parts.push(`reviews ${t.reviews.correct} of ${t.reviews.count} right`);
  return parts.join(' · ');
}

function recentLine(t: ThemeStats, days: number): string | null {
  if (t.recent.seen === 0) return `Not seen in the last ${days} days.`;
  const d = direction(t);
  const verdict = d === 'better' ? ', better' : d === 'worse' ? ', worse' : d === 'same' ? ', about the same' : '';
  return `Last ${days} days: ${missedOf(t.recent)} (${pct(t.recent)})${verdict}.`;
}

/** "57% of your misses", or null when there's nothing to share out. */
function shareText(t: ThemeStats): string | null {
  if (t.missShare === undefined || t.missShare === null || t.missed === 0) return null;
  return `${Math.round(t.missShare * 100)}% of your misses`;
}

function themeRow(t: ThemeStats, days: number): HTMLElement {
  const d = direction(t);
  return h(
    'li',
    { class: 'theme-row' },
    h('div', { class: 'theme-head' }, h('span', { class: 'theme-name' }, t.label), h('span', { class: `theme-rate${d ? ` ${d}` : ''}` }, pct(t))),
    meter(t.missRate),
    h('p', { class: 'note' }, `${missedOf(t)}${shareText(t) ? ` · ${shareText(t)}` : ''}. ${recentLine(t, days) ?? ''}`),
    cardsLine(t) ? h('p', { class: 'note' }, cardsLine(t)) : null,
  );
}

function compactRow(t: ThemeStats): HTMLElement {
  const extra = cardsLine(t);
  const share = shareText(t);
  return h('li', { class: 'theme-compact' }, h('span', { class: 'theme-name' }, t.label), h('span', { class: 'note' }, `${missedOf(t)}${share ? ` · ${share}` : ''}${extra ? ` · ${extra}` : ''}`));
}

function trendChart(s: Stats): HTMLElement {
  const bars = trendBars(s);
  const W = 300;
  const H = 80;
  const gap = 4;
  const bw = (W - gap * (bars.length - 1)) / bars.length;
  const chart = svg(
    'svg',
    { viewBox: `0 0 ${W} ${H}`, class: 'trend', role: 'img', 'aria-label': 'Miss rate by week' },
    ...bars.map((b, i) => {
      const w = s.trend[i]!;
      const x = i * (bw + gap);
      const height = b === null ? 2 : Math.max(2, b * (H - 4));
      const rect = svg('rect', { x, y: H - height, width: bw, height, rx: 2, class: b === null ? 'bar empty' : 'bar' });
      rect.append(svg('title', {}, document.createTextNode(`Week of ${weekLabel(w.weekStart)}: ${w.seen === 0 ? 'no runs' : `${missedOf(w)} (${pct(w)})`}`)));
      return rect;
    }),
  );
  const first = s.trend[0]!;
  const last = s.trend.at(-1)!;
  return h(
    'div',
    {},
    chart,
    h('div', { class: 'trend-axis note' }, h('span', {}, weekLabel(first.weekStart)), h('span', {}, 'this week')),
    h(
      'p',
      { class: 'note' },
      last.seen === 0 ? 'No runs this week yet.' : `This week: ${missedOf(last)} (${pct(last)}) in ${plural(last.runs, 'run')}.`,
      last.reviews > 0 ? ` ${plural(last.reviews, 'review')} in the app, ${last.reviewsCorrect} right.` : '',
    ),
  );
}

function render(ctx: DashboardContext, s: Stats): Child[] {
  const g = groups(s);
  const anyTrend = s.trend.some((w) => w.seen > 0);
  return [
    h(
      'section',
      { class: 'card' },
      h('h2', {}, 'Overall'),
      h('p', { class: 'big' }, pct(s.totals)),
      h('p', {}, `${missedOf(s.totals)} in ${plural(s.totals.runs, 'run')}. ${plural(s.totals.cards, 'card')}, ${s.totals.due} due now.`),
      s.totals.untaggedSeen > 0
        ? h('p', { class: 'note' }, `${plural(s.totals.untaggedSeen, 'puzzle')} seen ${s.totals.untaggedSeen === 1 ? 'has' : 'have'} no themes yet: the extension hasn't fetched ${s.totals.untaggedSeen === 1 ? 'its page' : 'their pages'}.`)
        : null,
      s.totals.pendingRuns
        ? h(
            'p',
            { class: 'note' },
            `Theme rates count ${s.totals.themedRuns ?? 0} of ${plural(s.totals.runs, 'run')}: ${s.totals.pendingRuns} ${s.totals.pendingRuns === 1 ? 'is' : 'are'} still waiting for puzzle pages, and counting only ${s.totals.pendingRuns === 1 ? 'its' : 'their'} misses would make every theme look worse.`,
          )
        : null,
    ),
    h('section', { class: 'card' }, h('h2', {}, `Last ${s.trend.length} weeks`), anyTrend ? trendChart(s) : h('p', { class: 'note' }, `No runs in the last ${s.trend.length} weeks.`)),
    h(
      'section',
      { class: 'card' },
      h('h2', {}, 'Weakest themes'),
      g.weakest.length > 0
        ? h('ol', { class: 'theme-list' }, ...g.weakest.map((t) => themeRow(t, s.recentDays)))
        : h(
            'p',
            { class: 'note' },
            `No theme seen ${s.minSeen} times yet. They fill in as you play more runs${s.totals.pendingRuns ? ' and the extension fetches their puzzle pages' : ''}.`,
          ),
      h(
        'p',
        { class: 'note' },
        `Themes seen at least ${s.minSeen} times in Puzzle Rush, most missed first. The percentage is how often you miss a puzzle with that theme; "of your misses" is how many of all your misses had it (a puzzle can have several themes, so those add up to more than 100%). Chess.com's themes and the Lichess tagger's, each puzzle counted once.`,
      ),
    ),
    g.thin.length > 0
      ? h(
          'details',
          { class: 'card' },
          h('summary', {}, `Not enough data yet (${g.thin.length})`),
          h('p', { class: 'note' }, `Seen fewer than ${s.minSeen} times.`),
          h('ul', { class: 'theme-list' }, ...g.thin.map(compactRow)),
        )
      : null,
    g.traits.length > 0
      ? h(
          'details',
          { class: 'card' },
          h('summary', {}, `Puzzle length and evaluation (${g.traits.length})`),
          h('p', { class: 'note' }, 'Lichess tags about the puzzle rather than the tactic: how long it is, how big the win.'),
          h('ul', { class: 'theme-list' }, ...g.traits.map(compactRow)),
        )
      : null,
    h('button', { type: 'button', onclick: ctx.home }, 'Home'),
  ];
}

export async function dashboardScreen(ctx: DashboardContext): Promise<void> {
  const header = () => h('header', { class: 'bar' }, h('button', { type: 'button', onclick: ctx.home }, '‹ Home'), h('h1', {}, 'Themes'));
  const body = h('div', {}, h('p', { class: 'note' }, 'Loading…'));
  ctx.show(header(), body);
  try {
    fill(body, ...render(ctx, await ctx.api.stats(ctx.timeZone)));
  } catch (e) {
    fill(body, h('p', { class: 'error' }, ctx.errorText(e)), h('button', { type: 'button', onclick: () => void dashboardScreen(ctx) }, 'Try again'));
  }
}

/** The home screen's card: the three weakest themes, and the way in. */
export function themesCard(ctx: DashboardContext): HTMLElement {
  const box = h('section', { class: 'card' }, h('h2', {}, 'Themes'), h('p', { class: 'note' }, 'Loading…'));
  const open = () => h('button', { type: 'button', onclick: () => void dashboardScreen(ctx) }, 'All themes');
  void ctx.api.stats(ctx.timeZone).then(
    (s) => {
      const top = homeWeakest(s);
      fill(
        box,
        h('h2', {}, 'Themes'),
        top.length > 0
          ? h('ol', { class: 'theme-list' }, ...top.map((t) => h('li', { class: 'theme-compact' }, h('span', { class: 'theme-name' }, t.label), h('span', {}, `${pct(t)} missed`))))
          : h('p', { class: 'note' }, `Your weakest themes show here once a theme has been seen ${s.minSeen} times.`),
        open(),
      );
    },
    (e: unknown) => fill(box, h('h2', {}, 'Themes'), h('p', { class: 'error' }, ctx.errorText(e)), open()),
  );
  return box;
}
