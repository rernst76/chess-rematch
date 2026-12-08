/**
 * The review app's shell (plan 2.2): setup, pairing, home, settings.
 * The board arrives in 2.3.
 */
import { renderSVG } from 'uqr';
import { ApiError, createApi, OfflineError, type CaptureHealth, type DueQueue } from './api.ts';
import { freshness } from './freshness.ts';
import { pairingLink, parsePastedCode, readPairFragment } from './pairing.ts';
import { forgetSecret, getSecret, setSecret } from './store.ts';
import { APP_VERSION } from './version.ts';
import './style.css';

let secret: string | null = null;
const api = createApi(() => secret);
const root = document.getElementById('app')!;
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

// ---- Tiny DOM helpers ----------------------------------------------------------

type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  const { class: cls, ...rest } = props;
  if (cls) el.className = cls;
  Object.assign(el, rest);
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

const present = (children: Child[]) => children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false);

/** Replace an element's children, skipping empty slots. */
function fill(el: HTMLElement, ...children: Child[]) {
  el.replaceChildren(...present(children));
}

function show(...children: Child[]) {
  fill(root, ...children);
  window.scrollTo(0, 0);
}

function errorText(e: unknown): string {
  if (e instanceof OfflineError) return "Can't reach your server. Check your connection.";
  if (e instanceof ApiError && e.code === 'migration_failed') return 'Your server is up, but its database upgrade failed. See /api/health.';
  if (e instanceof Error) return e.message;
  return String(e);
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : 'never');

/** QR code for pairing another device, plus the code itself behind a reveal button. */
function pairingPanel(code: string): HTMLElement {
  const link = pairingLink(location.origin, code);
  const qr = h('div', { class: 'qr', role: 'img', ariaLabel: 'Pairing QR code' });
  qr.innerHTML = renderSVG(link, { border: 2 });
  const codeBox = h('code', { class: 'secret', hidden: true }, code);
  const reveal = h('button', { type: 'button', onclick: () => {
    codeBox.hidden = !codeBox.hidden;
    reveal.textContent = codeBox.hidden ? 'Show code' : 'Hide code';
  } }, 'Show code');
  const copy = h('button', { type: 'button', onclick: async () => {
    await navigator.clipboard.writeText(code);
    copy.textContent = 'Copied';
  } }, 'Copy code');
  return h(
    'section',
    { class: 'card' },
    h('h2', {}, 'Pair another device'),
    h('p', {}, "Scan this with your phone's camera. It opens Rematch already paired; then add it to your home screen."),
    qr,
    h('p', { class: 'row' }, reveal, copy),
    codeBox,
    h('p', { class: 'note' }, 'Anyone with this code can read and change your Rematch data. There is no way to recover it from the server, so keep a copy in your password manager.'),
  );
}

// ---- Screens ---------------------------------------------------------------------

/** The instance has never been claimed (spec §3 step 1). */
function setupScreen() {
  const status = h('p', { class: 'error', role: 'status' });
  const claim = h('button', { type: 'button', class: 'primary', onclick: async () => {
    claim.disabled = true;
    status.textContent = '';
    try {
      const claimed = await api.claim();
      secret = claimed.secret;
      await setSecret(claimed.secret);
      claimedScreen(claimed.secret);
    } catch (e) {
      claim.disabled = false;
      status.textContent =
        e instanceof ApiError && e.status === 409
          ? 'This instance is already paired. If that was not you, wipe its data and pair again straight away.'
          : `Setup failed: ${errorText(e)}`;
    }
  } }, 'Create pairing code');
  show(
    h('h1', {}, 'Set up Rematch'),
    h('p', { class: 'warn' }, "This server isn't paired yet. Until you pair it, anyone who opens this page can claim it, so do it now."),
    h('p', {}, 'Pairing creates a secret code that the capture extension and the review app use to talk to this server.'),
    claim,
    status,
  );
}

