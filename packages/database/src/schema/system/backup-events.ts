import { pgTable, uuid, varchar, text, timestamp } from "drizzle-orm/pg-core";

// Backup audit log (0044, backup management).
//
// Who downloaded / deleted / manually triggered a backup, and which
// object. Dumps hold admin password hashes, user emails, lead contact
// details and integration-token hashes, so every access to one must
// leave a record — the admin Backups page shows the recent rows.
// The API auto-applies this table at runtime via
// ensureBackupEvents() in apps/api/src/lib/ensure-schema.ts (the
// same code-level auto-apply pattern as 0036–0043); this file is the
// record / source of truth, kept in sync with the ensure function.
export const backupEvents = pgTable("backup_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  actorEmail: varchar("actor_email", { length: 255 }),
  action: varchar("action", { length: 30 }),
  key: text("key"),
  createdAt: timestamp("created_at").defaultNow(),
});
