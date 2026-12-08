/**
 * Chess.com TCN ("tcnMoveList") decoder. Spec §4.4.
 *
 * Two characters per move. Each character's index in the alphabet is a square
 * (0 = a1, 1 = b1, …, 63 = h8). A destination index above 63 encodes a
 * promotion: the piece and the capture direction are packed into the index.
 *
 * The decoder is a fallback and cross-check; the PGN mainline is the primary
 * source of moves (see pgn.ts).
 */

const ALPHABET =
  'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!?{~}(^)[_]@#$,./&-*++=';
const PROMOTION_PIECES = 'qnrbkp';
const FILES = 'abcdefgh';

export interface TcnMove {
  from: string;
  to: string;
  promotion?: 'q' | 'n' | 'r' | 'b';
}

export class TcnError extends Error {
  override name = 'TcnError';
}

function square(index: number): string {
  return `${FILES[index % 8]}${Math.floor(index / 8) + 1}`;
}

export function decodeTcn(tcn: string): TcnMove[] {
  if (tcn.length % 2 !== 0) throw new TcnError(`odd-length TCN: ${JSON.stringify(tcn)}`);
  const moves: TcnMove[] = [];
  for (let i = 0; i < tcn.length; i += 2) {
    const from = ALPHABET.indexOf(tcn[i]!);
    let to = ALPHABET.indexOf(tcn[i + 1]!);
    if (from < 0 || to < 0) throw new TcnError(`bad TCN character at ${i}: ${JSON.stringify(tcn)}`);
    if (from > 63) throw new TcnError(`piece drops are not standard chess: ${JSON.stringify(tcn)}`);

    let promotion: TcnMove['promotion'];
    if (to > 63) {
      const piece = PROMOTION_PIECES[Math.floor((to - 64) / 3)];
      if (piece !== 'q' && piece !== 'n' && piece !== 'r' && piece !== 'b') {
        throw new TcnError(`bad promotion piece at ${i}: ${JSON.stringify(tcn)}`);
      }
      promotion = piece;
      // A pawn on rank 2 (index < 16) is black promoting downward; otherwise
      // white promoting upward. (to - 1) % 3 - 1 is the file offset: -1, 0, +1.
      to = from + (from < 16 ? -8 : 8) + ((to - 1) % 3) - 1;
    }
    moves.push(promotion ? { from: square(from), to: square(to), promotion } : { from: square(from), to: square(to) });
  }
  return moves;
}

export function tcnMoveToUci(move: TcnMove): string {
  return `${move.from}${move.to}${move.promotion ?? ''}`;
}

export function decodeTcnToUci(tcn: string): string[] {
  return decodeTcn(tcn).map(tcnMoveToUci);
}
