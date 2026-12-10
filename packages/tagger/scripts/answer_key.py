# Full cook() output of each puzzle, computed by the upstream Python tagger.
# usage: python -I answer_key.py <lichess-puzzler/tagger dir> <puzzles.json> <out.json>
import sys, json
sys.path.insert(0, sys.argv[1])
import cook
from tagger import read
puzzles = json.load(open(sys.argv[2]))
out = {}
for pid, (fen, line) in puzzles.items():
    out[pid] = {"fen": fen, "moves": line, "tags": cook.cook(read({"_id": pid, "fen": fen, "line": line, "cp": 999999998}))}
json.dump(out, open(sys.argv[3], 'w'), indent=1)
