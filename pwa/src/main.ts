/**
 * The review app's shell (plan 2.2): setup, pairing, home, settings.
 * The review board (2.3) is in review.ts.
 */
import { renderSVG } from 'uqr';
import { ApiError, createApi, OfflineError, type CaptureHealth, type DueQueue, type Settings } from './api.ts';
import { fill, h, type Child } from './dom.ts';
import { freshness } from './freshness.ts';
import { pairingLink, parsePastedCode, readPairFragment } from './pairing.ts';
import { drillsScreen } from './drillScreen.ts';
import { practiceCard, practiceScreen } from './practice.ts';
import { themesCard } from './dashboard.ts';
import { reviewScreen } from './review.ts';
import { forgetSecret, getSecret, setSecret } from './store.ts';
import { APP_VERSION } from './version.ts';
import { lookCard } from './lookCard.ts';
import { applyLook } from './prefs.ts';
import { unlockSoundOnTap } from './sound.ts';
import './style.css';

applyLook();
unlockSoundOnTap();

let secret: string | null = null;
const api = createApi(() => secret);
const root = document.getElementById('app')!;
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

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

/** Copies `code`; if the browser refuses, calls `onFail` so the code can be shown for copying by hand. */
function copyButton(code: string, onFail: () => void): HTMLButtonElement {
  const copy = h('button', { type: 'button', onclick: async () => {
    try {
      await navigator.clipboard.writeText(code);
      copy.textContent = 'Copied';
    } catch {
      copy.textContent = "Couldn't copy: select the code";
      onFail();
    }
  } }, 'Copy code');
  return copy;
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
  const copy = copyButton(code, () => {
    codeBox.hidden = false;
    reveal.textContent = 'Hide code';
  });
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

/** iPhone/iPad in a browser tab rather than the installed app. */
function iosBrowserTab(): boolean {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1);
  const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return ios && !standalone;
}

/**
 * The QR link opens in the phone's default browser, but only Safari can add to
 * the Home Screen, and the installed app starts unpaired (plan 2.2), so say how.
 */
function installHint(): HTMLElement | null {
  if (!secret || !iosBrowserTab()) return null;
  const code = secret;
  const codeBox = h('code', { class: 'secret', hidden: true }, code);
  return h(
    'section',
    { class: 'card install' },
    h('h2', {}, 'Install on your iPhone'),
    h('p', {}, 'Open this page in Safari → Share → Add to Home Screen, then paste your code in the app.'),
    copyButton(code, () => (codeBox.hidden = false)),
    codeBox,
  );
}

/** True on the review screen: a version reload then waits, so a card or an unsaved review isn't lost. */
let reviewing = false;

async function leaveReview() {
  reviewing = false;
  if (await checkFreshness()) return;
  await homeScreen();
}

