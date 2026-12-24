/** Reading a UCI engine's output. Used by the app's engine and the Worker's (spec §6.3, §6.6). */

/** UCI score, from the side to move: centipawns, or mate in N full moves (negative: being mated). */
export type Score = { cp: number } | { mate: number };

export interface InfoLine {
  depth: number;
  multipv: number;
  score: Score;
  bound: boolean;
  pv: string[];
}

/** Parses a UCI `info` line that carries a score and a PV; null for any other line. */
export function parseInfo(line: string): InfoLine | null {
  if (!line.startsWith('info ')) return null;
  const t = line.split(/\s+/);
  let depth: number | null = null;
  let multipv = 1;
  let score: Score | null = null;
  let bound = false;
  let pv: string[] | null = null;
  for (let i = 1; i < t.length; i++) {
    switch (t[i]) {
      case 'depth':
        depth = Number(t[++i]);
        break;
      case 'multipv':
        multipv = Number(t[++i]);
        break;
      case 'score': {
        const kind = t[++i];
        const n = Number(t[++i]);
        if (kind === 'cp') score = { cp: n };
        else if (kind === 'mate') score = { mate: n };
        if (t[i + 1] === 'lowerbound' || t[i + 1] === 'upperbound') {
          bound = true;
          i++;
        }
        break;
      }
      case 'pv':
        pv = t.slice(i + 1).filter((m) => m !== '');
        i = t.length;
        break;
      case 'string':
        return null;
    }
  }
  if (depth === null || !Number.isFinite(depth) || score === null || !Number.isFinite(Object.values(score)[0])) return null;
  return { depth, multipv, score, bound, pv: pv ?? [] };
}

