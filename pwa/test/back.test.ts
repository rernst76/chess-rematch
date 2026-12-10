import { parsePuzzle } from '@rematch/shared';
import { describe, expect, it } from 'vitest';
import p1471858 from '../../fixtures/puzzles/1471858.json' with { type: 'json' };
import p5117752 from '../../fixtures/puzzles/5117752.json' with { type: 'json' };
import { cardBack, evalText, qualityLabel, themeLabel, themeLabels } from '../src/back.ts';

const puzzle = (fixture: { puzzle: unknown }) => parsePuzzle(fixture.puzzle as Parameters<typeof parsePuzzle>[0]);

describe('card back (spec §6.3)', () => {
  it('lays out 1471858 for White: qualities, mate counts in moves, other candidates', () => {
    const p = puzzle(p1471858);
    const back = cardBack(p.pgn, p.userColor)!;
    expect(back.startFen).toBe(p.initialFen);
    expect(back.moves.map((m) => `${m.number}${m.san}`)).toEqual(['1…Qd5', '2.Qxf8+', '2…Kxf8', '3.Rc8+', '3…Qd8', '4.Rxd8#']);
    expect(back.moves.map((m) => m.solver)).toEqual([false, true, false, true, false, true]);
    expect(back.moves.map((m) => m.quality)).toEqual(['Mistake', 'Brilliant', 'Forced', 'Great find', 'Forced', 'Best']);
    const [, qxf8, , rc8, , rxd8] = back.moves;
    expect(qxf8).toMatchObject({ evalText: 'Mate in 3', others: [{ san: 'Re8', evalText: '0.0' }], yours: null });
    expect(rc8).toMatchObject({ evalText: 'Mate in 2', others: [{ san: 'Rcd1', evalText: '−6.5' }] });
    expect(rxd8).toMatchObject({ evalText: 'Mate in 1', others: [{ san: 'Rec1', evalText: '−4.8' }], from: 'c8', to: 'd8' });
    expect(rxd8!.fenAfter).toMatch(/^3R1k2\//);
  });

  it('turns evaluations to the solver’s side for Black (5117752)', () => {
    const p = puzzle(p5117752);
    expect(p.userColor).toBe('black');
    const back = cardBack(p.pgn, p.userColor)!;
    const [setup, qh1] = back.moves;
    expect(setup).toMatchObject({ number: '1.', san: 'Kf1', solver: false, quality: 'Blunder' });
    expect(qh1).toMatchObject({ number: '1…', san: 'Qh1+', solver: true, evalText: '+7.3', others: [{ san: 'Qc4+', evalText: '−4.4' }] });
  });

  it('marks the solver’s wrong move, with its evaluation when Chess.com listed it', () => {
    const p = puzzle(p1471858);
    const listed = cardBack(p.pgn, p.userColor, { ply: 0, uci: 'e1e8' })!;
    expect(listed.moves[1]).toMatchObject({ san: 'Qxf8+', yours: { san: 'Re8', evalText: '0.0' }, others: [] });
    const unlisted = cardBack(p.pgn, p.userColor, { ply: 2, uci: 'e1e2' })!;
    expect(unlisted.moves[3]).toMatchObject({ san: 'Rc8+', yours: { san: 'Re2', evalText: null }, others: [{ san: 'Rcd1' }] });
    expect(unlisted.moves.filter((m) => m.yours)).toHaveLength(1);
    // Plan 2.7: the engine's evaluation fills in when Chess.com didn't rate the move; Chess.com's wins when it did.
    const engine = cardBack(p.pgn, p.userColor, { ply: 2, uci: 'e1e2', engineEval: '−4.7' })!;
    expect(engine.moves[3]!.yours).toEqual({ san: 'Re2', evalText: '−4.7', engine: true });
    const both = cardBack(p.pgn, p.userColor, { ply: 0, uci: 'e1e8', engineEval: '0.3' })!;
    expect(both.moves[1]!.yours).toEqual({ san: 'Re8', evalText: '0.0' });
  });

  it('returns null without a readable PGN', () => {
    expect(cardBack(null, 'white')).toBeNull();
    expect(cardBack('1. e4 e5', 'white')).toBeNull(); // no FEN header
  });

  it('formats evaluations and labels', () => {
    expect(evalText({ mate: -3 }, 'white')).toBe('Mated in 2');
    expect(evalText({ mate: -3 }, 'black')).toBe('Mate in 2');
    expect(evalText({ mate: 0 }, 'white')).toBe('Mate');
    expect(evalText({ cp: 434 }, 'white')).toBe('+4.3');
    expect(evalText({ cp: -2 }, 'black')).toBe('0.0');
    expect(qualityLabel('greatFind')).toBe('Great find');
    expect(qualityLabel('brilliant')).toBe('Brilliant');
    expect(qualityLabel('excellentMove')).toBe('Excellent move');
    // Codes from the fixtures' PuzzleThemes headers.
    expect(['MateIn3Plus', 'BackRankMate', 'EndgameTactics', 'Skewer'].map(themeLabel)).toEqual(['Mate in 3+', 'Back rank mate', 'Endgame tactics', 'Skewer']);
    expect(themeLabel('MateIn1')).toBe('Mate in 1');
    expect(themeLabel('Promotion')).toBe('Promotion');
  });

  it('labels Lichess tagger tags (camelCase) too', () => {
    expect(['backRankMate', 'underPromotion', 'mateIn3', 'hangingPiece', 'attackingF2F7', 'xRayAttack', 'mate', 'enPassant', 'fork'].map(themeLabel)).toEqual([
      'Back rank mate',
      'Underpromotion',
      'Mate in 3',
      'Hanging piece',
      'Attacking f2 or f7',
      'X-ray attack',
      'Checkmate',
      'En passant',
      'Fork',
    ]);
  });

  it('shows each theme once, Chess.com first (themes as the due queue orders them)', () => {
    // 1471858: Chess.com MateIn3Plus, BackRankMate; Lichess mateIn3, mate, attraction, sacrifice, long.
    expect(themeLabels(['BackRankMate', 'MateIn3Plus'], ['attraction', 'long', 'mate', 'mateIn3', 'sacrifice'])).toEqual([
      'Back rank mate',
      'Mate in 3+',
      'Attraction',
      'Sacrifice',
    ]);
    // 5117752: both say skewer.
    expect(themeLabels(['EndgameTactics', 'Skewer'], ['crushing', 'short', 'skewer'])).toEqual(['Endgame tactics', 'Skewer']);
    expect(themeLabels(['BackRankMate'], ['backRankMate', 'mate', 'mateIn2'])).toEqual(['Back rank mate', 'Mate in 2']);
    // Only Lichess tags (no PGN themes): its mate count stays, its plain "Checkmate" goes.
    expect(themeLabels([], ['mate', 'mateIn1', 'oneMove', 'promotion'])).toEqual(['Mate in 1', 'Promotion']);
    expect(themeLabels([], ['mate'])).toEqual(['Checkmate']);
    expect(themeLabels([], ['mateIn5'])).toEqual(['Mate in 5+']);
    // The source decides, not the letter case: a lowercase Chess.com code is never hidden as a Lichess tag.
    expect(themeLabels(['short'], [])).toEqual(['Short puzzle']);
  });
});
