import { pgTable, uuid, varchar, text, jsonb, timestamp } from "drizzle-orm/pg-core";
import { leads } from "./leads";

// Abandoned-lead captures (valid email OR valid BD phone typed into
// the contact form without submitting). Lifecycle (0044): a capture
// starts active (status NULL or 'abandoned' — NULL covers rows from
// before the lifecycle columns existed); when the same contact
// submits the form, the row is marked 'converted' with
// converted_lead_id pointing at the created lead, so the Recovery
// queue shows only genuine non-converters. phone_normalized holds
// the digits-only BD form (8801XXXXXXXXX) the dedupe matches on;
// email dedupe matches on lower(email). The unique partial indexes
// enforcing one active row per contact live in
// drizzle/0045_batch_a_lead_path.sql (SQL-only, like the other
// hand-written indexes).
export const abandonedLeads = pgTable("abandoned_leads", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: varchar("email", { length: 255 }),
  phone: varchar("phone", { length: 50 }),
  phoneNormalized: text("phone_normalized"),
  sourcePage: text("source_page"),
  metadata: jsonb("metadata"),
  status: text("status"),
  convertedLeadId: uuid("converted_lead_id").references(() => leads.id, {
    onDelete: "set null",
  }),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
  capturedAt: timestamp("captured_at", { withTimezone: true }).defaultNow(),
});
