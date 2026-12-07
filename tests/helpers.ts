import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import type { Db } from '../src/db.ts';

/** Real SQLite (the same engine family as D1) with the real migration applied. */
export function memDb(): Db {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8'));
  return {
    async all<T>(sql: string, params: unknown[] = []) {
      return sqlite.prepare(sql).all(...(params as never[])) as T[];
    },
    async run(sql: string, params: unknown[] = []) {
      const r = sqlite.prepare(sql).run(...(params as never[]));
      return { changes: Number(r.changes) };
    },
  };
}

export const T0 = new Date('2026-12-08T10:00:00.000Z');
export const later = (sec: number) => new Date(T0.getTime() + sec * 1000);

export const TEMPLATE = { goal: 'check', site_account: 'example site', forbidden: 'do not change anything', success_criteria: 'list the names', context: 'page 1' };
