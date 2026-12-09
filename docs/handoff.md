# Handoff: next up is 2.3 (the review board)

Written 2026-12-09 at the end of the session that built 1.5–1.11, 2.1, 2.2, U.1 and the deploy workflow. Read `CLAUDE.md`, then `docs/plan.md` (status) and the spec sections named below. Replace this file at the end of each session.

## Where things stand

- **Live:** the owner's instance is deployed (version 0.1.0) and in daily use. Capture works: the first real sync stored 26 runs, 391 puzzles (all with puzzle pages) and 67 cards. The phone app is installed and paired.
- **Done:**
  - Phase 1 (capture, ingest, API, extension, health check).
  - 2.1 (review API: `GET /api/due`, `POST /api/review`, `GET/PUT /api/settings`).
  - 2.2 (PWA shell: setup, QR/paste pairing, home, settings, service worker, version check).
  - U.1 (one version, from root `package.json`).
- **Tests:** 160 across four vitest projects. CI and deploy are green.

## How work reaches the owner

- Work on the session's branch. **`main` moves only when the owner asks**, and only by fast-forward (`git push origin HEAD:main`).
- **Every push to `main` deploys.** `.github/workflows/deploy.yml` runs CI, then `wrangler deploy`, with the secrets already set. Don't push to `main` casually.
- The repo uses the **SHA-256 git object format**. `actions/checkout@v7` handles it; older checkout versions don't.

## Task 2.3: card player (spec §6.3)

Done when: puzzle 1471858 plays correctly end to end. Scope:

1. **Board:** chessground (GPL-3.0, compatible with AGPL), oriented to `userColor`, plus chess.js for legality.
   - The CSP (`pwa/public/_headers`) allows `'self'` styles and `data:` images only. chessground's piece-set CSS uses `data:` SVGs (fine), and it sets styles through the DOM (fine). Inline `style="…"` in HTML strings would be blocked.
2. **Flow** per card from `GET /api/due` (shape in spec §6.3 "Implementation (2.1)"):
   1. Show `initialFen`. This is the position *before* the setup move, with the opponent to move.
   2. Animate `setupMoveUci`.
   3. The user plays `solutionUci[0]`. The opponent's replies (odd indexes) auto-play.
   4. Stop at the first wrong move.
   5. 1471858: setup `e4d5`, solution `c8f8 g8f8 c1c8 d5d8 c8d8`, ends in mate.
3. **Accept any mate on a mating move:** Chess.com accepts any checkmating final move. Check with chess.js whether a different move also mates, rather than comparing UCI strings only. Decide this and record it in the spec.
4. **Record the review** with `POST /api/review` `{puzzleId, reviewedAt, rating, solveMs, correct, firstWrongMoveUci}`.
   - The server enforces that `rating` is 1 exactly when `correct` is false.
   - `firstWrongMoveUci` is set only when the answer was wrong.
   - `reviewedAt` may be at most 5 minutes in the future.
   - Resends with the same puzzle and second are no-ops.
   - Until 2.4 adds time-based grading: correct → Good (3), wrong → Again (1). Still send `solveMs`, timed from the end of the setup move animation.
5. **Queue:** "Start review" on the home screen (currently disabled in `pwa/src/main.ts`). Work through the cards. When done, show `nextDueAt`.
6. **Promotions:** a solution move can be a promotion (`e7e8q`). The board needs a promotion picker. The shared TCN decoder's off-board promotion check is a known unfixed finding, and there's no promotion fixture yet. Ask the owner to capture one if needed.
7. **Small leftover from 2.2:** an iPhone install hint. When the app runs in a browser rather than standalone, show "Open in Safari → Share → Add to Home Screen, then paste your code in the app" with a **Copy code** button. The camera opens QR links in the default browser (Brave for the owner). Only Safari can add to the Home Screen, and the installed app started unpaired.

## Testing the PWA

- Unit-test the pure logic (move checking, flow state) in `pwa/test/` (vitest, node).
- End to end:
  1. `pnpm dev` (builds the PWA, serves on :8787).
  2. Seed the local DO by claiming via `POST /api/setup`. Then `POST /api/ingest` the fixture runs (`fixtures/runs/*.json` → `{run: listEntry, challengeUuid, view, puzzles}`, header `X-Capture-Protocol: 1`) and `POST /api/puzzles` the fixture puzzle objects. 1471858 and 5117752 are the playable cards.
  3. Drive it with Playwright (preinstalled; `chromium.launch()`), using `devices['iPhone 13']` for the phone layout.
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

## Open items (not blocking 2.3)

- **PITR restore:** never tried on Cloudflare (`POST /api/admin/restore`). Try it before the first release with migration v2.
- **Gap check:** never seen live (unit-tested only).
- **U.2–U.5:** release fixture DBs, the upstream-update workflow, the update banner, the Deploy button on a fresh account (Workers Builds might not clone a SHA-256 repo).
- **Puzzles replayed on Chess.com:** `recentCustomPuzzles` (spec §4.1) could later count as reviews (1 → Again, 3 → Good). Not planned.
