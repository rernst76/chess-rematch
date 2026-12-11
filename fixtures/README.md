# Fixtures

Real Chess.com payloads used by tests. Rules (see `CLAUDE.md`):

- Sanitize before committing: replace the username with `example-user` and the playerId with `00000000-0000-0000-0000-000000000000`. No cookies, tokens, HAR files or page HTML beyond what a test needs.
- Keep payloads verbatim otherwise, so tests see Chess.com's real shapes (including omitted default fields).
- Each file says where it came from in a `_source` field.

| Path | Contents |
|---|---|
| `puzzles/{id}.json` | `{ _source, puzzle }`: the signed-in puzzle page's `puzzle: {...}` object (spec §4.4) |
| `runs/{shortUuid}.json` | `{ _source, listEntry, challengeUuid, view }`: one run's entry from the run list, its long UUID, and its `challenge/view` response (§4.1, §4.2) |
| `stats/*.json` | `{ _source, response }`: a full `GetPuzzlesStats` response (§4.1) |
| `db/v{version}.json` | `{ appVersion, schemaVersion, generatedAt, export, due, stats }`: a release's database, built from the fixtures above by `pnpm fixture:db` (spec §11.6). Generated, not edited by hand; one per release, never changed after the release |

| Fixture | Notes |
|---|---|
| `puzzles/1471858.json` | Real. White to solve, checkmate, ends `1-0`. The canonical example (spec §4.4) |
| `puzzles/5117752.json` | Real. Black to solve, material goal (`WinMaterialQueen`), PGN result `*` |
| `runs/3EMh8i.json` | Real, played in the iOS app. 14 puzzles, 3 misses (3400092, 2938724, 5117752), ended on three misses at 90 s |
| `runs/68LKoL.json` | Real, from the first extension sync. 17 puzzles, 2 misses (2030814, 675258). **Ended on time** (181 s): the last problem, 675258, is `isComplete: false` (unfinished, not an encounter) |
| `runs/etVUz.json` | Real, played on the web. 18 puzzles, 3 misses (2551972, 1278569, 1471858), ended on three misses at 158 s. Two problems share rating 1241 |
| `stats/get-puzzles-stats-2026-12-08.json` | Real. Includes two abandoned runs with `result`/`longestStreak` omitted (6MNACe, y9gna) and failed rated puzzles with `isPassed` omitted |
