# Differential fuzz data: random legal lines (biased towards checks and captures),
# tagged by the upstream Python tagger. usage: fuzz.py <tagger dir> <n> <seed> <out.json>
import sys, json, random
sys.path.insert(0, sys.argv[1])
import chess, cook
from tagger import read
n, seed = int(sys.argv[2]), int(sys.argv[3])
rng = random.Random(seed)
out = []
while len(out) < n:
    b = chess.Board()
    hist = []
    for ply in range(rng.randint(10, 120)):
        moves = list(b.legal_moves)
        if not moves: break
        forcing = [m for m in moves if b.is_capture(m) or b.gives_check(m) or m.promotion]
        m = rng.choice(forcing) if forcing and rng.random() < 0.6 else rng.choice(moves)
        hist.append((b.fen(), m.uci())); b.push(m)
    if len(hist) < 4: continue
    length = rng.randint(2, min(12, len(hist)))
    start = len(hist) - length if rng.random() < 0.5 else rng.randint(0, len(hist) - length)
    fen = hist[start][0]; line = ' '.join(u for _, u in hist[start:start + length])
    cp = rng.choice([999999998, 700, 300, 0, -50])
    try:
        tags = cook.cook(read({"_id": str(len(out)), "fen": fen, "line": line, "cp": cp}))
        out.append({"fen": fen, "moves": line, "cp": cp, "tags": tags})
    except Exception as e:
        out.append({"fen": fen, "moves": line, "cp": cp, "error": type(e).__name__})
json.dump(out, open(sys.argv[4], 'w'))
