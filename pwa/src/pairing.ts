/**
 * Pairing for the review app (spec §3 "Pairing, not accounts", plan 2.2).
 *
 * A paired device shows a QR code for `<origin>/#pair=<secret>`. The phone's
 * camera opens that URL; the app reads the secret from the fragment (which is
 * never sent to the server), checks it, stores it, and removes it from the URL.
 */

/** The Worker's secrets are 32 random bytes, base64url without padding. */
export const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function looksLikeSecret(s: string): boolean {
  return SECRET_PATTERN.test(s);
}

/** The secret from a `#pair=<secret>` fragment, or null. Tolerates other fragment params. */
export function readPairFragment(hash: string): string | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const secret = params.get('pair');
  return secret !== null && looksLikeSecret(secret) ? secret : null;
}

/** The link a QR code carries to pair another device. */
export function pairingLink(origin: string, secret: string): string {
  return `${origin}/#pair=${secret}`;
}

/** What the owner pasted, trimmed; accepts the bare code or a whole pairing link. */
export function parsePastedCode(input: string): string | null {
  const text = input.trim();
  if (looksLikeSecret(text)) return text;
  const hash = text.indexOf('#');
  return hash === -1 ? null : readPairFragment(text.slice(hash));
}
