/** Toolbar popup: status, "Open Rematch", "Sync now" (spec §6.1 manual backstop), gap notice. */
import { describeProblem, RELEASES_URL } from './status.ts';
import { getSettings, getState } from './storage.ts';
import type { Message } from './messages.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : 'never');

async function render() {
  const [settings, state, { progress }] = await Promise.all([getSettings(), getState(), chrome.storage.session.get('progress')]);
  const r = state.lastResult;
  $('worker').textContent = settings ? settings.workerUrl : 'not paired';
  $('open-app').hidden = !settings;
  $('last-success').textContent = when(state.lastSuccessAt);
  $('progress').textContent = typeof progress === 'string' ? progress : '';
  $<HTMLButtonElement>('sync').disabled = typeof progress === 'string';

  const summary = r
    ? `Last sync ${when(r.finishedAt)}: ${r.runsIngested.length} new run(s), ${r.puzzlesSent} puzzle page(s)` +
      (r.outboxSize ? `, ${r.outboxSize} run(s) waiting to send` : '') +
      (r.puzzleErrors.length ? `, ${r.puzzleErrors.length} puzzle(s) the Worker couldn't parse` : '')
    : 'No sync yet.';
  $('summary').textContent = summary;

  const problem = $('problem');
  const raw = $<HTMLPreElement>('raw');
  problem.textContent = r?.problem ? describeProblem(r.problem) : '';
  if (r?.problem?.kind === 'extension_too_old') {
    const a = document.createElement('a');
    a.href = RELEASES_URL;
    a.target = '_blank';
    a.textContent = ' Releases';
    problem.append(a);
  }
  if (state.backoffUntil) problem.append(` Automatic syncs resume after ${new Date(state.backoffUntil).toLocaleTimeString()}.`);
  raw.hidden = r?.problem?.kind !== 'breakage';
  raw.textContent = r?.problem?.kind === 'breakage' ? `${r.problem.url} (HTTP ${r.problem.status ?? '-'})\n\n${r.problem.snippet}` : '';

  const gap = $('gap');
  gap.hidden = !state.gap;
  if (state.gap) {
    $('gap-text').textContent =
      `Some runs fell out of Chess.com's recent list before they were captured: the newest stored run is from ${when(state.gap.newestStoredAt)}, ` +
      `the oldest listed one from ${when(state.gap.oldestListedAt)}.`;
  }
}

$('sync').addEventListener('click', async () => {
  const msg: Message = { type: 'sync' };
  await chrome.runtime.sendMessage(msg);
  await render();
});
$('dismiss-gap').addEventListener('click', async () => {
  const msg: Message = { type: 'dismissGap' };
  await chrome.runtime.sendMessage(msg);
  await render();
});
// The Worker serves the review app at its root.
$('open-app').addEventListener('click', async () => {
  const settings = await getSettings();
  if (settings) await chrome.tabs.create({ url: new URL('/', settings.workerUrl).href });
  window.close();
});
$('options').addEventListener('click', () => void chrome.runtime.openOptionsPage());

chrome.storage.onChanged.addListener(() => void render());
void render();
