/**
 * The MCP server at `/mcp` (spec §6.6): tool names, descriptions and inputs.
 * Every tool asks the owner's `Trainer` one read-only question, except
 * `analyze_position`, which runs the engine here in the Worker. Nothing writes.
 *
 * Stateless: a server is built per request. The SDK speaks the 2026-07-28
 * protocol and serves older clients from the same definitions.
 */
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { analyzePosition, MAX_LINES, MAX_MOVES } from './analyze.ts';
import { MAX_DAYS } from './insights.ts';
import { MAX_ROWS } from './query.ts';
import type { ReadKeyOptions } from './readkey.ts';
import { isTimeZone } from './review.ts';
import { STATS_DEFAULTS, STATS_LIMITS } from './stats.ts';
import { APP_VERSION } from './version.ts';

/** One question for the Trainer. `timeZone` defaults to the app's. */
export type Question =
  | { tool: 'overview'; days: number; timeZone?: string | undefined }
  | { tool: 'themes'; minSeen: number; weeks: number; recentDays: number; timeZone?: string | undefined }
  | { tool: 'history'; from?: string | undefined; to?: string | undefined; groupBy: 'day' | 'week'; theme?: string | undefined; timeZone?: string | undefined }
  | { tool: 'practice'; days: number; timeZone?: string | undefined }
  | { tool: 'puzzle'; puzzleId: number; timeZone?: string | undefined }
  | { tool: 'describe' }
  | { tool: 'query'; sql: string };

/** The answer as JSON text, or why there is none. */
export type Answer = { ok: true; json: string } | { ok: false; message: string };

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const timeZone = z.string().refine(isTimeZone, 'must be an IANA time zone').optional().describe("IANA time zone for days. Leave out for the owner's own.");
const days = z.number().int().min(1).max(MAX_DAYS).default(30).describe('How many days back, today included.');
const date = z
  .string()
  .refine((s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s), 'must be a date, YYYY-MM-DD')
  .optional();
const between = ([min, max]: readonly [number, number], fallback: number) => z.number().int().min(min).max(max).default(fallback);

