// Apply db/migrations/*.sql in order, once each. Usage: npm run db:migrate
import "./load-env";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { db } from "../src/lib/db";

async function main() {
  const sql = db();
  await sql`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`;
  const dir = path.join(process.cwd(), "db", "migrations");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  const done = new Set((await sql`select name from schema_migrations`).map((r) => r.name as string));
  for (const f of files) {
    if (done.has(f)) continue;
    console.log(`applying ${f}`);
    await sql.begin(async (tx) => {
      await tx.unsafe(readFileSync(path.join(dir, f), "utf8"));
      await tx`insert into schema_migrations (name) values (${f})`;
    });
  }
  console.log("migrations up to date");
  await sql.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
