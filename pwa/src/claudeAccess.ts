/**
 * Settings → Claude access (spec §6.6): make, replace or turn off the
 * read-only key for Claude's connector, and choose whether Claude may look up
 * puzzles. The key is shown once, when it's made.
 */
import type { Api, ReadKeyStatus } from './api.ts';
import { fill, h, type Child } from './dom.ts';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : 'never');

export function claudeAccessCard(api: Api, errorText: (e: unknown) => string): HTMLElement {
  const body = h('div', {}, h('p', { class: 'note' }, 'Loading…'));
  const status = h('p', { role: 'status' });
  const card = h(
    'section',
    { class: 'card' },
    h('h2', {}, 'Claude access'),
    h('p', { class: 'note' }, 'Ask Claude about your reviews, themes and practice. Claude gets its own key, which can read but never change anything. What it looks up becomes part of your conversation with Claude.'),
    body,
    status,
  );

  const attempt = async (work: () => Promise<void>) => {
    status.className = '';
    status.textContent = '';
    try {
      await work();
    } catch (e) {
      status.className = 'error';
      status.textContent = errorText(e);
    }
  };

  const copyable = (label: string, value: string): Child[] => {
    const code = h('code', { class: 'secret' }, value);
    const copy = h('button', { type: 'button', onclick: async () => {
      try {
        await navigator.clipboard.writeText(value);
        copy.textContent = 'Copied';
      } catch {
        copy.textContent = "Couldn't copy: select it above";
      }
    } }, `Copy ${label.toLowerCase()}`);
    return [h('p', {}, label), code, copy];
  };

  const toggle = (label: string, note: string, checked: boolean, onChange?: (on: boolean) => Promise<void>) => {
    const box = h('input', { type: 'checkbox' });
    box.checked = checked;
    if (onChange) {
      box.onchange = async () => {
        box.disabled = true;
        await onChange(box.checked);
        box.disabled = false;
      };
    }
    const el = h(
      'div',
      {},
      h('label', { class: 'switch' }, box, label),
      h('p', { class: 'note' }, note),
    );
    return { box, el };
  };

  const puzzleSwitch = (checked: boolean, onChange?: (on: boolean) => Promise<void>) =>
    toggle('Let Claude see puzzles', 'Lets Claude look up one puzzle at a time, with its solution and your wrong moves. Off, it sees only results and themes.', checked, onChange);

  function render(s: ReadKeyStatus, key: string | null = null) {
    if (!s.active) {
      const puzzles = puzzleSwitch(false);
      const create: HTMLButtonElement = h('button', { type: 'button', onclick: () => void make({ puzzles: puzzles.box.checked }, create) }, 'Create key');
      fill(body, puzzles.el, create);
      return;
    }
    const saved = (text: string) => {
      status.className = 'ok';
      status.textContent = text;
    };
    const puzzles = puzzleSwitch(s.puzzles, async (on) => {
      await attempt(async () => {
        await api.updateReadKey({ puzzles: on });
        saved('Saved.');
      });
      if (status.className === 'error') puzzles.box.checked = !on;
    });
    const engine = toggle(
      'Let Claude use a chess engine',
      'Runs Stockfish on your server, so Claude can check a line instead of guessing. Needs Cloudflare’s paid Workers plan. Turning it on tests it first.',
      s.engine,
      async (on) => {
        await attempt(async () => {
          if (on) {
            status.className = 'note';
            status.textContent = 'Testing the engine on your server…';
            try {
              await api.testEngine();
            } catch (e) {
              throw new Error(`The engine didn’t run on your server, so it stays off. On Cloudflare’s free plan that’s expected: it allows too little computing time. (${errorText(e)})`);
            }
          }
          await api.updateReadKey({ engine: on });
          saved(on ? 'The engine works and is on.' : 'Saved.');
        });
        if (status.className === 'error') engine.box.checked = !on;
      },
    );
    const replace: HTMLButtonElement = h('button', { type: 'button', onclick: () => {
      if (confirm('Make a new key? The current one stops working at once, so Claude needs the new one.')) void make({ puzzles: puzzles.box.checked, engine: engine.box.checked }, replace);
    } }, 'New key');
    const off = h('button', { type: 'button', class: 'danger', onclick: () => {
      if (!confirm('Turn off Claude access? The key stops working at once.')) return;
      void attempt(async () => render(await api.deleteReadKey()));
    } }, 'Turn off');
    fill(
      body,
      ...(key
        ? [
            h('p', { class: 'warn' }, 'Copy the key now. It isn’t shown again.'),
            ...copyable('Address', `${location.origin}/mcp`),
            ...copyable('Key', key),
            h('p', { class: 'note' }, 'On claude.ai, open Customize → Connectors and add a custom connector. Paste the address, choose an API key sent as Authorization: Bearer, and paste the key.'),
          ]
        : [h('p', { class: 'note' }, `On since ${when(s.createdAt)}. Last used: ${when(s.lastUsedAt)}. Address: ${location.origin}/mcp`)]),
      puzzles.el,
      engine.el,
      h('div', { class: 'row' }, replace, off),
    );
  }

  const make = (options: { puzzles: boolean; engine?: boolean }, button: HTMLButtonElement) => {
    button.disabled = true;
    return attempt(async () => {
      const made = await api.createReadKey(options);
      render(made.status, made.key);
    }).finally(() => (button.disabled = false));
  };

  void attempt(async () => render(await api.readKey())).then(() => {
    if (status.className === 'error') fill(body);
  });
  return card;
}
