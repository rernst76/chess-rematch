# Handoff: next up is 2.4 (grading by time, card back)

Written 2026-12-09 at the end of the session that built 2.3 (the card player). Earlier sessions built 1.5–1.11, 2.1, 2.2, U.1 and the deploy workflow. Read `CLAUDE.md`, then `docs/plan.md` (status) and the spec sections named below. Replace this file at the end of each session.

## Where things stand

- **Live:** the owner's instance is deployed (version 0.1.0) and in daily use. Capture works: the first real sync stored 26 runs, 391 puzzles (all with puzzle pages) and 67 cards. The phone app is installed and paired.
- **Done:**
  - Phase 1 (capture, ingest, API, extension, health check).
  - 2.1 (review API: `GET /api/due`, `POST /api/review`, `GET/PUT /api/settings`).
  - 2.2 (PWA shell: setup, QR/paste pairing, home, settings, service worker, version check).
  - U.1 (one version, from root `package.json`).
  - 2.3 (card player, iPhone install hint), deployed 2026-12-09 (`f4998b0`). Owner feedback changes (no goal in the prompt, replay after a miss) are on the session branch `claude/busy-mendel-m3erwy`.
- **Tests:** 169 across four vitest projects. CI and deploy are green.

## How work reaches the owner

- Work on the session's branch. **`main` moves only when the owner asks**, and only by fast-forward (`git push origin HEAD:main`).
- **Every push to `main` deploys.** `.github/workflows/deploy.yml` runs CI, then `wrangler deploy`, with the secrets already set. Don't push to `main` casually.
- The repo uses the **SHA-256 git object format**. `actions/checkout@v7` handles it; older checkout versions don't.

## Task 2.4: grading by time + card back (spec §6.3)

2.3 is deployed and the owner has started testing it on the phone. Open question from that testing: **explain why a wrong move was wrong.** Options: (a) the PGN's alternatives already carry evaluations (e.g. `{ Qxf8+: M5, Re8: 0 }`), which say how bad the wrong move was when it's listed; (b) Stockfish compiled to WebAssembly in the PWA (GPL-3.0, compatible) would show the refutation for any move, but costs a multi-MB download and needs `'wasm-unsafe-eval'` in the CSP's `script-src`. Wait for the owner's choice.

Scope of 2.4:

1. **Grade from time:** replace `grade()` in `pwa/src/player.ts` (now correct → 3, wrong → 1). Wrong → Again; correct in > 15 s → Hard, 5–15 s → Good, < 5 s → Easy. Thresholds configurable: add them to `GET/PUT /api/settings` (`_meta` rows, like `setting_new_cards_per_day`) and to the settings screen. `solveMs` is already measured (starts after the setup animation, reply animations subtracted; spec §6.3 "Implementation (2.3)").
2. **Card back:** after the card ends, show the annotated PGN (`puzzle.pgn`: per-move quality like `brilliant`/`mistake` and alternatives like `{ Qxf8+: M5, Re8: 0 }`). `parsePgn` in `@rematch/shared` already extracts moves with quality and alternatives; the PWA can import `@rematch/shared` (it's already a dev dependency for tests; move it to `dependencies`).
3. Optionally let the user replay the solution on the back (step through moves).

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

## Open items (not blocking 2.4)

- **PITR restore:** never tried on Cloudflare (`POST /api/admin/restore`). Try it before the first release with migration v2.
- **Gap check:** never seen live (unit-tested only).
- **U.2–U.5:** release fixture DBs, the upstream-update workflow, the update banner, the Deploy button on a fresh account (Workers Builds might not clone a SHA-256 repo).
- **Puzzles replayed on Chess.com:** `recentCustomPuzzles` (spec §4.1) could later count as reviews (1 → Again, 3 → Good). Not planned.
