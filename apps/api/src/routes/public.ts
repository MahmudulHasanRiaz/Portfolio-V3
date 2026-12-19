// Public Content API — Hono port of the Next.js admin routes:
//   GET /api/public/content/:type
//   GET /api/public/content/:type/:slug
//   GET /api/public/settings
// Response shapes mirror the Next.js routes exactly (the Astro live
// loader accepts either a bare array or { items } for lists, and either
// the bare item or { item } for a single item).
// Auth: the same dual-token model as the admin (see lib/public-content
// isAuthorized) — env PUBLIC_CONTENT_API_TOKEN, or a per-integration
// Bearer token. NO Better Auth on these routes.
import { Hono } from "hono";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { abandonedLeads, leads } from "@repo/database/schema";
import { getApiDb } from "../db";
import { isRecord, readJsonBody } from "../lib/validate";
import { createRateLimiter } from "../lib/rate-limit";
import {
  convertAbandonedForLead,
  dispatchTrigger,
  logActivity,
  normalizeBdPhoneDigits,
} from "../lib/side-effects";
import { ensureAbandonedLifecycle } from "../lib/ensure-schema";
import {
  getPublicContent,
  getPublicSettings,
  isAuthorized,
  isPublicContentType,
  listPublicContent,
} from "../lib/public-content";
import {
  getUsableSocialProviders,
  readSocialLoginConfig,
} from "../lib/social-login-settings";

type Env = {
  Bindings: {
    PUBLIC_CONTENT_API_TOKEN?: string;
    DATABASE_URL?: string;
  };
};

const app = new Hono<Env>();

function waitUntilOf(c: {
  executionCtx?: { waitUntil: (promise: Promise<unknown>) => void };
}): ((promise: Promise<unknown>) => void) | undefined {
  const w = c.executionCtx?.waitUntil;
  return w ? w.bind(c.executionCtx) : undefined;
}

app.get("/content/:type", async (c) => {
  try {
    const type = c.req.param("type");
    if (!isPublicContentType(type)) {
      return c.json({ error: "Unknown content type" }, 404);
    }
    const ok = await isAuthorized(
      c.req.raw,
      c.env.PUBLIC_CONTENT_API_TOKEN,
      waitUntilOf(c),
    );
    if (!ok) return c.json({ error: "Unauthorized" }, 401);
    const items = await listPublicContent(type);
    // Ya Nabi rule (LIST ONLY): "Ya Nabi Salam Alaika" must NEVER be
    // shown separately (no spotlight / featured / homepage). It may exist
    // as an ordinary row in the full releases list + an ordinary detail
    // page, but the live loader merges this list into the homepage, so it
    // is excluded here to keep it off the homepage. The single-item
    // endpoint must still return it — do NOT move this filter into
    // listPublicContent / getPublicContent.
    const visible =
      type === "releases"
        ? items.filter((item) => item.slug !== "ya-nabi-salam-alaika")
        : items;
    return c.json({ items: visible });
  } catch {
    return c.json({ error: "Failed to load public content" }, 500);
  }
});

app.get("/content/:type/:slug", async (c) => {
  try {
    const type = c.req.param("type");
    const slug = c.req.param("slug");
    if (!isPublicContentType(type)) {
      return c.json({ error: "Unknown content type" }, 404);
    }
    const ok = await isAuthorized(
      c.req.raw,
      c.env.PUBLIC_CONTENT_API_TOKEN,
      waitUntilOf(c),
    );
    if (!ok) return c.json({ error: "Unauthorized" }, 401);
    let decodedSlug: string;
    try {
      decodedSlug = decodeURIComponent(slug);
    } catch {
      return c.json({ error: "Invalid slug" }, 400);
    }
    const item = await getPublicContent(type, decodedSlug);
    if (!item) return c.json({ error: "Not found" }, 404);
    return c.json(item);
  } catch {
    return c.json({ error: "Failed to load public content" }, 500);
  }
});

app.get("/settings", async (c) => {
  try {
    const ok = await isAuthorized(
      c.req.raw,
      c.env.PUBLIC_CONTENT_API_TOKEN,
      waitUntilOf(c),
    );
    if (!ok) return c.json({ error: "Unauthorized" }, 401);
    const settings = await getPublicSettings();
    return c.json(settings);
  } catch {
    return c.json({ error: "Failed to load public settings" }, 500);
  }
});

