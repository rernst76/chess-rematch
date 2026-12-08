/**
 * Service worker: schedules syncs (every 4 h and at browser startup, spec §6.1),
 * keeps the Origin/Referer DNR session rule in place, and updates the badge.
 */
import { backoffDelayMs, sync, type SyncResult } from './sync.ts';
import { badgeFor, nextState, type ExtensionState } from './status.ts';
import { getCachedRewrite, getSettings, getState, outbox, setCachedRewrite, setProgress, setState } from './storage.ts';
import type { Message } from './messages.ts';

const ALARM = 'sync';
const PERIOD_MINUTES = 4 * 60;
const ORIGIN_RULE_ID = 1;

/**
 * chess.com refuses the run-list POST with an extension Origin (spec §6.1).
 * Session rules vanish on browser restart, so this runs at startup, at
 * install and before every sync. tabIds [-1] keeps it off the owner's own tabs.
 */
async function ensureHeaderRule(rewrite: { origin: string; referer: string }): Promise<void> {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [ORIGIN_RULE_ID],
    addRules: [
      {
        id: ORIGIN_RULE_ID,
        priority: 1,
        action: {
          type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
          requestHeaders: [
            { header: 'origin', operation: chrome.declarativeNetRequest.HeaderOperation.SET, value: rewrite.origin },
            { header: 'referer', operation: chrome.declarativeNetRequest.HeaderOperation.SET, value: rewrite.referer },
          ],
        },
        condition: {
          urlFilter: `|${rewrite.origin}/`,
          tabIds: [-1],
          resourceTypes: [chrome.declarativeNetRequest.ResourceType.XMLHTTPREQUEST, chrome.declarativeNetRequest.ResourceType.OTHER],
        },
      },
    ],
  });
  await setCachedRewrite(rewrite);
}

async function restoreHeaderRule(): Promise<void> {
  const rewrite = await getCachedRewrite();
  if (rewrite) await ensureHeaderRule(rewrite);
}

async function ensureAlarm(): Promise<void> {
  if (!(await chrome.alarms.get(ALARM))) await chrome.alarms.create(ALARM, { periodInMinutes: PERIOD_MINUTES, delayInMinutes: PERIOD_MINUTES });
}

async function showBadge(state: ExtensionState): Promise<void> {
  const badge = badgeFor(state);
  await chrome.action.setBadgeText({ text: badge.text });
  await chrome.action.setBadgeBackgroundColor({ color: badge.color });
}

let running: Promise<SyncResult | null> | null = null;

/** Starts a sync unless one is running. Automatic syncs respect the chess.com backoff; "Sync now" doesn't. */
function runSync(trigger: 'alarm' | 'startup' | 'manual'): Promise<SyncResult | null> {
  running ??= (async () => {
    try {
      const before = await getState();
      if (trigger !== 'manual' && before.backoffUntil !== null && Date.now() < before.backoffUntil) return null;
      const result = await sync({
        settings: await getSettings(),
        chessFetch: (url, init) => fetch(url, { ...init, credentials: 'include' }),
        workerFetch: (url, init) => fetch(url, init),
        outbox,
        now: () => Date.now(),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        ensureHeaderRule,
        // Writing progress is also an extension API call, which keeps the service worker alive.
        onProgress: (message) => setProgress(message),
      });
      if (result.problem) console.warn('Rematch sync problem', result.problem);
      const state = nextState(await getState(), result, Date.now(), backoffDelayMs);
      await setState(state);
      await showBadge(state);
      return result;
    } finally {
      await setProgress(null);
      running = null;
    }
  })();
  return running;
}

chrome.runtime.onInstalled.addListener(async (details) => {
  await restoreHeaderRule();
  await ensureAlarm();
  if (!(await getSettings())) {
    await chrome.runtime.openOptionsPage();
  } else if (details.reason === 'update') {
    void runSync('startup');
  }
  await showBadge(await getState());
});

chrome.runtime.onStartup.addListener(async () => {
  await restoreHeaderRule();
  await ensureAlarm();
  void runSync('startup');
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) void runSync('alarm');
});

chrome.runtime.onMessage.addListener((msg: Message, _sender, sendResponse) => {
  switch (msg.type) {
    case 'sync':
      // Don't wait: a sync can take minutes. The popup follows progress via storage.
      void runSync('manual');
      sendResponse({ started: true });
      return false;
    case 'dismissGap':
      void getState()
        .then(async (state) => {
          const next = { ...state, gap: null };
          await setState(next);
          await showBadge(next);
        })
        .then(() => sendResponse({ ok: true }));
      return true;
  }
  return false;
});
