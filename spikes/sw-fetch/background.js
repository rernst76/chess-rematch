import { runProbe } from './probe.js';

chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL('spike.html') });
});

async function findOrOpenChessTab() {
  const [tab] = await chrome.tabs.query({ url: 'https://www.chess.com/*' });
  if (tab) return tab.id;
  const created = await chrome.tabs.create({ url: 'https://www.chess.com/home', active: false });
  await new Promise((resolve) => {
    const listener = (id, info) => {
      if (id === created.id && info.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
  return created.id;
}

// Session rule: make the service worker's own requests to chess.com carry
// chess.com's Origin/Referer instead of chrome-extension://<id>. tabIds [-1]
// limits it to requests not made from any tab, i.e. this extension's worker.
const ORIGIN_RULE_ID = 1;
async function setOriginRewrite(on) {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [ORIGIN_RULE_ID],
    addRules: on
      ? [{
          id: ORIGIN_RULE_ID,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [
              { header: 'origin', operation: 'set', value: 'https://www.chess.com' },
              { header: 'referer', operation: 'set', value: 'https://www.chess.com/puzzles/rush' },
            ],
          },
          condition: {
            urlFilter: '|https://www.chess.com/',
            tabIds: [-1],
            resourceTypes: ['xmlhttprequest', 'other'],
          },
        }]
      : [],
  });
}

async function run(cfg) {
  if (cfg.mode === 'service-worker') {
    await setOriginRewrite(cfg.rewriteOrigin === 'on');
    const report = await runProbe(cfg);
    report.rewriteOrigin = cfg.rewriteOrigin === 'on';
    return report;
  }
  // Fallback from spec §6.1: run the same fetches inside a chess.com tab.
  const tabId = await findOrOpenChessTab();
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId },
    func: runProbe,
    args: [cfg],
  });
  return injection.result;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type !== 'run') return;
  run(msg.cfg)
    .then((report) => sendResponse({ report }))
    .catch((e) => sendResponse({ error: String(e?.stack ?? e) }));
  return true; // async response
});
