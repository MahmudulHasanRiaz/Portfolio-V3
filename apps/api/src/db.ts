// Hono API database layer — Neon HTTP (Cloudflare Workers safe).
// The Next.js admin uses postgres.js (TCP) via @repo/database getDb(),
// which cannot run on Workers. This module is the Workers equivalent:
// @neondatabase/serverless (HTTP transport) + drizzle-orm/neon-http,
// over the SAME Drizzle schema tables (imported directly from the
// schema, not the @repo/database barrel — the barrel pulls in postgres.js).
import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import * as schema from "@repo/database/schema";

let cached: ReturnType<typeof drizzle<typeof schema>> | null = null;

/**
 * Masked connection target for logs: host + database name ONLY.
 * Credentials are never read, let alone logged. This exists so a
 * split-database misconfiguration (api writing one DB, admin
 * reading another) is visible in the boot log instead of hiding
 * behind opaque dashboard secrets.
 */
function maskedDbTarget(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}${parsed.pathname}`;
  } catch {
    return "(unparseable DATABASE_URL)";
  }
}

export function getApiDb() {
  if (cached) return cached;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  cached = drizzle(neon(url), { schema });
  console.log(`[db] api target ${maskedDbTarget(url)}`);
  return cached;
}

export type ApiDb = ReturnType<typeof getApiDb>;
