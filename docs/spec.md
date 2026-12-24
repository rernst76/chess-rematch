# Chess Rematch: Design Spec

**Name:** Rematch. **Repo:** `chess-rematch`. **Tagline:** spaced-repetition review of the tactics you miss in timed puzzle runs.

Naming rule: never use "Chess.com" or "Puzzle Rush" in the product name, repo name, extension name or store listing. Both are Chess.com trademarks, and using them suggests an official affiliation. Refer to Chess.com only descriptively in docs, e.g. "works with your Chess.com account". Suggested identifiers:
- extension name "Rematch Capture";
- Worker name `chess-rematch`;
- DO class `Trainer`;
- PWA title "Rematch".

Status: design only, nothing built yet. Endpoints were confirmed from two sanitized HAR captures of the owner's logged-in Chess.com session (Brave, 2026-12-07). Items marked **OPEN** still need confirming.

## 1. Goal

Automatically collect every puzzle the owner misses in Chess.com Puzzle Rush, whether they play on their phone or the web. Tag each one by theme, then review the misses on their phone on a spaced-repetition (FSRS) schedule, with time pressure, so that recurring weak patterns get drilled until they become automatic.

What success looks like:
- Every missed Rush puzzle ends up in the deck within about 24 hours, with no manual steps.
- Reviews happen on the phone: play the move on a board, get timed, and the card is graded automatically.
- A dashboard shows the miss rate by theme, so the weak motifs are visible.

## 2. Constraints

- **There is no official API** for Rush runs. The public API (`api.chess.com/pub/player/{u}/stats`) only returns best and daily scores. Everything below uses Chess.com's undocumented internal endpoints, which can break without warning.
- **Cloudflare bot protection.** The built-in browser in the Claude desktop app failed the Cloudflare check. Server-side scraping (curl, headless Chrome, cloud jobs) will very likely be blocked as well. Capture has to run inside the user's real, logged-in browser session.
- **25-run window.** Chess.com only exposes the 25 most recent runs. At 3–5 runs a day that's roughly a week, so syncing at least once a day is required.
- **Phone runs.** The owner plays mostly in the Chess.com phone app. Run history is stored on Chess.com's servers, so runs played in the app should appear in the same list (**OPEN**: see §7).
- **Terms of service.** Personal use only: the owner's own data, low request rate, and no redistribution of Chess.com puzzles.
- **Don't store or pass around session cookies.** All requests ride on the browser's existing session.

## 3. Architecture

```
Chess.com app (phone) ──plays──► Chess.com servers (last 25 runs)
                                          │
  Brave extension (Mac, MV3) ◄────────────┘  chrome.alarms, every ~4h
      1. list runs   2. run details   3. PGN per puzzle
                │
                ▼
      POST /api/ingest  (Bearer pairing secret)
                │
                ▼
   ┌─ Cloudflare ──────────────────────────────────────────────────┐
   │  Worker (router + auth + static assets)                       │
   │    resolves user → idFromName(userId) → that user's DO         │
   │    /*  → review PWA static assets                              │
   │                                                                │
   │  Durable Object class `Trainer`, ONE INSTANCE PER USER         │
   │    SQLite storage: schema in §5 (runs, puzzles, cards, ...)    │
   │    RPC: ingest(), getDue(), recordReview(), stats()            │
   │    alarm(): nightly gap check / housekeeping for that user     │
   │                                                                │
   │  Pairing-secret bearer auth on /api/* (v1)                     │
   └────────────────────────────────────────────────────────────────┘
                ▲
      Review PWA (phone home screen): chessground + chess.js + ts-fsrs
```

| Component | Tech | Notes |
|---|---|---|
| Capture | Brave/Chrome MV3 extension, TypeScript | Background service worker with `chrome.alarms`; `host_permissions: https://www.chess.com/*`. Sends raw captured JSON to `/api/ingest` |
| API + hosting | One Cloudflare Worker with static assets | Hono or plain `fetch` routing. Handles auth, resolves the user and forwards to that user's Durable Object via RPC. Serves the PWA from the same origin, so there's no CORS |
| Store | **Durable Object per user, SQLite-backed** (`new_sqlite_classes` migration) | Schema in §5 runs inside each DO. Schema version is the `_meta` row `schema_version`, with migrations applied in the DO constructor under `blockConcurrencyWhile` (§11.2). v1 has exactly one instance (`idFromName("owner")`) |
| Auth | **Pairing secret** (decided 2026-12-07) | Single-tenant deploy; a setup page generates a random secret that the extension and PWA send as a bearer token (see "Pairing, not accounts" below). Cloudflare Access is optional: an owner may put it in front as an extra layer, but the app never depends on it |
| Enrichment | Inside the Worker at ingest time | chess.js PGN parse, `[PuzzleThemes]`/`[PuzzleGoals]` extraction, and Lichess themes from `@rematch/tagger`, a TypeScript port of the lichess-puzzler tagger on chessops (§6.2, plan 3.4). No Python |
| Scheduled jobs | DO `alarm()` per user | **Not for capture.** Cloudflare has no chess.com session, and chess.com's bot protection would almost certainly block requests from Cloudflare's servers. Use alarms for a nightly capture check and housekeeping. The check is "no contact from the extension in 48 h" (decided 2026-12-08, plan 1.10), not "no ingest": every sync calls `/api/runs/known` even with no new runs, so a quiet spell of not playing doesn't trip it. Stored in `_meta` (`last_capture_at`, `last_ingest_at`, `capture_stale_since`), reported by `GET /api/status/capture`; push or email later |
| Review | PWA (Vite + chessground + chess.js + ts-fsrs) | Built into the Worker's static assets; installed to the iOS home screen |

**Why a Durable Object per user (not D1):** sharing with other people is a realistic future, and one DO per user is the standard way to give every user their own isolated data on Cloudflare:
- Each user gets their own SQLite database, so no `user_id` column is needed on every table and nothing can leak between users.
- Deleting or exporting a user is one object.
- Load spreads across users automatically.
- The schema is identical whether there's one user or many.
- Going from one user to many later is an auth change, not a data migration.

The trade-off: there's no `wrangler d1 execute` console for poking at data. `GET /api/export` dumps everything as JSON, and read-only SQL comes with the MCP server (§6.6, which replaces the earlier idea of a `GET /api/admin/query` endpoint).

**Puzzle data stays per user, deliberately.** Puzzles look like shared data, and a single shared catalog (in D1) would avoid fetching the same puzzle twice across users. Don't do that: it would mean storing Chess.com's puzzle content once and serving it to other users, which is redistribution. Keeping each user's puzzles in their own DO, fetched with their own session, keeps it "your own data". (One exception: the owner can let Claude look up single puzzles in their own conversations, §6.6.) Only add D1 for anonymous, aggregate-only stats if those are ever wanted.

**Sharing model: self-hosted, each user deploys their own instance (preferred).** Rather than running a multi-user service, publish the repo and let each user deploy a private copy to *their own* Cloudflare account. No one else's data ever passes through the maintainer's infrastructure, no Chess.com content is redistributed, and each user acts only on their own account at their own risk.

- **Deploy with Cloudflare's "Deploy to Cloudflare" button, not with the extension holding an API token.** The button copies the repo into the user's GitHub, provisions the resources declared in the Wrangler config, deploys, and sets up Workers Builds so pushes to their copy redeploy automatically. The alternative, having the extension call the Cloudflare API to upload the Worker, DO migrations and static assets, would require:
  - (a) a long-lived Cloudflare token with Workers-edit rights sitting in extension storage, a high-value secret inside an extension that already holds a chess.com session;
  - (b) reimplementing a deploy pipeline that Cloudflare already provides;
  - (c) its own update mechanism.
- **Pairing, not accounts.** The deployment is single-tenant, so no OAuth or Access is needed:
  1. On first visit to the new Worker URL (`GET /`), a setup page lets the first visitor claim the instance (`POST /api/setup`, decided 2026-12-08: no setup token). The secret is 32 random bytes, base64url. Only its SHA-256 is stored (DO `_meta` key `pairing_secret_sha256`), and the claim is a single `INSERT OR IGNORE`, so two simultaneous claims can't both win. Until paired, anyone who finds the URL can claim it, so the setup page tells the owner to pair right after deploying.
  2. It shows the secret once, as a pairing code for the extension, plus a QR code for the phone. A paired PWA can show both again (Settings → Pair another device). Since 2.2 the setup screen is part of the PWA (served at `/`); the Worker itself only answers `/api/*`.
  3. The extension stores `{workerUrl, secret}` and sends it as a bearer token.
  4. The PWA receives the same token from the QR code and keeps it in IndexedDB. The QR code holds `<origin>/#pair=<secret>`: the fragment is never sent to the server, and the app removes it from the URL and history after checking it with `GET /api/auth/check`. Pasting the code (or the whole link) works too. A device whose code was rotated away is told so and asked to pair again.
  5. Re-pairing (`POST /api/admin/rotate-pairing`, needs the current secret) invalidates old devices.
  - **No recovery path (decided 2026-12-08).** A lost secret can't be recovered or reset over HTTP; the only way back is wiping the DO's data and pairing again. A Cloudflare-secret recovery token was considered and rejected as extra attack surface. Don't add one without asking.
  6. Routes: `/api/version`, `/api/health` and `/api/setup` are public. `/api/admin/*` (rotate, restore) needs the bearer token but not a migrated DO, so the owner can restore after a failed migration. Every other `/api/*` route needs both; `GET /api/auth/check` (204) lets a client test its pairing.
- **Optional later:** add a passkey for the PWA to protect against a lost phone.
- **The DO-per-user design still holds.** A self-hosted deploy has one instance, but the same code could also run as a hosted multi-tenant service later without schema changes.
- **Updates:** users sync their GitHub copy (or enable an update workflow); Workers Builds redeploys. The extension checks a `/api/version` endpoint and warns on a capture-format mismatch.
- **Extension distribution:** GitHub releases and "load unpacked" keep this low-profile. A Chrome Web Store listing for a Chess.com scraper is more visible and subject to store review.

**If instead it became a hosted multi-user service** (not preferred):
1. **Auth:** Access works for a small group of invited users. Beyond that, use real OAuth and per-user API tokens for the extension.
2. **Configuration:** the extension discovers playerId and username from the signed-in page instead of having them hard-coded. (Needed in the self-hosted model too.)
3. **Terms of service:** you would be operating a service that ingests Chess.com data for others. That's a meaningfully bigger exposure than self-hosting.

**Ingest contract:** the extension stays thin. It sends `{run, challengeUuid, view, puzzles:[{id, puzzleObj}]}` (`run` = the run-list entry, `challengeUuid` = the long UUID matched on the run page) exactly as Chess.com returned them, and the Worker does all the parsing. If Chess.com changes a format, the fix then goes in one place (the Worker), and the raw payloads are kept (`raw_json` columns) so they can be parsed again.

## 4. Confirmed endpoints

All are same-origin `https://www.chess.com`, authenticated by the browser session cookie. The sanitized HARs showed no auth headers beyond the cookie.

### 4.1 List recent runs: `GetPuzzlesStats` (Connect RPC, JSON)

```
POST /service/stats/chesscom.stats.v1.StatsService/GetPuzzlesStats
content-type: application/json
connect-protocol-version: 1
x-client-version: Web1_0
accept: application/json, text/plain, */*

{"playerId":"<player-uuid>","timeWindow":"TIME_WINDOW_90_DAYS"}
```

