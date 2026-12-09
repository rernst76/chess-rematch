# Handoff: 2.4 and 2.7 built on the branch; next is 2.5 (offline)

Written 2026-12-09 at the end of the session that built 2.3 (card player), 2.4 (time grading, card back) and 2.7 (engine explains wrong moves). Earlier sessions built 1.5–1.11, 2.1, 2.2, U.1 and the deploy workflow. Read `CLAUDE.md`, then `docs/plan.md` (status) and the spec sections named below. Replace this file at the end of each session.

## Where things stand

- **Live:** the owner's instance is deployed (version 0.1.0) and in daily use. 2.3 and its feedback changes are on `main` (`5b2ec9a`).
- **2.4 and 2.7 are on the session branch, not on `main` yet.** Push to `main` only when the owner asks. 2.7's acceptance (a wrong first move on 1471858 explained on the phone) is the owner's to check after that deploy; first engine download is ~1.2 MB gzipped.
- **Done:** Phase 1, 2.1, 2.2, U.1, 2.3, 2.4; 2.7 built.
- **Tests:** 187 across four vitest projects.

## What 2.4 added (spec §6.3)

- **Settings** `easyUnderSec` (default 5) and `hardOverSec` (default 15), whole seconds 1-600, easy ≤ hard. In `worker/src/review.ts` (`SETTINGS` table drives read/validate/write), returned by `GET /api/due` too, editable on the settings screen.
- **`grade(correct, solveMs, thresholds)`** in `pwa/src/player.ts`; the solved message shows the time and grade.
- **Card back** `pwa/src/back.ts` (pure, tested): annotated line from the PGN, evals turned to the solver's side, mate counts from half-moves to moves, the first wrong move shown under the move it replaced. `review.ts` renders it below Next; tapping a move steps the board.

## What 2.7 added (spec §6.3 "Why a move was wrong")

- `stockfish@19.0.1` (pinned), lite single-threaded build. `pwa/vite.config.ts` copies its `.js`/`.wasm` to `dist/engine/<version>/` and defines `__ENGINE_DIR__`/`__ENGINE_SCRIPT__`. `_headers`: `'wasm-unsafe-eval'` and immutable `/engine/*`. `sw.ts`: separate `rematch-engine-v1` cache (the shell cache deletes `/assets/*` not in `index.html`, so the engine can't live there).
- `pwa/src/engine.ts`: UCI over a Web Worker, one search at a time; `parseInfo`/`resultOf` are pure and tested.
- `pwa/src/explain.ts`: reason, answer, evals and the line to play out. Tested in `pwa/test/explain.test.ts` with **real engine output recorded in Chromium** (depth 16) for 1471858 and 5117752.
- `review.ts`: engine started with the review screen and closed on leaving; on a miss, two searches (after the wrong move, after the solution move), then reason + **Show me**. Stale results (after Try again) are dropped.
- **Gotcha:** the engine crashes (`RuntimeError: unreachable`) under **Node** at depth ≳ 13 in some positions, while the same searches run fine in Chromium. Don't test it in Node; record output in a browser (Playwright page with a `new Worker(...)`) and test the pure code.

## Next

- **2.5 (offline outbox):** the due queue carries the thresholds, so grading works from a cached queue. The engine is cached too, so explanations work offline after the first use.
- Possible follow-ups the owner may ask for: show the engine's best move for the position (not just the puzzle's), or let the solver tap through the refutation line instead of the fixed animation.

## How work reaches the owner

- Work on the session's branch. **`main` moves only when the owner asks**, and only by fast-forward (`git push origin HEAD:main`).
- **Every push to `main` deploys.** `.github/workflows/deploy.yml` runs CI, then `wrangler deploy`, with the secrets already set. Don't push to `main` casually.
- The repo uses the **SHA-256 git object format**. `actions/checkout@v7` handles it; older checkout versions don't.

## Where the review screen lives

- `pwa/src/player.ts`: pure rules (no DOM), unit-tested in `pwa/test/player.test.ts` with the real fixtures.
- `pwa/src/review.ts`: the review screen (chessground board, promotion picker, queue, posting reviews).
- `pwa/src/dom.ts`: the `h`/`fill` helpers, shared by `main.ts` and `review.ts`.
- chessground's base CSS leaves coordinate placement to the app; `style.css` places them (letters bottom-right, numbers top-left).
- Promotions are unit-tested and were driven in the browser with a synthetic card (Playwright `page.route` on `/api/due`). There is still no real promotion fixture; the TCN decoder's off-board promotion check is still a known unfixed finding.

## Testing the PWA

- Unit-test the pure logic (move checking, flow state) in `pwa/test/` (vitest, node).
- End to end:
  1. `pnpm dev` (builds the PWA, serves on :8787).
  2. Seed the local DO by claiming via `POST /api/setup`. Then `POST /api/ingest` the fixture runs (`fixtures/runs/*.json` → `{run: listEntry, challengeUuid, view, puzzles}`, header `X-Capture-Protocol: 1`) and `POST /api/puzzles` the fixture puzzle objects. 1471858 and 5117752 are the playable cards.
  3. Drive it with Playwright (preinstalled; `chromium.launch()`), using `devices['iPhone 13']` for the phone layout. Pair by opening `/#pair=<secret>`. chessground takes click-click moves: click the centre of the from and to squares, computed from `cg-board`'s bounding box (flip for black). Wait ~1.2 s after "Start review" for the setup animation.
  - `rm -rf .wrangler/state` gives a fresh local DO.
- This sandbox can't reach `*.workers.dev` or chess.com. Anything live is the owner's to check.

## Gotchas learned the hard way

- `wrangler types` (and so `pnpm types:check`) runs the PWA build first.
- The Worker tests don't need `pwa/dist`.
- `ts-fsrs` 6: `State` is a plain object, not an enum: no `State[n]` reverse lookup (see `stateName` in `worker/src/review.ts`).
  - A Good on a new card is due again 10 minutes later (learning step).
- DO SQLite: `PRAGMA user_version` is blocked, foreign keys are enforced, and storage persists between tests in one file (reset tables yourself).
- Headless Chromium needs `channel: 'chromium'` to load an unpacked extension.
- The owner prefers Markdown documents. Commits use the GitHub no-reply address.
  - Don't put model names in commits.
  - Never commit real secrets, cookies or the owner's personal data.

## Open items

- **PITR restore:** never tried on Cloudflare (`POST /api/admin/restore`). Try it before the first release with migration v2.
- **Gap check:** never seen live (unit-tested only).
- **U.2–U.5:** release fixture DBs, the upstream-update workflow, the update banner, the Deploy button on a fresh account (Workers Builds might not clone a SHA-256 repo).
- **Puzzles replayed on Chess.com:** `recentCustomPuzzles` (spec §4.1) could later count as reviews (1 → Again, 3 → Good). Not planned.
