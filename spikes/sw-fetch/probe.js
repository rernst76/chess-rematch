// The probe. It must be fully self-contained (no imports, no outer variables):
// in "tab" mode it is serialized and injected into a chess.com tab with
// chrome.scripting.executeScript. It never reads cookies; requests ride on the
// browser's existing session.

export async function runProbe(cfg) {
  const ORIGIN = 'https://www.chess.com';
  const out = {
    mode: cfg.mode,
    startedAt: new Date().toISOString(),
    userAgent: navigator.userAgent,
    steps: [],
    findings: {},
    fixtures: {},
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const isChallengePage = (t) => /cf-chl|challenge-platform|Just a moment\.\.\./i.test(t);

  async function req(name, path, init = {}) {
    const step = { name, url: ORIGIN + path, ok: false };
    out.steps.push(step);
    let text = '';
    try {
      const res = await fetch(ORIGIN + path, { credentials: 'include', ...init });
      text = await res.text();
      step.status = res.status;
      step.contentType = res.headers.get('content-type');
      step.bytes = text.length;
      step.cloudflareChallenge = isChallengePage(text);
      step.head = text.slice(0, 200);
      step.ok = res.ok && !step.cloudflareChallenge;
    } catch (e) {
      step.error = String(e);
    }
    await sleep(1000); // ~1 req/s, per spec §6.1
    return { step, text };
  }

  function parseJson(step, text) {
    try {
      return JSON.parse(text);
    } catch {
      step.ok = false;
      step.parseError = true;
      return null;
    }
  }

  async function getStats(name) {
    const { step, text } = await req(
      name,
      '/service/stats/chesscom.stats.v1.StatsService/GetPuzzlesStats',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'connect-protocol-version': '1',
          'x-client-version': 'Web1_0',
          accept: 'application/json, text/plain, */*',
        },
        body: JSON.stringify({ playerId: cfg.playerId, timeWindow: 'TIME_WINDOW_90_DAYS' }),
      },
    );
    const json = parseJson(step, text);
    if (!json) return null;
    const pa = json.puzzlesAttempts ?? json;
    step.summary = {
      rushCount: (pa.recentPuzzleRushes ?? []).length,
      newestRush: (pa.recentPuzzleRushes ?? [])[0],
      oldestRush: (pa.recentPuzzleRushes ?? []).at(-1),
      ratedIds: (pa.recentRatedPuzzles ?? []).map((p) => p.puzzleId),
      customIds: (pa.recentCustomPuzzles ?? []).map((p) => p.puzzleId),
    };
    return { json, summary: step.summary };
  }

  // 0. Discover username + playerId from the signed-in home page, using the
  //    regexes pinned from the first spike run (plan 0.3).
  {
    const { step, text } = await req('0. Home page (discovery)', '/home');
    const usernames = [...text.matchAll(/"username":"([\w-]+)"/g)].map((m) => m[1]);
    const uuids = [...text.matchAll(/"uuid":"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/g)].map((m) => m[1]);
    step.summary = {
      usernameMatches: usernames.length,
      uuidMatches: uuids.length,
      username: usernames[0],
      playerId: uuids[0],
      agreesWithEnteredUsername: cfg.username ? usernames[0] === cfg.username : 'not entered',
      agreesWithEnteredPlayerId: cfg.playerId ? uuids[0] === cfg.playerId : 'not entered',
    };
    step.ok = step.ok && usernames.length >= 1 && uuids.length >= 1;
    out.findings.discovered = { username: usernames[0], playerId: uuids[0] };
    cfg = { ...cfg, username: cfg.username || usernames[0], playerId: cfg.playerId || uuids[0] };
  }

  // 1. List recent runs (§4.1)
  let before = null;
  if (cfg.playerId) {
    before = await getStats('1. GetPuzzlesStats');
    if (before) out.fixtures.stats = before.json;
  } else {
    out.steps.push({ name: '1. GetPuzzlesStats', skipped: 'no playerId entered or discovered' });
  }

  // 2. Run page → long UUID via the pinned `rushId: '<uuid>'` regex (plan 0.2)
  const shortUuid = cfg.shortUuid || before?.summary.newestRush?.shortUuid;
  let challengeUuid = cfg.longUuid || '';
  if (cfg.username && shortUuid) {
    const { step, text } = await req('2. Run page', `/puzzles/rush/${cfg.username}/${shortUuid}`);
    const ids = [...text.matchAll(/rushId:\s*'([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})'/g)].map((m) => m[1]);
    step.summary = {
      shortUuid,
      rushIdMatches: ids.length,
      rushId: ids[0],
      agreesWithKnownLongUuid: cfg.longUuid ? ids[0] === cfg.longUuid.toLowerCase() : 'not entered',
    };
    step.ok = step.ok && ids.length === 1;
    challengeUuid = ids[0] || challengeUuid;
  } else {
    out.steps.push({ name: '2. Run page', skipped: 'need username and a shortUuid' });
  }

  // 3. challenge/view (§4.2)
  if (challengeUuid) {
    const { step, text } = await req(
      '3. challenge/view',
      `/callback/tactics/challenge/view?challengeId=${challengeUuid}`,
    );
    const json = parseJson(step, text);
    if (json && Array.isArray(json.problems)) {
      step.summary = {
        problems: json.problems.length,
        missed: json.problems.filter((p) => !p.isPassed).map((p) => p.problemId),
      };
      out.findings.challengeUuid = challengeUuid;
      out.fixtures.challengeView = json;
    } else {
      step.ok = false;
    }
  }

  // 4. Signed-in puzzle page → tcnMoveList + annotated PGN (§4.4)
  if (cfg.puzzleId) {
    const { step, text } = await req('4. Puzzle page', `/puzzles/problem/${cfg.puzzleId}`);
    const m = text.match(/puzzle: (\{.*?\}),\s*\w+:/);
    if (!m) {
      step.ok = false;
      step.puzzleObjFound = false;
    } else {
      const obj = parseJson(step, m[1]);
      if (obj) {
        step.summary = {
          keys: Object.keys(obj),
          hasTcnMoveList: 'tcnMoveList' in obj,
          hasPgn: 'pgn' in obj,
          themes: (obj.pgn ?? '').match(/\[PuzzleThemes "([^"]*)"\]/)?.[1],
          goals: (obj.pgn ?? '').match(/\[PuzzleGoals "([^"]*)"\]/)?.[1],
        };
        // Without tcnMoveList/pgn the request went out signed-out: the session wasn't attached.
        out.findings.signedIn = step.summary.hasPgn;
        out.fixtures.puzzle = obj;
      }
    }
  }

  // 6. Did fetching the puzzle page record an attempt/view? (plan 0.5)
  if (before && cfg.puzzleId) {
    const after = await getStats('6. GetPuzzlesStats (after)');
    if (after) {
      const id = Number(cfg.puzzleId);
      out.findings.attemptCheck = {
        puzzleId: id,
        inCustomBefore: before.summary.customIds.includes(id),
        inCustomAfter: after.summary.customIds.includes(id),
        inRatedBefore: before.summary.ratedIds.includes(id),
        inRatedAfter: after.summary.ratedIds.includes(id),
        customListChanged:
          JSON.stringify(before.summary.customIds) !== JSON.stringify(after.summary.customIds),
        note: 'Meaningful only if the puzzle was NOT already in the lists before.',
      };
    }
  }

  out.finishedAt = new Date().toISOString();
  out.allOk = out.steps.every((s) => s.skipped || s.ok);
  return out;
}
