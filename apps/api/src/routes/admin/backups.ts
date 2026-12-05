// Backup management — Hono routes (mounted at /api/admin/backups,
// see routes/admin/index.ts).
//
// What exists underneath: the daily DB backup (GitHub Actions
// `backup-db.yml`, pg_dump → private R2 `portfolio-v3-backups`) and
// the weekly media sync (`backup-media.yml`, R2 → R2). These routes
// are the management layer over that bucket: list, download, delete,
// manual trigger, config inventory, and the audit log.
//
// Security — read this before touching these routes:
// - Super_admin ONLY. Dumps hold admin password hashes, user emails,
//   lead contact details and integration-token hashes. The role check
//   is authorizeByEmailNeon (same as the media download guard).
// - Download streams the object through the Worker. NEVER a public
//   URL, NEVER via the public media bucket, and NEVER a presigned URL
//   (one would outlive the session). The admin proxy streams the body
//   through, so the file never lands in a public location.
// - Every download / delete / trigger is written to `backup_events`
//   (actor email + action + key). The write is best-effort: a failed
//   audit insert never fails the operation itself, it is logged.
// - Delete refuses when the key is the only remaining DB dump (fail
//   closed — deleting the last backup must be impossible from the UI).
// - Keys are validated against `backups/(db|media)/...` — nothing
//   outside the backup prefixes can be listed, downloaded or deleted
//   through here, so a crafted key cannot reach media objects.
// - The manual trigger needs a fine-grained PAT as Worker secret
//   `GH_BACKUP_DISPATCH_TOKEN` (actions:write, this repo only). When
//   it is absent the route answers 503 with the Actions URL and the
//   UI links out instead of failing silently. The token is never
//   logged and never appears in any response.
// - Rate limits (5 / 10 min / IP, per-isolate like the public
//   limiter in lib/rate-limit.ts) sit on download + trigger only;
//   list/config/audit are authenticated, low-volume reads.
//
// R2 access reuses the media pattern (S3 SDK, c.env first,
// process.env fallback) but with its OWN client and bucket: the
// media bucket is public and must never hold dumps, so the backup
// bucket is `R2_BACKUP_BUCKET` (default `portfolio-v3-backups`) and
// the credentials may be overridden with
// `R2_BACKUP_ACCESS_KEY_ID` / `R2_BACKUP_SECRET_ACCESS_KEY` when the
// media token is not scoped to the backups bucket. No R2 binding in
// wrangler.jsonc is needed — the S3-SDK path is the established one.
//
// Env: R2_ENDPOINT / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY /
// R2_BUCKET (media, for the config inventory) / R2_BACKUP_BUCKET /
// R2_BACKUP_ACCESS_KEY_ID / R2_BACKUP_SECRET_ACCESS_KEY /
// GH_BACKUP_DISPATCH_TOKEN. DATABASE_URL / BETTER_AUTH_SECRET are
// needed by requireAuth, as on every other admin route.
import { Hono } from "hono";
import type { Context } from "hono";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import { desc, sql } from "drizzle-orm";
import { backupEvents } from "@repo/database/schema";
import { getApiDb } from "../../db";
import { requireAuth } from "../../lib/admin-auth";
import { ensureBackupEvents } from "../../lib/ensure-schema";
import { createRateLimiter } from "../../lib/rate-limit";
import {
  ForbiddenError,
  UnauthorizedError,
  authorizeByEmailNeon,
} from "./media/helpers";

type Env = {
  Bindings: {
    DATABASE_URL?: string;
    BETTER_AUTH_SECRET?: string;
    R2_ENDPOINT?: string;
    R2_ACCESS_KEY_ID?: string;
    R2_SECRET_ACCESS_KEY?: string;
    R2_BUCKET?: string;
    R2_BACKUP_BUCKET?: string;
    R2_BACKUP_ACCESS_KEY_ID?: string;
    R2_BACKUP_SECRET_ACCESS_KEY?: string;
    GH_BACKUP_DISPATCH_TOKEN?: string;
  };
};

const app = new Hono<Env>();

const BACKUP_BUCKET_DEFAULT = "portfolio-v3-backups";
const MEDIA_BUCKET_DEFAULT = "portfolio-v3-media";
const DB_PREFIX = "backups/db/";
const MEDIA_PREFIX = "backups/media/";
const RETENTION_DAYS = 30;
// A DB dump older than this (GitHub's scheduler has landed up to
// ~24h late) counts as stale on the Backups page.
const STALE_AFTER_MS = 36 * 60 * 60 * 1000;
const REPO = "MahmudulHasanRiaz/Portfolio-V3";
const ACTIONS_URL = `https://github.com/${REPO}/actions/workflows/backup-db.yml`;
const MAX_LISTED = 2000;

