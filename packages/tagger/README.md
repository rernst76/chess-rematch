# @rematch/tagger

A TypeScript port of the [lichess-puzzler](https://github.com/ornicar/lichess-puzzler) puzzle tagger (`tagger/`), at commit [`8e24b6d5e2b9618e41581a327926e4ac67c610a2`](https://github.com/ornicar/lichess-puzzler/tree/8e24b6d5e2b9618e41581a327926e4ac67c610a2/tagger). It reads a puzzle's moves and names the motifs in it: fork, pin, skewer, deflection, promotion, back-rank mate, and so on.

lichess-puzzler is by Thibault Duplessis (ornicar) and contributors, licensed AGPL-3.0. This port is AGPL-3.0 too. Rematch uses it to tag the puzzles it captures, but the package imports nothing from Rematch and could move to its own repository.

## Usage

```ts
import { cook, TAGS, type TagKind } from '@rematch/tagger';

cook({
  fen: 'r4rk1/pp3pp1/7p/b2Pn3/4N3/6RQ/P4PPP/q1B1R1K1 b - - 8 26', // before the opponent's move
  moves: ['a5e1', 'g3g7', 'g8g7', 'h3h6', 'g7g8', 'e4f6'], // UCI, opponent's move first
  cp: { mate: 3 }, // solver-side evaluation
});
// → ['mateIn3', 'mate', 'attraction', 'sacrifice', 'kingsideAttack', 'long']
```

The input is the same as upstream's `Puzzle`:

- `fen`: the position **before** the opponent's first move.
- `moves`: UCI moves starting with that opponent move, then the solution (an array, or one space-separated string). Castling is the king's two-square move (`e1g1`).
- `cp`: the evaluation from the **solver's** side, in centipawns, or `{ mate: n }`. It only decides `crushing` (> 600), `advantage` (> 200) or `equality` when the line doesn't end in checkmate. A mate for the solver counts as `crushing`.
- `cp: null` means "unknown". `cook` then leaves those three tags out. This is the one addition to upstream's behaviour.

The solver (`pov`) is the side **not** to move in `fen`.

`cook` throws `TaggerError` for a bad FEN, an illegal move, or a line shorter than two moves. Like the Python, a tag function can also throw on a position it doesn't expect (for example, it looks up a value for a king); callers should catch errors per puzzle.

Every per-tag function is exported under its Python name in camelCase (`advancedPawn`, `fork`, `pinPreventsAttack`, `backRankMate`, …), along with `makePuzzle`, the helpers in `util` (from `util.py`) and `board` (the python-chess `Board` methods the tagger uses, on top of chessops).

## What's left out

- **`zugzwang`.** Upstream decides it with a deep Stockfish search (`zugzwang.py`), so this port never emits it. It stays in `TAGS` because it's in upstream's list.
- `tagger.py`, the MongoDB and multiprocessing runner.

`overloading` is a stub that returns false upstream, and so here.

## How the port is checked

- `test/upstream.test.ts` is `tagger/test.py`, converted by `scripts/convert_tests.py`: all 127 active assertions, in order, on the same Lichess puzzles. The Lichess puzzle database is [CC0](https://database.lichess.org/#puzzles).
- The same file checks the **full** `cook()` output of all 115 puzzles in `test.py` against the Python tagger's output (`test/data/upstream-cook.json`, made by `scripts/answer_key.py` with python-chess 1.3.0, the version upstream pins).
- A differential check on random legal lines (biased towards checks, captures and promotions), made and tagged by the Python tagger with `scripts/fuzz.py` and compared with `scripts/compare.ts`. Last run (2026-12-10): 20,000 lines, all 20,000 tagged identically, at about 0.14 ms per puzzle in Node. `test/data/fuzz-sample.json` keeps 961 of them (up to 15 for each tag that came up, plus 300 at random) as a regression test. The random lines never produced `anastasiaMate`, `arabianMate`, `dovetailMate`, `hookMate` or `smotheredMate`, so `test/data/mate-patterns.json` (`scripts/mate_patterns.py`) has a hand-made mate for each, for both colours, with the Python tagger's output.

To regenerate the answer key or re-run the fuzz check against a new upstream commit:

```bash
git clone https://github.com/ornicar/lichess-puzzler && git -C lichess-puzzler checkout <commit>
python3 -m venv venv && venv/bin/pip install chess==1.3.0 pymongo
venv/bin/python -I scripts/convert_tests.py lichess-puzzler/tagger/test.py puzzles.json > cases.ts
venv/bin/python -I scripts/answer_key.py lichess-puzzler/tagger puzzles.json test/data/upstream-cook.json
venv/bin/python -I scripts/mate_patterns.py lichess-puzzler/tagger test/data/mate-patterns.json
venv/bin/python -I scripts/fuzz.py lichess-puzzler/tagger 20000 1 fuzz.json
node --experimental-strip-types scripts/compare.ts fuzz.json
```

## Faithful to the Python, quirks included

The goal is the same tags as upstream, so Python behaviour is kept even where it looks accidental:

- A square index of 0 (a1) is falsy in Python. `sideAttack` and the two interference checks treat it the same way.
- `deflection` compares a piece value with a python-chess piece *type* number (`values[capture] < moved_piece_type(grandpa)`).
- `values` has no king, so looking one up throws, as the Python `KeyError` would.
- `SquareSet.pop()` takes the lowest square.

## Dependencies

[chessops](https://github.com/niklasf/chessops) (GPL-3.0-or-later), by the author of python-chess. It has what the tagger needs: square sets, attacks, attackers of a square, pins, legal moves and cheap position copies. No Node APIs are used in `src/`, so the package runs in browsers and Cloudflare Workers.
