# Rematch: Work Plan

Breaks [`spec.md`](spec.md) §8 into tasks. Status: `todo` / `doing` / `done` / `blocked`. **[Owner]** means it needs the owner's logged-in browser or phone and can't be done by an agent in the cloud.

## Decisions (settled 2026-12-07, folded into the spec)

| # | Question | Decision |
|---|---|---|
| D1 | Auth in v1 | **Pairing secret** from day one. Cloudflare Access is optional and never required (§3). |
| D2 | Schema version | ~~`PRAGMA user_version`~~ blocked in DO SQLite (`SQLITE_AUTH`, found in 1.1). **`_meta.schema_version` row**, updated in the same transaction as each migration (§11.2). |
| D3 | `parser_version` columns and `_meta` table | **In migration v1** (§5). |
| D4 | Repo layout and tooling | pnpm workspaces: `worker/`, `pwa/`, `extension/`, `packages/shared/`; root `wrangler.jsonc`; vitest; Hono. |
| D5 | License | **AGPL-3.0.** |
| D6 | Repeat Rush encounters | First miss creates a card. After that, every Rush encounter is an FSRS review: **miss = Again (lapse), pass = Good** (§5 `reviews.source='rush'`, §6.1 step 5). |
| D7 | Personal IDs in docs | Scrubbed; username and playerId are discovered from the signed-in page (task 0.3). |

## Phase 0: Spikes and open items (§7)

Everything depends on 0.1. Do it before writing much extension code.

| ID | Task | Who | Done when | Status |
|---|---|---|---|---|
| 0.1 | Minimal MV3 spike extension: from the background service worker, `fetch` `GetPuzzlesStats`, one run page, `challenge/view`, one puzzle page. Log status + first 200 chars. | Agent builds, **[Owner]** runs | All four return real data from the service worker, or we know which ones need the content-script/background-tab fallback (§6.1) | done: all requests work from the worker; the stats POST needs the Origin-rewrite session rule (spec §6.1) |
| 0.2 | Pin the long-UUID regex: print ~150 chars around the known UUID in `/puzzles/rush/{user}/etVUz` HTML | **[Owner]** via 0.1 spike | Exact regex committed to the capture config, tested on 2+ saved run pages | done: `rushId:\s*'(uuid)'` (spec §4.2), confirmed on two run pages (`etVUz`, `3EMh8i`) |
| 0.3 | Find where the signed-in page exposes username + playerId | **[Owner]** via 0.1 spike | Extraction rule committed; no hard-coded IDs | done: `/home` `"username"` + `"uuid"` (spec §4.1) |
| 0.4 | Confirm a phone-app run shows up in `recentPuzzleRushes` | **[Owner]** | Seen in the list | done: iOS run `3EMh8i` appeared within ~3 min |
| 0.5 | Confirm fetching a puzzle page doesn't record an attempt | **[Owner]** | `recentCustomPuzzles` unchanged after a fetch | done: no attempt or view recorded (spec §4.4) |
| 0.6 | Save sanitized fixtures: stats response, 2 run pages, 2 `challenge/view`, puzzle objects for all §9 puzzles (and one with a promotion, if found) | **[Owner]** captures, agent sanitizes | Files in `fixtures/` with no cookies or tokens | done: stats, runs `3EMh8i` + `etVUz`, puzzles 1471858 + 5117752. Still wanted when one turns up: a promotion puzzle (for 1.2) |
| 0.7 | Other Rush modes (5-min, survival): `type`/`typeCode` values | **[Owner]**, low priority | Values recorded in spec §7 | todo |

## Phase 1: Capture → Worker → DO

Tasks 1.1–1.6 need no chess.com access and can start in parallel with Phase 0, working from the spec's example payloads until 0.6 lands.