export interface BackupItem {
  key: string;
  type: "db" | "media";
  size: number;
  lastModified: string | null;
}

function envValue(c: Context<Env>, name: keyof Env["Bindings"]): string {
  return (c.env?.[name] as string | undefined) ?? process.env[name] ?? "";
}

// ─── R2 (backup bucket; own lazy client, NOT the media singleton) ───

let backupS3: S3Client | null = null;
let backupBucketName = "";

function getBackupS3(c: Context<Env>): { client: S3Client; bucket: string } {
  if (backupS3) return { client: backupS3, bucket: backupBucketName };
  const endpoint = envValue(c, "R2_ENDPOINT");
  const accessKeyId =
    envValue(c, "R2_BACKUP_ACCESS_KEY_ID") || envValue(c, "R2_ACCESS_KEY_ID");
  const secretAccessKey =
    envValue(c, "R2_BACKUP_SECRET_ACCESS_KEY") ||
    envValue(c, "R2_SECRET_ACCESS_KEY");
  if (!endpoint || !accessKeyId || !secretAccessKey) {
    throw new Error(
      "Backup storage is not configured on the API worker.",
    );
  }
  backupBucketName =
    envValue(c, "R2_BACKUP_BUCKET") || BACKUP_BUCKET_DEFAULT;
  backupS3 = new S3Client({
    region: "auto",
    endpoint,
    credentials: { accessKeyId, secretAccessKey },
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
  });
  return { client: backupS3, bucket: backupBucketName };
}

// ─── Auth + key validation ─────────────────────────────────────────────

async function requireSuperAdmin(c: Context<Env>): Promise<string> {
  const user = await requireAuth(c);
  if (!user || !user.email) {
    throw new UnauthorizedError("Unauthorized");
  }
  await authorizeByEmailNeon(user.email, "super_admin");
  return user.email;
}

function isValidBackupKey(key: string): key is string {
  if (!key.startsWith("backups/db/") && !key.startsWith("backups/media/")) {
    return false;
  }
  if (key.endsWith("/")) return false;
  // No traversal, no empty segments, printable ASCII only.
  if (key.split("/").some((part) => part === "" || part === "." || part === "..")) {
    return false;
  }
  return /^[\x20-\x7e]+$/.test(key);
}

function backupType(key: string): "db" | "media" {
  return key.startsWith(DB_PREFIX) ? "db" : "media";
}

function baseName(key: string): string {
  return key.slice(key.lastIndexOf("/") + 1) || "backup";
}

function safeFilename(name: string): string {
  const base = name
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  return base || "backup";
}

function nextDbBackupAt(now: Date): string {
  // Daily 21:00 UTC (= 03:00 Asia/Dhaka).
  const next = new Date(now);
  next.setUTCHours(21, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString();
}

async function logEvent(
  actorEmail: string,
  action: string,
  key: string,
): Promise<void> {
  try {
    const db = getApiDb();
    await ensureBackupEvents(db);
    await db
      .insert(backupEvents)
      .values({ actorEmail, action, key });
  } catch (err) {
    // Audit must never fail the operation it records.
    console.error("[Admin Backups API] Audit log failed:", err);
  }
}

async function listBackups(
  c: Context<Env>,
): Promise<BackupItem[]> {
  const { client, bucket } = getBackupS3(c);
  const items: BackupItem[] = [];
  let continuationToken: string | undefined;
  do {
    const res = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: "backups/",
        MaxKeys: 1000,
        ContinuationToken: continuationToken,
      }),
    );
    for (const obj of res.Contents ?? []) {
      if (!obj.Key || obj.Key.endsWith("/")) continue;
      if (!isValidBackupKey(obj.Key)) continue;
      items.push({
        key: obj.Key,
        type: backupType(obj.Key),
        size: obj.Size ?? 0,
        lastModified: obj.LastModified
          ? obj.LastModified.toISOString()
          : null,
      });
    }
    continuationToken = res.IsTruncated
      ? res.NextContinuationToken
      : undefined;
  } while (continuationToken && items.length < MAX_LISTED);
  items.sort((a, b) =>
    (b.lastModified ?? "").localeCompare(a.lastModified ?? ""),
  );
  return items.slice(0, MAX_LISTED);
}

function handleError(err: unknown, fallback: string) {
  if (err instanceof UnauthorizedError) {
    return { status: 401 as const, body: { error: err.message } };
  }
  if (err instanceof ForbiddenError) {
    return { status: 403 as const, body: { error: err.message } };
  }
  console.error("[Admin Backups API] Error:", err);
  return { status: 500 as const, body: { error: fallback } };
}

