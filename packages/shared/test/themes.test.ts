import { describe, expect, it } from 'vitest';
import { themeKey, themeKind, themeLabel } from '../src/themes.ts';

describe('theme grouping (plan 3.1)', () => {
  it('gives a Chess.com theme and its Lichess twin one key', () => {
    expect(themeKey('BackRankMate')).toBe(themeKey('backRankMate'));
    expect(themeKey('Skewer')).toBe('skewer');
    expect(themeKey('Fork')).toBe(themeKey('fork'));
    // Different claims stay apart: Chess.com's "3 or more" vs Lichess's "exactly 3".
    expect(themeKey('MateIn3Plus')).not.toBe(themeKey('mateIn3'));
    expect(themeLabel('mateIn5')).toBe('Mate in 5+');
  });

  it('marks Lichess length and evaluation tags as about the puzzle', () => {
    for (const code of ['oneMove', 'short', 'long', 'veryLong', 'crushing', 'advantage', 'equality']) expect(themeKind(code, 'lichess')).toBe('puzzle');
    expect(themeKind('fork', 'lichess')).toBe('motif');
    expect(themeKind('mate', 'lichess')).toBe('motif');
    // Mate counts, from either source, say how long the mate is: puzzle, not motif.
    for (const [code, source] of [['mateIn1', 'lichess'], ['mateIn5', 'lichess'], ['MateIn2', 'chesscom'], ['MateIn3Plus', 'chesscom']]) expect(themeKind(code!, source!)).toBe('puzzle');
    expect(themeKind('backRankMate', 'lichess')).toBe('motif');
    expect(themeKind('EndgameTactics', 'chesscom')).toBe('motif');
  });
});
