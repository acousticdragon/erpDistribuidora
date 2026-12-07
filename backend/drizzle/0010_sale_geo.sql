ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "geo_lat" numeric(9,6);
--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "geo_lng" numeric(9,6);
