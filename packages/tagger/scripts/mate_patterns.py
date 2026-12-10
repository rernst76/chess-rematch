# Hand-made positions for the mate patterns the random lines never produced, tagged by the Python tagger.
# usage: python -I mate_patterns.py <lichess-puzzler/tagger dir> <out.json>
import sys, json
sys.path.insert(0, sys.argv[1])
import cook, chess
from tagger import read
cands = {
 "smothered": ("6rk/p5pp/8/6N1/8/8/8/K7 b - - 0 1", "a7a6 g5f7"),
 "arabian": ("7k/pR6/5N2/8/8/8/8/K7 b - - 0 1", "a7a6 b7h7"),
 "anastasia": ("8/p3N1pk/8/8/8/3R4/8/K7 b - - 0 1", "a7a6 d3h3"),
 "hook": ("6k1/p4Np1/4P3/8/8/8/8/K6R b - - 0 1", "a7a6 h1h8"),
 "dovetail": ("8/p2r4/2rk4/8/5P2/8/8/K3Q3 b - - 0 1", "a7a6 e1e5"),
}
out = {}
for name, (fen, line) in cands.items():
    b = chess.Board(fen)
    for u in line.split(): b.push_uci(u)
    tags = cook.cook(read({"_id": name, "fen": fen, "line": line, "cp": 999999998}))
    print(name, b.is_checkmate(), tags)
    if b.is_checkmate(): out[name] = {"fen": fen, "moves": line, "tags": tags}
json.dump(out, open(sys.argv[2], "w"), indent=1)
# The same mates with colours swapped (Black solves), to exercise the pov flips.
for name, c in list(out.items()):
    b = chess.Board(c["fen"]).mirror()
    moves = []
    for u in c["moves"].split():
        m = chess.Move.from_uci(u)
        moves.append(chess.Move(chess.square_mirror(m.from_square), chess.square_mirror(m.to_square), m.promotion).uci())
    line = " ".join(moves)
    tags = cook.cook(read({"_id": name, "fen": b.fen(), "line": line, "cp": 999999998}))
    print(name + "-black", tags)
    out[name + "-black"] = {"fen": b.fen(), "moves": line, "tags": tags}
json.dump(out, open(sys.argv[2], "w"), indent=1)