// ─── Rate limits (download + trigger only) ─────────────────────────────

const downloadLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 5,
  message: "Too many backup downloads. Please try again later.",
});
const triggerLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 5,
  message: "Too many manual backup requests. Please try again later.",
});

// ─── Routes ────────────────────────────────────────────────────────────

// GET / — list + status. The newest R2 object is the source of truth
// for staleness (no GitHub API call from the browser needed).
app.get("/", async (c) => {
  try {
    await requireSuperAdmin(c);
    let backups: BackupItem[];
    try {
      backups = await listBackups(c);
    } catch (err) {
      // The R2 token may be scoped to the media bucket only — say so
      // plainly instead of a bare 500, so the admin knows the fix
      // (widen the token scope in Cloudflare, or set separate
      // R2_BACKUP_* Worker secrets).
      console.error("[Admin Backups API] R2 list failed:", err);
      return c.json(
        {
          error:
            "Backup storage is not reachable with the API worker's R2 credentials — check that the token covers the portfolio-v3-backups bucket.",
        },
        502,
      );
    }
    const dbBackups = backups.filter((b) => b.type === "db");
    const mediaBackups = backups.filter((b) => b.type === "media");
    const lastDb = dbBackups[0]?.lastModified ?? null;
    const lastMedia = mediaBackups[0]?.lastModified ?? null;
    const now = new Date();
    const stale =
      !lastDb || now.getTime() - new Date(lastDb).getTime() > STALE_AFTER_MS;
    return c.json({
      success: true,
      backups,
      status: {
        lastDbBackupAt: lastDb,
        lastMediaBackupAt: lastMedia,
        nextScheduledDbAt: nextDbBackupAt(now),
        stale,
        retentionDays: RETENTION_DAYS,
        dbCount: dbBackups.length,
        mediaCount: mediaBackups.length,
      },
      actionsUrl: ACTIONS_URL,
    });
  } catch (err) {
    const { status, body } = handleError(err, "Failed to list backups");
    return c.json(body, status);
  }
});

// GET /config — non-secret config inventory (what is backed up, on
// what schedule, with what retention). Worker secrets are NEVER in it.
app.get("/config", async (c) => {
  try {
    await requireSuperAdmin(c);
    const { bucket } = getBackupS3(c);
    let tableCount: number | null = null;
    try {
      const db = getApiDb();
      const result = (await db.execute(
        sql`SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema = 'public'`,
      )) as unknown as { rows?: Array<{ count: number }> };
      tableCount = result.rows?.[0]?.count ?? null;
    } catch {
      // A table count is nice-to-have; never fail the inventory for it.
      tableCount = null;
    }
    return c.json({
      success: true,
      config: {
        buckets: {
          backups: bucket,
          media:
            envValue(c, "R2_BUCKET") || MEDIA_BUCKET_DEFAULT,
        },
        database: {
          schedule: "0 21 * * *",
          scheduleNote: "Daily 21:00 UTC = 03:00 Asia/Dhaka",
          retentionDays: RETENTION_DAYS,
          prefix: DB_PREFIX,
          format: "pg_dump -Fc -Z9 --no-owner --no-acl",
          workflow: "backup-db.yml",
        },
        media: {
          schedule: "0 21 * * 0",
          scheduleNote: "Weekly, Sunday 21:00 UTC",
          prefix: MEDIA_PREFIX,
          mode: "Mirror sync (aws s3 sync --delete): files deleted from media are deleted from the backup too",
          workflow: "backup-media.yml",
        },
        tables: tableCount,
        actionsUrl: ACTIONS_URL,
        note: "Code lives in git; Worker secrets stay in the Cloudflare dashboard and are never copied here.",
      },
    });
  } catch (err) {
    const { status, body } = handleError(err, "Failed to load backup config");
    return c.json(body, status);
  }
});

// GET /audit — recent backup events (who did what, to which object).
app.get("/audit", async (c) => {
  try {
    await requireSuperAdmin(c);
    const db = getApiDb();
    await ensureBackupEvents(db);
    const rows = await db
      .select()
      .from(backupEvents)
      .orderBy(desc(backupEvents.createdAt))
      .limit(50);
    return c.json({ success: true, events: rows });
  } catch (err) {
    const { status, body } = handleError(err, "Failed to load audit log");
    return c.json(body, status);
  }
});

