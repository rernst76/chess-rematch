# Handoff: 3.4 (Lichess themes) merged to `main`; next is 2.5 (offline)

Written 2026-12-10 at the end of the session that built 3.4: a TypeScript port of the lichess-puzzler tagger, run at ingest. Earlier sessions built Phase 1, 2.1–2.4, 2.7, U.1 and the deploy workflow. Read `CLAUDE.md`, then `docs/plan.md` (status) and the spec sections named below. Replace this file at the end of each session.

## Where things stand

- **Live:** the owner's instance runs `main`: 2.3, 2.4, 2.7, the themes on the card back, and 3.4.
- **3.4 is on `main`** (fast-forwarded from `claude/lichess-tagger` at the owner's request on 2026-12-10, after review fixes), so it deploys with that push.
- **Done:** Phase 1, 2.1–2.4, 2.7 (built; the owner checks it on the phone), U.1, 3.4 (on `main`).
- **Tests:** 334 across five vitest projects (shared, tagger, pwa, worker, extension).

## What 3.4 added (spec §6.2)

- **`packages/tagger` (`@rematch/tagger`):** lichess-puzzler `tagger/` at `8e24b6d`, ported to TypeScript on chessops. `cook({fen, moves, cp})`. Self-contained (its own README with credits and how to re-check against the Python). `zugzwang` is left out (it needs a deep engine search).
  - `src/model.ts` (`model.py` + `tagger.read`), `src/util.ts` (`util.py`), `src/cook.ts` (`cook.py`), and `src/board.ts`: the python-chess `Board` methods the tagger uses (attackers, `pin`, `legal_moves` in python-chess encoding, `is_capture`, `mirror`).
  - Python quirks are kept on purpose (falsy square 0, `values` without a king, a value compared with a piece-type number in `deflection`). Don't "fix" them; the point is the same tags as upstream.
  - **Checked against the Python** (python-chess 1.3.0): `test/upstream.test.ts` is `test.py` converted by `scripts/convert_tests.py` (127 assertions), plus the full `cook()` output of its 115 puzzles, 961 of 20,000 random lines (all 20,000 matched), and hand-made mates for the five patterns nothing else covers.
- **Worker** (`worker/src/tags.ts`): at ingest, after the Chess.com themes, the puzzle's `source='lichess'` rows are replaced. `cp` = Chess.com's eval of the solver's first move (from the PGN alternatives), turned to the solver's side; none → no crushing/advantage/equality. Tagger errors go to the summary's `tagErrors` and never fail an ingest.
  - **`TAGGER_VERSION`** (1): `_meta` `lichess_tagger_version` records what the stored rows were tagged with. When it's behind, the constructor sets the alarm to now and the alarm re-tags 200 puzzles per tick from `raw_json` (cursor `lichess_retag_after`), a second apart, then returns to the nightly schedule. A new instance with no puzzles just records the version.
  - **`POST /api/admin/retag`** (pairing secret; body `{"force": true}` to redo at the current version) re-tags up to 5,000 puzzles per call and returns `{tagged, failed, done}`; `done: false` means call again (the alarm carries on too). A puzzle whose `raw_json` stops parsing loses its Lichess rows.
- **Due queue** (`worker/src/review.ts`) sends `chesscomThemes` and `lichessThemes` per card, sorted in code, plus the combined `themes` for older app versions. **Card back** (`pwa/src/back.ts` `themeLabels(chesscom, lichess)`): decides by source (not letter case), labels camelCase tags (`mateIn5` → "Mate in 5+", since it means five or more), shows each theme once, hides length and evaluation tags.
- **Fixtures:** 1471858 → `mateIn3, mate, attraction, sacrifice, long`. No `backRankMate`, unlike Chess.com: Lichess requires the king's own pieces on all three squares in front of it, and e7 is empty (covered by White's e1 rook). 5117752 → `crushing, skewer, short`, agreeing with Chess.com's Skewer. Both confirmed with the Python original.

## For the owner after merging

- After the deploy, the first request wakes the DO and the alarm re-tags all stored puzzles (≈391, a few seconds). To see it at once: `POST /api/admin/retag` with the pairing secret returns how many were tagged and any failures. `GET /api/export` shows the `puzzle_themes` rows.
- Puzzles whose page object hasn't been fetched yet have no moves, so no Lichess tags until it arrives (same as Chess.com's themes).

## Next

- **2.5 (offline outbox):** the due queue carries the thresholds, so grading works from a cached queue. The engine is cached too, so explanations work offline after the first use.
- **3.1 (stats):** the miss-rate-by-theme query (spec §5) now sees both sources. Decide whether to group a Chess.com theme and its Lichess twin (`BackRankMate`/`backRankMate`), probably by the same label key as `themeLabels`, and whether to leave the length/evaluation tags out of the stats.
- Still no real promotion fixture. The tagger's promotion and underPromotion logic is covered by the `test.py` cases.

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

- **PITR restore:** never tried on Cloudflare (`POST /api/admin/restore`). Try it before the first release with migration v2. (3.4 needed no migration.)
- **Gap check:** never seen live (unit-tested only).
- **U.2–U.5:** release fixture DBs, the upstream-update workflow, the update banner, the Deploy button on a fresh account.
- **Puzzles replayed on Chess.com:** `recentCustomPuzzles` (spec §4.1) could later count as reviews. Not planned.