| ID | Task | Depends on | Done when | Status |
|---|---|---|---|---|
| 1.1 | Scaffold: pnpm workspaces, TS strict, vitest + `@cloudflare/vitest-plugin` (renamed from `vitest-pool-workers`), root `wrangler.jsonc` with `Trainer` (`new_sqlite_classes`), CI (types check + typecheck + test) | D4 | `pnpm test` green in CI on an empty DO test | done (static assets deferred to the PWA, 2.2) |
| 1.2 | `packages/shared`: TCN decoder (JS port of §4.4) | 1.1 | 1471858 decodes to the §4.4 UCI line; promotion case tested once a fixture exists | done; promotion tested against the community spec + chess.js only, real promotion fixture still wanted (0.6) |
| 1.3 | PGN parsing: setup move, solution UCI, `PuzzleThemes`, `PuzzleGoals`, per-move annotations; cross-check against TCN | 1.2 | 1471858 parsed fully; mismatch with TCN is a loud error | done; tested on real 1471858 and 5117752 |
| 1.4 | DO migration runner (§11.2): `_meta.schema_version`, PITR bookmark in `_meta`, `transactionSync`, 503 on failure, restore endpoint | 1.1 | Tests: fresh DO, already-current DO, failing migration rolls back and serves 503 | done (`worker/src/migrations.ts`). Restore route: `POST /api/admin/restore` (1.7). PITR restore can't run in local workerd. First real deploy 2026-12-08 (`wrangler deploy` from `main`): paired, health reports schema v1. Restore proven on Cloudflare 2026-12-11 by the self-test (V.0) |
| 1.5 | Migration v1: §5 schema + `parser_version` + `_meta` (D3) | 1.4 | Schema created; theme miss-rate query from §5 runs | done (`worker/src/schema.ts`). Added index `run_puzzles(puzzle_id)` (spec §5). Tests cover tables, defaults, FK enforcement, rush-review uniqueness and the miss-rate query |
| 1.6 | Ingest pipeline in the DO: `ingest({run, view, puzzles})` → upsert `runs`, `run_puzzles`, `puzzles`, `puzzle_themes`; create `cards` for first misses; record later Rush encounters as `source='rush'` reviews (D6); idempotent | 1.3, 1.5, ts-fsrs | Re-ingesting the same payload changes nothing; fixture run `etVUz` yields 3 cards; a second run containing one of them as a pass adds a Good review | done (`worker/src/ingest.ts`, `Trainer.ingest`). Payload adds `challengeUuid`. Tests use real runs etVUz + 3EMh8i and puzzles 1471858 + 5117752 |
| 1.7 | Worker routing + pairing auth (D1): setup page, pairing secret, bearer check, `idFromName` routing | 1.1 | Unpaired → setup page; wrong token → 401; paired → DO | done (`worker/src/index.ts`, `pairing.ts`). First visitor claims (no setup token, owner's call). Also `POST /api/admin/rotate-pairing`, `POST /api/admin/restore` (works while migration has failed), `GET /api/auth/check`. Real PITR restore still to verify on a deploy |
| 1.8 | API: `POST /api/ingest` (with `X-Capture-Protocol` → 426), `GET /api/version`, `GET /api/capture-config`, `GET /api/runs/known` (so the extension can skip known runs) and a way to list puzzles still waiting for a puzzle object (bare rows from `challenge/view`), so the extension fetches those too, `GET /api/export` | 1.6, 1.7 | Endpoint tests pass | done (`worker/src/index.ts`, `capture-config.ts`, shared `capture.ts`). Also `POST /api/puzzles` + `GET /api/puzzles/pending` (spec §6.1 step 4). Protocol: missing → 400, too old → 426, too new → 409. Export omits the pairing hash |
| 1.9 | Extension: options page (Worker URL + pairing code), Origin-rewrite DNR session rule registered on startup/install and before each sync (spec §6.1), alarm every 4 h + on startup, "Sync now" popup, recipe from `/api/capture-config`, 1 req/s throttle, backoff, shape check → "!" badge, gap check badge, outbox for 426/offline. Options page can reveal the stored secret (de facto recovery, since there's no recovery route) | 0.1, 1.8 | Unit tests on the sync loop with mocked fetch | done (`extension/`, spec §6.1 "Implementation (1.9)"). Sync tests run in workerd against the real Worker with a fake chess.com from fixtures. Loaded in headless Chromium: service worker, alarm, options, popup and the DNR rule (restored after a browser restart) all work. `runs/known` now accepts an empty list (heartbeat). **Not yet run against live chess.com**; that's 1.11 |
| 1.10 | Nightly DO alarm: "no ingest in 48 h" flag (surfaced in the PWA for now; push/email later) | 1.6 | Alarm test | done (`worker/src/health.ts`, `Trainer.alarm`). Signal is extension contact, not ingest (spec §3). `GET /api/status/capture` → `{status: ok/stale/never, lastCaptureAt, lastIngestAt, staleSince, checkedAt}` |
| 1.11 | **Acceptance [Owner]:** play on the phone, wait for sync | 1.9, 0.4 | Run is in `runs`/`run_puzzles`, misses have PGN + solution, gap check works | done 2026-12-08. First real sync: 26 runs, 391 puzzles, every puzzle page fetched, no parse errors, 67 cards. Mobile run `6RnC2a` captured 8 min after play; its 3 misses have cards, PGN and solution. No false gap (a real gap can't be forced; unit-tested). Also confirmed the unfinished-puzzle rule on real run `68LKoL` (now a fixture) |

## Phase 2: Review PWA

| ID | Task | Depends on | Done when | Status |
|---|---|---|---|---|
| 2.1 | DO RPC + API: `getDue()` (new-card cap, default 10/day), `recordReview()` (ts-fsrs, stores review row + card state with `fsrs_lib` version) | 1.6 | Tests: due ordering, new cap, FSRS state persists | done (`worker/src/review.ts`, spec §6.3 "Implementation (2.1)"). New-card cap counts from the owner's local midnight (`tz` query) and is a setting (`/api/settings`). Retries are idempotent; late reviews are stored, not applied |
| 2.2 | PWA shell: Vite, pairing via QR → token in IndexedDB, manifest + service worker, version check + reload (§11.5). A paired PWA can show the pairing QR/secret again (de facto recovery) | 1.7 | Installs to iOS home screen, paired | done in code (`pwa/`, spec §3 step 4, §11.5 "Implementation (2.2)"): setup moved into the PWA, QR/paste pairing, home (due counts, capture health), settings (new cards per day, pair another device, unpair). Tested end to end in Chromium against `wrangler dev`, including offline launch. Verified on the owner's iPhone 2026-12-09: the QR link opens in the default browser (Brave); Add to Home Screen needed Safari; the home-screen app started unpaired, pairing by pasting the code inside it worked and persisted. (Still unknown whether a pairing made in Safari carries over at install.) 2.3 adds an iPhone install hint |
| 2.3 | Card player: chessground board oriented to `user_color`, animate setup move, user plays solution, auto-play replies, stop at first wrong move. Also the iPhone install hint left over from 2.2 | 2.2, 1.3 | Plays 1471858 correctly end to end | done in code (`pwa/src/player.ts`, `pwa/src/review.ts`, spec §6.3 "Implementation (2.3)"): 1471858 plays to mate end to end in Chromium (iPhone 13 emulation) against `wrangler dev`, review stored with rating, `solveMs` and `firstWrongMoveUci`; any checkmating move accepted; promotion picker (tested with a synthetic card: no real promotion fixture yet); iPhone install hint on the home screen in an iOS browser tab. Deployed 2026-12-09. Owner feedback the same day: goal hint removed from the prompt; a miss now needs a replay from the start before Next (spec §6.3). Open question: explaining why a move was wrong (needs an engine; see `docs/handoff.md`) |
| 2.4 | Auto-grading by time (Again / >15 s Hard / 5–15 s Good / <5 s Easy, configurable) + card back with annotated alternatives | 2.3, 2.1 | Grade matches thresholds in tests | done 2026-12-09 (on `main`). 2026-12-10: the times now grow with the moves to find (+2 s Easy, +5 s Hard per extra solver move, both settings; spec §6.3) |
| 2.5 | ~~Offline: cache the due queue, local review outbox, sync on reconnect~~ | 2.4 | — | dropped 2026-12-10: the owner is nearly always online when reviewing. Reviews stay online-only; a failed save is retried in the session (spec §6.3) |
| 2.7 | Why a move was wrong: Stockfish (WASM, GPL-3.0) in the PWA analyses a wrong move and plays the refutation on the board, with a short reason derived from it (e.g. loses the queen, allows mate) and the eval swing. Downloaded once and cached by the service worker; CSP gains `'wasm-unsafe-eval'` (spec §6.3) | 2.4 | Wrong first move on 1471858 (e.g. Re8) shows a refutation and reason on the phone | built 2026-12-09 (on `main`; owner to check on the phone) |
| 2.6 | **Acceptance [Owner]:** review today's due cards on the phone | 2.4 | Works for a week of daily use | todo |

## Phase V: Visualisation and notation practice (spec §6.5)

Specced 2026-12-10 at the owner's request. Order since 2026-12-21, for the owner's goal of reading notation intuitively and seeing several moves ahead: V.4 drills, V.3 text replies, V.7 stats, V.6 read the line, V.5 blindfold, V.8. Practice runs on puzzles already stored and never changes the review schedule. The first goal is levels 1 and 2 (V.1–V.3).

| ID | Task | Depends on | Done when | Status |
|---|---|---|---|---|
| V.0 | Before the first migration since v1: the fixture-DB upgrade test (U.2), and a restore proven on Cloudflare | — | CI upgrades a v1 fixture DB; restore seen working once | done 2026-12-11 (on `main`): U.2 done; restore self-test (`POST /api/admin/restore-selftest`, Settings → Backups → **Test restore**) rolls back a throwaway object, never the owner's. Passed on the owner's Cloudflare instance in 1.5 s |
| V.1 | Migration v2 (`practice_attempts`, `drill_results`); `GET`/`POST /api/practice` (pool, today's-due exclusion, order, level-3 filter), `POST`/`GET /api/drills`; practice settings (`blindfoldShowSec`, `blindfoldMaxPieces`, `blindfoldMaxMoves`) | V.0 | Tests: pool and order on fixture puzzles, due-today excluded, resends are no-ops, FSRS state and due queue unchanged by practice | done 2026-12-11 (on `main`): `worker/src/practice.ts`, tests in `worker/test/practice.test.ts`; release 0.2.0 with fixture `fixtures/db/v0.2.0.json`. Deploying it runs migration v2 on the owner's object |
| V.2 | Notation input: SAN parsing (pure, tested: lenient forms, ambiguity, promotion, castling, refusals) and the keypad; level 1 screen with move list; Practice card on Home | V.1 | 1471858 solved by typing `Qxf8+`, `Rc8+`, `Rxd8#` in Chromium; ambiguous and illegal input refused without a miss | done |
| V.3 | Level 2, text replies: moves as text with an adjustable depth (the board runs 1, 2, 3 … moves behind, or stays frozen), a suggestion to go deeper after clean solves, peek, reveal on a miss, playback on a solve | V.2 | 1471858 solvable at each depth, at full with the board never moving; a miss shows the real position | todo |
| V.4 | Level 0, notation drills (play the move, find, name, colour), alternating orientation, last and best scores | V.1 | Each drill playable on the phone; results stored | built 2026-12-21 (on `main`): `pwa/src/drills.ts`, `drillScreen.ts`. Play the move reworked 2026-12-24 after the owner used it (one colour per round, five moves per position, reasons for refusals, corrections wait, time per kind of move) |
| V.5 | Level 3, blindfold: timed show then hidden pieces, piece list, puzzle filter | V.3 | A filtered puzzle solvable blind; peeks counted | todo |
| V.6 | Read the line: question generation (pure, tested: moved-piece square, captured piece, square contents) | V.3 | Questions correct on 1471858 and 5117752 | todo |
| V.7 | Practice block in `/api/stats` and on the Themes screen | V.1 | Per-mode counts match hand counts | todo |
| V.8 | **Acceptance [Owner]:** a week of practice alongside reviews | V.3 | The owner reads and writes notation more easily (their call) | todo |

## Phase M: Read-only MCP server (spec §6.6)

Specced 2026-12-24 at the owner's request, built the same day. Puzzle details are included (owner's decision). No migration. One release (0.3.0, with its fixture DB).

| ID | Task | Depends on | Done when | Status |
|---|---|---|---|---|
| M.1 | Read key: create, replace, turn off, last used, and the "Let Claude see puzzles" switch; Settings → Claude access | — | Tests: the read key gets 401 on every `/api/*` route and the pairing secret 401 on `/mcp`; a replaced key stops working at once | built 2026-12-24 (on branch): `worker/src/readkey.ts`, `pwa/src/claudeAccess.ts`; made, switched, replaced and turned off in Chromium |
| M.2 | `query` and `describe_data`: always rolled back, `_meta` and puzzle-content columns refused, limits | — | Tests: every write in spec §6.6 leaves the data unchanged; `_meta` refused in every quoting; a big result is cut and marked | built 2026-12-24 (on branch): `worker/src/query.ts`, `DATA_GUIDE` in `insights.ts` |
| M.3 | `/mcp` on the official SDK with all seven tools, `get_puzzle` listed only with its switch on; `get_practice_stats` shares its code with V.7 | M.1, M.2 | The SDK's own client lists and calls each tool in workerd, on the current protocol and the older one; numbers match `/api/stats`; `get_puzzle` on 1471858 gives the stored line and marks a card due today | built 2026-12-24 (on branch): `worker/src/mcp.ts`, `insights.ts`; tests in `worker/test/mcp.test.ts`. V.7 can use `practiceStats` as it is |
| M.4 | **Acceptance [Owner]:** add the connector on claude.ai and ask a question on the phone | M.3 | The answer matches the app | todo |
| M.5 | `analyze_position`: Stockfish in the Worker, behind its own switch, which tests the account first | M.3 | Finds the mate in 1471858 in workerd; memory stays flat over many calls; **[Owner]** the switch turns on in the deployed app (else: save the browser engine's verdict with reviews) | built 2026-12-24 (on branch): `worker/src/analyze.ts`, `scripts/make-worker-engine.mjs`; needs the owner's account to confirm |

## Phase 3: Tagging + dashboard

| ID | Task | Done when | Status |
|---|---|---|---|
| 3.1 | Stats API: miss rate by theme (≥5 seen), due by theme, trend over time | Matches hand-computed fixture values | done 2026-12-10 (on `main`): `GET /api/stats` (`worker/src/stats.ts`), themes grouped across sources by label (`themeKey` in `@rematch/shared`); tests in `worker/test/stats.test.ts` check hand counts on the three real runs. App client `api.stats()` added for 3.2 |
| 3.2 | Dashboard view in the PWA | Visible on phone | done 2026-12-10 (on `main`; owner using it): Themes card on Home + Themes screen (`pwa/src/dashboard.ts`, `pwa/src/statsView.ts`). Mate counts (Mate in N, either source) count as puzzle length, not a motif, and are left off the card back |
| 3.3 | Reprocessing alarm: rebuild rows with stale `parser_version` from `raw_json`, ~200 per tick (§11.3) | Bumping `PARSER_VERSION` rebuilds without touching reviews | todo |
| 3.4 | Lichess themes for every puzzle: port the lichess-puzzler tagger to TypeScript (`packages/tagger`, `@rematch/tagger`, on chessops; replaces the earlier plan of a local Python script), run it at ingest and write `puzzle_themes` with `source='lichess'`. `TAGGER_VERSION` re-tags every stored puzzle from `raw_json` (DO alarm, or `POST /api/admin/retag`). Card back labels both sources, each theme once (spec §6.2) | Every captured puzzle has Lichess tags; the port gives the same tags as the Python | done 2026-12-10 (on `main`): all 127 `test.py` assertions and the full output of its 115 puzzles match the Python, as do 20,000 random lines; `zugzwang` left out (needs an engine). On the owner's instance the alarm re-tags all stored puzzles after deploy (≈391); check with `POST /api/admin/retag` or the export |

## Upgrade machinery (§11), alongside Phase 1

Required before anyone other than the owner deploys.

| ID | Task | Status |
|---|---|---|
| U.1 | `APP_VERSION` baked in at build; `/api/version` reports `{appVersion, minProtocol, maxProtocol}` | done (2.2): root `package.json` `version` (0.1.0) is baked into the Worker and the PWA; the `APP_VERSION` var is gone |
| U.2 | Fixture DO database per release + CI that upgrades from every prior fixture (§11.6) | done 2026-12-11: `pnpm fixture:db` → `fixtures/db/v<version>.json`; `worker/test/upgrade.test.ts` (first fixture: v0.1.0, schema v1) |
| U.3 | `.github/workflows/upstream-update.yml` (weekly, release tags only, optional `AUTO_MERGE`) | todo |
| U.4 | Daily upstream-release check via DO alarm + PWA banner | todo |
| U.5 | Deploy button works end to end on a fresh Cloudflare account; README `OWNER` placeholder filled | todo |

## Later

- Phase 4: Lichess theme-extension deck (CC0 puzzle DB, 1150–1450 band) for the weakest 2–3 themes.
- Phase 5: puzzles from the owner's own rapid games via `lichess-puzzler/generator`.
- Practise one theme: a review queue filtered by theme (`/api/due?theme=`), started from the Themes screen.
- Passkey for the PWA; push/email for the gap alert; FSRS parameter fitting after a few hundred reviews.

## Suggested order

1. **Now:** build the 0.1 spike extension; the owner runs it. In parallel, an agent does 1.1 → 1.2 → 1.3 and 1.4 → 1.5.
2. The owner captures fixtures (0.2, 0.3, 0.6); swap them into the tests.
3. 1.6 → 1.7 → 1.8 → 1.9, then the phone acceptance test (1.11).
4. Phase 2, with U.1–U.2 landing before the first tagged release.
