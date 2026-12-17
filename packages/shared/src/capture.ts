/**
 * Capture protocol shared by the Worker and the extension (spec §6.1, §11.4).
 *
 * The extension's steps are fixed code; the URLs, request shapes and regexes
 * it uses are data served by the Worker at `GET /api/capture-config`, so a
 * Chess.com change usually needs only a Worker release.
 *
 * Bump CAPTURE_PROTOCOL only when the capture *steps* change, not when a URL
 * or regex changes.
 */
export const CAPTURE_PROTOCOL = 1;

/**
 * URL templates use `{name}` placeholders: `{username}`, `{playerId}`,
 * `{shortUuid}`, `{uuid}`, `{id}`. Regexes are JavaScript regex sources (no
 * flags); the value is capture group 1.
 */
export interface CaptureConfig {
  protocol: number;
  /** Minimum gap between requests to chess.com. */
  minIntervalMs: number;
  /** Signed-in page that reveals the username and playerId (§4.1). First match of each; zero matches is breakage. */
  identity: { url: string; usernameRegex: string; playerIdRegex: string };
  /**
   * Recent runs (§4.1). `body` values may contain placeholders. `runsPath` is
   * the key path to the run array in the JSON response. Chess.com returns at
   * most `listLimit` runs from the last `windowDays` days (for the gap check).
   */
  stats: {
    url: string;
    method: 'POST';
    headers: Record<string, string>;
    body: Record<string, string>;
    runsPath: string[];
    listLimit: number;
    windowDays: number;
  };
  /**
   * Headers the extension's declarativeNetRequest session rule sets on its own
   * requests (tabIds [-1]); the stats POST is refused with an extension Origin (§6.1).
   */
  rewriteHeaders: { origin: string; referer: string };
  /** Run page → long UUID (§4.2). Exactly one match is required. */
  runPage: { url: string; uuidRegex: string };
  /** Run details (§4.2). */
  view: { url: string };
  /** Signed-in puzzle page → `puzzle: {...}` object (§4.4). Parse the match with JSON.parse. */
  puzzlePage: { url: string; puzzleObjRegex: string };
  /**
   * Marks a Cloudflare challenge page in any chess.com response (§6.1 step 7), case-insensitive.
   * Optional: an older Worker omits it and the extension uses `DEFAULT_CHALLENGE_REGEX`.
   */
  challengeRegex?: string;
}

/**
 * A Cloudflare challenge ("Just a moment...") page, not an ordinary page. Ordinary pages can carry
 * Cloudflare's bot-detection script, `/cdn-cgi/challenge-platform/scripts/jsd/main.js`, so the bare
 * word `challenge-platform` isn't a challenge; the interstitial has `_cf_chl_opt`, `cf-chl-` element
 * ids, its title, or the `/cdn-cgi/challenge-platform/h/` orchestrator.
 */
export const DEFAULT_CHALLENGE_REGEX = String.raw`<title>\s*Just a moment|_cf_chl_opt|cf-chl-|/cdn-cgi/challenge-platform/h/`;

/**
 * Fill `{name}` placeholders; throws on a placeholder with no value. Values
 * are URI-encoded unless `encode` is false (for JSON body values).
 */
export function fillTemplate(template: string, values: Record<string, string | number>, encode = true): string {
  return template.replace(/\{(\w+)\}/g, (_m, name: string) => {
    const v = values[name];
    if (v === undefined) throw new Error(`no value for {${name}} in ${template}`);
    return encode ? encodeURIComponent(String(v)) : String(v);
  });
}
