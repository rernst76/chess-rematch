/** What the popup and badge show. Pure, so it's testable without Chrome. */
import type { Gap, Problem, SyncResult } from './sync.ts';

/** Kept in `chrome.storage.local` under `state`. */
export interface ExtensionState {
  lastResult: SyncResult | null;
  lastSuccessAt: string | null;
  /** Set on the first gap and kept until the owner dismisses it in the popup. */
  gap: Gap | null;
  /** Consecutive 429/403 answers from chess.com, and when automatic syncs may resume. */
  backoffLevel: number;
  backoffUntil: number | null;
}

export const EMPTY_STATE: ExtensionState = { lastResult: null, lastSuccessAt: null, gap: null, backoffLevel: 0, backoffUntil: null };

export const RELEASES_URL = 'https://github.com/rernst76/chess-rematch/releases';

export function describeProblem(p: Problem): string {
  switch (p.kind) {
    case 'not_configured':
      return 'Not paired yet. Open the options page and enter your Worker URL and pairing code.';
    case 'unauthorized':
      return 'The Worker rejected the pairing code. Check it on the options page.';
    case 'worker_unreachable':
      return `Couldn't reach your Worker (${p.message}). Captured runs are kept and sent next time.`;
    case 'worker_error':
      return `Your Worker returned an error (HTTP ${p.status}): ${p.message}`;
    case 'extension_too_old':
      return `This extension is too old for your Worker (it needs capture protocol ${p.minProtocol}). Install the latest release.`;
    case 'server_too_old':
      return `Your Worker is older than this extension (it supports up to capture protocol ${p.maxProtocol}). Update the Worker.`;
    case 'backoff':
      return `Chess.com answered HTTP ${p.status}; waiting before trying again.`;
    case 'breakage':
      return `Capture stopped at "${p.step}": ${p.message}. Chess.com may have changed; see the raw response below.`;
  }
}

export interface Badge {
  text: string;
  color: string;
}

/** "!" for any problem, "gap" when runs fell out of Chess.com's list, nothing when all is well. */
export function badgeFor(state: ExtensionState): Badge {
  if (state.lastResult?.problem) return { text: '!', color: '#c62828' };
  if (state.gap) return { text: 'gap', color: '#ef6c00' };
  return { text: '', color: '#2e7d32' };
}

/** State after a sync: tracks backoff and keeps the first gap until dismissed. */
export function nextState(prev: ExtensionState, result: SyncResult, now: number, backoffDelayMs: (level: number) => number): ExtensionState {
  const backingOff = result.problem?.kind === 'backoff';
  const level = backingOff ? prev.backoffLevel + 1 : 0;
  return {
    lastResult: result,
    lastSuccessAt: result.problem ? prev.lastSuccessAt : result.finishedAt,
    gap: prev.gap ?? result.gap,
    backoffLevel: level,
    backoffUntil: backingOff ? now + backoffDelayMs(level) : null,
  };
}
