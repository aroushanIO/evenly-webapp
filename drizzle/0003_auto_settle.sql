CREATE TABLE "auto_settle_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"group_id" uuid,
	"max_amount_cents" bigint NOT NULL,
	"min_days_overdue" integer NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auto_settle_rules_amount_ck" CHECK ("auto_settle_rules"."max_amount_cents" > 0),
	CONSTRAINT "auto_settle_rules_days_ck" CHECK ("auto_settle_rules"."min_days_overdue" >= 0)
);
--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "auto_settle_rule_id" uuid;--> statement-breakpoint
ALTER TABLE "auto_settle_rules" ADD CONSTRAINT "auto_settle_rules_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_settle_rules" ADD CONSTRAINT "auto_settle_rules_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auto_settle_rules_user_idx" ON "auto_settle_rules" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_auto_settle_rule_id_auto_settle_rules_id_fk" FOREIGN KEY ("auto_settle_rule_id") REFERENCES "public"."auto_settle_rules"("id") ON DELETE no action ON UPDATE no action;