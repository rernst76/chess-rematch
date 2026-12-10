/**
 * Ported from lichess-puzzler `tagger/test.py`
 * (https://github.com/ornicar/lichess-puzzler, commit 8e24b6d5e2b9618e41581a327926e4ac67c610a2),
 * AGPL-3.0. Generated with `scripts/convert_tests.py`, one assertion per
 * Python assertion, in the same order; commented-out upstream cases stay
 * commented out. Puzzles are from the Lichess puzzle database (CC0).
 */
import { describe, expect, it } from 'vitest';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { parseSquare } from 'chessops/util';
import * as cook from '../src/cook.ts';
import { makePuzzle, type Puzzle } from '../src/model.ts';
import * as util from '../src/util.ts';
import answerKey from './data/upstream-cook.json' with { type: 'json' };
import fuzzSample from './data/fuzz-sample.json' with { type: 'json' };
import matePatterns from './data/mate-patterns.json' with { type: 'json' };

/** Upstream `make()`: cp 999999998, as in test.py. */
const make = (id: string, fen: string, line: string): Puzzle => makePuzzle({ id, fen, moves: line, cp: 999999998 });
/**
 * `chess.Board(fen)`. python-chess doesn't validate; one TestUtil position has
 * no black king, which `Chess.fromSetup` rejects, so set it up unchecked.
 */
function board(fen: string): Chess {
  const pos = Chess.default() as unknown as { setupUnchecked(setup: unknown): void };
  pos.setupUnchecked(parseFen(fen).unwrap());
  return pos as unknown as Chess;
}

