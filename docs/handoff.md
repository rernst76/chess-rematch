# Handoff: notation drills built (V.4); next is text replies with depth (V.3)

Written 2026-12-24, updated 2026-12-26. Read `CLAUDE.md`, then `docs/plan.md` (status) and the spec sections named below. Replace this file at the end of each session.

## Where things stand

- **Live:** `main` at `89440f1` (release 0.3.0 with migration v3, White against Black in the drills). Undo v3 with `POST /api/admin/restore {"targetVersion": 3}`.
- **On the branch, not on `main`:** 2.8, move sounds and board/piece choices (spec §6.3). PWA only: no migration and no version bump. New boards must use `createBoard` (`pwa/src/board.ts`), and `playSan` where `cg.set({ fen })` shows a move. Sound was checked in Chromium only by counting what Web Audio was asked to play; nobody has heard it on an iPhone yet (silent switch, return from the background).
- **Done:** Phase 1, 2.1-2.4, 2.7, 2.8, 3.1, 3.2, 3.4, U.1, U.2, V.0-V.2. **Dropped:** 2.5 (offline); don't build it unless the owner asks.
- **The owner's goal for Phase V:** "learn notation intuitively" and "better visualize several moves". Agreed order: V.4, V.3 (with depth), V.7, V.6, V.5, V.8.

## V.4: notation drills (spec §6.5 level 0)

- `pwa/src/drills.ts`: the questions, refusal reasons and timings, pure and tested (`pwa/test/drills.test.ts`). `pwa/src/drillScreen.ts`: the menu, 30 s rounds, result and saving. `squarePad` in `keypad.ts`. **Drills** button on Home's Practice card.
- **Play the move was reworked** after the owner used it: whose move it was, silent refusals and fast corrections hid the notation skill. It's stored as kind `moves`; the first version's `play` rounds stay in the table, unused.
- **White against Black:** the drills with a board store the round's colour. `GET /api/drills` returns the last 10 rounds per colour (`sides`), and `sideSummaries` in `drills.ts` averages them. Older rounds have no colour.
- The board gets every square not held by the mover's own side as a destination, so chessground reports illegal tries and the app can explain them.
- Only Play the move stops the clock for corrections; the square drills still show them for 1.1 s.

## Next: V.3, text replies

- Spec §6.5 level 2 and **Depth**. Reuse `playPractice` in `practice.ts`: the same keypad, line, slip take-back and recording (`mode: 'text'`, `peeks`). The Worker already accepts the mode.
- Adding it to `PRACTICE_LEVELS` makes the level picker appear.

## Since V.2 (all on `main`)

- Keypad **Clear** and Escape; practice and drill boards have no coordinates (the review board keeps them).
- Check highlight: name the colour in check. `check: true` marks the king of `turnColor`, which a view-only board never updates.
- **Play again** after a solve. **Learn ahead** (`learnAheadMin`, default 20) and a note when a second batch repeats cards.
- Capture challenge detection uses `challengeRegex` from the capture config (extension 0.1.1); `challenge-platform` alone is on ordinary pages.
- A wrong move's engine reply is played on the board. Themes show the share of misses, and rates count only fully fetched runs.
- **Slip, take it back:** once per card. The first miss is held, and saved when the solver moves on or the app is hidden.

## Migrations and releases

- `pnpm fixture:db` once per version bump; `worker/test/upgrade.test.ts` insists on a fixture for the current version. The runner stores its bookmark under the *target* version: undo v2 with `POST /api/admin/restore {"targetVersion": 2}`.
- After `INSERT OR IGNORE`, `rowsWritten` is non-zero even when ignored; use `SELECT changes()` (`inserted()` in `practice.ts`).

## Ideas the owner hasn't asked for yet

- **Practise one theme:** `/api/due?theme=<key>` and a button per theme on the Themes screen (plan "Later").
- **3.3 reprocessing alarm:** only matters once `PARSER_VERSION` changes.
- U.3–U.5 only matter if someone else deploys a copy.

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
- **U.3–U.5:** the upstream-update workflow, the update banner, the Deploy button on a fresh account.
- **Puzzles replayed on Chess.com:** `recentCustomPuzzles` (spec §4.1) could later count as reviews. Not planned.