// GET /api/public/social-providers — which social providers the admin
// login page may offer, as bare ids (["google"], ["github"], both, or
// []). Deliberately UNAUTHENTICATED (no content token, no session):
// the login page is signed out by definition, so it cannot present a
// token — the token-gated GET /api/public/settings 401s there, which
// is why the Google button never appeared even with Google fully
// configured in Settings (PR #73 root cause). The response carries ids
// only — no client IDs, no secrets, nothing credential-adjacent — so
// there is nothing to protect. Failures answer [] rather than 500 so
// the login page never breaks; email sign-in is unaffected either way.
app.get("/social-providers", async (c) => {
  try {
    const config = await readSocialLoginConfig(getApiDb());
    return c.json({ socialProviders: getUsableSocialProviders(config) });
  } catch {
    return c.json({ socialProviders: [] });
  }
});

// ─── Public leads ────────────────────────────────────────────────────────────
// POST /leads — Hono port of apps/admin/src/app/api/public/leads/route.ts.
// The Astro public site's contact form posts here. The admin POST
// /api/leads requires a Better Auth session (401 without one), which a
// public visitor never has — so this public endpoint exists instead,
// guarded the same way as the rest of the Public Content API: an
// integration Bearer token (isAuthorized). NO Better Auth session is
// required on this route — do not add requireAuth here.
// Validation follows the shared contract in the Astro site's
// src/lib/lead.ts EXACTLY (same rules, same messages): name required;
// email OR phone required; email shape; Bangladeshi mobile
// (01XXXXXXXXX or +8801XXXXXXXXX). service / message optional.
// Successful inserts return 201 + { id }. The token is never logged;
// neither is the submitted body.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// 01XXXXXXXXX (11 digits, starts 01) or +8801XXXXXXXXX — same as lead.ts.
const BD_PHONE_RE = /^(?:\+8801\d{9}|01\d{9})$/;

interface LeadError {
  field: "name" | "contact" | "email" | "phone";
  message: string;
}

/** Mirrors validateLead() in the Astro site's src/lib/lead.ts — the
 * error strings are the contract, keep them identical. */
function validateLead(input: {
  name: string;
  email: string;
  phone: string;
}): LeadError[] {
  const errors: LeadError[] = [];
  const { name, email, phone } = input;
  if (!name) {
    errors.push({ field: "name", message: "Please tell me your name." });
  }
  if (!email && !phone) {
    errors.push({
      field: "contact",
      message: "Please give your email or phone number so I can reply.",
    });
  }
  if (email && !EMAIL_RE.test(email)) {
    errors.push({
      field: "email",
      message: "That email address does not look right.",
    });
  }
  if (phone && !BD_PHONE_RE.test(phone.replace(/[\s-]/g, ""))) {
    errors.push({
      field: "phone",
      message:
        "Please give a Bangladeshi mobile number — 01XXXXXXXXX or +8801XXXXXXXXX.",
    });
  }
  return errors;
}

// POST /leads body validation (local schema — no shared public-lead
// schema exists). Mirrors validateLead() below: name required, email
// OR phone required, BD-mobile shape for phone. The refine paths let
// Zod failures map back onto the { errors: [{ field, message }] }
// contract this endpoint has always returned (see the handler).
const publicLeadSchema = z
  .object({
    name: z.string().min(1).max(255),
    email: z.string().email().max(255).optional(),
    phone: z.string().max(50).optional(),
    service: z.string().max(255).optional(),
    message: z.string().max(2000).optional(),
  })
  .refine((d) => !!d.email || !!d.phone, {
    path: ["contact"],
    message: "Please give your email or phone number so I can reply.",
  })
  .refine((d) => !d.phone || BD_PHONE_RE.test(d.phone.replace(/[\s-]/g, "")), {
    path: ["phone"],
    message:
      "Please give a Bangladeshi mobile number — 01XXXXXXXXX or +8801XXXXXXXXX.",
  });

// --- Rate limit (10/hour per visitor IP) -----------------------------
// STANDARD: public write endpoints use the shared helper in
// lib/rate-limit.ts (10/hour per IP here — the original's limit,
// preserved exactly). The helper is in-memory per isolate
// (best-effort under multi-isolate; a shared KV / Durable Object
// limiter is a cutover concern, not a prerequisite) and answers
// 429 + Retry-After. Legitimate single submissions are unaffected.
//
// The bucket key is the VISITOR IP: the Astro proxy forwards its
// CF-Connecting-IP as X-Visitor-IP (preferVisitorIp), because
// cf-connecting-ip at this Worker is the public Worker's egress IP —
// keying on that made the limit effectively ~10/hour site-wide, so
// one spammer could lock out every real lead. The header is trusted
// only here, on this Bearer-token-gated endpoint.
const leadsLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  max: 10,
  message: "Too many requests. Please try again later.",
  preferVisitorIp: true,
});

function asField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

