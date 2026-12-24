# CLAUDE.md

Rematch: spaced-repetition (FSRS) review of the tactics you miss in timed puzzle runs on Chess.com. Self-hosted: each user deploys their own copy to their own Cloudflare account.

- **Design spec (source of truth):** [`docs/spec.md`](docs/spec.md). Section numbers below (§N) refer to it.
- **Work plan and status:** [`docs/plan.md`](docs/plan.md). Update the task status there when you finish a task.
- **Handoff from the last session:** [`docs/handoff.md`](docs/handoff.md): what's next, how to test it, gotchas. Rewrite it at the end of a session.

If the spec and the code disagree, stop and ask; don't silently pick one. If you change a design decision, update the spec in the same change.

## Components

| Component | Where | Tech |
|---|---|---|
| Capture extension ("Rematch Capture") | `extension/` | Brave/Chrome MV3, TypeScript, esbuild, background service worker + `chrome.alarms`. `src/sync.ts` must stay free of `chrome.*` (tested in workerd against the real Worker) |
| Worker + per-user Durable Object (`Trainer`) | `worker/` | Cloudflare Workers, SQLite-backed DO, TypeScript |
| Review PWA ("Rematch") | `pwa/` | Vite, plain TypeScript (no framework), hand-written service worker; chessground + chess.js from 2.3; Stockfish (WASM, lite single-threaded) in a Web Worker from 2.7. Served by the Worker as static assets at `/`, including the setup screen |
| Shared code (`@rematch/shared`) | `packages/shared/` | TCN decoder, PGN parser, puzzle parser with PGN/TCN cross-check; later types and capture protocol. Must stay runtime-neutral: no Node APIs in `src/` |
| Lichess tagger (`@rematch/tagger`) | `packages/tagger/` | TypeScript port of the lichess-puzzler tagger (`cook()`, AGPL-3.0) on chessops; the Worker runs it at ingest (spec §6.2). Self-contained: imports nothing from Rematch, keep it that way so it can move to its own repo. Runtime-neutral. Function names follow the Python (`backRankMate`, `pinPreventsAttack`) and Python quirks are kept on purpose; check changes against the Python (`packages/tagger/README.md`) |
| Fixtures | `fixtures/` | Sanitized real Chess.com payloads (§9) |

Wrangler config (`wrangler.jsonc`) lives at the repo root so the "Deploy to Cloudflare" button works. pnpm workspaces, vitest, Hono for Worker routing. Auth is a pairing secret sent as a bearer token; Cloudflare Access is never required. License is AGPL-3.0.

## Commands

Keep this list current. CI (`.github/workflows/ci.yml`) runs the first four, `build:pwa` and `build:ext`. On `main`, `.github/workflows/deploy.yml` runs CI and then `wrangler deploy` (skipped unless the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets are set), so pushing to `main` deploys the owner's instance.

```bash
pnpm install
pnpm types:check   # worker-configuration.d.ts matches wrangler.jsonc; worker/src/engine matches the stockfish package
pnpm typecheck     # tsc in every package (TypeScript 7)
pnpm test          # vitest projects: shared, tagger and pwa (node), worker and extension (workerd via @cloudflare/vitest-plugin)
pnpm dev           # wrangler dev (builds the PWA first)
pnpm build:pwa     # PWA → pwa/dist/ (wrangler deploy and dev run this for you)
pnpm cf-typegen    # regenerate worker/worker-configuration.d.ts after changing wrangler.jsonc
pnpm engine:worker # regenerate worker/src/engine/ after updating the stockfish package (generated: never edit by hand)
pnpm build:ext     # extension → extension/dist/ (chrome://extensions → Load unpacked)
pnpm fixture:db    # this release's database → fixtures/db/v<version>.json (spec §11.6); once per version bump
```


## Rules that are easy to break

**Naming and legal**
- Never use "Chess.com" or "Puzzle Rush" in a product name, package name, extension name, store listing or UI title. Use Chess.com only descriptively ("works with your Chess.com account").
- Never redistribute Chess.com puzzle content. Puzzle data stays inside each user's own DO, fetched with their own session. No shared puzzle catalog, no D1 cache of puzzles (§3). One exception: the owner can let Claude look up single puzzles in their own conversations, through `/mcp` (§6.6).
- Never commit personal data: session cookies, HAR files, real pairing secrets. Fixtures must be sanitized.