function claimedScreen(code: string) {
  show(
    h('h1', {}, 'Paired'),
    h('p', {}, 'This browser is now paired. Two more steps:'),
    h(
      'ol',
      {},
      h('li', {}, 'In the Rematch Capture extension, open Options and enter this address (', h('code', {}, location.origin), ') and the code below.'),
      h('li', {}, 'Scan the QR code with your phone to pair the review app there.'),
    ),
    pairingPanel(code),
    h('button', { type: 'button', class: 'primary', onclick: () => void boot() }, 'Done'),
  );
}

/** The instance is paired, but this device isn't. */
function pairDeviceScreen(message?: string) {
  const input = h('input', { type: 'text', autocomplete: 'off', spellcheck: false, placeholder: 'Pairing code or link' });
  const status = h('p', { class: 'error', role: 'status' }, message ?? '');
  const form = h(
    'form',
    { onsubmit: async (event: Event) => {
      event.preventDefault();
      const code = parsePastedCode(input.value);
      if (!code) {
        status.textContent = "That doesn't look like a pairing code.";
        return;
      }
      await tryPair(code, status);
    } },
    h('label', {}, 'Pairing code', input),
    h('button', { type: 'submit', class: 'primary' }, 'Pair'),
  );
  show(
    h('h1', {}, 'Pair this device'),
    h('p', {}, 'Scan the pairing QR code from a device that is already paired (Settings → Pair another device), or paste the code.'),
    form,
    status,
  );
}

async function tryPair(code: string, status: HTMLElement): Promise<boolean> {
  try {
    if ((await api.checkSecret(code)) === 'rejected') {
      status.textContent = 'Your server rejected that code. It may have been replaced.';
      return false;
    }
  } catch (e) {
    status.textContent = errorText(e);
    return false;
  }
  secret = code;
  await setSecret(code);
  await boot();
  return true;
}

async function homeScreen() {
  const dueBox = h('section', { class: 'card' }, h('h2', {}, 'Today'), h('p', { class: 'note' }, 'Loading…'));
  const captureBox = h('section', { class: 'card' }, h('h2', {}, 'Capture'), h('p', { class: 'note' }, 'Loading…'));
  show(
    h('header', { class: 'bar' }, h('h1', {}, 'Rematch'), h('button', { type: 'button', onclick: () => void settingsScreen() }, 'Settings')),
    dueBox,
    captureBox,
  );

  void api.due(timeZone).then(
    (q: DueQueue) =>
      fill(dueBox, 
        h('h2', {}, 'Today'),
        h('p', { class: 'big' }, `${q.counts.review + q.counts.new}`),
        h('p', {}, `${q.counts.review} review${q.counts.review === 1 ? '' : 's'} due, ${q.counts.new} new (${q.newIntroducedToday} of ${q.newCardsPerDay} new started today).`),
        q.nextDueAt ? h('p', { class: 'note' }, `Next card due ${when(q.nextDueAt)}.`) : null,
        h('button', { type: 'button', class: 'primary', disabled: true }, 'Start review'),
        h('p', { class: 'note' }, 'The review board arrives in the next update.'),
      ),
    (e: unknown) => fill(dueBox, h('h2', {}, 'Today'), h('p', { class: 'error' }, errorText(e))),
  );

  void api.captureHealth().then(
    (c: CaptureHealth) =>
      fill(captureBox, 
        h('h2', {}, 'Capture'),
        h(
          'p',
          { class: c.status === 'ok' ? 'ok' : 'warn' },
          c.status === 'ok'
            ? `Working. Last contact from the extension ${when(c.lastCaptureAt)}.`
            : c.status === 'never'
              ? 'The capture extension has not synced yet.'
              : `No contact from the extension since ${when(c.lastCaptureAt)}. Is your browser running with the extension on?`,
        ),
        h('p', { class: 'note' }, `Last new run ${when(c.lastIngestAt)}.`),
      ),
    (e: unknown) => fill(captureBox, h('h2', {}, 'Capture'), h('p', { class: 'error' }, errorText(e))),
  );
}