describe('TestTagger', () => {
  it('attraction', () => {
    expect(cook.attraction(make('yUM8F', 'r1bq1rk1/ppp1bppp/2n2n2/4p1B1/4N1P1/3P1N1P/PPP2P2/R2QKB1R w KQ - 1 9', 'd1d2 f6e4 d3e4 c6d4 e1c1 d4f3 d2d8 e7g5 d8g5 f3g5'))).toBe(false);
    expect(cook.attraction(make('wFGMa', '4r1k1/1R3ppp/1N3n2/1bP5/1P6/3p3P/6P1/3R2K1 w - - 0 28', 'b6d5 f6d5 b7b5 d5c3 d1d3 c3b5'))).toBe(false);
    expect(cook.attraction(make('uf4XN', 'r4rk1/pp3pp1/7p/b2Pn3/4N3/6RQ/P4PPP/q1B1R1K1 b - - 8 26', 'a5e1 g3g7 g8g7 h3h6 g7g8 e4f6'))).toBe(true);
    expect(cook.attraction(make('wRDRr', '2kr1b1r/1p1b2pp/p1P1p2n/2P3N1/P4q2/5N2/4BKPP/R2Q3R b - - 2 18', 'd7c6 d1d8 c8d8 g5e6 d8c8 e6f4'))).toBe(true);
  });
  it('sacrifice', () => {
    expect(cook.sacrifice(make('1NHUV', 'r1b2rk1/pppp1ppp/2n5/3Q2B1/2B5/2P2N2/P1q3PP/4RK1R b - - 1 14', 'd7d6 d5f7 f8f7 e1e8'))).toBe(true);
    expect(cook.sacrifice(make('1HDGN', '3qr1k1/R4pbp/2p3p1/1p1p4/1P3Q2/2P1P3/3B2P1/7K b - - 0 33', 'd8b8 f4f7 g8h8 f7g7'))).toBe(false);
    expect(cook.sacrifice(make('1PljR', '1R1r2k1/5ppp/p7/3q1P2/2pr1B2/3n2PP/4Q3/5RK1 b - - 4 30', 'd3f4 e2e8 d8e8 b8e8'))).toBe(true);
    expect(cook.sacrifice(make('7frsv', '4r1k1/pb3ppp/1p1b1n2/2pP4/4P1q1/2N5/PBQ2PPP/R4RK1 w - - 0 19', 'c2e2 d6h2 g1h2 g4h4 h2g1 f6g4 e2g4 h4g4'))).toBe(true);
    expect(cook.sacrifice(make('2FSmI', 'r2q1rk1/pp3p2/4pn1R/8/3Q4/5N2/PPP2PPb/R5K1 w - - 0 19', 'g1h2 d8d4 f3d4 f6g4 h2g3 g4h6'))).toBe(false);
    expect(cook.sacrifice(make('6UjJO', 'r1bqnrk1/pp1n2p1/3bp1N1/3p1p2/2pP1P2/2P1PN1R/PP4PP/R1BQ2K1 b - - 1 15', 'f8f6 h3h8 g8f7 f3g5 f7g6 d1h5'))).toBe(true);
    expect(cook.sacrifice(make('uHVch', '4r3/1b4p1/p7/1p1Pp1kr/4Qp2/1B1R1RP1/PP3P1P/2q3K1 w - - 1 31', 'g1g2 h5h2 g2h2 e8h8 e4h7 h8h7 h2g2 c1h1'))).toBe(true);
    expect(cook.sacrifice(make('51K8X', 'r3r1k1/pp1n1pp1/2p3p1/3p4/3PnqPN/2P4P/PPQN1P2/4RRK1 w - - 2 18', 'h4g2 f4d2 c2d2 e4d2 e1e8 a8e8'))).toBe(false);
    // temporary exchange sac
    expect(cook.sacrifice(make('2pqYA', '6k1/p6p/2r2bp1/1pp4r/5P2/3R2P1/P5BP/3R3K b - - 1 29', 'c5c4 d3d8 f6d8 d1d8 g8f7 g2c6'))).toBe(true);
    expect(cook.sacrifice(make('bIcc9', '8/8/2R5/7P/2Pk4/p1r5/6P1/6K1 w - - 0 41', 'h5h6 a3a2 c6d6 d4c5 d6d1 c3b3 h6h7 b3b1 h7h8q b1d1 g1h2 a2a1q'))).toBe(false);
  });
  it('defensive', () => {
    expect(cook.defensiveMove(make('6MVFt', '8/2P5/3K4/8/4pk2/2r3p1/R7/8 b - - 0 50', 'f4f3 a2a3 c3a3 c7c8q'))).toBe(false);
    expect(cook.defensiveMove(make('5Winv', '6k1/2Q2pp1/p5rp/3P4/2pn3r/5P1q/P1N2RPP/4R1K1 w - - 0 32', 'c2d4 h4d4 c7b8 g8h7'))).toBe(false);
  });
  it('check_escape', () => {
    expect(cook.checkEscape(make('i6rNU', '1R6/1P4p1/8/6k1/4K3/1r4pP/8/8 w - - 0 39', 'h3h4 g5g4'))).toBe(true);
  });
  it('capturing_defender', () => {
    expect(cook.capturingDefender(make('P6RR5', '3rk3/1RRn4/3r1p2/3pp3/8/2P1B3/5KP1/8 b - - 3 33', 'd8b8 c7d7 d6d7 b7b8'))).toBe(true);
    expect(cook.capturingDefender(make('gfj87', '2rqk2r/pp2ppbp/1n1p2p1/3P4/2P5/2N1B3/PP2QPPP/R4RK1 b k - 0 14', 'c8c4 e3b6 d8b6 e2c4'))).toBe(true);
    expect(cook.capturingDefender(make('i73wX', '2r3k1/1p4bp/pq2p1p1/3pr3/4nPP1/2N4P/PPPB3K/1R1Q1R2 b - - 2 22', 'e4c3 b2c3 b6b1 d1b1'))).toBe(false);
  });
  it('fork', () => {
    expect(cook.fork(make('0PQep', '6q1/p6p/6p1/4k3/1P2N3/2B2P2/4K1P1/8 b - - 3 43', 'e5d5 e4f6 d5c4 f6g8'))).toBe(true);
    expect(cook.fork(make('0O5RW', 'rnb1k2r/p1B2ppp/4p3/1Bb5/8/4P3/PP1K1PPP/nN4NR b kq - 0 12', 'b8d7 b5c6 c8a6 c6a8 c5b4 b1c3'))).toBe(false);
    expect(cook.fork(make('1NxIN', 'r3k2r/p2q1ppp/4pn2/1Qp5/8/4P3/PP1N1PPP/R3K2R w KQkq - 2 16', 'b5c5 d7d2 e1d2 f6e4 d2e2 e4c5'))).toBe(true);
    expect(cook.fork(make('6ppA2', '8/p7/1p6/2p5/P6P/2P2Nk1/1r4P1/4R1K1 w - - 1 39', 'f3d2 b2d2 h4h5 d2g2'))).toBe(false);
    expect(cook.fork(make('bypCs', 'rnbq1b1r/p1k1pQp1/2p4p/1p1nP1p1/2pP4/2N3B1/PP3P1P/R3KBNR w KQ - 5 14', 'c3d5 d8d5 f7d5 c6d5'))).toBe(false);
    expect(cook.fork(make('qgSLr', '2r3k1/6p1/p2q1rRp/3pp3/3P1p1R/3Q3P/PP3PP1/6K1 w - - 0 31', 'g6f6 d6f6 h4h5 e5e4 d3b3 g7g5 b3d5 f6f7 d5e4 c8c1 g1h2 f7h5'))).toBe(false);
    expect(cook.fork(make('2eqdQ', 'r4rk1/pp2qppp/5p2/1b1p4/1b1Q4/2N1B3/PPP2PPP/2KR3R b - - 7 13', 'b4c5 d4c5 e7c5 e3c5'))).toBe(false);
    expect(cook.fork(make('QNrtc', 'r2qr1k1/5p1p/pn3bp1/1p6/3P2bN/1P1B2PP/PB3PQ1/R3R1K1 b - - 0 19', 'f6d4 e1e8 d8e8 b2d4'))).toBe(false);
    expect(cook.fork(make('J72FN', '6k1/7p/3R2p1/8/5p2/P4P2/1P1N2PP/3r1nK1 w - - 0 33', 'd2e4 f1d2 g1f2 d2e4'))).toBe(false);
    expect(cook.fork(make('00ZSZ', '3r4/6pp/pNnNpk2/1p6/3pR3/8/PPP2PPK/8 w - - 4 32', 'e4f4 f6e5 d6f7 e5f4 f7d8 c6d8'))).toBe(true);
    // can't detect ray-defended bishop
    // self.assertTrue(cook.fork(make("q0ot7", "3q1rk1/1p1bbppp/8/1PrQP3/8/5N2/1B3PPP/R4RK1 w - - 1 26", "d5b7 c5b5 b7a6 b5b2")))
  });
});