async function homeScreen() {
  const dueBox = h('section', { class: 'card' }, h('h2', {}, 'Today'), h('p', { class: 'note' }, 'Loading…'));
  const captureBox = h('section', { class: 'card' }, h('h2', {}, 'Capture'), h('p', { class: 'note' }, 'Loading…'));
  show(
    h('header', { class: 'bar' }, h('h1', {}, 'Rematch'), h('button', { type: 'button', onclick: () => void settingsScreen() }, 'Settings')),
    installHint(),
    dueBox,
    practiceCard({
      api,
      timeZone,
      show,
      errorText,
      home: () => void homeScreen(),
      start: (mode) => {
        reviewing = true;
        void practiceScreen({ api, timeZone, show, errorText, home: () => void leaveReview() }, mode);
      },
      drills: () => {
        reviewing = true;
        void drillsScreen({ api, timeZone, show, errorText, home: () => void leaveReview() });
      },
    }),
    themesCard({ api, timeZone, show, errorText, home: () => void homeScreen() }),
    captureBox,
  );

  void api.due(timeZone).then(
    (q: DueQueue) =>
      fill(dueBox, 
        h('h2', {}, 'Today'),
        h('p', { class: 'big' }, `${q.counts.review + q.counts.new}`),
        h('p', {}, `${q.counts.review} review${q.counts.review === 1 ? '' : 's'} due, ${q.counts.new} new (${q.newIntroducedToday} of ${q.newCardsPerDay} new started today).`),
        q.counts.ahead ? h('p', { class: 'note' }, `${q.counts.ahead} card${q.counts.ahead === 1 ? ' comes' : 's come'} back within ${q.learnAheadMin ?? 20} min; Start review shows ${q.counts.ahead === 1 ? 'it' : 'them'} now.`) : null,
        q.nextDueAt ? h('p', { class: 'note' }, `Next card due ${when(q.nextDueAt)}.`) : null,
        h('button', {
          type: 'button',
          class: 'primary',
          disabled: q.cards.length === 0,
          onclick: () => {
            reviewing = true;
            void reviewScreen({ api, timeZone, show, errorText, home: () => void leaveReview() });
          },
        }, 'Start review'),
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
  const easy = h('input', { type: 'number', min: '1', max: '600', step: '1', inputMode: 'numeric' });
  const hard = h('input', { type: 'number', min: '1', max: '600', step: '1', inputMode: 'numeric' });
  const easyPerMove = h('input', { type: 'number', min: '0', max: '600', step: '1', inputMode: 'numeric' });
  const hardPerMove = h('input', { type: 'number', min: '0', max: '600', step: '1', inputMode: 'numeric' });
  const learnAhead = h('input', { type: 'number', min: '0', max: '120', step: '1', inputMode: 'numeric' });
  const showSettings = (s: Settings) => {
    perDay.value = String(s.newCardsPerDay);
    easy.value = String(s.easyUnderSec);
    hard.value = String(s.hardOverSec);
    easyPerMove.value = String(s.easyPerMoveSec);
    hardPerMove.value = String(s.hardPerMoveSec);
    learnAhead.value = String(s.learnAheadMin);
  };
  const save = h('button', { type: 'submit' }, 'Save');
  const form = h(
    'form',
    { class: 'card', onsubmit: async (event: Event) => {
      event.preventDefault();
      const n = Number(perDay.value);
      const e = Number(easy.value);
      const t = Number(hard.value);
      const ep = Number(easyPerMove.value);
      const hp = Number(hardPerMove.value);
      const la = Number(learnAhead.value);
      const secs = (x: number, min: number) => Number.isInteger(x) && x >= min && x <= 600;
      const problem =
        !Number.isInteger(n) || n < 0 || n > 1000 ? 'New cards per day: enter a whole number from 0 to 1000.'
        : !Number.isInteger(la) || la < 0 || la > 120 ? 'Look ahead: enter whole minutes from 0 to 120.'
        : !secs(e, 1) || !secs(t, 1) ? 'One-move times: enter whole seconds from 1 to 600.'
        : !secs(ep, 0) || !secs(hp, 0) ? 'Per-move times: enter whole seconds from 0 to 600.'
        : e > t ? 'The Easy time must not be more than the Hard time.'
        : ep > hp ? 'The Easy time per extra move must not be more than the Hard one.'
        : null;
      if (problem) {
        status.className = 'error';
        status.textContent = problem;
        return;
      }
      try {
        showSettings(await api.saveSettings({ newCardsPerDay: n, learnAheadMin: la, easyUnderSec: e, hardOverSec: t, easyPerMoveSec: ep, hardPerMoveSec: hp }));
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
    h('label', {}, 'Look ahead (minutes)', learnAhead),
    h('p', { class: 'note' }, 'When nothing is left, cards due back within this many minutes (after a miss, say) are shown early instead of ending the session. 0 turns it off.'),
    h('h2', {}, 'Grading'),
    h('label', {}, 'Easy if solved in under (seconds, one move)', easy),
    h('label', {}, 'Hard if solved in over (seconds, one move)', hard),
    h('label', {}, 'Each extra move adds to Easy (seconds)', easyPerMove),
    h('label', {}, 'Each extra move adds to Hard (seconds)', hardPerMove),
    h(
      'p',
      { class: 'note' },
      'A wrong move is Again. The clock runs while you think, not while the opponent replies. The times grow with the moves you have to find: with 5 and 15 for one move and 2 and 5 per extra move, a three-move puzzle is Easy under 9 s and Hard over 25 s. A correct solve in between is Good. Puzzle Rush pace is about 10 s a puzzle.',
    ),
    save,
    status,
  );
  const unpair = h('button', { type: 'button', class: 'danger', onclick: async () => {
    if (!confirm('Forget the pairing code on this device? You will need the code or a QR code to pair it again.')) return;
    secret = null;
    await forgetSecret();
    await boot();
  } }, 'Unpair this device');

  const restoreStatus = h('p', { role: 'status' });
  const restoreTest = h('button', { type: 'button', onclick: async () => {
    restoreTest.disabled = true;
    restoreStatus.className = 'note';
    restoreStatus.textContent = 'Testing… (up to half a minute)';
    try {
      const r = await api.restoreSelfTest();
      restoreStatus.className = 'ok';
      restoreStatus.textContent = `Passed in ${(r.ms / 1000).toFixed(1)} s: a test copy was rolled back and deleted.`;
    } catch (e) {
      restoreStatus.className = 'error';
      restoreStatus.textContent = `Failed: ${errorText(e)}`;
    } finally {
      restoreTest.disabled = false;
    }
  } }, 'Test restore');

  show(
    h('header', { class: 'bar' }, h('button', { type: 'button', onclick: () => void homeScreen() }, '‹ Back'), h('h1', {}, 'Settings')),
    lookCard(),
    form,
    secret ? pairingPanel(secret) : null,
    h(
      'section',
      { class: 'card' },
      h('h2', {}, 'Backups'),
      h('p', { class: 'note' }, 'Before a database upgrade, your server keeps a restore point so the upgrade can be undone. This checks that restoring works on your Cloudflare account. It uses a throwaway test copy; your reviews and cards are not touched.'),
      restoreTest,
      restoreStatus,
    ),
    h('section', { class: 'card' }, h('h2', {}, 'This device'), unpair, h('p', { class: 'note' }, `Rematch ${APP_VERSION}`)),
  );
  try {
    showSettings(await api.settings());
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
  if (document.visibilityState === 'visible' && !reviewing) void checkFreshness();
});
void boot();
