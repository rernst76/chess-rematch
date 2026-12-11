# Handoff: feature-complete for daily use; next is the owner's week of use (2.6)

Written 2026-12-10. Over this session and the one before it: 2.3, 2.4, 2.7, 3.1, 3.2, plus a few owner requests (below); a separate session built 3.4 (the Lichess tagger). Read `CLAUDE.md`, then `docs/plan.md` (status) and the spec sections named below. Replace this file at the end of each session.

## Where things stand

- **Live:** the owner's instance runs `main` (`9ceb94d` plus this docs change). Everything below is on `main` and deployed.
- **Done:** Phase 1, 2.1–2.4, 2.7, 3.1, 3.2, 3.4, U.1.
- **Dropped:** 2.5 (offline queue and review outbox). The owner is nearly always online when reviewing. Reviews are online-only; a failed save is kept in memory and resent before the next batch (spec §6.3). Don't build it unless the owner asks again.
- **Next for the owner:** 2.6, a week of daily reviews on the phone; check 2.7 (engine explanations) there too.
- **Tests:** 369 across five vitest projects.

## Late changes this session (owner requests)

- **Extension popup "Open Rematch"** (`extension/static/popup.html`, `extension/src/popup.ts`): opens the paired Worker's root (the PWA) with `chrome.tabs.create` (no permission needed); hidden until paired. The extension doesn't deploy with `main`: the owner rebuilds (`pnpm build:ext`) and reloads it. The manifest version is still 0.1.0.
- **Mate counts are puzzle length, not a motif** (`packages/shared/src/themes.ts` `isMateCount`, `themeKind`): Lichess `mateIn1`…`mateIn5` and Chess.com `MateIn2`, `MateIn3Plus` get `kind: 'puzzle'`, so the dashboard folds them under "Puzzle length and evaluation", and the card back leaves them off. Lichess's plain "Checkmate" shows on the card back unless a named mate pattern ("Back rank mate", "Smothered mate") is there.
- **Grading scales with the moves to find** (`pwa/src/player.ts` `solverMoves`, `cutoffs`, `grade`): cutoffs = one-move time + (moves − 1) × per-move time. New settings `easyPerMoveSec` (2) and `hardPerMoveSec` (5), 0–600, easy ≤ hard, stored as `_meta` `setting_easy_per_move_sec` / `setting_hard_per_move_sec`, sent in `/api/due`. A queue without them (older Worker) falls back to the defaults. Settings screen has the two fields. Not looked at in a browser.

## V.0 done (on `main`)

- **U.2:** `pnpm fixture:db` makes `fixtures/db/v<version>.json` through `wrangler dev`; `worker/test/upgrade.test.ts` upgrades every fixture to the current schema and checks nothing changed. First fixture: v0.1.0 (schema v1). Planting a migration that changes a card's due date makes it fail, as it should. **Bump the version for the release that adds migration v2 (0.2.0) and run `pnpm fixture:db` then**; the test insists on a fixture for the current version.
- **Restore self-test:** `POST /api/admin/restore-selftest`, button in Settings → Backups. It rolls back a throwaway DO, never the owner's (spec §11.2). Locally it fails at `restore` (no PITR), which is expected. Passed on the owner's Cloudflare instance (1.5 s, 2026-12-11), so PITR restore works there. Next is V.1.

## V.1 built (on the branch): migration v2 and the practice API, release 0.2.0

- `worker/src/schema.ts` v2 adds `practice_attempts` and `drill_results`. `worker/src/practice.ts`: `practiceQueue` (pool, end-of-local-day exclusion via `localDayEnd`, never-practised first, blindfold filter from settings), `recordPractice`, `recordDrill`, `drillScores`. Routes `GET`/`POST /api/practice`, `GET`/`POST /api/drills`. Three blindfold settings joined `/api/settings`. Export includes the new tables.
- `puzzleOf`/`PUZZLE_COLUMNS` in `review.ts` give practice the due queue's puzzle shape.
- **Gotcha:** after `INSERT OR IGNORE` into these AUTOINCREMENT tables, `cursor.rowsWritten` is non-zero even when the row was ignored; use `SELECT changes()` (`inserted()` in practice.ts).
- **Bookmark key:** the runner stores one bookmark under the *target* version, so the owner's upgrade to v2 is undone with `POST /api/admin/restore {"targetVersion": 2}`; the self-test restores `MIGRATIONS.length` for the same reason.
- Version 0.2.0; `fixtures/db/v0.2.0.json` (with one practice attempt and one drill round). Upgrade test: v0.1.0 → v2 and v0.2.0 → v2.
- Not on `main` yet: the plan is to ship V.1 and V.2 together, so the owner gets migration v2 and a screen that uses it in one deploy.

## V.2 built (on the branch): notation keypad and level 1