describe('TestUtil', () => {
  it('trapped', () => {
    expect(util.isTrapped(board('q3k3/7p/8/4N2q/3PP3/4B3/8/4K2R b - - 0 1'), parseSquare('h5'))).toBe(false);
    expect(util.isTrapped(board('q3k3/7p/8/4N2q/3PP3/4B3/7R/4K2R b - - 0 1'), parseSquare('h5'))).toBe(true);
    expect(util.isTrapped(board('q3k3/7p/8/4N2b/3PP3/4B3/7R/4K2R b - - 0 1'), parseSquare('h5'))).toBe(false);
    expect(util.isTrapped(board('4k3/7p/8/4N2q/3PP2p/4B3/8/4K3 b - - 0 1'), parseSquare('h5'))).toBe(false);
    expect(util.isTrapped(board('8/3P4/8/4N2b/7p/6N1/8/4K3 b - - 0 1'), parseSquare('h5'))).toBe(true);
  });
});

/**
 * The full `cook()` output for every puzzle above, as computed by the upstream
 * Python tagger (python-chess 1.3.0) with `scripts/answer_key.py`. This checks
 * every tag function on every puzzle, not just the one each assertion is about.
 */

describe('full cook() matches the Python tagger', () => {
  for (const [id, { fen, moves, tags }] of Object.entries(answerKey)) {
    it(id, () => {
      expect(cook.cook(make(id, fen, moves))).toEqual(tags);
    });
  }
});

/**
 * A sample of the differential check (`scripts/fuzz.py`): random legal lines,
 * biased towards checks and captures, tagged by the Python tagger. Up to 15
 * cases for every tag the fuzz run produced, plus 300 at random. Not real
 * puzzles; they exercise each tag function on unusual positions.
 */

describe('random lines match the Python tagger', () => {
  it(`all ${fuzzSample.length} cases`, () => {
    const diffs = fuzzSample
      .map((c) => ({ ...c, got: cook.cook({ fen: c.fen, moves: c.moves, cp: c.cp }) }))
      .filter((c) => JSON.stringify(c.got) !== JSON.stringify(c.tags));
    expect(diffs).toEqual([]);
  });
});

/**
 * Hand-made mates for the patterns neither test.py nor the random lines cover
 * (`scripts/mate_patterns.py`), each also with colours swapped. Expected tags
 * from the Python tagger.
 */
describe('mate patterns match the Python tagger', () => {
  for (const [name, { fen, moves, tags }] of Object.entries(matePatterns)) {
    it(name, () => {
      expect(cook.cook(make(name, fen, moves))).toEqual(tags);
    });
  }
});
