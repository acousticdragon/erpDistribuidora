CREATE TABLE IF NOT EXISTS "seller_goals" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL REFERENCES "companies"("id"),
  "user_id" uuid NOT NULL REFERENCES "users"("id"),
  "month" text NOT NULL,
  "target_amount" numeric(14,2) NOT NULL DEFAULT 0,
  "commission_pct" numeric(5,2) NOT NULL DEFAULT 0,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seller_goals_user_month" ON "seller_goals" ("user_id", "month");