**Capture**
- Capture runs only in the user's real logged-in browser. No server-side fetching of chess.com (curl, headless Chrome, Worker cron); Cloudflare bot protection blocks it and it's against the design.
- Never read, store or forward session cookies. Requests ride on the browser's existing session.
- Throttle to ~1 request/second; back off on 429/403; stop and badge "!" on any unexpected shape or HTML challenge page.
- The extension stays thin: it fetches and forwards raw responses (`{run, challengeUuid, view, puzzles:[{id, puzzleObj}]}` (`run` = the run-list entry, `challengeUuid` = the long UUID matched on the run page)) and parses nothing. All parsing lives in the Worker (§3, §11.4).
- URLs and regexes for capture come from `GET /api/capture-config`, not hard-coded in the extension. Bump `CAPTURE_PROTOCOL` only when the capture *steps* change.
- No hard-coded username or playerId; discover them from the signed-in page.

**Data**
- Keep every raw payload verbatim in `raw_json`; derived columns carry `parser_version` and can be rebuilt from raw (§11.3).
- Store every puzzle in a run, passed or not; the miss rate needs the denominator (§5). Exception: a puzzle left unfinished when time ran out is not an encounter (§6.1 step 5).
- A puzzle's first miss creates a card; every later Rush encounter is an FSRS review (`source='rush'`): miss = Again, pass = Good. Apply in `played_at` order; never out of order (§6.1 step 5).
- Protobuf-JSON omits default values: a missing `result`, `isPassed`, etc. means `0`/`false`.
- `initialFen` is the position *before* the opponent's setup move; `userColor` is the solver.
- `puzzle_themes.source` is `'chesscom'` (PGN `[PuzzleThemes]`, PascalCase) or `'lichess'` (the tagger, camelCase). Bump `TAGGER_VERSION` (`worker/src/tags.ts`) when the tagger's output or its input changes; the alarm then re-tags every puzzle.
- DO SQLite enforces foreign keys by default: insert parents before children.

**Claude access (§6.6)**
- `/mcp` accepts only the read key and `/api/*` only the pairing secret; MCP tools never write. A new table or column needs an entry in `DATA_GUIDE` (`worker/src/insights.ts`), and one holding puzzle content or a secret must be kept out of `query`.

**Migrations (§11.2)**
- Schema version is the `_meta.schema_version` row. `PRAGMA user_version` is blocked in DO SQLite (`SQLITE_AUTH`). Migrations are an ordered, forward-only array run in the DO constructor under `blockConcurrencyWhile`, each in `transactionSync`, with a PITR bookmark taken first.
- Expand → migrate → contract. Never rename or drop a column in the same release that changes the code reading it.
- Never rename or delete the `Trainer` DO class. The Wrangler `migrations` block is append-only.
- Every release adds a fixture DB; CI upgrades from every prior fixture.

## Testing

- Test against real fixtures in `fixtures/` (loaded with JSON imports, so they work in both Node and workerd), not invented payloads. The 1471858 puzzle (§4.4, §9) is the canonical end-to-end example: TCN `CJ69!9c6J767` → `e4d5 c8f8 g8f8 c1c8 d5d8 c8d8`, final position checkmate.
- DO RPC methods that can fail in an expected way return a result object (`{ ok: false, error }`) instead of throwing. If you must test a throwing RPC, catch the error yourself: passing the RPC promise to `expect().rejects` leaves an unhandled rejection, and vitest then exits 1.
- Local workerd has no point-in-time recovery: `getCurrentBookmark()` returns a dummy and `onNextSessionRestoreBookmark()` throws.
- Anything that touches chess.com live (cookie/Cloudflare spikes) can't run in CI or in a cloud session; it needs the owner's logged-in browser. Say so and hand it off rather than faking it.

## Conventions

- TypeScript strict everywhere. Times are ISO-8601 UTC strings; booleans in SQLite are 0/1.
- Small commits, one task from `docs/plan.md` per branch/PR where practical.
- The release version is the root `package.json` `version`; the Worker and the PWA both bake it in (spec §11.5). Bump it once per release.
