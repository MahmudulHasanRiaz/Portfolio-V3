// Admin abandoned-leads — Hono port of the Next.js admin REST routes
// apps/admin/src/app/api/abandoned/route.ts (GET + POST) and
// apps/admin/src/app/api/abandoned/[id]/route.ts (DELETE).
//
// Mounted at /api/admin/abandoned (see routes/admin/index.ts).
//
// Fidelity notes:
// - Capture returns the bare row (201); delete returns
//   { success: true }. The list shape changed in Batch A (below).
// - AUTH (changed in Batch A, 2026-12-06): POST now requires a
//   session like GET and DELETE. The V2-era unauthenticated POST
//   was a spam sink (anyone could stuff the Recovery queue); public
//   capture moved to the token-gated POST /api/public/abandoned
//   (routes/public.ts), which dedupes per contact. This admin POST
//   remains for staff-side manual captures only.
// - LIST (changed in Batch A): GET is paginated —
//   { items, total, limit, offset }, newest first — with a status
//   filter: default active only (status NULL or 'abandoned'),
//   ?status=converted, or ?status=all. The Recovery queue is the
//   only consumer and was updated in the same patch.
// - Drizzle rows are already keyed by the schema's camelCase property
//   names, so no case conversion is applied. NOTE: the original repo
//   returned raw snake_case rows (SELECT *), while the dashboard
//   Recovery queue reads camelCase (sourcePage, capturedAt); Drizzle
//   returns camelCase, which is what the UI declares.
// - No purgePublicCache / search-indexer / dispatchTrigger calls exist
//   in these sources.
import { Hono } from "hono";
import { count, desc, eq, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { createAbandonedLeadSchema } from "@repo/validation";
import { abandonedLeads } from "@repo/database/schema";
import { getApiDb } from "../../db";
import { requireAuth } from "../../lib/admin-auth";
import { createRateLimiter } from "../../lib/rate-limit";
import { ensureAbandonedLifecycle } from "../../lib/ensure-schema";
import {
  invalidParam,
  isRecord,
  readJsonBody,
  uuidParam,
  validateBody,
} from "../../lib/validate";

type Env = {
  Bindings: {
    DATABASE_URL?: string;
    BETTER_AUTH_SECRET?: string;
  };
};

const app = new Hono<Env>();

function errorMessage(err: unknown, fallback: string): string {
  // Never return a DB/driver error to the client: Neon wraps a failed
  // query as "Failed query: <SQL>\nparams: <values>", so returning
  // err.message leaks table/column names and submitted values.
  console.error("[Admin Abandoned API] Error:", err);
  return fallback;
}

// POST / capture validation: the shared create schema, but email is
// optional here (the route also accepts phone-only captures) with a
// refinement requiring at least one contact field — the old code
// inserted an all-null row when neither was given. sourcePage is capped
// at 255 chars and metadata at 50 keys. Nullable spellings are accepted
// (the old code coerced non-strings to null) and stored as null.
const createAbandonedLeadLocalSchema = createAbandonedLeadSchema
  .extend({
    email: z.string().max(255).email().nullable().optional(),
    phone: z.string().max(50).nullable().optional(),
    sourcePage: z.string().max(255).nullable().optional(),
    metadata: z.record(z.string(), z.unknown()).nullable().optional(),
  })
  .refine((d) => !!d.email || !!d.phone, {
    message: "email or phone is required",
  })
  .refine((d) => !d.metadata || Object.keys(d.metadata).length <= 50, {
    message: "metadata must have at most 50 keys",
  });

// GET / — list abandoned leads, newest first, paginated
// (AbandonedRepository.list, Batch A shape). Requires auth.
// ?limit (default 50, max 200), ?offset (default 0),
// ?status=active|converted|all (default active: status NULL or
// 'abandoned' — converted captures leave the Recovery queue).
app.get("/", async (c) => {
  try {
    const user = await requireAuth(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const limitRaw = Number.parseInt(c.req.query("limit") ?? "", 10);
    const offsetRaw = Number.parseInt(c.req.query("offset") ?? "", 10);
    const limit =
      Number.isFinite(limitRaw) && limitRaw > 0
        ? Math.min(limitRaw, 200)
        : 50;
    const offset =
      Number.isFinite(offsetRaw) && offsetRaw > 0 ? offsetRaw : 0;
    const statusParam = c.req.query("status") ?? "active";
    const statusFilter =
      statusParam === "all"
        ? undefined
        : statusParam === "converted"
          ? eq(abandonedLeads.status, "converted")
          : or(
              isNull(abandonedLeads.status),
              eq(abandonedLeads.status, "abandoned"),
            );
    const db = getApiDb();
    await ensureAbandonedLifecycle(db);
    const [totalRow] = await db
      .select({ value: count() })
      .from(abandonedLeads)
      .where(statusFilter);
    const rows = await db
      .select()
      .from(abandonedLeads)
      .where(statusFilter)
      .orderBy(desc(abandonedLeads.capturedAt))
      .limit(limit)
      .offset(offset);
    return c.json({
      items: rows,
      total: totalRow?.value ?? 0,
      limit,
      offset,
    });
  } catch (err) {
    return c.json(
      { error: errorMessage(err, "Failed to fetch abandoned leads") },
      500,
    );
  }
});

// POST / — staff-side manual capture (AbandonedRepository.capture).
// Requires a session since Batch A: public capture goes through
// the token-gated POST /api/public/abandoned, and leaving this
// route unauthenticated let anyone stuff the Recovery queue.
//
// The 10/min limiter stays as a belt-and-braces abuse guard on a
// write endpoint. The helper is in-memory per isolate (best-effort
// under multi-isolate); a limited request gets 429 + Retry-After.
const publicWriteLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 10,
  message: "Too many requests. Please try again later.",
});
app.post("/", publicWriteLimiter, async (c) => {
  try {
    const user = await requireAuth(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const body = await readJsonBody(c);
    if (!isRecord(body)) {
      return c.json({ error: "Invalid request body" }, 400);
    }
    const v = validateBody(body, createAbandonedLeadLocalSchema);
    if ("error" in v) return c.json({ error: v.error }, 400);
    const data = v.data;
    const db = getApiDb();
    await ensureAbandonedLifecycle(db);
    const [row] = await db
      .insert(abandonedLeads)
      .values({
        email: data.email ?? null,
        phone: data.phone ?? null,
        sourcePage: data.sourcePage ?? null,
        metadata: data.metadata ?? null,
      })
      .returning();
    if (!row) {
      return c.json({ error: "Failed to capture abandoned lead" }, 500);
    }
    return c.json(row, 201);
  } catch (err) {
    return c.json(
      { error: errorMessage(err, "Failed to capture abandoned lead") },
      500,
    );
  }
});

// DELETE /:id — delete an abandoned lead. Requires auth.
app.delete("/:id", async (c) => {
  try {
    const user = await requireAuth(c);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const id = uuidParam(c, "id");
    if (!id) return invalidParam(c, "id");
    const db = getApiDb();
    const [deleted] = await db
      .delete(abandonedLeads)
      .where(eq(abandonedLeads.id, id))
      .returning({ id: abandonedLeads.id });
    if (!deleted) {
      return c.json({ error: "Abandoned lead not found" }, 404);
    }
    return c.json({ success: true });
  } catch (err) {
    return c.json(
      { error: errorMessage(err, "Failed to delete abandoned lead") },
      500,
    );
  }
});

export default app;
