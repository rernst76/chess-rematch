/**
 * PWA freshness (spec §11.5): on launch and when the app comes back to the
 * foreground, compare the server's version with this build's, and reload if
 * they differ. A reload is attempted at most once per server version, so a
 * mismatch that a reload can't fix (a CDN serving stale files) can't loop.
 */
export type FreshnessAction = { kind: 'ok' } | { kind: 'reload'; serverVersion: string } | { kind: 'stuck'; serverVersion: string };

export function freshness(buildVersion: string, serverVersion: string, lastReloadFor: string | null): FreshnessAction {
  if (serverVersion === buildVersion) return { kind: 'ok' };
  return lastReloadFor === serverVersion ? { kind: 'stuck', serverVersion } : { kind: 'reload', serverVersion };
}
