// Minimal database seam: the same SQL runs on D1 in the Worker and on node:sqlite in the tests.

export interface Db {
  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  run(sql: string, params?: unknown[]): Promise<{ changes: number }>;
}

interface D1Like {
  prepare(sql: string): { bind(...p: unknown[]): { all(): Promise<{ results?: unknown[] }>; run(): Promise<{ meta?: { changes?: number } }> } };
}

export function d1Db(d1: D1Like): Db {
  return {
    async all<T>(sql: string, params: unknown[] = []) {
      const r = await d1.prepare(sql).bind(...params).all();
      return (r.results ?? []) as T[];
    },
    async run(sql: string, params: unknown[] = []) {
      const r = await d1.prepare(sql).bind(...params).run();
      return { changes: r.meta?.changes ?? 0 };
    },
  };
}
