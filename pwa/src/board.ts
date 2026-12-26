/** Every board in the app: chessground with the chosen look (board.css) and move sounds. */
import { Chessground } from 'chessground';
import type { Api as Board } from 'chessground/api';
import type { Config } from 'chessground/config';
import 'chessground/assets/chessground.base.css';
// For its square highlights; board.css replaces its colours.
import 'chessground/assets/chessground.brown.css';
import './board.css';
import { playMove } from './sound.ts';

/**
 * Moves made by the user or with `cg.move()` make a sound. Setting a position
 * with `cg.set({ fen })` doesn't: call `playSan` where that shows a move.
 */
export function createBoard(el: HTMLElement, config: Config): Board {
  const cg = Chessground(el, {
    ...config,
    events: {
      ...config.events,
      move: (from, to, captured) => {
        config.events?.move?.(from, to, captured);
        // En passant: a pawn changes file onto an empty square.
        const enPassant = from[0] !== to[0] && cg.state.pieces.get(to)?.role === 'pawn';
        playMove(captured !== undefined || enPassant);
      },
    },
  });
  return cg;
}