function buildServer(ask: (q: Question) => Promise<Answer>, options: ReadKeyOptions): McpServer {
  const server = new McpServer(
    { name: 'rematch', title: 'Rematch', version: APP_VERSION },
    {
      instructions:
        "Rematch is the owner's spaced-repetition trainer for chess tactics missed in timed puzzle runs. Read-only. Start with get_overview; use get_theme_stats for strengths and weaknesses, get_review_history for change over time. Prefer these to query, whose raw tables have traps (describe_data lists them). Say when a number rests on few attempts.",
    },
  );
  const reply = async (q: Question) => {
    const a = await ask(q);
    return a.ok ? { content: [{ type: 'text' as const, text: a.json }] } : { content: [{ type: 'text' as const, text: a.message }], isError: true };
  };

  server.registerTool(
    'get_overview',
    {
      title: 'Overview',
      description: 'How much Rematch is used and where things stand: cards and reviews due, reviews and streak, timed runs and miss rate, practice, capture health, and grading settings.',
      inputSchema: z.object({ days, timeZone }),
      annotations: READ_ONLY,
    },
    (a) => reply({ tool: 'overview', ...a }),
  );
  server.registerTool(
    'get_theme_stats',
    {
      title: 'Theme stats',
      description:
        "The app's Themes screen. Per tactic: missRate (how often puzzles with it are missed in timed runs), missShare (its share of all misses; themes overlap, so shares add up to more than 1), cards, due, and app reviews. Also totals and a weekly trend. rated: false means too few seen to rank.",
      inputSchema: z.object({
        minSeen: between(STATS_LIMITS.minSeen, STATS_DEFAULTS.minSeen).describe('Times a theme must be seen to be rated.'),
        weeks: between(STATS_LIMITS.weeks, STATS_DEFAULTS.weeks).describe('Weeks in the trend.'),
        recentDays: between(STATS_LIMITS.recentDays, STATS_DEFAULTS.recentDays).describe("Days in each theme's recent rate."),
        timeZone,
      }),
      annotations: READ_ONLY,
    },
    (a) => reply({ tool: 'themes', ...a }),
  );
  server.registerTool(
    'get_review_history',
    {
      title: 'Review history',
      description:
        'App reviews by day or week: grades (again = missed), correct rate, median solve time; timed-run encounters of the same cards apart. keepMissing lists the cards missed at least twice in the period, with puzzle ids.',
      inputSchema: z.object({
        from: date.describe('First day, YYYY-MM-DD. Default: 30 days up to `to`.'),
        to: date.describe('Last day, YYYY-MM-DD. Default: today.'),
        groupBy: z.enum(['day', 'week']).default('week'),
        theme: z.string().max(100).optional().describe('Only cards with this theme, named as in get_theme_stats.'),
        timeZone,
      }),
      annotations: READ_ONLY,
    },
    (a) => reply({ tool: 'history', ...a }),
  );
  server.registerTool(
    'get_practice_stats',
    {
      title: 'Practice stats',
      description: 'Notation and visualisation practice per mode (solve rate, peeks, notation errors, time) and every 30-second notation drill round in the window.',
      inputSchema: z.object({ days, timeZone }),
      annotations: READ_ONLY,
    },
    (a) => reply({ tool: 'practice', ...a }),
  );
  if (options.puzzles) {
    server.registerTool(
      'get_puzzle',
      {
        title: 'One puzzle',
        description:
          `One puzzle: position, solution in notation, themes, and the owner's whole history with it, wrong moves included. If dueToday is true, warn the owner and ask before giving anything away. The solution is certain; ${
            options.engine ? 'check any other line with analyze_position rather than trusting your own reading.' : 'any other analysis is your own reading of the position and can be wrong, so say so.'
          }`,
        inputSchema: z.object({ puzzleId: z.number().int().positive(), timeZone }),
        annotations: READ_ONLY,
      },
      (a) => reply({ tool: 'puzzle', ...a }),
    );
  }
  if (options.engine) {
    server.registerTool(
      'analyze_position',
      {
        title: 'Engine analysis',
        description:
          "Stockfish on any chess position: the best lines in notation, with scores. Pass moves to see what happens after them (e.g. the owner's wrong move, to find its refutation). Use it before claiming anything about a position.",
        inputSchema: z.object({
          fen: z.string().max(100).describe("The starting position. For a puzzle, get_puzzle's position.fen."),
          moves: z.array(z.string().max(10)).max(MAX_MOVES).default([]).describe('Moves played from there first, as SAN (Qxf8+) or UCI (c8f8).'),
          lines: z.number().int().min(1).max(MAX_LINES).default(1).describe('How many of the best moves to give.'),
          effort: z.enum(['quick', 'normal', 'deep']).default('normal').describe('Tactics rarely need deep.'),
        }),
        annotations: READ_ONLY,
      },
      async (a) => {
        const r = await analyzePosition(a);
        if (!r.ok) return { content: [{ type: 'text' as const, text: r.message }], isError: true };
        const { ok: _ok, ...rest } = r;
        return { content: [{ type: 'text' as const, text: JSON.stringify(rest) }] };
      },
    );
  }
  server.registerTool(
    'describe_data',
    { title: 'Describe the data', description: 'Tables, columns and the rules for reading them. Call before query.', inputSchema: z.object({}), annotations: READ_ONLY },
    () => reply({ tool: 'describe' }),
  );
  server.registerTool(
    'query',
    {
      title: 'Read-only SQL',
      description: `Runs one read-only SQLite SELECT, for what the other tools don't answer. At most ${MAX_ROWS} rows, so aggregate. Call describe_data first. Puzzle positions and solutions are left out.`,
      inputSchema: z.object({ sql: z.string().min(1).max(10_000) }),
      annotations: READ_ONLY,
    },
    (a) => reply({ tool: 'query', ...a }),
  );
  return server;
}

/** Serves one MCP request. The caller has already checked the read key. */
export function serveMcp(request: Request, ask: (q: Question) => Promise<Answer>, options: ReadKeyOptions): Promise<Response> {
  return createMcpHandler(() => buildServer(ask, options), { responseMode: 'json', maxRequestBodySize: 64 * 1024 }).fetch(request);
}