// GET /download?key=backups/db/... — stream the object as an
// attachment. The key travels as a query param (it contains slashes,
// which a :param segment cannot carry).
app.get("/download", downloadLimiter, async (c) => {
  try {
    const actorEmail = await requireSuperAdmin(c);
    const key = c.req.query("key") ?? "";
    if (!isValidBackupKey(key)) {
      return c.json({ error: "Invalid backup key" }, 400);
    }
    const { client, bucket } = getBackupS3(c);
    let obj;
    try {
      obj = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: key }),
      );
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      if (name === "NoSuchKey" || name === "NotFound") {
        return c.json({ error: "Backup not found" }, 404);
      }
      console.error("[Admin Backups API] R2 download failed:", err);
      return c.json({ error: "Failed to fetch backup from storage" }, 502);
    }
    if (!obj.Body) {
      return c.json({ error: "Failed to fetch backup from storage" }, 502);
    }
    await logEvent(actorEmail, "download", key);
    const filename = safeFilename(baseName(key));
    const headers = new Headers();
    headers.set(
      "Content-Type",
      obj.ContentType || "application/octet-stream",
    );
    headers.set(
      "Content-Disposition",
      `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    );
    if (obj.ContentLength !== undefined) {
      headers.set("Content-Length", String(obj.ContentLength));
    }
    return new Response(obj.Body as ReadableStream, {
      status: 200,
      headers,
    });
  } catch (err) {
    const { status, body } = handleError(err, "Download failed");
    return c.json(body, status);
  }
});

// DELETE /?key=backups/db/... — delete one backup. Refuses when it is
// the only remaining DB dump.
app.delete("/", async (c) => {
  try {
    const actorEmail = await requireSuperAdmin(c);
    const key = c.req.query("key") ?? "";
    if (!isValidBackupKey(key)) {
      return c.json({ error: "Invalid backup key" }, 400);
    }
    const backups = await listBackups(c);
    if (!backups.some((b) => b.key === key)) {
      return c.json({ error: "Backup not found" }, 404);
    }
    if (backupType(key) === "db") {
      const dbCount = backups.filter((b) => b.type === "db").length;
      if (dbCount <= 1) {
        return c.json(
          {
            error:
              "Refusing to delete the only remaining database backup.",
          },
          409,
        );
      }
    }
    const { client, bucket } = getBackupS3(c);
    await client.send(
      new DeleteObjectCommand({ Bucket: bucket, Key: key }),
    );
    await logEvent(actorEmail, "delete", key);
    return c.json({ success: true, deleted: key });
  } catch (err) {
    const { status, body } = handleError(err, "Delete failed");
    return c.json(body, status);
  }
});

// POST /trigger — dispatch a manual backup run on GitHub Actions.
// Body: { workflow?: "backup-db" | "backup-media" } (default
// "backup-db"). Without GH_BACKUP_DISPATCH_TOKEN this answers 503
// with the Actions URL so the UI can link out instead.
app.post("/trigger", triggerLimiter, async (c) => {
  try {
    const actorEmail = await requireSuperAdmin(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      workflow?: string;
    };
    const workflow = body.workflow === "backup-media" ? "backup-media" : "backup-db";
    const file = workflow === "backup-media" ? "backup-media.yml" : "backup-db.yml";
    const token = envValue(c, "GH_BACKUP_DISPATCH_TOKEN");
    if (!token) {
      return c.json(
        {
          error:
            "Manual backup needs a GitHub token (GH_BACKUP_DISPATCH_TOKEN) on the API worker — run it from GitHub Actions instead.",
          actionsUrl: `https://github.com/${REPO}/actions/workflows/${file}`,
        },
        503,
      );
    }
    const res = await fetch(
      `https://api.github.com/repos/${REPO}/actions/workflows/${file}/dispatches`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ref: "main" }),
      },
    );
    if (!res.ok) {
      // 422 = the workflow file is not in the repo yet (backup-media
      // is uploaded via the web UI after the PR merges).
      if (res.status === 422 && workflow === "backup-media") {
        return c.json(
          {
            error:
              "The backup-media workflow is not in the repository yet — upload .github/workflows/backup-media.yml via the GitHub web UI first.",
          },
          502,
        );
      }
      console.error(
        "[Admin Backups API] GitHub dispatch failed:",
        res.status,
      );
      return c.json(
        { error: "Failed to trigger the backup workflow." },
        502,
      );
    }
    await logEvent(actorEmail, "trigger", `workflow:${file}`);
    return c.json({
      success: true,
      workflow,
      actionsUrl: `https://github.com/${REPO}/actions/workflows/${file}`,
    });
  } catch (err) {
    const { status, body } = handleError(err, "Trigger failed");
    return c.json(body, status);
  }
});

export default app;
