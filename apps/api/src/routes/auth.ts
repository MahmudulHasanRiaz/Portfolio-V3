// Auth routes — Hono port of
// apps/admin/src/app/api/auth/user/roles/route.ts, plus the full Better
// Auth handler remount (the equivalent of the Next.js
// /api/auth/[...all] route). Mounted at /api/auth (see src/index.ts).
//
// Fidelity notes:
// - No session email -> 401 { roles: [] }.
// - Otherwise resolve the internal user by email (authorizeByEmail) and
//   return getInternalRoles(user.id) -> { roles } (slugified role names,
//   e.g. "super_admin", exactly as packages/auth returns them).
// - Inner failure (user not found / roles lookup) -> { roles: [] } (200),
//   exactly as the original's inner catch.
// - Outer failure -> 500 { roles: [] }.
// - authorizeByEmail + getInternalRoles are re-implemented here on the
//   Neon HTTP DB because packages/auth's versions are TCP-bound
//   (getDb()/postgres.js). The slugify + join logic mirrors
//   packages/auth/src/lib/authorization.ts (fetchRolesAndPermissions).
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { roles, userRoles, users } from "@repo/database/schema";
import { getApiDb } from "../db";
import { getAuth, getSessionUser } from "../auth";

type Env = {
  Bindings: {
    DATABASE_URL?: string;
    BETTER_AUTH_SECRET?: string;
  };
};

const app = new Hono<Env>();

function slugifyRoleName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** Mirror getInternalRoles(userId): slugified role names for the user. */
async function getInternalRoles(userId: string): Promise<string[]> {
  const db = getApiDb();
  const rows = await db
    .select({ roleName: roles.name })
    .from(userRoles)
    .innerJoin(roles, eq(userRoles.roleId, roles.id))
    .where(eq(userRoles.userId, userId));
  return [...new Set(rows.map((r) => slugifyRoleName(r.roleName)))];
}

// GET /user/roles
app.get("/user/roles", async (c) => {
  try {
    const sessionUser = await getSessionUser(c.req.raw.headers);
    if (!sessionUser?.email) {
      return c.json({ roles: [] }, 401);
    }
    try {
      const db = getApiDb();
      const [internal] = await db
        .select()
        .from(users)
        .where(eq(users.email, sessionUser.email))
        .limit(1);
      if (!internal) throw new Error("User not found in internal registry");
      const rolesList = await getInternalRoles(internal.id);
      return c.json({ roles: rolesList });
    } catch {
      return c.json({ roles: [] });
    }
  } catch {
    return c.json({ roles: [] }, 500);
  }
});

// Public self-registration is CLOSED (B-C1). Email/password sign-up
// is only ever created server-side by the portal (setup + legacy
// login migration), which calls the Better Auth handler directly via
// delegateToBetterAuth and never passes through this router — so this
// gate cannot break it. Any external sign-up attempt is rejected here
// with a fixed message, before Better Auth ever sees it. Social
// sign-up was already closed (disableImplicitSignUp on both providers).
// Must stay registered BEFORE the catch-all below: Hono matches routes
// in registration order, and the catch-all would otherwise forward
// sign-up to Better Auth first.
app.all("/sign-up", (c) =>
  c.json({ error: "Sign-up is disabled" }, 403),
);
app.all("/sign-up/*", (c) =>
  c.json({ error: "Sign-up is disabled" }, 403),
);

// Full Better Auth handler — the equivalent of the Next.js
// /api/auth/[...all] route (sign-in, sign-up, session, sign-out, ...).
// Registered AFTER /user/roles so the explicit roles route is matched
// first and is not shadowed by this catch-all. Every other /api/auth/*
// path is forwarded to Better Auth's standard fetch handler, using the
// same getAuth() instance (same tables, model names, email+password,
// social login, session handling) as the admin, so it validates the same session
// cookies. This is additive: no other route is changed.
app.all("/*", async (c) => {
  return (await getAuth()).handler(c.req.raw);
});

export default app;
