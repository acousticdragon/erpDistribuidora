ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "driver_ids" uuid[];
--> statement-breakpoint
UPDATE "users" SET "driver_ids" = ARRAY["driver_id"] WHERE "driver_id" IS NOT NULL AND "driver_ids" IS NULL;