app.post("/leads", leadsLimiter, async (c) => {
  try {
    const ok = await isAuthorized(
      c.req.raw,
      c.env.PUBLIC_CONTENT_API_TOKEN,
      waitUntilOf(c),
    );
    if (!ok) return c.json({ error: "Unauthorized" }, 401);
    const body = await readJsonBody(c);
    if (body === null) {
      return c.json(
        { errors: [{ field: "name", message: "Please tell me your name." }] },
        400,
      );
    }
    const input = isRecord(body) ? body : {};
    // Over-long contact values cannot be stored (email varchar(255),
    // phone varchar(50)) — treat them as invalid, same field message.
    const name = asField(input.name);
    const emailRaw = asField(input.email);
    const phoneRaw = asField(input.phone);
    const email = emailRaw.length > 255 ? "invalid" : emailRaw;
    const phone = phoneRaw.length > 50 ? "invalid" : phoneRaw;
    // Zod check on the extracted (trimmed) values: length caps for
    // name/service/message, email shape, BD-mobile phone, email-or-phone.
    // Failures map onto the same { errors: [{ field, message }] } shape.
    const parsed = publicLeadSchema.safeParse({
      name,
      email: email || undefined,
      phone: phone || undefined,
      service: asField(input.service) || undefined,
      message: asField(input.message) || undefined,
    });
    if (!parsed.success) {
      const errors = parsed.error.issues.map((issue) => ({
        field: (issue.path[0] as string | undefined) ?? "name",
        message: issue.message,
      }));
      return c.json({ errors }, 400);
    }
    const errors = validateLead({ name, email, phone });
    if (errors.length > 0) {
      return c.json({ errors }, 400);
    }
    const db = getApiDb();
    const [inserted] = await db
      .insert(leads)
      .values({
        fullName: parsed.data.name,
        email: parsed.data.email || null,
        phone: parsed.data.phone || null,
        projectType: parsed.data.service || null,
        message: parsed.data.message || null,
        leadSource: "website",
      })
      .returning({ id: leads.id });
    if (!inserted) {
      throw new Error("Lead insert returned no row");
    }
    // Post-create side effects — the same trail the admin create
    // path writes (activity log + lead_created workflow dispatch,
    // which is what notification workflows hang off), plus marking
    // any matching abandoned capture converted. All best-effort:
    // the lead row is already stored, so a side-effect failure is
    // logged and the visitor still gets their 201. dispatchTrigger
    // and convertAbandonedForLead never throw by design;
    // logActivity can, so it is wrapped.
    try {
      await logActivity(
        db,
        inserted.id,
        "lead_created",
        "Lead created via website form",
        null,
        { source: "website" },
      );
    } catch (err) {
      console.error("[Public Leads API] Activity log failed:", err);
    }
    await dispatchTrigger(db, "lead_created", inserted.id, {
      id: inserted.id,
      fullName: parsed.data.name,
      email: parsed.data.email || null,
      phone: parsed.data.phone || null,
      projectType: parsed.data.service || null,
      message: parsed.data.message || null,
      leadSource: "website",
      triggeredBy: null,
    });
    await convertAbandonedForLead(
      db,
      inserted.id,
      parsed.data.email || null,
      normalizeBdPhoneDigits(parsed.data.phone),
    );
    return c.json({ id: inserted.id }, 201);
  } catch (err) {
    // Log the real failure server-side (never the request body or
    // token): the previous silent catch hid every insert failure
    // behind the same generic 500.
    console.error("[Public Leads API] Error:", err);
    return c.json(
      { error: "Failed to submit. Please try again later." },
      500,
    );
  }
});

// --- Abandoned-lead capture ------------------------------------------
// POST /abandoned — the receiving end of the public site's
// fire-and-forget capture (Astro /api/abandon → here). The Astro
// proxy forwards only a valid email and/or valid BD phone with the
// integration token attached; this endpoint validates again
// (server never trusts the caller) and stores ONE active row per
// contact: repeat captures from the same email/phone update the
// existing row (latest sourcePage, merged metadata, updated_at)
// instead of piling up duplicates. When the contact later submits
// the form, POST /leads marks the row converted (patch 03).
//
// Rate limit: 30/hour per visitor IP (preferVisitorIp — the Astro
// proxy forwards X-Visitor-IP; cf-connecting-ip here is the public
// Worker's egress). A real visitor captures a handful of times per
// form session (debounce + blur + pagehide, fingerprint-deduped
// client-side), so 30/hour is far above legitimate use.
const abandonedLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  max: 30,
  message: "Too many requests. Please try again later.",
  preferVisitorIp: true,
});

type AbandonedRow = typeof abandonedLeads.$inferSelect;

