import { CAPTURE_PROTOCOL, DEFAULT_CHALLENGE_REGEX, type CaptureConfig } from '@rematch/shared';

/** Capture protocols this Worker accepts at /api/ingest (spec §11.4). */
export const MIN_CAPTURE_PROTOCOL = 1;
export const MAX_CAPTURE_PROTOCOL = CAPTURE_PROTOCOL;

const ORIGIN = 'https://www.chess.com';

/** The capture recipe (spec §4, §6.1). Regexes are the ones pinned by the 0.1 spike. */
export const CAPTURE_CONFIG: CaptureConfig = {
  protocol: CAPTURE_PROTOCOL,
  minIntervalMs: 1000,
  identity: {
    url: `${ORIGIN}/home`,
    usernameRegex: String.raw`"username":"([\w-]+)"`,
    playerIdRegex: String.raw`"uuid":"([0-9a-f-]{36})"`,
  },
  stats: {
    url: `${ORIGIN}/service/stats/chesscom.stats.v1.StatsService/GetPuzzlesStats`,
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'connect-protocol-version': '1',
      'x-client-version': 'Web1_0',
      accept: 'application/json, text/plain, */*',
    },
    body: { playerId: '{playerId}', timeWindow: 'TIME_WINDOW_90_DAYS' },
    runsPath: ['puzzlesAttempts', 'recentPuzzleRushes'],
    listLimit: 25,
    windowDays: 90,
  },
  rewriteHeaders: { origin: ORIGIN, referer: `${ORIGIN}/puzzles/rush` },
  runPage: {
    url: `${ORIGIN}/puzzles/rush/{username}/{shortUuid}`,
    uuidRegex: String.raw`rushId:\s*'([0-9a-f-]{36})'`,
  },
  view: { url: `${ORIGIN}/callback/tactics/challenge/view?challengeId={uuid}` },
  puzzlePage: {
    url: `${ORIGIN}/puzzles/problem/{id}`,
    puzzleObjRegex: String.raw`puzzle: (\{.*?\}),\s*\w+:`,
  },
  // Sent so a false alarm (a new marker on ordinary pages) can be fixed with a Worker deploy, no extension rebuild.
  challengeRegex: DEFAULT_CHALLENGE_REGEX,
};