`playerId` is the user's internal Chess.com UUID. Don't hard-code it. **Discovery: CONFIRMED (spike, 2026-12-08).** `GET /home` (signed in) has an inline `context = {...}` object whose `user` holds exactly one `"username":"…"` and one `"uuid":"…"` (the playerId). Pinned regexes: `/"username":"([\w-]+)"/` and `/"uuid":"([0-9a-f-]{36})"/`; take the first match and treat zero matches as breakage.

The relevant part of the response is `puzzlesAttempts`:

```jsonc
{
  "recentPuzzleRushes": [            // last 25 runs, newest first
    { "shortUuid": "etVUz", "timestamp": "2026-12-07T19:08:33Z",
      "type": "PUZZLE_RUSH_TYPE_THREE_MINUTES",
      "result": 15,                  // score; key ABSENT when the score is 0 (abandoned runs)
      "longestStreak": 14, "highestResolvedRating": 1284, "timePerPuzzle": 9 }
  ],
  "recentRatedPuzzles": [            // last 25 rated (non-Rush) puzzles
    { "puzzleId": 3929092, "puzzleRating": 1174, "moveCount": 2, "correctMoveCount": 2,
      "targetSolveTime": 20, "averageSolveTime": 14, "userSolveTime": 6,
      "userPosition": "COLOR_BLACK", "fen3": "r2q1rk1/... w KQ -",
      "isPassed": true }             // isPassed ABSENT when false
  ],
  "recentCustomPuzzles": [           // puzzles opened outside Rush, e.g. reviewing a miss
    { "puzzleId": 1471858, "puzzleRating": 1349,
      "labeledTags": "Mate in 3+, Back Rank Mate",   // Chess.com theme tags; key absent if untagged
      "outcome": 3, "userPosition": "COLOR_WHITE",
      "fen3": "2Q2rk1/5ppp/p7/1p6/3bq3/7P/bP3PP1/2R1R1K1 b - -" }
  ]
}
```

Watch for this: protobuf-JSON leaves out fields that hold default values (`false`, `0`), so treat a missing field as the default.

**`recentCustomPuzzles`, tested 2026-12-08 (owner, puzzles 2305642 and 5112050 on the web puzzle page):**
- One entry per attempt, added when the attempt ends; `timestamp` is the end (it showed up within seconds). Opening the page adds nothing.
- `outcome`: **1** failed, **2** solved after a mistake (a Retry stays the same attempt and the same single entry), **3** solved cleanly.
- No start time and no solve time. The solve clock starts at the page's "Solve" button (which plays the setup move), so "link opened → `timestamp`" overstated a ~18 s solve as ~35 s.
- **Decided against (2026-12-08):** reviewing by opening the puzzle on Chess.com and grading from `outcome`. It can't grade by time (no Easy, fast = slow), and grades would wait for the extension's next sync. Reviews stay in the PWA board (§6.3). If ever useful, these entries could be recorded like Rush encounters (1 → Again, 3 → Good).

### 4.2 Run details: `challenge/view` (REST, JSON)

```
GET /callback/tactics/challenge/view?challengeId=98ef43a0-f271-11f1-914e-0fc49f0c8f19
```

```jsonc
{
  "isCompleted": true, "type": "three_minutes", "date": 1796670513,
  "duration": 158, "average": 9,
  "problems": [
    { "problemId": 1471858, "rating": 1349,
      "initialFen": "2Q2rk1/5ppp/p7/1p6/3bq3/7P/bP3PP1/2R1R1K1 b - -",  // BEFORE the opponent's setup move
      "userColor": "white", "isPassed": false, "isComplete": true }
  ]
}
```

- `initialFen` is the position **before** the opponent's setup move. The side to move in it is the opponent, and `userColor` is the solver.
- The response contains no solution moves, no per-puzzle time and no record of what the owner played. That's why §4.4 is needed.
- This endpoint **only takes the long UUID**. `challengeId=etVUz` returns 404. The run list (§4.1) only gives `shortUuid`.
- **Mapping: CONFIRMED, regex pinned (spike, 2026-12-08).** The HTML of `GET /puzzles/rush/{username}/{shortUuid}` holds about 10 UUIDs (theme IDs, playerId, third-party keys), but the long UUID appears exactly once, as an inline JS property: `rushId: '98ef43a0-f271-11f1-914e-0fc49f0c8f19',`. Pinned regex: `/rushId:\s*'([0-9a-f-]{36})'/`. Exactly one match is required; anything else is breakage.

### 4.3 Other endpoints seen (not needed for v1)

- `GET /callback/tactics/challenge/stats/user?typeCode=three_minutes` → `{"bestScores":{"global":18,"day":15,"week":15}}`
- `GET /callback/tactics/stats/user` → puzzle rating, streaks, and totals for the puzzle path
- Public puzzle page `GET /puzzles/problem/{id}`, signed out: the meta description has the rating and average time, a "practice" link carries the FEN, and the board image is at `/share/puzzle/default/{id}`. No solution is shown.

### 4.4 Solution moves, themes and annotations: signed-in puzzle page (CONFIRMED)

The solution can't be rebuilt from the engine. In 1471858, 11 different Black setup moves all leave White with a forced mate, so Chess.com's actual moves are required.

**What the PGN-download HAR showed:** clicking PGN or share makes **no network request for moves**. The PGN is built in the browser from puzzle data the signed-in page already holds. The share modal then posts that data to render a GIF:

```
POST /callback/game/dyn-gif
{"tcn":"CJ69!9c6J767","flip":0,"isChess960":0,
 "initialSetup":"2Q2rk1/5ppp/p7/1p6/3bq3/7P/bP3PP1/2R1R1K1 b - - 0 1"}
```

`tcn` is Chess.com's compact move encoding: 2 characters per move, covering the setup move followed by the full solution. Decoded and verified with python-chess for 1471858:

```
...Qd5  Qxf8+ Kxf8  Rc8+ Qd8  Rxd8#      (UCI: e4d5 c8f8 g8f8 c1c8 d5d8 c8d8; final position is checkmate)
```

TCN decoder, verified on the example above:

```python
T = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!?{~}(^)[_]@#$,./&-*++="
# square index i: file = i % 8, rank = i // 8  (a1=0 'a', b1=1 'b', ..., h8=63 '9')
for each pair (c1, c2):
    f, t = T.index(c1), T.index(c2)
    if t > 63:                      # promotion: piece = "qnrbkp"[(t-64)//3]; direction = (t-1)%3 - 1
        promo = "qnrbkp"[(t - 64) // 3]
        t = f + (8 if white_moving else -8) + ((t - 1) % 3) - 1
    move = (f -> t, promo)
```

The promotion branch follows the community-documented TCN spec but hasn't been tested against real data yet. Add a fixture with a promotion. The JS port is about 15 lines.

**What the signed-out puzzle page embeds** (an inline script on `/puzzles/problem/{id}`; no moves, no tags):

```js
puzzle: {"id":1278569,"initialFen":"5kr1/8/p3Qpr1/1p4p1/8/1P2PP2/q5PP/3R2K1 b - - 0 1",
         "colorOfUser":"white","rating":1303,"passRate":73.4,"attemptCount":20080,"targetSeconds":36}
```

`passRate` and `attemptCount` are live counters (1471858 went from 70.5 % / 23029 to 70.4 % / 23045 in a day), so ingest overwrites them with the latest values. `targetSeconds` is a useful extra: Chess.com's own target solve time, which could set a per-puzzle "Good" threshold in the review app.

**Signed-in puzzle page: CONFIRMED.** When the page is fetched in the signed-in session, the same inline object adds `tcnMoveList` and a **fully annotated PGN**. It takes one GET per puzzle and needs no solving UI:

```
fetch('/puzzles/problem/{id}') → HTML; extract with  /puzzle: (\{.*?\}),\s*\w+:/  then JSON.parse
```

```jsonc
{
  "id": 1471858,
  "initialFen": "2Q2rk1/5ppp/p7/1p6/3bq3/7P/bP3PP1/2R1R1K1 b - - 0 1",
  "tcnMoveList": "CJ69!9c6J767",
  "colorOfUser": "white", "rating": 1349, "passRate": 70.5, "attemptCount": 23029,
  "targetSeconds": 36,
  "pgn": "[SetUp \"1\"]\n[FEN \"2Q2rk1/...\"]\n[ChessExplanationEngineVersion \"Explanation Engine 1.220.4\"]\n[BestPitchAlternative \"-7.5: 1.Qxe1+ Rxe1 2.Rxc8 Rd1 3.Bf6 f4\"]\n[SecondBestPitchAlternative \"-3.91: 1.Qa8 Qxa8 2.Rxa8 Rc6 3.h6 Ra1\"]\n[PuzzleGoals \"Checkmate\"]\n[PuzzleThemes \"MateIn3Plus,BackRankMate\"]\n[PuzzleID \"OTE4NjkzODMxMDM1OTY2NjAyOQ==-e4d5\"]\n\n1... Qd5 { mistake } { Qxf8+: M5, Re8: 0 } 2. Qxf8+ { brilliant } { Kxf8: M4 } 2... Kxf8 { forced } { Rc8+: M3, Rcd1: -6.47 } 3. Rc8+ { greatFind } { Qd8: M2 } 3... Qd8 { forced } { Rxd8#: M1, Rec1: -4.78 } 4. Rxd8# { best } 1-0"
}
```

What the PGN gives us:
- **Machine-readable themes:** the `PuzzleThemes` header (`MateIn3Plus,BackRankMate`). It's one tag source; the Lichess tagger is the other (§6.2), because Chess.com's tags are often broad ("Endgame tactics", "Mate in 3+") and can miss a motif.
- **Goal:** the `PuzzleGoals` header (`Checkmate`, presumably also material-win goals).
- **The setup move and solution in SAN.** Parse the mainline with chess.js; `tcnMoveList` is a cross-check. The TCN decoder above is only a fallback.
- **Per-move annotations:** move quality (`mistake`/`brilliant`/`greatFind`/`forced`/`best`) plus engine evaluations of the main alternatives at each move (e.g. at move 2, `Rcd1: -6.47`). These are good material for the back of the card: "the tempting alternative and why it fails".
- **`BestPitchAlternative`:** what happens if the opponent doesn't blunder. This is context only; don't show it while solving.
- **Eval sign (confirmed 2026-12-08):** evaluations are from White's point of view, whoever is to move. In 5117752 (Black to solve), Black's winning `Qh1+` is `-7.28`; in 1471858, White's mate is `M5`. Flip the sign for a Black solver when showing "why the alternative fails".
- **Result:** mate puzzles end `1-0`/`0-1`; material puzzles end `*` (5117752, goal `WinMaterialQueen`).

**Confirmed (spike, 2026-12-08):** fetching a puzzle page doesn't record an attempt or a view. 2551972 was in neither `recentRatedPuzzles` nor `recentCustomPuzzles` before or after the fetch.

## 5. Data model (SQLite inside each user's Durable Object)

Times are ISO-8601 `TEXT` (UTC), booleans are `INTEGER` 0/1, and structured values are JSON `TEXT`. Themes get their own table so "miss rate by theme" is a plain join.