- `pwa/src/notation.ts` (pure, `pwa/test/notation.test.ts`): `parseMove(chess, text)` normalises lenient input (`0-0`, `e8Q`, no `+`/`#`, `Qc5f8`, `e2e4`) and matches it against chess.js's legal moves itself, returning `ok` or a refusal kind (`syntax`, `illegal`, `ambiguous`, `promotion`) with the message shown. `formatLine` builds `1…Qd5 2.Qxf8+ Kxf8`.
- `pwa/src/keypad.ts`: 4×8 grid plus a document `keydown` listener (ignored inside inputs; `destroy()` removes it).
- `pwa/src/practice.ts`: Home's Practice card (picker hidden while Notation is the only level) and the level 1 screen. View-only chessground; the typed move sits inline at the end of the move list. Wrong move → red arrow + Try again; second miss at the same move → hint. Only the first attempt is recorded, with a Retry if the save fails.
- Checked end to end in Chromium (iPhone 13 viewport) against `wrangler dev` with the two fixture puzzles: 1471858 solved by typing `Qxf8+`, `Rc8+`, `Rxd8#`; `a5` refused without a miss; rows in `practice_attempts` with the right `notation_errors`. Not yet tried on the owner's phone.
- Cosmetic: on a short screen the board shrinks (`min(100%, 100dvh - 24rem)`) and the file letters can touch the pieces on the first rank.
- Next: V.3 (text replies: frozen board).

## Phase V (visualisation and notation practice)

- Spec §6.5, plan "Phase V". The owner asked for it after the brainstorm; first goal is levels 1 (type moves in notation) and 2 (opponent moves as text only, board frozen).
- Practice has its own tables (migration v2, spec §5) and never touches FSRS. It's the first migration since v1: do V.0 first (U.2's fixture-DB upgrade test, and ask the owner to try a real restore on Cloudflare).

## Ideas the owner hasn't asked for yet

- **Practise one theme:** `/api/due?theme=<key>` and a button per theme on the Themes screen (plan "Later").
- **3.3 reprocessing alarm:** only matters once `PARSER_VERSION` changes.
- U.2–U.5 only matter if someone else deploys a copy.

## How work reaches the owner

- Work on the session's branch. **`main` moves only when the owner asks**, and only by fast-forward (`git push origin HEAD:main`).
- **Every push to `main` deploys.** `.github/workflows/deploy.yml` runs CI, then `wrangler deploy`, with the secrets already set. Don't push to `main` casually.
- The repo uses the **SHA-256 git object format**. `actions/checkout@v7` handles it; older checkout versions don't.

## Testing

- Unit tests: `pnpm test`. The tagger runs in Node (`packages/tagger/test`) and in workerd through the Worker tests (`worker/test/tags.test.ts`).
- To re-check the tagger against the Python (a new upstream commit, or a change to the port), follow `packages/tagger/README.md`. `node --experimental-strip-types scripts/compare.ts <cases.json>` runs the port on a case file; the package source avoids non-erasable TypeScript (no parameter properties) so this works.
- End to end against `wrangler dev`: `pnpm dev`, `POST /api/setup`, `POST /api/ingest` the fixture runs (`fixtures/runs/*.json` → `{run: listEntry, challengeUuid, view, puzzles: []}`, header `X-Capture-Protocol: 1`), `POST /api/puzzles` the fixture puzzle objects, then `GET /api/due?tz=UTC` shows both sources' themes. Done this session; `POST /api/admin/retag` returned `{tagged: 2}`. For the PWA in a browser, see the Playwright notes in git history (`docs/handoff.md` at `c21159c`).
- `rm -rf .wrangler/state` gives a fresh local DO. Stop `pnpm dev` when done; it respawns `wrangler` if only `workerd` is killed.
- This sandbox can't reach `*.workers.dev`, chess.com or database.lichess.org. Anything live is the owner's to check.

## Gotchas learned the hard way

- `wrangler types` (and so `pnpm types:check`) runs the PWA build first.
- `ts-fsrs` 6: `State` is a plain object, not an enum: no `State[n]` reverse lookup.
- DO SQLite: `PRAGMA user_version` is blocked, foreign keys are enforced, and storage persists between tests in one file (reset tables yourself).
- The DO constructor sets the alarm to *now* when a re-tag is pending, which replaces the nightly time once; tests that check the nightly alarm work because a new DO with no puzzles skips that.
- chessops validates positions (`Chess.fromSetup`), python-chess doesn't. One `test.py` util case has no black king; the test sets it up unchecked.
- Stockfish crashes under Node at depth ≳ 13 in some positions; record engine output in a browser and test the pure code.
- The owner prefers Markdown documents. Commits use the GitHub no-reply address. Don't put model names in commits. Never commit real secrets, cookies or the owner's personal data.

## Open items

- **PITR restore:** proven on Cloudflare by the self-test (2026-12-11) on a throwaway object; the owner's own object has never been restored, and shouldn't be unless an upgrade fails.
- **Gap check:** never seen live (unit-tested only).
- **U.2–U.5:** release fixture DBs, the upstream-update workflow, the update banner, the Deploy button on a fresh account.
- **Puzzles replayed on Chess.com:** `recentCustomPuzzles` (spec §4.1) could later count as reviews. Not planned.
