-- Backup audit log (0044).
--
-- `backup_events` records who downloaded / deleted / manually
-- triggered a backup, and which object (see
-- packages/database/src/schema/system/backup-events.ts). Dumps hold
-- admin password hashes, user emails, lead contact details and
-- integration-token hashes, so every access to one must leave a
-- record — the admin Backups page shows the recent rows.
-- Re-runnable (IF NOT EXISTS) and additive only. The API
-- auto-applies this at runtime via ensureBackupEvents() in
-- apps/api/src/lib/ensure-schema.ts (the same code-level auto-apply
-- pattern as 0036–0043) — this file is the record / source of truth,
-- kept in sync with the ensure function.
CREATE TABLE IF NOT EXISTS "backup_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "actor_email" varchar(255),
  "action" varchar(30),
  "key" text,
  "created_at" timestamp with time zone DEFAULT now()
);
