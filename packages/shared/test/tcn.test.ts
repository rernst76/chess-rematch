import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import { decodeTcn, decodeTcnToUci, TcnError } from '../src/index.ts';

describe('decodeTcn', () => {
  it('decodes puzzle 1471858 (spec §4.4, verified with python-chess)', () => {
    expect(decodeTcnToUci('CJ69!9c6J767')).toEqual(['e4d5', 'c8f8', 'g8f8', 'c1c8', 'd5d8', 'c8d8']);
  });

  // Promotion encoding follows the community-documented TCN spec; not yet seen
  // in real data (plan 0.6: add a captured promotion puzzle).
  it.each([
    ['0~', 'e7e8q'], // straight, queen
    ['0{', 'e7d8q'], // capture toward a-file
    ['0}', 'e7f8q'], // capture toward h-file
    ['0^', 'e7e8n'], // knight
    ['j~', 'b2b1q'], // black promotes downward
    ['j{', 'b2a1q'],
  ])('decodes promotion %s → %s', (tcn, uci) => {
    expect(decodeTcnToUci(tcn)).toEqual([uci]);
  });

  it('produces moves chess.js accepts for a promotion', () => {
    const chess = new Chess('3r3k/4P3/8/8/8/8/8/K7 w - - 0 1');
    for (const m of decodeTcn('0{')) chess.move(m);
    expect(chess.fen().split(' ')[0]).toBe('3Q3k/8/8/8/8/8/8/K7');
  });

  it('rejects malformed input', () => {
    expect(() => decodeTcn('CJ6')).toThrow(TcnError);
    expect(() => decodeTcn('C ')).toThrow(TcnError);
  });
});