```sql
CREATE TABLE runs (
  short_uuid TEXT PRIMARY KEY,
  challenge_uuid TEXT UNIQUE,              -- resolved per §4.2
  played_at TEXT, type TEXT,
  score INTEGER, longest_streak INTEGER, highest_resolved_rating INTEGER,
  time_per_puzzle INTEGER, duration_s INTEGER,
  raw_json TEXT,                            -- list entry + challenge/view response, verbatim
  parser_version INTEGER,                   -- §11.3
  captured_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE puzzles (                      -- one row per Chess.com puzzle, shared across runs
  puzzle_id INTEGER PRIMARY KEY,
  rating INTEGER, initial_fen TEXT, user_color TEXT,
  setup_move_uci TEXT, solution_uci TEXT,   -- JSON array, from PGN mainline (tcn as cross-check)
  pgn TEXT,                                 -- full annotated PGN (move quality + alternative evals)
  tcn_move_list TEXT,
  cc_goal TEXT,                             -- PGN [PuzzleGoals], e.g. Checkmate
  target_seconds INTEGER, pass_rate REAL, attempt_count INTEGER,
  raw_json TEXT,                            -- the page's puzzle object, verbatim
  parser_version INTEGER,                   -- §11.3
  enriched_at TEXT
);

CREATE TABLE puzzle_themes (                -- [PuzzleThemes] (source 'chesscom') + the Lichess tagger (source 'lichess', §6.2)
  puzzle_id INTEGER REFERENCES puzzles, theme TEXT, source TEXT DEFAULT 'chesscom',
  PRIMARY KEY (puzzle_id, theme, source)
);

CREATE TABLE run_puzzles (                  -- every puzzle seen in every run, passed or not
  short_uuid TEXT REFERENCES runs, puzzle_id INTEGER REFERENCES puzzles,
  position INTEGER, is_passed INTEGER,
  PRIMARY KEY (short_uuid, puzzle_id)
);
CREATE INDEX run_puzzles_puzzle ON run_puzzles(puzzle_id);  -- theme join, "seen before?" lookups, FK checks

CREATE TABLE cards (                        -- FSRS state; one card per missed puzzle
  puzzle_id INTEGER PRIMARY KEY REFERENCES puzzles,
  source TEXT DEFAULT 'rush_miss',          -- later: 'lichess_theme', 'own_game'
  fsrs TEXT,                                -- JSON ts-fsrs Card: due, stability, difficulty, reps, lapses, state...
  due TEXT, suspended INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX cards_due ON cards(due) WHERE suspended = 0;

CREATE TABLE reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT, puzzle_id INTEGER REFERENCES cards,
  reviewed_at TEXT, rating INTEGER,         -- 1 Again, 2 Hard, 3 Good, 4 Easy
  source TEXT DEFAULT 'pwa',                -- 'pwa' (played in the review app) | 'rush' (seen again in a Rush run, §6.1)
  short_uuid TEXT REFERENCES runs,          -- set when source = 'rush'; UNIQUE with puzzle_id keeps re-ingest idempotent
  solve_ms INTEGER, correct INTEGER, first_wrong_move_uci TEXT,
  UNIQUE (puzzle_id, short_uuid)
);

CREATE TABLE _meta (                        -- key/value: pre-migration PITR bookmarks, pairing secret, last ingest, upstream version cache
  key TEXT PRIMARY KEY, value TEXT
);
```

**Migration v2 (Phase V, §6.5; release 0.2.0, built 2026-12-11):** two new tables, no changes to existing ones (expand only, §11.2):

```sql
CREATE TABLE practice_attempts (              -- visualisation practice; never read by FSRS or the due queue
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  puzzle_id INTEGER REFERENCES puzzles,
  mode TEXT,                                  -- 'notation' | 'text' | 'blindfold' | 'readline'
  attempted_at TEXT, correct INTEGER, solve_ms INTEGER, first_wrong_move_uci TEXT,
  peeks INTEGER DEFAULT 0, notation_errors INTEGER DEFAULT 0,
  UNIQUE (puzzle_id, mode, attempted_at)
);
CREATE INDEX practice_attempts_mode ON practice_attempts(mode, puzzle_id);

CREATE TABLE drill_results (                  -- notation drills (§6.5 level 0)
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT,                                  -- 'find' | 'name' | 'colour'
  finished_at TEXT, correct INTEGER, total INTEGER, ms INTEGER,
  UNIQUE (kind, finished_at)
);
```

It's the first migration after v1. Before it shipped, the fixture-DB upgrade test (§11.6, U.2) landed and the restore self-test passed on Cloudflare (§11.2, V.0). The pre-migration bookmark is stored under the target version, so on the owner's object the upgrade to v2 is undone with `POST /api/admin/restore` `{"targetVersion": 2}`.

Schema version is the `_meta` row `key = 'schema_version'` (§11.2). `PRAGMA user_version` was the first choice, but DO SQLite rejects it (and `schema_version`, `application_id`) with `SQLITE_AUTH` (found 2026-12-08). `parser_version` and `_meta` are part of migration v1.

**Foreign keys are enforced.** DO SQLite has `PRAGMA foreign_keys` on by default, so the `REFERENCES` clauses above are real constraints. Ingest must write parents first: `runs` and `puzzles` before `run_puzzles`, `cards` before `reviews`.

Miss rate by theme:

```sql
SELECT t.theme, COUNT(*) AS seen, SUM(1 - rp.is_passed) AS missed,
       ROUND(1.0 * SUM(1 - rp.is_passed) / COUNT(*), 3) AS miss_rate
FROM run_puzzles rp JOIN puzzle_themes t USING (puzzle_id)
GROUP BY t.theme HAVING seen >= 5 ORDER BY miss_rate DESC;
```

**Store every puzzle from a run, not just the misses** (except one left unfinished when time ran out, §6.1 step 5). That gives a denominator: the miss rate for a theme is misses with that tag divided by all puzzles seen with that tag. Counting misses alone would just show which themes come up most often. It costs about 15–20 PGN fetches per run, which is fine.

## 6. Component behavior

### 6.1 Capture (extension)

On `chrome.alarms` every 4 hours, and also on browser startup:
1. Call `GetPuzzlesStats` and collect the `shortUuid`s that aren't already in `runs` (`GET /api/runs/known?shortUuids=…` returns the stored ones and `newestPlayedAt` for step 2). The list may be empty (no recent runs): the call is also the capture heartbeat (§3 "Scheduled jobs").
2. **Gap check:** if the oldest of the 25 returned runs is newer than the newest run already stored, some runs fell out of the window. Record that and show a badge on the extension. (Implemented in 1.9: only when the list was cut short, i.e. it holds `stats.listLimit` (25) runs or the newest stored run is older than `stats.windowDays` (90); a short, recent list just means few runs were played. The badge reads "gap" and stays until dismissed in the popup.)
3. For each new run, fetch `/puzzles/rush/{username}/{shortUuid}` (username discovered from the signed-in page) and extract its `challenge_uuid` (§4.2). Then call `challenge/view` and send `POST /api/ingest` `{run, challengeUuid, view, puzzles: []}`; the Worker upserts `runs`, a bare `puzzles` row per puzzle, and `run_puzzles`.
4. Ask `GET /api/puzzles/pending` for puzzles that still have no puzzle object (missed ones first), fetch `/puzzles/problem/{id}` for each (§4.4), extract the `puzzle: {...}` object with the configured regex, and send them with `POST /api/puzzles` `{puzzles: [{id, puzzleObj}]}` (up to 100 per request). The Worker parses the `pgn` for the setup move, the solution, `PuzzleThemes` and `PuzzleGoals`, and keeps `targetSeconds`, `passRate`, `tcnMoveList` and the raw object. Because pending is a server-side list, a puzzle page that failed to fetch last time is simply retried next sync. (`POST /api/ingest` also accepts puzzle objects inline.)
5. **Cards and Rush encounters** (in the Worker, at ingest; decided 2026-12-07):
   - The first time a puzzle is missed, create a new `cards` row (FSRS state New, due now).
   - Every later Rush encounter of a puzzle that already has a card is recorded as an FSRS review with `source='rush'` and `short_uuid` set: a **miss is Again** (a lapse), a **pass is Good**. Rush gives no per-puzzle time, so `solve_ms` is null and a pass is never upgraded to Easy.
   - The run that created the card doesn't also review it.
   - Apply encounters in `played_at` order. FSRS needs reviews in time order, so an encounter older than the card's latest review (a late backfill) is stored but not applied to the card state.
   - The `UNIQUE (puzzle_id, short_uuid)` constraint makes re-ingesting a run a no-op.
   - **Implementation (1.6):** an encounter is acted on only when its `run_puzzles` row is first inserted, so re-ingest never adds a card or review, and the creating run never reviews its own card. A new card is created at, and due at, the run's `played_at`. "Older than the card's latest review" means `played_at` ≤ the card's FSRS `last_review` (or its `created_at` if never reviewed). Card state is stored as `{fsrs_lib, params_version, card}`.
   - **Unfinished puzzles (decided 2026-12-08):** a problem with `isComplete: false` that wasn't passed (on screen when time ran out) keeps its `puzzles` row and stays in the run's `raw_json`, but gets no `run_puzzles` row: no card, no review, no effect on miss rates. **Confirmed 2026-12-08** with real run `68LKoL` (fixture; ended on time at 181 s): its last problem comes back `isComplete: false`, `isPassed` omitted.
   - Every puzzle in the run gets a bare `puzzles` row from `challenge/view` (rating, FEN without move counters, colour); a puzzle object, when sent, fills in the rest. A puzzle object that fails to parse is stored in `raw_json` with `parser_version` set and reported back; the run is still ingested.
6. Throttle to at most about 1 request per second, and back off on 429 or 403.
7. **Detect breakage:** if a response doesn't match the expected shape, or returns HTML (a Cloudflare challenge page), stop the sync, set the badge to "!" and log the raw response. A challenge page is recognised by `challengeRegex` from `/api/capture-config` (default `DEFAULT_CHALLENGE_REGEX` in `@rematch/shared`: the "Just a moment" title, `_cf_chl_opt`, `cf-chl-` ids or the `/cdn-cgi/challenge-platform/h/` orchestrator), and the problem names the text that matched. Not the bare word `challenge-platform`: Cloudflare's bot-detection script (`/cdn-cgi/challenge-platform/scripts/jsd/main.js`) is injected into ordinary pages, and matching it stopped capture at identity on 2026-12-16 (extension 0.1.1 fixed it). The regex lives in the Worker's config so the next false alarm needs only a deploy.

**Spike result: CONFIRMED (2026-12-08, Brave).** All capture runs in the background service worker; no chess.com tab is needed.
- Every GET (run page, `challenge/view`, signed-in puzzle page, `/home`) carries the session and gets through Cloudflare as is.
- The `GetPuzzlesStats` POST returns a bare 403 (empty body, no challenge page) when it carries `Origin: chrome-extension://…`. It returns 200 once a `declarativeNetRequest` **session rule** sets `Origin: https://www.chess.com` and `Referer: https://www.chess.com/puzzles/rush` on the worker's own requests (`condition: {urlFilter: "|https://www.chess.com/", tabIds: [-1], resourceTypes: ["xmlhttprequest","other"]}`).
- It must be a session rule: `tabIds` isn't allowed in static rulesets. Session rules are cleared on browser restart, so the extension re-registers the rule in `runtime.onStartup` / `onInstalled` and before every sync. Permission: `declarativeNetRequestWithHostAccess`.
- `tabIds: [-1]` keeps the rule off the user's own chess.com tabs.
- Fallback if this ever stops working: run only `GetPuzzlesStats` via `chrome.scripting.executeScript` in a chess.com tab, which also worked in the spike.

