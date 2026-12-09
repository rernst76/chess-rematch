# Handoff: 2.4 built; next is 2.7 (engine) or 2.5 (offline), owner's pick

Written 2026-12-09 at the end of the session that built 2.3 (card player) and 2.4 (time grading, card back). Earlier sessions built 1.5–1.11, 2.1, 2.2, U.1 and the deploy workflow. Read `CLAUDE.md`, then `docs/plan.md` (status) and the spec sections named below. Replace this file at the end of each session.

## Where things stand

- **Live:** the owner's instance is deployed (version 0.1.0) and in daily use. Capture works; the phone app is installed and paired. 2.3 and its feedback changes are on `main` (`5b2ec9a`).
- **2.4 is on the session branch, not on `main` yet.** Push to `main` only when the owner asks.
- **Done:** Phase 1, 2.1, 2.2, U.1, 2.3, 2.4.
- **Tests:** 179 across four vitest projects.

## What 2.4 added (spec §6.3)

- **Settings** `easyUnderSec` (default 5) and `hardOverSec` (default 15), whole seconds 1-600, easy ≤ hard. In `worker/src/review.ts` (`SETTINGS` table drives read/validate/write), returned by `GET /api/due` too, editable on the settings screen.
- **`grade(correct, solveMs, thresholds)`** in `pwa/src/player.ts`; the solved message shows the time and grade ("Solved. 4.2 s · Easy.").
- **Card back** `pwa/src/back.ts` (pure, tested in `pwa/test/back.test.ts`): annotated line from the PGN, evals turned to the solver's side, mate counts from half-moves to moves, the first wrong move shown under the move it replaced. `review.ts` renders it below Next; tapping a move steps the board.
- `@rematch/shared` is now a PWA runtime dependency (for `parsePgn`).
- Verified in Chromium (iPhone 13) against `wrangler dev`: 1471858 fast → Easy (rating 4 posted); 5117752 with a miss → Again, back says "You played Qe1+ (not rated by Chess.com)"; settings reject easy > hard and save 3/8.

## Next

- **2.7 (engine explains wrong moves)**: the owner asked for it after 2.4. The card back already has the slot: `BackMove.yours.evalText` is null when Chess.com didn't rate the move.
- **2.5 (offline outbox)**: the due queue now carries the thresholds, so grading works from a cached queue.
- Ask the owner which first.

## How work reaches the owner

- Work on the session's branch. **`main` moves only when the owner asks**, and only by fast-forward (`git push origin HEAD:main`).
- **Every push to `main` deploys.** `.github/workflows/deploy.yml` runs CI, then `wrangler deploy`, with the secrets already set. Don't push to `main` casually.
- The repo uses the **SHA-256 git object format**. `actions/checkout@v7` handles it; older checkout versions don't.

## Where 2.3 lives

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
