import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { db } from "../db";
import { env } from "../env";

// Email-only access, chosen by the owner after the risk was explained (case study §7.4, option A).
// Required safeguards implemented here and elsewhere:
//   1. only OWNER_EMAIL (server env) is accepted — any other email is rejected;
//   2. an OpenRouter credit cap (README);
//   3. a daily AI call/spend cap in code (src/lib/ai/openrouter.ts);
//   4. noindex everywhere (next.config.ts headers, robots.txt, metadata).
// Each device gets a long-lived httpOnly cookie; only its SHA-256 hash is stored.

export const COOKIE_NAME = "mise_device";
const MAX_AGE_S = 400 * 24 * 60 * 60; // browsers cap cookie lifetime at 400 days

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export class UnauthorizedError extends Error {
  constructor() {
    super("Not signed in");
  }
}

export class TooManyAttemptsError extends Error {}

function emailMatches(input: string): boolean {
  const owner = env.ownerEmail;
  if (!owner) return false;
  const a = Buffer.from(sha256(input.trim().toLowerCase()));
  const b = Buffer.from(sha256(owner));
  return timingSafeEqual(a, b);
}

export async function signIn(email: string, meta: { ip: string | null; userAgent: string | null }): Promise<boolean> {
  const sql = db();
  const [{ fails }] = await sql`select count(*)::int as fails from login_attempts
                                where not ok and created_at > now() - interval '15 minutes'`;
  if (fails >= 10) throw new TooManyAttemptsError("Too many attempts. Try again in 15 minutes.");

  const ok = emailMatches(email);
  await sql`insert into login_attempts (ip, ok) values (${meta.ip}, ${ok})`;
  if (!ok) {
    await new Promise((r) => setTimeout(r, 400));
    return false;
  }
  const token = randomBytes(32).toString("base64url");
  await sql`insert into devices (token_hash, user_agent) values (${sha256(token)}, ${meta.userAgent?.slice(0, 300) ?? null})`;
  (await cookies()).set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: env.isProd,
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE_S,
  });
  return true;
}

export async function signOut() {
  const jar = await cookies();
  const token = jar.get(COOKIE_NAME)?.value;
  if (token) await db()`update devices set revoked_at = now() where token_hash = ${sha256(token)}`;
  jar.delete(COOKIE_NAME);
}

/** Returns the device id when the request carries a valid, unrevoked device cookie. */
export async function currentDevice(): Promise<string | null> {
  const token = (await cookies()).get(COOKIE_NAME)?.value;
  if (!token || token.length < 20) return null;
  const [d] = await db()`update devices set last_seen_at = now()
                         where token_hash = ${sha256(token)} and revoked_at is null returning id`;
  return (d?.id as string) ?? null;
}

export async function requireDevice(): Promise<string> {
  const id = await currentDevice();
  if (!id) throw new UnauthorizedError();
  return id;
}