Manual backstop: a "Sync now" button in the extension popup. The popup also has **Open Rematch** (once paired), which opens the paired Worker's root, the review app, in a new tab.

**Implementation (1.9, `extension/`).** `src/sync.ts` holds every step and uses no `chrome.*` API, so it's tested in workerd against the real Worker with a fixture-backed fake chess.com; `src/background.ts` wires it to Chrome.
- Order per sync: `/api/version` handshake (too old/too new stops before touching chess.com) → `/api/capture-config` → DNR rule → send the outbox → identity → run list → `runs/known` → new runs **oldest first** (so encounters arrive in `played_at` order) → up to 100 pending puzzle pages, posted in batches of 20.
- Throttle: `minIntervalMs` between chess.com requests. A 429 or 403 stops the sync; automatic syncs then pause 15 min, doubling per repeat up to 24 h ("Sync now" ignores the pause). A Cloudflare challenge page counts as breakage even with a 403.
- Breakage ("!" badge, raw response start shown in the popup): no username/playerId on `/home` (also what being signed out looks like), a non-JSON or wrongly shaped run list or `challenge/view`, a run page without exactly one UUID, a puzzle page without the object, or the Worker refusing a payload as `bad_payload`. A puzzle page that 404s is skipped and stays pending.
- Outbox (`chrome.storage.local`, at most 200): an ingest payload the Worker couldn't take (unreachable, 5xx, 426, 409) is kept with its capture protocol and sent first next sync. One the Worker refuses as malformed is dropped (it would block every sync); the run is fetched again as it's still not known.
- The service worker stays alive through a long sync because each step writes progress to `chrome.storage.session` (an extension API call), which the popup also shows.
- The Worker URL needs an optional host permission, requested when the options page saves it; it must be https (or `http://localhost` for `wrangler dev`).

### 6.2 Enrichment

