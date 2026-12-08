import type { Migration } from './migrations.ts';

/**
 * Forward-only, append-only list of schema migrations (spec §5, §11.2).
 * Never edit a migration that has shipped; add a new one.
 *
 * v1 (the §5 schema) lands in plan task 1.5.
 */
export const MIGRATIONS: readonly Migration[] = [];
