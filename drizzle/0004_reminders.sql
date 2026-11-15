CREATE TABLE "nudges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"pay_request_id" uuid,
	"channel" text NOT NULL,
	"status" text NOT NULL,
	"scheduled_for" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"responded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "days_late" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "payday_type" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "payday_value" integer;--> statement-breakpoint
ALTER TABLE "nudges" ADD CONSTRAINT "nudges_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nudges" ADD CONSTRAINT "nudges_member_id_group_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."group_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nudges" ADD CONSTRAINT "nudges_pay_request_id_pay_requests_id_fk" FOREIGN KEY ("pay_request_id") REFERENCES "public"."pay_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "nudges_member_idx" ON "nudges" USING btree ("member_id","created_at");--> statement-breakpoint
CREATE INDEX "nudges_due_idx" ON "nudges" USING btree ("status","scheduled_for");