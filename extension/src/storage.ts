/** `chrome.storage` wrappers. Everything stays in this browser profile. */
import { EMPTY_STATE, type ExtensionState } from './status.ts';
import type { OutboxItem, OutboxStore, Settings } from './sync.ts';

const MAX_OUTBOX = 200;

export async function getSettings(): Promise<Settings | null> {
  const { settings } = await chrome.storage.local.get('settings');
  const s = settings as Partial<Settings> | undefined;
  return s?.workerUrl && s.secret ? { workerUrl: s.workerUrl, secret: s.secret } : null;
}

export async function setSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ settings });
}

export async function getState(): Promise<ExtensionState> {
  const { state } = await chrome.storage.local.get('state');
  return { ...EMPTY_STATE, ...(state as Partial<ExtensionState> | undefined) };
}

export async function setState(state: ExtensionState): Promise<void> {
  await chrome.storage.local.set({ state });
}

/** The capture recipe's rewrite headers from the last sync, so the DNR rule can be restored at startup. */
export async function getCachedRewrite(): Promise<{ origin: string; referer: string } | null> {
  const { rewriteHeaders } = await chrome.storage.local.get('rewriteHeaders');
  return (rewriteHeaders as { origin: string; referer: string } | undefined) ?? null;
}

export async function setCachedRewrite(rewriteHeaders: { origin: string; referer: string }): Promise<void> {
  await chrome.storage.local.set({ rewriteHeaders });
}

/** Sync progress, in session storage: shown live in the popup. */
export async function setProgress(progress: string | null): Promise<void> {
  await chrome.storage.session.set({ progress });
}

export const outbox: OutboxStore = {
  async list() {
    const { outbox: items } = await chrome.storage.local.get('outbox');
    return (items as OutboxItem[] | undefined) ?? [];
  },
  async put(item) {
    const items = (await this.list()).filter((i) => i.shortUuid !== item.shortUuid);
    items.push(item);
    // Oldest go first if it ever overflows; chess.com still lists the last 25 runs anyway.
    await chrome.storage.local.set({ outbox: items.slice(-MAX_OUTBOX) });
  },
  async remove(shortUuid) {
    const items = (await this.list()).filter((i) => i.shortUuid !== shortUuid);
    await chrome.storage.local.set({ outbox: items });
  },
};