- **v1:** Chess.com themes from the PGN `[PuzzleThemes]` header, plus PGN parsing with chess.js. No engine needed. On the card back, show the annotated alternatives from the PGN comments (e.g. "Rcd1? −6.47").
- **Lichess themes (plan 3.4, built 2026-12-10):** `packages/tagger` (`@rematch/tagger`) is a TypeScript port of [lichess-puzzler](https://github.com/ornicar/lichess-puzzler) `tagger/` at commit `8e24b6d` (AGPL-3.0, like Rematch), on [chessops](https://github.com/niklasf/chessops) (GPL-3.0-or-later). It finds specific motifs from the moves themselves (promotion, underPromotion, fork, pin, skewer, deflection, hangingPiece, backRankMate, …). It replaces the earlier plan of a local Python script.
  - **Input:** `cook({fen, moves, cp})`. `fen` is `initial_fen` (before the setup move), `moves` is `setup_move_uci` + `solution_uci`, and the solver is the side not to move, i.e. `user_color`. This is exactly upstream's `Puzzle`.
  - **`cp`** only picks one of crushing (> 600) / advantage (> 200) / equality when the line doesn't end in checkmate (mates are found from the board). It's Chess.com's evaluation of the solver's first move in the PGN alternatives (§4.4), turned from White's side to the solver's. With none, those three tags are left out rather than guessed.
  - **Not ported:** `zugzwang`, which upstream decides with a deep Stockfish search. No puzzle gets that tag.
  - **Where:** at ingest, right after the Chess.com themes, the puzzle's `source='lichess'` rows are replaced. A tagger error is reported in the ingest summary (`tagErrors`) and leaves the puzzle without Lichess tags; it never fails the ingest.
  - **Versioned** like the parser (§11.3): `TAGGER_VERSION` in `worker/src/tags.ts`. The tagged version is the `_meta` row `lichess_tagger_version`; while it's behind, the DO alarm re-tags every stored puzzle from `raw_json` in batches of 200 (cursor in `_meta` `lichess_retag_after`), then goes back to the nightly schedule. A puzzle whose `raw_json` no longer parses loses its Lichess rows rather than keep an old version's. `POST /api/admin/retag` (`{"force": true}` to redo it at the current version) does up to 25 batches (5,000 puzzles) per call and returns `{tagged, failed, done}`; with `done: false`, call again (the alarm also carries on).
  - **Agreement with Chess.com** on the fixtures: 5117752 is a skewer for both. 1471858 is `MateIn3Plus, BackRankMate` for Chess.com but `mateIn3, mate, attraction, sacrifice, long` for Lichess: Lichess's back-rank mate needs the king's own pieces on all three squares in front of it, and e7 is empty (covered by White's e1 rook).
  - **Due queue:** each card has `chesscomThemes` and `lichessThemes` (each sorted in code), plus `themes`, both lists together, for app versions from before 3.4.
  - **On the card back** (§6.3) Chess.com's themes come first, then Lichess's, each theme once: a Lichess tag with the same label as a Chess.com theme is dropped (`backRankMate` next to `BackRankMate`), and Lichess's plain "Checkmate" is dropped next to a named mate pattern. Mate counts from either source (`mateIn2`, `MateIn3Plus`) and Lichess's length and evaluation tags (oneMove, short, long, veryLong, crushing, advantage, equality) describe the puzzle, not the tactic: stored for stats but not shown.

### 6.3 Review PWA

- **Queue:** cards with `due <= now`, oldest first. Cap new cards per day (setting, default 10).
- **Implementation (2.1, `worker/src/review.ts`; decided 2026-12-08):**
  - `GET /api/due?tz=<IANA>&limit=` (default UTC, 100; max 500) returns `{now, dayStart, timeZone, newCardsPerDay, easyUnderSec, hardOverSec, easyPerMoveSec, hardPerMoveSec, newIntroducedToday, learnAheadMin, counts: {review, new, ahead}, cards, nextDueAt}` (the grading thresholds ride along so the app can grade from a cached queue). Due reviews come first (oldest due first), then today's new cards (oldest miss first). Each card carries what the board needs: `initialFen`, `userColor`, `setupMoveUci`, `solutionUci`, `pgn`, `goal`, `themes`. Only cards whose puzzle page has been fetched are listed. `nextDueAt` tells the app when to look again (e.g. after a learning step).
  - **Learn ahead** (owner request 2026-12-11): when no review and no new card is due now, the queue is instead the cards due within `learnAheadMin` minutes (setting, default 20, 0-120, 0 off; `_meta` `setting_learn_ahead_min`), soonest first, counted in `counts.ahead`; `nextDueAt` is then the first card due after that window. FSRS's learning steps (1 and 10 min; relearning 10 min) would otherwise bring a missed card back just after the session ended, and it would wait for the next session. A card shown early is reviewed at the time it's actually done, so FSRS schedules from that. Home says "N cards come back within 20 min; Start review shows them now."
  - **Batches in a session:** the app plays the queue it loaded, then loads again; cards due by then (often the same session's misses) form the next batch. The count runs on across batches ("3 of 3", not "1 of 1"), and the first card of a later batch says "Second look at N cards from earlier" (with "(a few minutes early)" when looked ahead) or, if some are new to the session, "N more cards are due".
  - **The day is the owner's local day**: the app sends its time zone and the new-card cap counts from local midnight. A card counts against the cap when its first review of any kind is a review-app review that day; one first seen again in a Rush run doesn't.
  - **Settings**: `GET`/`PUT /api/settings` `{newCardsPerDay, learnAheadMin, easyUnderSec, hardOverSec, easyPerMoveSec, hardPerMoveSec}`; `PUT` takes any subset. `newCardsPerDay` 0-1000 (`_meta` `setting_new_cards_per_day`); the one-move grading thresholds are whole seconds 1-600 (`setting_easy_under_sec`, `setting_hard_over_sec`), with `easyUnderSec ≤ hardOverSec` (a stored pair out of order reads as the defaults, 5 and 15); the per-extra-move allowances are whole seconds 0-600 (`setting_easy_per_move_sec`, `setting_hard_per_move_sec`), with `easyPerMoveSec ≤ hardPerMoveSec` (defaults 2 and 5, same fallback).
  - `POST /api/review` `{puzzleId, reviewedAt, rating, solveMs, correct, firstWrongMoveUci}` → `{recorded, applied, card: {puzzleId, due, state, reps, lapses}}`. The app grades; the server checks that `rating` is 1 (Again) exactly when `correct` is false. A resend of a review already stored (same puzzle and `reviewedAt` to the second, source `pwa`) changes nothing and returns `recorded: false`, so the app can retry a failed save safely. A review not newer than the card's latest review is stored but not applied (same rule as Rush encounters). A review time more than 5 minutes in the future is rejected.
- **Card flow:** show `initial_fen` with the board oriented to `user_color` → animate the setup move → the user plays the solution. Opponent replies auto-play, so a multi-move solution is played out fully. The first wrong move ends the graded attempt; the solver then replays the puzzle from the start until it's right (see below).
- **Implementation (2.3, `pwa/src/player.ts` rules, `pwa/src/review.ts` screen; decided 2026-12-09):**
  - chessground (board) + chess.js (legality). The solve timer (`solveMs`) starts when the setup move's animation ends and stops at the solving or first wrong move. The app's pauses and animations for auto-played replies are subtracted, so it counts only the solver's thinking time.
  - **Any checkmate counts.** Chess.com accepts any mating move, so a legal move other than the stored one is correct if it gives checkmate, at any point in the solution (the puzzle ends there). Otherwise moves must match `solutionUci` exactly, promotion piece included (`e7e8n` ≠ `e7e8q`). A promotion asks for the piece.
  - **No hints the Rush doesn't give** (owner feedback 2026-12-09): the prompt says only whose move it is, not the puzzle's goal or themes.
  - **A miss must be fixed before moving on** (owner feedback 2026-12-09): a wrong move stays on the board (red arrow) and, once the engine has it (below), the opponent's answer is played after it (blue arrow), so the solver sees what the move runs into (owner request 2026-12-17; before that the move was taken back). The review is sent then, as Again with `firstWrongMoveUci`. There is no Next: the solver taps Try again and replays from the setup move. From the second miss at the same move, that move is shown (green arrow) when the solver reaches it. Retries record nothing more; Next appears once the line is played through, beside **Play again** (owner request 2026-12-11), which starts the card over from the setup move as many times as the solver likes, after a miss or a clean solve. Replays are never graded or recorded.
  - **Slip take-back** (owner request 2026-12-19, for a fat-fingered move): after the first wrong move on a card, **Slip, take it back** sits beside Try again, once per card. It undoes the move and the solver carries on from the same position, still on the first attempt; the clock keeps running, so the slip costs its time and usually the grade drops by time rather than to Again. A second wrong move after a take-back is a real miss, saved at once, with no take-back offered. So a first miss is held, not posted, until the solver moves on: Try again, leaving the card (Home), or the app going to the background (`visibilitychange` to hidden), each of which saves it as Again. Practice (§6.5) has the same take-back for a legal wrong move; refused notation already costs nothing. Confirming every move was considered and rejected: it slows every move and Puzzle Rush doesn't do it.
  - The first attempt's review is posted as soon as it ends (solved, or a miss once it can no longer be taken back); if that fails, the card offers Retry, and the review is also kept in memory and resent before the next batch of cards is loaded. The grade is set from `solveMs` (below) and shown with the time.
  - Queue: the app works through the `/api/due` batch, then asks again; when nothing is due it shows `nextDueAt`.
- **Grading:** automatic, with time as part of the grade. Thresholds are configurable; suggested defaults:
  - Wrong move → **Again**
  - Correct in more than 15 s → **Hard**
  - Correct in 5–15 s → **Good**
  - Correct in under 5 s → **Easy**

  Rush runs average about 9–11 s per puzzle, so "Good" means roughly Rush pace.

  **Implementation (2.4, `grade()` in `pwa/src/player.ts`; decided 2026-12-09):** whole-second thresholds from settings, scaled by the number of solver moves `n = ceil(solutionUci.length / 2)` (decided 2026-12-10): Easy cutoff `easyUnderSec + (n−1)·easyPerMoveSec`, Hard cutoff `hardOverSec + (n−1)·hardPerMoveSec` (defaults: 5/15 for one move, +2/+5 per extra move, so a three-move puzzle is Easy under 9 s and Hard over 25 s). `solveMs` below the Easy cutoff → Easy, above the Hard cutoff → Hard, otherwise Good (both ends inclusive). `solveMs` excludes the opponent's auto-played replies. A retry after a miss never changes the grade (Again).
- **Card back (2.4, `pwa/src/back.ts`):** once the line is played through, the screen lists Chess.com's annotated line from `puzzle.pgn`: each move with its quality label (Brilliant, Great find, Mistake, …), its evaluation, and the other candidates Chess.com considered at that ply. Evaluations are shown from the solver's side (plus is good for you), and Chess.com's mate counts, which are in half-moves (`M5` before Qxf8+ … Rxd8# in 1471858), are shown as full moves ("Mate in 3"). The first wrong move is listed under the move it replaced, with its evaluation when Chess.com listed it and "not rated by Chess.com" otherwise (2.7 fills that gap). Tapping a move, or Start/‹/›, shows that position on the board. A PGN that can't be parsed just leaves the back out. The puzzle's themes head the back (owner request 2026-12-09): Chess.com's `PuzzleThemes` (`MateIn3Plus` → "Mate in 3+"), then the Lichess tagger's (`underPromotion` → "Underpromotion"), each theme once (§6.2, 3.4); they're never shown while solving.
- **Why a move was wrong (2.7; `pwa/src/engine.ts`, `pwa/src/explain.ts`; decided 2026-12-09):** an engine in the PWA analyses each wrong move and shows a short reason, the opponent's answer, and the evaluations of the move and of the solution's move ("Misses mate in 3. Black answers Bxf2+." / "Engine: this move 0.0 · solution Mate in 3"). The answer is also played on the board with a blue arrow (§6.3 above). **Show me** (when the line goes past the answer) plays the wrong move and up to six engine moves after it from the position before the miss, then goes back to the answer. Chess.com's PGN alternatives only cover the moves it lists, so they're kept for the card back, with the engine's evaluation filling in for a move Chess.com didn't rate.
  - **Engine:** Stockfish 19 via the `stockfish` npm package (GPL-3.0), the **lite single-threaded** build: ~1.9 MB (1.2 MB gzipped), and it needs no cross-origin isolation (`SharedArrayBuffer`), only `'wasm-unsafe-eval'` in `script-src`. Shipped unchanged under `/engine/<package version>/` (immutable), run in a Web Worker, started when the review screen opens and closed when it's left. The service worker keeps it in its own cache (`rematch-engine-v1`) that survives app updates; other versions are dropped.
  - **Search:** two searches per miss, one after the wrong move and one after the solution's move, each `go depth 16 movetime 3000` (0.1–0.4 s on a desktop). A result that arrives after the solver tapped Try again is dropped.
  - **Reason**, first that applies: stalemate or another draw; allows mate in N; material lost along the engine's line (judged at its first quiet point after the opponent's answer, up to 10 plies; named as the queen, a rook, the exchange, a bishop or knight, pawns, or "material"); misses mate in N (or mates more slowly); the solution is at least 1.5 pawns better ("Lets the advantage go" if the move leaves ≤ +0.5, else "Wins less than the solution"); otherwise the engine rates it close at this depth. Evaluations are from the solver's side, with mates counted in the solver's moves from the position before the move.
  - The engine never changes the grade: the review was already sent when the miss happened.
- **FSRS:** `ts-fsrs` with default parameters to start. Once there are a few hundred reviews, fit personal parameters with the FSRS optimizer.
- **Theme dashboard:** miss rate by tag (with the denominator from §5), puzzles currently due by tag, and a trend over time.
  - **Stats API (3.1, `worker/src/stats.ts`; decided 2026-12-10):** `GET /api/stats?tz=<IANA>&minSeen=5&weeks=12&recentDays=30` (ranges 1-1000, 1-104, 1-365) returns `{now, timeZone, minSeen, recentDays, totals, themes, trend}`.
  - **One theme, both sources:** themes are grouped by label (`themeKey` in `@rematch/shared`, the same labels as the card back), so Chess.com's `BackRankMate` and Lichess's `backRankMate` are one theme, and a puzzle tagged by both counts once. Labels that make different claims stay apart: Chess.com's "Mate in 3+" (three or more) and Lichess's "Mate in 3".
  - **Per theme:** `seen`/`missed`/`missRate` over Rush encounters (`run_puzzles`, the §5 denominator; review-app reviews don't count here); the same for the last `recentDays` days (`recent`); `cards` (not suspended) and `due` now (new cards included, before the daily cap); review-app `reviews` `{count, correct}`; `sources`, `codes`, and `kind`: `puzzle` for mate counts from either source (`mateIn3`, `MateIn3Plus`) and Lichess's length and evaluation tags (`short`, `crushing`, …), `motif` otherwise. They're included, marked, so the dashboard can show them apart.
  - **Ranking:** a theme is `rated` once seen `minSeen` times (5, as in §5). Rated themes come first, highest miss rate first; then the rest, most seen first. Unrated themes are still listed, so their due cards show.
  - **Totals** add `runs` and `untaggedSeen`: encounters of puzzles with no themes yet (page not fetched), which count in the totals but no theme.
  - **Only complete runs count for themes** (owner report 2026-12-18: every theme sat at 30-40%): the extension fetches missed puzzles' pages first (§6.1), so while it catches up the themed puzzles are mostly misses and every theme's rate is inflated towards the same number. A theme's `seen`/`missed`/`recent` therefore count only runs whose every puzzle has its page fetched (`puzzles.raw_json`) or already has themes; `totals.themedRuns`/`pendingRuns` say how many runs are in and out, and the dashboard says so while some wait. The overall rate and the trend still count every run.
  - **Share of misses** (owner request 2026-12-18): `missShare` = the theme's misses ÷ `totals.themedMissed` (all misses in the counted runs). The miss rate answers "how likely am I to miss a puzzle with this theme" (it ranks the weakest themes); the share answers "how many of my misses had it". A puzzle has several themes, so shares add up to more than 100%. The dashboard shows it after "N of M missed" ("57% of your misses").
  - **Trend:** one entry per local week (Monday 00:00 in `tz`), the last `weeks` weeks oldest first, empty weeks included: `runs`, Rush `seen`/`missed`/`missRate`, and review-app `reviews`/`reviewsCorrect`.
  - **Dashboard (3.2, `pwa/src/dashboard.ts`, view logic in `pwa/src/statsView.ts`; decided 2026-12-10):** Home gets a **Themes** card with the three weakest rated themes and an **All themes** button. The Themes screen shows: overall miss rate (with the untagged count); a 12-week bar chart of the weekly miss rate (inline SVG, bars scaled to the worst week, empty weeks greyed); **Weakest themes**, the rated motifs with a bar, "N of M missed", the last 30 days with a verdict (better / worse / about the same, given ≥ 3 recent encounters and a change of 5 points or more), and cards/due/reviews; then, folded away, themes with too little data, and puzzle length and evaluation (mate counts and Lichess's length and evaluation tags). Themes stay hidden during review (no hints).
- Mobile-first and **online-only** for reviews (decided 2026-12-10: the owner is nearly always online when reviewing, so the planned offline queue and review outbox, plan 2.5, were dropped). The app shell still opens offline and says it can't reach the server; a review whose save fails is retried as above.

### 6.4 Later phases

- **Theme extension deck:** for the 2–3 themes with the highest miss rates, pull puzzles from the [Lichess puzzle database](https://database.lichess.org/#puzzles) (CC0 licensed; each has position, moves, rating and themes), filtered to the owner's Rush rating band. Insert them as cards with `source='lichess_theme'`.
- **Puzzles from the owner's own games:** game history is available from the public API (`/pub/player/{username}/games/archives`). Run it through `lichess-puzzler/generator` (Stockfish) to make puzzles from their own rapid games, with `source='own_game'`.

### 6.5 Visualisation and notation practice (Phase V)

Specced 2026-12-10 at the owner's request. Storage and API built 2026-12-11 (V.1); level 1 and its keypad built the same day (V.2); the drills built 2026-12-21 (V.4); other screens not yet. The goal: read and write algebraic notation without thinking, and follow a line from its notation without seeing it played. The modes form a ladder. Each one runs on puzzles already in the owner's DO, so there's no new content and nothing leaves the DO (§3).

**Practice never touches the review schedule.** A miss in these modes usually means the solver lost track of the board or typed slowly, not that they don't know the tactic. Fed to FSRS, those misses would drill cards the owner already knows, and typing time would skew the time-based grade (§6.3). So practice attempts go to their own table (§5, migration v2), and FSRS, the due queue, the new-card cap and the Rush miss rates ignore them. Normal review is unchanged.

#### The ladder

| Level | Mode | Board | The solver's moves | The opponent's moves |
|---|---|---|---|---|
| 0 | **Notation drills** | No coordinates | Plays a written move; taps, names or colours squares | — |
| 1 | **Notation** | Shown and updated, as in review | Typed in notation | Played on the board and written in the move list |
| 2 | **Text replies** | Runs N moves behind (depth), up to frozen at the starting position | Typed in notation | Written only, never played |
| 3 | **Blindfold** | Shown for a few seconds, then the pieces disappear | Typed in notation | Written only |
| — | **Read the line** (with 2–3) | Frozen, then blank | None: the whole solution is given as text | Written only |

- **Level 0, notation drills** (`pwa/src/drills.ts` for the questions, `drillScreen.ts`). Timed 30 s rounds: as many as you can. The orientation alternates between White and Black every round, since the owner solves as both. The clock keeps running while a right answer (0.2 s) is shown and, in the three square drills, a correction (1.1 s).
  - *Play the move* (added 2026-12-21, the owner's goal being to read notation intuitively; rules changed 2026-12-24 after they used it): "Nxe5" is shown over a position from one of the owner's own puzzles; tap or drag the move.
    - **One colour per round, at the bottom of the board.** The first version mixed White's and Black's moves within a round, and the owner spent the time working out whose move it was. The round opens with "You're White" and a **Start** button; the pieces and the clock start on the tap.
    - **Up to five different moves per position**, then a new one, so the board is scanned once. The position is the puzzle's before the setup move (when the round's colour is the opponent's) or after it (the solver's). For the solver's side the solution's first move and every checkmate are never asked, so the drill doesn't give a puzzle away. The kind of piece is picked first, then one of its moves, so queen moves don't crowd out the rest.
    - **Nothing is refused silently.** Touching the other colour says "You're White this round."; an illegal move goes back with the reason ("That knight can't reach e5.", or that it would leave the king in check). Neither counts as an answer. There are no dots for legal squares.
    - **A legal move other than the one asked is wrong.** It's shown as a red arrow and the right one as a green arrow, and the clock stops until **Continue** or the board is tapped. A promotion is judged by its squares only.
    - **Time per kind of move** (each piece, castling, captures) is shown at the end of a round, slowest first, over the right answers since the drills were opened. The first move in each position isn't timed, since it includes scanning the board. Not stored.
    - Rounds are stored as kind `moves`. The first version's kind, `play`, isn't comparable; its rounds are kept but no longer shown.
    - Positions come from `GET /api/practice?mode=notation&limit=100`, so cards due today are kept back.
  - *Find the square:* "e5" is shown; tap it on a board without coordinates.
  - *Name the square:* a square is highlighted; enter its name on a pad with only files and ranks (the rank answers at once, no Enter).
  - *Square colour:* "f6?"; answer Light or Dark (no board).
  - Results (kind, correct, total, time) are stored, and the screen shows the last and best scores per kind. A round with no answers, one left early, or one interrupted by the app going to the background isn't stored.
- **Level 1, notation.** Same as the review flow (§6.3), but the board takes no drags and shows no file or rank letters (the owner's call, 2026-12-11: they're a crutch when naming squares): each move is entered on the notation keypad (below). Every practice board goes without them; the review board keeps them. Opponent replies are animated as in review and appended to a move list under the board (`1…Qd5 2.Qxf8+ Kxf8 3.Rc8+`), so the solver reads notation all the way through.
- **Level 2, text replies.** The board shows `initialFen`, the position *before* the opponent's setup move, and never changes while solving. The setup move and each reply appear only as text ("Black played 1…Qd5"). The solver keeps the position in their head and types moves.
  - **Depth** (2026-12-21, not built): the solver chooses how many of the latest moves (half-moves, either side) the board holds back: 1, 2, 3 … or full, which is the frozen board described above. At depth 2 the board shows the position two moves ago and the text gives the rest, so the picture to hold in the head grows a step at a time. Remembered on the device; after several clean solves in a row at one depth the app suggests the next one, and never changes it by itself.
  - On a miss, the board jumps to the actual current position with the wrong move as a red arrow, so the solver sees what they lost track of. Then Try again starts from the beginning, as in review.
  - On a solve, the board plays the whole line through so the solver can check their mental picture.
- **Level 3, blindfold.** The board shows `initialFen` for `blindfoldShowSec` (setting, default 10 s; tap **Ready** to start sooner). Then the pieces are hidden; squares and orientation stay. A **piece list** ("White: Kg1 Qc1 Rc1 Pa2 … / Black: Kg8 Qe4 …") is available instead of the picture for a stricter variant. Everything after that is text, as in level 2. Puzzles are filtered to suit (below).
- **Peek** (levels 2 and 3): shows the actual current position for 2 s. Each peek is counted with the attempt; an attempt with a peek can still be solved but is shown as "solved with N peeks".
- **Read the line** (with levels 2–3): the position is shown (level 2) or shown and hidden (level 3), then the whole solution as text (`1…Qd5 2.Qxf8+ Kxf8 3.Rc8+ Qd8 4.Rxd8#`). The solver plays it through mentally and answers one question about the final position, then the board plays the line as the answer:
  - "Tap the square where White's queen ends up": a piece that moved during the line, answered on a blank board. If the piece was captured, the right answer is **Captured** (a button).
  - "What is on d8?": a square that changed during the line, answered with the piece buttons or **Empty**.

#### Notation input

- **Keypad**, laid out for a phone in four rows of eight: `K Q R B N x = ⌫` / `a–h` / `1–8` / `O-O O-O-O + # Clear Enter` (`pwa/src/keypad.ts`); ⌫ deletes one character, **Clear** the whole move. Physical keyboards work too (desktop): lowercase `k q r n` are read as pieces and `0`/`o` as `O`, but `b` stays a file; Escape clears. Every key is always enabled: the keypad never hints at legal moves.
- **Parsing** (`pwa/src/notation.ts`, pure and tested): the text is normalised and matched against chess.js's legal moves by piece, origin hints, target and promotion, rather than handed to chess.js's own parser, so `Qxf8+`, `Qxf8`, `Qf8`, `Qc5f8`, `exd5`, `e8=Q`, `e8Q` and `0-0` are all accepted. Check and mate marks are optional and not checked. Pieces are uppercase only, so `b` is always a file. Strict on meaning: castling is `O-O`/`O-O-O` (or coordinates like `e1g1`); `Kg1` is refused with "Castling is written O-O". A pawn capture needs its file (`exd5` or `ed5`); `d5` means the push.
- **Not a move:** text that is no legal move ("a5 isn't a legal move here."), an ambiguous one ("Two knights can go to d2: Nbd2 or Nfd2."), a promotion without the piece, or text that isn't notation at all is refused with that message and costs nothing. Refusals during the first attempt are counted with it (`notationErrors`), since writing notation correctly is part of what's trained; retries after a miss aren't recorded, so their refusals aren't either.
- **A legal move** is judged exactly as in review: it matches `solutionUci` (promotion piece included), or gives checkmate. A wrong legal move is a miss: the board shows it as a red arrow and **Try again** starts from the beginning. From the second miss at the same move the answer is given as a hint ("Hint: the move is Qh1+."). Once solved, **Play again** beside **Next** replays it, as in review (§6.3); replays record nothing.
- The text entered so far is shown inline at the end of the move list, as the next move (placeholder "White to move"), so the board, list and keypad fit on a phone screen; the move list uses the same SAN that chess.js produces, with move numbers (`2.` for White, `2…` for Black).

#### Which puzzles

- **Pool:** every stored puzzle with a parsed solution, passed or missed in Rush (most have puzzle objects, §6.1 step 4), not just cards. The owner has already met all of them, which suits practice: the point is the visualisation, not finding a new tactic.
- **Excluded:** cards due before the end of the owner's local day, so practice doesn't give away today's reviews.
- **Order:** puzzles never practised in this mode first, then the ones practised longest ago, ties random.
- **Level 3 filter:** at most `blindfoldMaxPieces` pieces (setting, default 12, range 3-32) and at most `blindfoldMaxMoves` solver moves (setting, default 3, range 1-10), counted in `initialFen` and as `ceil(solutionUci.length / 2)`. `blindfoldShowSec` defaults to 10 (range 1-120). They're part of `/api/settings` (§6.3; `_meta` `setting_blindfold_show_sec`, `setting_blindfold_max_pieces`, `setting_blindfold_max_moves`). Other modes take any size.
- **The end of the local day** is the next local midnight in the app's `tz` (DST-safe); a card that isn't suspended and is due before it is left out. Suspended cards are never reviewed, so they stay in.

#### API (V.1, `worker/src/practice.ts`)

- `GET /api/practice?mode=<notation|text|blindfold|readline>&tz=&limit=` (limit default 20, max 100) → `{now, mode, dueBefore, puzzles: [{puzzleId, puzzle, pieces, solverMoves, lastPracticedAt}], counts: {pool}}`. `puzzle` has the same shape as a due card's (§6.3: `initialFen`, `userColor`, `setupMoveUci`, `solutionUci`, `pgn`, themes, …); `lastPracticedAt` is per mode. `pool` counts every qualifying puzzle before `limit`.
- `POST /api/practice` `{puzzleId, attemptedAt, mode, correct, solveMs, firstWrongMoveUci, peeks, notationErrors}` → `{recorded}` (404 for an unknown puzzle). `peeks` and `notationErrors` default to 0; `firstWrongMoveUci` only with `correct: false`; `attemptedAt` at most 5 minutes in the future. A resend (same puzzle, mode and `attemptedAt` to the second) changes nothing. As with reviews, only the first attempt at a puzzle in a session is recorded; retries after a miss record nothing.
- `POST /api/drills` `{kind: <moves|play|find|name|colour>, finishedAt, correct, total, ms}` → `{recorded}`, with the same resend rule (`correct` ≤ `total`). `GET /api/drills` → per kind `{rounds, last, best}`; best is the most correct, a tie going to the earlier round.
- *(V.7, not built)* `GET /api/stats` gains `practice`: per mode, attempts, solved, solved without a peek, and the average notation errors, for all time and the last `recentDays`. The Themes screen shows it as a small "Practice" block.

#### Screens

- Home gets a **Practice** card under Today: a level picker (Notation, Text replies, Blindfold, Read the line, remembered on the device in `localStorage`), **Start practice**, and **Drills**, which opens the list of drills with their scores. The picker appears once there is more than one level built; V.2 has Notation only.
- The practice screen looks like the review screen: same board, same header, plus the keypad and move list. There's no time-based grade, and no Again/Hard/Good/Easy buttons: the solver taps **Next**. The batch ends with "N of M solved on the first try" and **More**. The result line says "Solved in 34 s · 2 notation errors" or "Solved with 1 peek".

### 6.6 Asking Claude about your data: a read-only MCP server (Phase M)

Specced 2026-12-24 at the owner's request; built the same day (release 0.3.0). The owner wants to ask questions about their use of Rematch ("how did my week go?", "do my time limits fit?") from any Claude app. The Worker gets an MCP server at `/mcp` that can read results, statistics and single puzzles, and change nothing.

**Why MCP rather than a query endpoint:** a custom connector works in every Claude app, including the phone, with no network setting to change, and named tools carry the app's definitions (what a miss is, which runs count), which bare SQL leaves each new chat to guess. The key and the safe query code would be the same either way.

#### The read key

- A second secret, separate from the pairing secret: 32 random bytes with the prefix `rmr_`, made in Settings → **Claude access**, shown once. Only its SHA-256 is stored (`_meta` `read_key_sha256`, with `read_key_created_at` and `read_key_last_used_at`, the last written at most once an hour). New `_meta` rows only, so no migration.
- One key at a time. **New key** replaces the old one at once; **Turn off** deletes it. With no key, `/mcp` answers 404, so a deploy that never uses it exposes nothing. A wrong or missing key gets 401.
- **The two secrets don't overlap.** `/mcp` accepts only the read key, and every `/api/*` route only the pairing secret. A leaked read key can't change a review, restore the database or export it.
- Sent as `Authorization: Bearer`, never in the URL. claude.ai's custom connectors accept an API key on every plan (Anthropic's docs, read 2026-12-24), so no OAuth server, KV namespace or accounts are needed. An owner who puts Cloudflare Access in front must exempt `/mcp`.
- Routes, behind the pairing secret: `GET /api/read-key` → `{active, createdAt, lastUsedAt, puzzles, engine}`, `POST /api/read-key` `{puzzles?, engine?}` → `{key, status}`, `PATCH /api/read-key` `{puzzles?, engine?}`, `DELETE /api/read-key`, and `POST /api/read-key/engine-test` (below).

#### The server

- `@modelcontextprotocol/server` (the official SDK, v2) with `createMcpHandler`: stateless, no sessions, no second Durable Object. It speaks protocol 2026-07-28 and falls back to stateless serving for older clients. Which version claude.ai uses isn't documented, so the fallback stays on. `/mcp` is added to `run_worker_first` in `wrangler.jsonc`, and so is `/.well-known/*`, which answers 404: a client looking for an OAuth server must not get the app's page.
- `worker/src/mcp.ts` holds the tool definitions only. Each tool sends one question to `Trainer.answer` (the engine tool runs in the Worker instead), and the numbers come from the same functions as the app's own screens, so the two can't disagree.
- Every tool is annotated `readOnlyHint: true`. There are no write tools. If they're ever wanted, they get their own key and their own spec.

#### Tools

| Tool | Input | Returns |
|---|---|---|
| `get_overview` | `days` (default 30) | Cards, due now, new; reviews, days used, current and longest daily streak; runs captured, practice and drill rounds; app version and last capture |
| `get_theme_stats` | as `GET /api/stats` | The Themes screen's numbers: miss rate, share of misses, cards, due, reviews, weekly trend |
| `get_review_history` | `from`, `to`, `groupBy` (day or week), `theme` | Per period: reviews by grade, app and Rush reviews apart, median solve time, first-try rate; and the cards that keep lapsing |
| `get_practice_stats` | `days` | Per mode: attempts, solved, peeks, notation errors, solve time; per drill: every round's score (shares its code with V.7) |
| `get_puzzle` | `puzzleId` | One puzzle and the owner's history with it (below); only with its switch on |
| `analyze_position` | `fen`, `moves`, `lines` (1–3), `effort` | Stockfish's best lines in notation, with scores (below); only with its switch on |
| `describe_data` | none | Tables and columns, what they mean, and the rules that trip people up (below) |
| `query` | `sql` | Columns and rows from one read-only statement |

- `describe_data` states the rules: times are UTC; a review's `rating` is 1 Again to 4 Easy; `source` is `pwa` or `rush`; theme rates count only fully fetched runs; themes come from two sources and are grouped by label; drill kind `play` isn't comparable with `moves`.
- Days follow the owner's time zone: the app's latest `tz` is kept in `_meta` (`last_time_zone`), and a tool's `timeZone` overrides it.

#### The `query` tool

Checked in workerd on 2026-12-24:

- **Always rolled back.** The statement runs in `transactionSync`, which is then aborted whatever happened. `DELETE`, `WITH … DELETE … RETURNING`, a second statement after `;` and `DROP TABLE` were all undone, and `COMMIT` is refused by the runtime. This is the guarantee. (`rowsWritten` can't be: it is 0 for `DROP TABLE`.)
- **Refused early**, for a clear message: anything not starting with `SELECT`, `WITH` or `EXPLAIN`, or that wrote rows.
- **`_meta` is off limits:** any statement containing `_meta`, in any case or quoting, is refused, since plain SQL can otherwise read it. It holds only hashes of secrets, plus restore bookmarks.
- **Limits:** 200 rows and 50 KB per answer, marked `truncated`. A query blocks the owner's Durable Object while it runs, and SQLite can't be interrupted, so a runaway query is ended only by Cloudflare's CPU limit.

#### Puzzle content (decided by the owner 2026-12-24)

Claude may see puzzles, one at a time, so it can talk through a position with the owner as well as report numbers. This is the one exception to §3's rule that puzzle data stays inside the user's own DO: it goes to the owner's own conversation, on their request, never to another user or a shared store.

- **`get_puzzle`** (`puzzleId`) returns the position before and after the setup move (FEN and a piece list), the solution as a numbered line in notation, the side to solve, goal, rating and themes from both sources, and the owner's history with it: each timed run, each review with its grade, time and first wrong move (its place in the line isn't stored, so it's given for each solver turn where it was legal and wrong), practice attempts, and when the card is next due.
- **A switch,** "Let Claude see puzzles", sits beside the key in Settings and is asked when the key is made. Off by default, since other people deploy this too (`_meta` `read_key_puzzles`). While it's off the tool isn't listed.
- **Spoilers:** a card due before the end of the owner's day comes back with `dueToday: true`, and the tool tells Claude to warn the owner before showing the answer.
- **Claude's own analysis can be wrong.** The tool says what is known (the stored solution, the owner's moves) and that anything beyond it is Claude's reading, or, with the engine switch on, that Claude should check it with `analyze_position`.
- **Still one at a time:** `query` refuses `raw_json`, `pgn`, `tcn_move_list`, `initial_fen`, `setup_move_uci` and `solution_uci` by name whatever the switch says, and drops them from a `SELECT *`. That keeps bulk puzzle content out of conversations by accident; it isn't a security boundary, since SQL that renames the columns gets past it. Other tools return puzzle ids, so Claude can look one up.

#### The engine: `analyze_position`

Asked for by the owner on 2026-12-24, so that Claude can check a line ("why does Qxd5 lose?") instead of guessing. It takes any position, plays the given moves (SAN or UCI), and returns up to three lines.

- **The same Stockfish as the app** (lite, single-threaded, from the `stockfish` package), run in the Worker, not in the Durable Object, so a search never blocks the owner's reviews. `scripts/make-worker-engine.mjs` makes the Worker's copy: it removes the loader's self-start and lowers the starting memory from 128 MB, a Worker's whole limit, to 16 MB. `pnpm types:check` fails when the copy no longer matches the installed package.
- **Limited by nodes, not time,** since a Worker's clock stands still while it computes: 200 000 (`quick`), 600 000 (`normal`, the default) or 2 000 000 (`deep`). Measured in local workerd: about 0.4 s, 1.2 s and 4 s, and 54 MB of memory that doesn't grow between calls.
- **One engine per isolate,** kept between requests, one search at a time; a second call meanwhile is told to try again. A failed search throws the engine away.
- Positions are checked with chess.js first: an impossible one can crash the engine.
- **A switch,** "Let Claude use a chess engine", off by default (`_meta` `read_key_engine`). It needs Cloudflare's paid Workers plan: the free plan allows 10 ms of CPU time per request. Turning it on first runs `POST /api/read-key/engine-test`, a `deep` search with three lines, and the switch stays off if that fails.
- It makes the Worker about 1.5 MB compressed (0.3 MB without). The free plan's limit is 3 MB.
- **If the owner's account can't run it,** the fallback is to save the browser engine's verdict with each review, so Claude can at least read what the app already worked out. Not built.

#### Setup, once deployed

1. Rematch → Settings → Claude access → **Create key**; the screen shows the server address and the key, each with **Copy**.
2. claude.ai → Customize → Connectors → add a custom connector: paste the address, choose API key, `Authorization: Bearer`, paste the key.
3. Ask Claude something. Settings shows when the key was last used.

#### Not covered

- Drill times per kind of move aren't stored (§6.5), so no tool can report them.
- Not verified: the engine on Cloudflare itself (local workerd doesn't enforce the CPU and memory limits); the switch's test settles it. Also the whole path from a claude.ai connector to a Worker (only the owner can, M.4), and claude.ai's own limit on the size of an answer.

## 7. Open items to settle first

1. ~~`shortUuid` → `challengeId` mapping~~ **RESOLVED**: `rushId: '<uuid>'` in the run page's HTML (§4.2).
2. ~~Signed-in source of moves and tags~~ **RESOLVED**: the signed-in puzzle page embeds `tcnMoveList` and an annotated PGN with `PuzzleThemes` (§4.4).
3. ~~Service-worker cookie/Cloudflare spike~~ **RESOLVED**: everything works from the service worker, with an Origin-rewrite session rule for the stats POST (§6.1).
4. ~~App runs appear in web history~~ **RESOLVED (2026-12-08)**: iOS run `3EMh8i` was in `recentPuzzleRushes` about 3 minutes after it was played.
5. **3-minute vs 5-minute/survival.** Confirm the `type` and `typeCode` values for other modes if the owner ever plays them.

## 8. Build order and acceptance criteria

| Phase | Deliverable | Done when |
|---|---|---|
| 0 | Settle the remaining open items in §7 (3–5) and pin the UUID regex | Service-worker fetch works from Brave; a phone run is visible; UUID extraction is deterministic |
| 1 | Extension capture → Worker `/api/ingest` → user DO | A run played on the phone appears in `runs`/`run_puzzles` with no manual steps; misses have PGN + solution; gap check works |
| 2 | Review PWA | The owner reviews today's due cards on their phone, grading is automatic and timed, and FSRS state persists |
| 3 | Tagging + dashboard | Miss rate by theme is visible; every puzzle has Lichess tags next to Chess.com's |
| V | Visualisation and notation practice (§6.5) | The owner practises in notation and in text-only mode on the phone; practice never changes the review schedule |
| M | Read-only MCP server (§6.6) | The owner asks a question in a Claude app and gets the same numbers as the Themes screen; the read key can't change anything |
| 4 | Theme extension deck from the Lichess DB | Weak themes get extra cards at the owner's rating band |
| 5 | Own-game puzzles | Rapid games produce puzzles in the same deck |
| ∥ | Upgrade machinery (§11): migration runner + PITR bookmark, `/api/version`, `/api/capture-config`, `/api/export`, upstream-update workflow, fixture-upgrade CI | Lands alongside Phase 1; required before anyone other than the owner deploys |

## 9. Fixtures (from real data)

Missed puzzles in run `etVUz` (3-minute, score 15, ended on three misses at 158 s):

| puzzleId | rating | userColor | initialFen | Chess.com tags / solution |
|---|---|---|---|---|
| 2551972 | 1241 | white | `2kr3r/pp1n2p1/2pRqp2/7p/2P2B2/1P3Q2/P3B1P1/6K1 b - -` | ? |
| 1278569 | 1303 | white | `5kr1/8/p3Qpr1/1p4p1/8/1P2PP2/q5PP/3R2K1 b - -` | ? (signed-out page: targetSeconds 36, passRate 73.4%) |
| 1471858 | 1349 | white | `2Q2rk1/5ppp/p7/1p6/3bq3/7P/bP3PP1/2R1R1K1 b - -` | Mate in 3+, Back Rank Mate. tcn `CJ69!9c6J767` → ...Qd5 Qxf8+ Kxf8 Rc8+ Qd8 Rxd8# |

Missed puzzles in run `3EMh8i` (2026-12-08, 3-minute, score 11, 14 puzzles, ended on three misses at 90 s; captured verbatim in `fixtures/runs/3EMh8i.json`): 3400092 (1134), 2938724 (1185), 5117752 (1214, black, `EndgameTactics,Skewer`, goal `WinMaterialQueen`: ...Kf1 Qh1+ Ke2 Qxa1; `fixtures/puzzles/5117752.json`). `challenge/view` lists problems in ascending rating order.

Also from `recentCustomPuzzles`: 1483648 (1225, black, `3r1rk1/2p2qpp/pp1bp3/6B1/2P1Q2P/3R4/P1P2PP1/3R2K1 w - -`, "Mate in 3+, Back Rank Mate") and 2544342 (832, black, "Mate in 1").

Baseline over the last 25 runs (23 scored): mean score 13.4 (range 8–18), and the hardest puzzle solved per run averages about 1220. Roughly half the runs end on three misses and half on the clock; this is a rough estimate from score × seconds per puzzle.

## 10. Risks

| Risk | Mitigation |
|---|---|
| Internal endpoints change | Keep capture code small and isolated; validate response shapes; set the badge and stop on mismatch |
| Cloudflare blocks extension-originated requests | Fallback: fetch from a content script in a chess.com tab (§6.1) |
| Mac off for more than about a week while still playing | Gap detection and badge; "Sync now" from desktop when back |
| Terms-of-service gray area | Personal data only, low rate, no redistribution |
| FSRS grade inflation from guessing quickly | The time thresholds only upgrade correct answers; any wrong move is Again |
| A self-hosted user's upgrade breaks their data | Migration runner with a PITR bookmark taken first and a one-click restore; migrations tested against fixture databases from every past release in CI (§11) |

## 11. Upgrades and migrations

There are four separately-versioned things, and each needs its own upgrade path. The design goal: **most upgrades only redeploy the Worker. The extension changes rarely, and data is never lost.**

| Piece | How it ships | Version signal |
|---|---|---|
| Worker + PWA + DO code | User's GitHub copy → Workers Builds | `APP_VERSION` (semver) baked in at build; `GET /api/version` |
| DO SQLite schema | Runs inside the DO on first request after deploy | `_meta.schema_version` |
| Derived data (parsed PGN, themes, FSRS format) | Background reprocessing from `raw_json` | `parser_version` column per row |
| Extension | GitHub release zip (load unpacked), or the Chrome Web Store later | `manifest.version` + `CAPTURE_PROTOCOL` integer |

### 11.1 Getting new code to self-hosted users

- The Deploy button creates a **new repo** in the user's GitHub, not a fork, so there's no "Sync fork" button. Ship a workflow in the template, `.github/workflows/upstream-update.yml`:
  - It runs weekly and on demand. It fetches the latest upstream **release tag** (never `main`) and opens a PR into the user's `main`, with the release notes as the PR body.
  - Option `AUTO_MERGE=true` merges it when CI passes, which suits users who never customize.
  - Merging triggers Workers Builds, which deploys.
- The Worker checks the upstream GitHub Releases API once a day using the DO alarm, caching the result. If a newer version exists, the PWA shows a banner ("v1.4 available: [release notes] [open update PR]").
- Releases are tagged with semver. **Major** = needs an extension update or a manual step; release notes must say so at the top.

### 11.2 DO schema migrations

- Keep migrations as an ordered array in code: `migrations: { version: number; up: (sql) => void }[]`. They are forward-only, with no down migrations.
- The runner lives in the DO constructor, inside `ctx.blockConcurrencyWhile()`:
  1. `CREATE TABLE IF NOT EXISTS _meta (key TEXT PRIMARY KEY, value TEXT)`, then read `schema_version` from it (missing = 0). If it's current, return. (`PRAGMA user_version` is blocked in DO SQLite.)
  2. **Take a PITR bookmark first:** `const pre = await ctx.storage.getCurrentBookmark()`. Store it in `_meta(key='pre_migration_bookmark_v{N}')`. SQLite-backed DOs can be restored to any point in the past 30 days.
  3. Apply each pending migration inside `ctx.storage.transactionSync(() => { up(sql); sql.exec("INSERT OR REPLACE INTO _meta VALUES ('schema_version', ?)", N) })`. Each step is atomic.
  4. If a migration throws, the transaction rolls back and the DO serves `/api/*` with `503 {error:"migration_failed", version}`. The PWA shows the error and a "restore pre-upgrade backup" button.
- **Restore:** an owner-only endpoint calls `ctx.storage.onNextSessionRestoreBookmark(pre)` then `ctx.abort()`. The restore returns its own bookmark, so it can itself be undone. Local workerd (`wrangler dev`, vitest) returns a dummy bookmark and does not implement restore, so this path is only testable on a real deploy.
- **Implementation notes (plan 1.4):** the runner refuses to migrate if it can't take the bookmark, if the stored version is not a plain integer, or if the migration list has gaps. A stored version newer than the code is accepted (rolled-back deploy). `/api/version` is served even while migrations are failing; every other `/api/*` route returns the 503.
- **Migration style: expand → migrate → contract.**
  - Add columns and tables freely.
  - Never rename or drop in the same release that changes the code that reads them.
  - Drop old columns only one major version later.
  This keeps an N−1 Worker able to run against an N schema if a deploy is rolled back.
- **Never rename or delete the DO class.** The Wrangler `migrations` block in the config is append-only: `v1: new_sqlite_classes = ["Trainer"]`, and future tags only add to it.
- **Restore self-test (plan V.0, `worker/src/selftest.ts`; decided 2026-12-11):** restoring the owner's object for real would roll their data back, so the restore is proven on a throwaway object instead. `POST /api/admin/restore-selftest` (pairing secret; Settings → Backups → **Test restore** in the PWA) opens a new `Trainer` under a random name (its constructor migrates and stores a pre-v1 bookmark, as the owner's did), writes a marker, calls the real `restoreBeforeMigration(1)`, then polls until the restarted object has no marker and has migrated again, and finally deletes the object (alarm included). Returns `{ok: true, ms}` or 500 `{ok: false, step: prepare|restore|check, message, ms}`. Locally it stops at `restore` (no PITR).
- **Export before major upgrades:** `GET /api/export` returns a full JSON dump. The update PR body for a major release tells the user to download it first. PITR is the safety net; the export belongs to the user.

### 11.3 Reprocessing derived data

Every captured payload is stored verbatim (`raw_json`), so parser fixes never need anything captured again:
- Each derived row carries `parser_version`.
- When `PARSER_VERSION` in code is greater than a row's value, the DO alarm reparses the stale rows in batches of about 200 per alarm tick, then reschedules itself until done. Reviews and FSRS state are untouched; only puzzle fields and `puzzle_themes` are rebuilt.
- Lichess tags have their own `TAGGER_VERSION` (3.4, §6.2), built this way: one version for the whole table in `_meta` (`lichess_tagger_version`), since every puzzle is re-tagged together; the alarm re-tags 200 puzzles per tick from `raw_json` and rewrites only `source='lichess'` rows.
- FSRS card JSON stores `{fsrs_lib: "ts-fsrs@x.y", params_version}`. A scheduler-library upgrade that changes the card format gets a migration like any other; one that only changes parameters needs no migration.

### 11.4 Keeping the extension stable

Unpacked extensions don't auto-update, so the extension should almost never need to change:
- **It doesn't parse anything.** It fetches and forwards raw responses (the §3 ingest contract). All parsing lives in the Worker.
- **The capture recipe is data served by the Worker**, not code in the extension. `GET /api/capture-config` returns JSON such as:

  ```json
  {"protocol": 1, "statsUrl": "...", "statsBody": {...}, "runPageUrl": ".../puzzles/rush/{username}/{shortUuid}",
   "uuidRegex": "...", "viewUrl": "...?challengeId={uuid}", "puzzlePageUrl": ".../puzzles/problem/{id}",
   "puzzleObjRegex": "puzzle: (\\{.*?\\}),\\s*\\w+:", "minIntervalMs": 1000}
  ```

  When Chess.com moves an endpoint or changes page markup, the fix is a Worker release and the extension picks it up on the next sync. This is allowed under MV3: Manifest V3 bans remotely loaded *code*, not remotely loaded configuration. Regexes are applied by the extension's own built-in code.
- **Shape (implemented in 1.8):** `CaptureConfig` in `packages/shared/src/capture.ts`, served from `worker/src/capture-config.ts`: `identity` (home URL + username/playerId regexes), `stats` (URL, headers, body template), `rewriteHeaders` (Origin/Referer for the DNR session rule), `runPage`, `view`, `puzzlePage`, `minIntervalMs`. URL templates use `{username}`, `{playerId}`, `{shortUuid}`, `{uuid}`, `{id}`; `fillTemplate` fills them. 1.9 added `stats.runsPath` (key path to the run array), `stats.listLimit` and `stats.windowDays` (for the gap check).
- **Compatibility handshake.** Every capture write (`POST /api/ingest`, `POST /api/puzzles`) sends `X-Capture-Protocol: <int>`. A newer protocol than the Worker knows gets `409 server_too_old` (update the Worker); a missing or non-integer header gets 400. The Worker declares `{minProtocol, maxProtocol}` in `/api/version`. If the extension is too old, the Worker rejects the ingest with `426`, the extension shows a "!" badge with a link to the new release, and **raw payloads are kept in extension storage** so they can be retried after updating, so no runs are lost. Bump `CAPTURE_PROTOCOL` only when the capture *steps* change, not when URLs or regexes change.

### 11.5 PWA freshness

The Worker serves the PWA, so the client and API always deploy together. The service worker uses cache-busted, hashed assets. On launch it compares `/api/version` with its own build version and reloads if they differ.

**Implementation (2.2, `pwa/`):**
- Workers static assets (`wrangler.jsonc` `assets`: `pwa/dist`, SPA fallback, `run_worker_first: ["/api/*"]`). Wrangler's `build.command` builds the PWA before every `wrangler deploy` and `wrangler dev`.
- `APP_VERSION` is the root `package.json` `version`, baked into both the Worker (`worker/src/version.ts`) and the PWA (Vite `define`) at build, so they always match within one deploy. Bump it for each release.
- Version check on launch and whenever the app returns to the foreground (an iOS home-screen app can sit suspended for days). On a mismatch it updates the service worker and reloads, at most once per server version per session, so it can't loop.
- Service worker (`pwa/src/sw.ts`): navigations network-first with the cached shell as offline fallback; `/assets/*` cache-first; `/api/*` never cached. It learns the hashed asset names by reading the current `index.html`, and drops unused ones.
- `_headers`: a strict CSP (`'self'` only, no inline script or style; `script-src` adds `'wasm-unsafe-eval'` for the engine, 2.7), `Referrer-Policy: no-referrer`, no-cache for `index.html` and `sw.js`, immutable `/assets/*`.

### 11.6 Testing upgrades

- Commit a fixture DO database for every release: SQLite files exported via `/api/export`, built from the §9 fixtures.
- **Implementation (U.2; decided 2026-12-11):** `pnpm fixture:db` (`scripts/make-fixture-db.mjs`) starts `wrangler dev` on empty local state, pairs, ingests the three fixture runs with their puzzle objects through the API, sets non-default settings, records two reviews (one Good, one Again), and writes `fixtures/db/v<version>.json`: the `/api/export` dump plus the `/api/due` and `/api/stats` responses. `worker/test/upgrade.test.ts` loads each file into a fresh DO at the file's schema version (its migrations only), migrates to the current one, and checks that every row of every table is kept with its values (new columns allowed), settings survive, the current stats code gives the same totals at the fixture's time, and a month later every playable card is due. It also fails if the current `package.json` version has no fixture, so make it when bumping the version.
- In CI (vitest + `@cloudflare/vitest-plugin`), load each historical fixture into a DO, run the current migrations, and verify:
  - `schema_version` is current;
  - row counts are preserved;
  - due cards and FSRS state are unchanged;
  - theme stats match expected values.
- A release can't be tagged unless upgrades from **every** prior release pass.
- Pin `compatibility_date` in the Wrangler config and bump it deliberately in its own release.
