// Shared guard for the admin CRUD routes.
// Every admin route requires a valid Better Auth session (the same
// session cookie the admin UI uses). The Next.js admin relied on
// middleware cookie-presence for 14 routes that have NO in-body auth;
// Hono has no such middleware, so every admin route must call this
// explicitly. Returns the session user, or null when unauthenticated.
import type { Context, Next } from "hono";
import { eq } from "drizzle-orm";
import { roles, userRoles, users } from "@repo/database/schema";
import { getApiDb } from "../db";
import { getSessionUser } from "../auth";

export async function requireAuth(c: Context) {
  const user = await getSessionUser(c.req.raw.headers);
  return user;
}

/** JSON error shape the admin UI expects on auth failure. */
export function unauthorized() {
  return { error: "Unauthorized" };
}

function slugifyRoleName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * Role guard (B-C1/B-H2): a session alone is NOT enough. The session
 * email must resolve to an active internal `users` row holding one of
 * the required roles. A self-registered account gets a `users` row from
 * the Better Auth create hook but NO roles, so it fails here with 403.
 * Error strings are fixed — the caller's actual roles are never echoed
 * (B-L8). Returns the middleware result: a 401/403 response, or
 * `next()` when authorised.
 */
export function requireRole(...requiredRoles: string[]) {
  return async (c: Context, next: Next) => {
    const user = await getSessionUser(c.req.raw.headers);
    if (!user?.email) return c.json({ error: "Unauthorized" }, 401);
    const db = getApiDb();
    const [internal] = await db
      .select()
      .from(users)
      .where(eq(users.email, user.email))
      .limit(1);
    if (!internal) return c.json({ error: "Unauthorized" }, 401);
    if (!internal.isActive) return c.json({ error: "Forbidden" }, 403);
    if (requiredRoles.length > 0) {
      const roleRows = await db
        .select({ roleName: roles.name })
        .from(userRoles)
        .innerJoin(roles, eq(userRoles.roleId, roles.id))
        .where(eq(userRoles.userId, internal.id));
      const roleSlugs = [
        ...new Set(roleRows.map((r) => slugifyRoleName(r.roleName))),
      ];
      if (!requiredRoles.some((r) => roleSlugs.includes(r))) {
        return c.json({ error: "Forbidden" }, 403);
      }
    }
    await next();
  };
}

/** Standard admin gate: admin or super_admin (the owner is Super Admin). */
export const requireAdminRole = requireRole("admin", "super_admin");

/** Media library gate: preserves the media_manager role (upload/download
 *  are already gated to it in their handlers). */
export const requireMediaRole = requireRole(
  "media_manager",
  "admin",
  "super_admin",
);
