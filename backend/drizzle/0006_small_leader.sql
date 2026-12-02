ALTER TABLE "delivery_routes" ADD COLUMN "weekdays" integer[];
--> statement-breakpoint
UPDATE "delivery_routes" SET "weekdays" = ARRAY["weekday"] WHERE "weekday" IS NOT NULL AND "weekdays" IS NULL;
