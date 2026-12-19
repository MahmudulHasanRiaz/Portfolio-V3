-- 0045 Batch A lead path (2026-12-06)
--
-- Abandoned-lead lifecycle (status / converted_lead_id /
-- phone_normalized / first_seen_at / updated_at) + dedupe +
-- unique partial indexes, so the public capture endpoint keeps
-- exactly one active row per contact and convert-on-submit can
-- retire it. Plus two guarded data fixes (WhatsApp number,
-- profile email fill-empty). The matching ensure
-- (ensureAbandonedLifecycle) creates the columns ahead of this
-- migration if code lands first; everything here is idempotent.

ALTER TABLE "abandoned_leads" ADD COLUMN IF NOT EXISTS "status" text;
ALTER TABLE "abandoned_leads" ADD COLUMN IF NOT EXISTS "converted_lead_id" uuid REFERENCES "leads"("id") ON DELETE SET NULL;
ALTER TABLE "abandoned_leads" ADD COLUMN IF NOT EXISTS "phone_normalized" text;
ALTER TABLE "abandoned_leads" ADD COLUMN IF NOT EXISTS "first_seen_at" timestamp with time zone;
ALTER TABLE "abandoned_leads" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone;

-- Backfill phone_normalized: digits-only 8801XXXXXXXXX, mirroring
-- normalizeBdPhoneDigits (apps/api/src/lib/side-effects.ts).
-- Unparseable legacy values stay NULL (they simply never match on
-- phone; email matching still covers them).
UPDATE "abandoned_leads"
SET "phone_normalized" = CASE
  WHEN regexp_replace(coalesce("phone", ''), '\D', '', 'g') ~ '^8801[0-9]{9}$'
    THEN regexp_replace("phone", '\D', '', 'g')
  WHEN regexp_replace(coalesce("phone", ''), '\D', '', 'g') ~ '^01[0-9]{9}$'
    THEN '88' || regexp_replace("phone", '\D', '', 'g')
  ELSE NULL
END
WHERE "phone" IS NOT NULL AND "phone_normalized" IS NULL;

-- Backfill lifecycle timestamps from the original capture time.
UPDATE "abandoned_leads" SET "first_seen_at" = "captured_at" WHERE "first_seen_at" IS NULL;
UPDATE "abandoned_leads" SET "updated_at" = "captured_at" WHERE "updated_at" IS NULL;

-- Dedupe active rows: keep the latest capture per contact.
-- Email first (lower(email)), then phone_normalized. Converted
-- rows are history and are never deduped away.
DELETE FROM "abandoned_leads" a
USING "abandoned_leads" b
WHERE a."id" <> b."id"
  AND a."email" IS NOT NULL AND b."email" IS NOT NULL
  AND lower(a."email") = lower(b."email")
  AND (a."status" IS NULL OR a."status" = 'abandoned')
  AND (b."status" IS NULL OR b."status" = 'abandoned')
  AND (a."captured_at" < b."captured_at"
       OR (a."captured_at" = b."captured_at" AND a."id" < b."id"));

DELETE FROM "abandoned_leads" a
USING "abandoned_leads" b
WHERE a."id" <> b."id"
  AND a."phone_normalized" IS NOT NULL AND b."phone_normalized" IS NOT NULL
  AND a."phone_normalized" = b."phone_normalized"
  AND (a."status" IS NULL OR a."status" = 'abandoned')
  AND (b."status" IS NULL OR b."status" = 'abandoned')
  AND (a."captured_at" < b."captured_at"
       OR (a."captured_at" = b."captured_at" AND a."id" < b."id"));

-- One active capture per contact, enforced at the database.
CREATE UNIQUE INDEX IF NOT EXISTS "abandoned_leads_active_email_key"
  ON "abandoned_leads" (lower("email"))
  WHERE "email" IS NOT NULL AND ("status" IS NULL OR "status" = 'abandoned');

CREATE UNIQUE INDEX IF NOT EXISTS "abandoned_leads_active_phone_key"
  ON "abandoned_leads" ("phone_normalized")
  WHERE "phone_normalized" IS NOT NULL AND ("status" IS NULL OR "status" = 'abandoned');

-- WhatsApp guard: the wrong number (8801777888228) must never
-- resurface. Correct number confirmed by the owner 2026-12-06.
UPDATE "platforms"
SET "url" = 'https://wa.me/8801601701567'
WHERE "url" LIKE '%8801777888228%';

-- Profile email single source: fill only where empty, never
-- overwrite an admin-entered address.
UPDATE "person_profiles"
SET "email" = 'hello@riaz.com.bd'
WHERE "email" IS NULL OR btrim("email") = '';
