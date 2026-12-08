/** Options page: Worker URL + pairing code (spec §3 "Pairing"). */
import { getSettings, setSettings } from './storage.ts';
import { normalizeWorkerUrl, originPattern } from './worker-url.ts';
import type { Message } from './messages.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const urlInput = $<HTMLInputElement>('worker-url');
const secretInput = $<HTMLInputElement>('secret');
const reveal = $<HTMLButtonElement>('reveal');
const status = $<HTMLParagraphElement>('status');

function say(text: string, ok = false) {
  status.textContent = text;
  status.className = ok ? 'ok' : 'error';
}

async function load() {
  const settings = await getSettings();
  if (settings) {
    urlInput.value = settings.workerUrl;
    secretInput.value = settings.secret;
  }
}

// There is no recovery route (spec §3): the stored code is the owner's backup.
reveal.addEventListener('click', () => {
  const hidden = secretInput.type === 'password';
  secretInput.type = hidden ? 'text' : 'password';
  reveal.textContent = hidden ? 'Hide' : 'Show';
});

$<HTMLFormElement>('form').addEventListener('submit', (event) => {
  event.preventDefault();
  const workerUrl = normalizeWorkerUrl(urlInput.value);
  const secret = secretInput.value.trim();
  if (!workerUrl) return say('Enter your Worker URL, e.g. https://rematch.example.workers.dev (https only).');
  if (!secret) return say('Enter the pairing code from your Worker\'s setup page.');
  // permissions.request must be called straight from the click, before any await.
  chrome.permissions.request({ origins: [originPattern(workerUrl)] }).then(
    async (granted) => {
      if (!granted) return say('The extension needs permission to talk to your Worker.');
      say('Checking…', true);
      let res: Response;
      try {
        res = await fetch(`${workerUrl}/api/auth/check`, { headers: { Authorization: `Bearer ${secret}` } });
      } catch (e) {
        return say(`Couldn't reach ${workerUrl}: ${String(e)}`);
      }
      if (res.status === 401) return say('Your Worker rejected that pairing code.');
      if (res.status === 503) return say('Your Worker is up but its database migration failed; see its /api/health.');
      if (res.status !== 204) return say(`Unexpected answer from your Worker: HTTP ${res.status}.`);
      await setSettings({ workerUrl, secret });
      urlInput.value = workerUrl;
      say('Paired. Syncing now; the toolbar icon shows the result.', true);
      const msg: Message = { type: 'sync' };
      await chrome.runtime.sendMessage(msg);
    },
    (e: unknown) => say(String(e)),
  );
});

void load();
