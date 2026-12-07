import postgres from "postgres";
import { env } from "./env";

// One pooled client per process (kept on globalThis so dev hot-reload doesn't leak pools).
const g = globalThis as unknown as { __misePg?: postgres.Sql };

export function db(): postgres.Sql {
  if (!g.__misePg) {
    g.__misePg = postgres(env.databaseUrl, {
      max: 5,
      // Supabase's transaction pooler (port 6543) does not support prepared statements.
      prepare: false,
      idle_timeout: 20,
      types: {
        // Return numeric/double as JS numbers.
        numeric: { to: 1700, from: [1700], serialize: (x: unknown) => String(x), parse: (x: string) => Number(x) },
      },
      transform: { undefined: null },
    });
  }
  return g.__misePg;
}

export type Sql = postgres.Sql;
