ALTER TABLE "delivery_routes" ADD COLUMN IF NOT EXISTS "user_ids" uuid[];
--> statement-breakpoint
UPDATE "delivery_routes" SET "user_ids" = ARRAY["default_user_id"] WHERE "default_user_id" IS NOT NULL AND "user_ids" IS NULL;
--> statement-breakpoint
DROP INDEX IF EXISTS "runs_route_date";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "runs_route_date_driver" ON "delivery_runs" ("route_id", "date", (coalesce("driver_id", '00000000-0000-0000-0000-000000000000'::uuid)));
