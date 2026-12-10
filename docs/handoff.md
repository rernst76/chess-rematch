# Handoff: 3.1 + 3.2 (theme stats and dashboard) on the branch; next is 2.5 (offline)

Written 2026-12-10. This session built 2.3, 2.4, 2.7, 3.1 and 3.2; a separate session built 3.4 (the Lichess tagger), merged to `main`. Read `CLAUDE.md`, then `docs/plan.md` (status) and the spec sections named below. Replace this file at the end of each session.

## Where things stand

- **Live:** the owner's instance runs `main` (`683bf5f`): 2.3, 2.4, 2.7, themes on the card back, and 3.4.
- **3.1 and 3.2 are on the session branch, not on `main` yet.** Push to `main` only when the owner asks.
- **Done:** Phase 1, 2.1–2.4, 2.7 (the owner checks it on the phone), U.1, 3.4, 3.1 and 3.2 (branch).
- **Tests:** 345 across five vitest projects.

## What 3.2 added (spec §6.3 "Dashboard")

- Home: a **Themes** card (three weakest rated themes, **All themes** button), between Today and Capture. It makes one `GET /api/stats` call per Home visit.
- `pwa/src/dashboard.ts`: the Themes screen (overall, 12-week SVG bars, weakest themes with meters and the recent-vs-all-time verdict, folded sections for thin themes and Lichess length/evaluation tags). Meter widths are set from script (`el.style.width`), which the CSP allows.
- `pwa/src/statsView.ts`: pure view logic (`groups`, `direction`, `trendBars`, …), tested in `pwa/test/statsView.test.ts`.
- Checked in Chromium (iPhone 13) against `wrangler dev` with the fixture data (most themes "not enough data") and with a mocked `/api/stats` shaped like a few weeks of real use (Playwright `page.route`).
- **Not done:** practising one theme (a queue filtered by theme). It would need `/api/due?theme=`; a natural next step if the owner wants to drill their weakest theme.

## What 3.1 added (spec §6.3 "Theme dashboard")

- `GET /api/stats?tz=&minSeen=5&weeks=12&recentDays=30` → `{totals, themes, trend}`; `worker/src/stats.ts`, `Trainer.stats`. Aggregates in code (one pass over `puzzle_themes`, `run_puzzles`+`runs`, `cards`, `reviews`).
- Themes grouped by label: `themeLabel`/`themeKey`/`themeKind`/`NOT_ON_CARD` moved from `pwa/src/back.ts` to `packages/shared/src/themes.ts` (the card back imports them). A puzzle tagged by both sources counts once.
- Per theme: Rush miss rate (all-time and `recent`), `rated` once seen ≥ `minSeen`, cards and due, review-app reviews, `kind` (`puzzle` for Lichess length/evaluation tags). Trend: local weeks from Monday, empty weeks included.
- Tests (`worker/test/stats.test.ts`): the three real runs plus controlled tags (Fork on 3EMh8i, etc.), hand counts in the file's header comment; a run moved across the Chicago Monday boundary; DST week starts; the route's auth and validation.
- The PWA client has `api.stats(timeZone)` and the `Stats` types; no screen yet.

## Next

- **3.2 (dashboard):** a screen from Home showing the weakest rated motifs (miss rate, recent vs all-time, due cards), with puzzle-kind tags apart or hidden, and the weekly trend. On the owner's data most themes will be unrated at first (≥5 seen); show them as "not enough data" rather than hiding them. Charts: plain DOM or inline SVG, no chart library needed. CSP is `style-src 'self'`: no `style="…"` attributes in markup, but setting `el.style.width` from script is allowed (chessground does it).
- **2.5 (offline outbox)** after that.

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
