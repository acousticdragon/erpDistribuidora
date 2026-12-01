CREATE TABLE IF NOT EXISTS "field_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"run_id" uuid,
	"kind" text NOT NULL,
	"customer_id" uuid,
	"sale_id" uuid,
	"payment_id" uuid,
	"stop_id" uuid,
	"amount" numeric(14, 2),
	"method" text,
	"result" text,
	"note" text,
	"lat" numeric(9, 6),
	"lng" numeric(9, 6),
	"accuracy" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"client_request_id" text,
	CONSTRAINT "field_events_client_request_id_unique" UNIQUE("client_request_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "location_pings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"run_id" uuid,
	"lat" numeric(9, 6) NOT NULL,
	"lng" numeric(9, 6) NOT NULL,
	"accuracy" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "route_customers" (
	"route_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "route_customers_route_id_customer_id_pk" PRIMARY KEY("route_id","customer_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "run_settlements" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"expected_cash" numeric(14, 2) NOT NULL,
	"expected_transfer" numeric(14, 2) DEFAULT '0' NOT NULL,
	"expected_other" numeric(14, 2) DEFAULT '0' NOT NULL,
	"counted_cash" numeric(14, 2) NOT NULL,
	"counted_other" numeric(14, 2) DEFAULT '0' NOT NULL,
	"difference" numeric(14, 2) NOT NULL,
	"note" text,
	"settled_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "delivery_routes" ADD COLUMN "kind" text DEFAULT 'REPARTO' NOT NULL;--> statement-breakpoint
ALTER TABLE "delivery_routes" ADD COLUMN "weekday" integer;--> statement-breakpoint
ALTER TABLE "delivery_routes" ADD COLUMN "default_user_id" uuid;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "field_events" ADD CONSTRAINT "field_events_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "field_events" ADD CONSTRAINT "field_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "field_events" ADD CONSTRAINT "field_events_run_id_delivery_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."delivery_runs"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "field_events" ADD CONSTRAINT "field_events_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "location_pings" ADD CONSTRAINT "location_pings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "location_pings" ADD CONSTRAINT "location_pings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "route_customers" ADD CONSTRAINT "route_customers_route_id_delivery_routes_id_fk" FOREIGN KEY ("route_id") REFERENCES "public"."delivery_routes"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "route_customers" ADD CONSTRAINT "route_customers_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "run_settlements" ADD CONSTRAINT "run_settlements_run_id_delivery_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."delivery_runs"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "run_settlements" ADD CONSTRAINT "run_settlements_settled_by_id_users_id_fk" FOREIGN KEY ("settled_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "field_events_run" ON "field_events" USING btree ("run_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "field_events_user" ON "field_events" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pings_user_at" ON "location_pings" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pings_run" ON "location_pings" USING btree ("run_id","created_at");--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "delivery_routes" ADD CONSTRAINT "delivery_routes_default_user_id_users_id_fk" FOREIGN KEY ("default_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

--> statement-breakpoint
INSERT INTO "route_customers" ("route_id", "customer_id", "position") SELECT "delivery_route_id", "id", 0 FROM "customers" WHERE "delivery_route_id" IS NOT NULL ON CONFLICT DO NOTHING;