async function settingsScreen() {
  const status = h('p', { role: 'status' });
  const perDay = h('input', { type: 'number', min: '0', max: '1000', step: '1', inputMode: 'numeric' });
  const save = h('button', { type: 'submit' }, 'Save');
  const form = h(
    'form',
    { class: 'card', onsubmit: async (event: Event) => {
      event.preventDefault();
      const n = Number(perDay.value);
      if (!Number.isInteger(n) || n < 0 || n > 1000) {
        status.className = 'error';
        status.textContent = 'Enter a whole number from 0 to 1000.';
        return;
      }
      try {
        const s = await api.saveSettings({ newCardsPerDay: n });
        perDay.value = String(s.newCardsPerDay);
        status.className = 'ok';
        status.textContent = 'Saved.';
      } catch (e) {
        status.className = 'error';
        status.textContent = errorText(e);
      }
    } },
    h('h2', {}, 'Reviews'),
    h('label', {}, 'New cards per day', perDay),
    h('p', { class: 'note' }, 'Missed puzzles you have never reviewed are introduced at most this many per day (your local day).'),
    save,
    status,
  );
  const unpair = h('button', { type: 'button', class: 'danger', onclick: async () => {
    if (!confirm('Forget the pairing code on this device? You will need the code or a QR code to pair it again.')) return;
    secret = null;
    await forgetSecret();
    await boot();
  } }, 'Unpair this device');

  show(
    h('header', { class: 'bar' }, h('button', { type: 'button', onclick: () => void homeScreen() }, '‹ Back'), h('h1', {}, 'Settings')),
    form,
    secret ? pairingPanel(secret) : null,
    h('section', { class: 'card' }, h('h2', {}, 'This device'), unpair, h('p', { class: 'note' }, `Rematch ${APP_VERSION}`)),
  );
  try {
    perDay.value = String((await api.settings()).newCardsPerDay);
  } catch (e) {
    status.className = 'error';
    status.textContent = errorText(e);
  }
}

// ---- Boot ------------------------------------------------------------------------

const RELOAD_KEY = 'rematch:reloadedFor';

/** Spec §11.5: reload when the server runs a different version than this build. */
async function checkFreshness(): Promise<boolean> {
  let server: string;
  try {
    server = (await api.version()).appVersion;
  } catch {
    return false; // offline: keep running the cached build
  }
  const action = freshness(APP_VERSION, server, sessionStorage.getItem(RELOAD_KEY));
  if (action.kind === 'reload') {
    sessionStorage.setItem(RELOAD_KEY, action.serverVersion);
    const reg = await navigator.serviceWorker?.getRegistration();
    await reg?.update().catch(() => undefined);
    location.reload();
    return true;
  }
  if (action.kind === 'stuck') console.warn(`Server runs ${action.serverVersion}, this app is ${APP_VERSION}; a reload did not fix it.`);
  return false;
}

async function boot() {
  if (await checkFreshness()) return;

  // A pairing link from a QR code: use it, then take it out of the URL and history.
  const fromLink = readPairFragment(location.hash);
  if (fromLink) {
    history.replaceState(null, '', location.pathname + location.search);
    const status = h('p', { class: 'error' });
    show(h('h1', {}, 'Pairing…'), status);
    if (await tryPair(fromLink, status)) return;
    pairDeviceScreen(status.textContent ?? undefined);
    return;
  }

  secret = (await getSecret()) ?? null;
  if (!secret) {
    try {
      const { paired } = await api.setupStatus();
      if (paired) {
        pairDeviceScreen();
      } else {
        setupScreen();
      }
    } catch (e) {
      show(h('h1', {}, 'Rematch'), h('p', { class: 'error' }, errorText(e)), h('button', { type: 'button', onclick: () => void boot() }, 'Try again'));
    }
    return;
  }

  try {
    if ((await api.checkSecret(secret)) === 'rejected') {
      secret = null;
      await forgetSecret();
      pairDeviceScreen('This device was unpaired: the pairing code was replaced. Pair it again with the new code.');
      return;
    }
  } catch {
    // Offline: carry on; each screen reports its own errors.
  }
  await homeScreen();
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((e: unknown) => console.warn('service worker not registered', e));
}
// An iOS home-screen app can sit in the background for days: check again on return.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void checkFreshness();
});
void boot();