async function findActiveAbandoned(
  db: ReturnType<typeof getApiDb>,
  email: string | null,
  phoneNormalized: string | null,
): Promise<AbandonedRow | undefined> {
  const active = or(
    isNull(abandonedLeads.status),
    eq(abandonedLeads.status, "abandoned"),
  );
  if (email) {
    const [byEmail] = await db
      .select()
      .from(abandonedLeads)
      .where(
        and(active, sql`lower(${abandonedLeads.email}) = ${email}`),
      )
      .limit(1);
    if (byEmail) return byEmail;
  }
  if (phoneNormalized) {
    const [byPhone] = await db
      .select()
      .from(abandonedLeads)
      .where(
        and(
          active,
          eq(abandonedLeads.phoneNormalized, phoneNormalized),
        ),
      )
      .limit(1);
    if (byPhone) return byPhone;
  }
  return undefined;
}

app.post("/abandoned", abandonedLimiter, async (c) => {
  try {
    const ok = await isAuthorized(
      c.req.raw,
      c.env.PUBLIC_CONTENT_API_TOKEN,
      waitUntilOf(c),
    );
    if (!ok) return c.json({ error: "Unauthorized" }, 401);
    const body = await readJsonBody(c);
    if (body === null || !isRecord(body)) {
      return c.json({ error: "Invalid request body" }, 400);
    }

    // Contact rule (owner, 2026-12-06): a valid email OR a valid BD
    // phone. Invalid values are dropped, not stored; if neither
    // survives, nothing is captured.
    const emailRaw = asField(body.email);
    const email =
      emailRaw.length <= 255 && EMAIL_RE.test(emailRaw)
        ? emailRaw.toLowerCase()
        : null;
    const phoneRaw = asField(body.phone);
    const phoneNormalized = normalizeBdPhoneDigits(phoneRaw);
    const phone = phoneNormalized
      ? phoneRaw.replace(/[\s-]/g, "")
      : null;
    if (!email && !phoneNormalized) {
      return c.json(
        {
          error:
            "A valid email or Bangladeshi phone number is required.",
        },
        400,
      );
    }

    const name = asField(body.name).slice(0, 255);
    const service = asField(body.service).slice(0, 255);
    const source = asField(body.source).slice(0, 255);
    const sourcePage = asField(body.sourcePage).slice(0, 500);
    const lang = body.lang === "bn" ? "bn" : "en";

    // Metadata: caller metadata (capped at 50 keys, matching the
    // admin capture schema) with the top-level context fields
    // merged over it — Recovery reads metadata.name.
    const rawMetadata = isRecord(body.metadata) ? body.metadata : {};
    const metadata: Record<string, unknown> = {
      ...Object.fromEntries(Object.entries(rawMetadata).slice(0, 50)),
      ...(name ? { name } : {}),
      ...(service ? { service } : {}),
      ...(source ? { source } : {}),
      lang,
    };

    const db = getApiDb();
    await ensureAbandonedLifecycle(db);

    const updateExisting = async (existing: AbandonedRow) => {
      const existingMetadata = isRecord(existing.metadata)
        ? existing.metadata
        : {};
      await db
        .update(abandonedLeads)
        .set({
          email: existing.email ?? email,
          phone: existing.phone ?? phone,
          phoneNormalized:
            existing.phoneNormalized ?? phoneNormalized,
          sourcePage: sourcePage || existing.sourcePage,
          metadata: { ...existingMetadata, ...metadata },
          updatedAt: new Date(),
        })
        .where(eq(abandonedLeads.id, existing.id));
      return existing.id;
    };

    const existing = await findActiveAbandoned(
      db,
      email,
      phoneNormalized,
    );
    if (existing) {
      const id = await updateExisting(existing);
      return c.json({ id, deduped: true }, 201);
    }

    const now = new Date();
    try {
      const [inserted] = await db
        .insert(abandonedLeads)
        .values({
          email,
          phone,
          phoneNormalized,
          sourcePage: sourcePage || null,
          metadata,
          firstSeenAt: now,
          updatedAt: now,
        })
        .returning({ id: abandonedLeads.id });
      if (!inserted) {
        throw new Error("Abandoned capture insert returned no row");
      }
      return c.json({ id: inserted.id, deduped: false }, 201);
    } catch (insertErr) {
      // Unique-index race (0044 partial indexes): another capture
      // for this contact landed between lookup and insert. Re-find
      // and update instead of failing the capture.
      const raced = await findActiveAbandoned(
        db,
        email,
        phoneNormalized,
      );
      if (!raced) throw insertErr;
      const id = await updateExisting(raced);
      return c.json({ id, deduped: true }, 201);
    }
  } catch (err) {
    console.error("[Public Abandoned API] Error:", err);
    return c.json(
      { error: "Failed to capture. Please try again later." },
      500,
    );
  }
});

export default app;
