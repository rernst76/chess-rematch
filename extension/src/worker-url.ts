/**
 * The Worker URL the owner typed, reduced to its origin. HTTPS only, except
 * localhost for `wrangler dev`. Returns null if it isn't usable.
 */
export function normalizeWorkerUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null;
  if (url.username || url.password) return null;
  return url.origin;
}

/** Host-permission pattern for a Worker origin (requested at runtime, see manifest `optional_host_permissions`). */
export const originPattern = (origin: string): string => `${new URL(origin).protocol}//${new URL(origin).hostname}/*`;
