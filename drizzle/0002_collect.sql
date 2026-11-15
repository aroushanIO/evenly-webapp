CREATE TABLE "pay_request_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"amount_cents" bigint NOT NULL,
	CONSTRAINT "pay_request_items_amount_ck" CHECK ("pay_request_items"."amount_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "pay_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"group_id" uuid NOT NULL,
	"to_member_id" uuid NOT NULL,
	"title" text,
	"due_date" date,
	"status" text DEFAULT 'open' NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pay_requests_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"from_member_id" uuid NOT NULL,
	"to_member_id" uuid NOT NULL,
	"amount_cents" bigint NOT NULL,
	"method" text DEFAULT 'other' NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"status" text DEFAULT 'recorded' NOT NULL,
	"pay_request_id" uuid,
	"recorded_by_user_id" uuid,
	"ledger_entry_id" uuid,
	"idempotency_key" text,
	"external_source" text,
	"external_id" text,
	"undone_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settlements_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "settlements_amount_ck" CHECK ("settlements"."amount_cents" > 0),
	CONSTRAINT "settlements_parties_ck" CHECK ("settlements"."from_member_id" <> "settlements"."to_member_id")
);
--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "external_source" text;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "group_members" ADD COLUMN "external_source" text;--> statement-breakpoint
ALTER TABLE "group_members" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN "external_source" text;--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "venmo_handle" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "cashapp_tag" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "zelle_contact" text;--> statement-breakpoint
ALTER TABLE "pay_request_items" ADD CONSTRAINT "pay_request_items_request_id_pay_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."pay_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_request_items" ADD CONSTRAINT "pay_request_items_member_id_group_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."group_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_requests" ADD CONSTRAINT "pay_requests_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_requests" ADD CONSTRAINT "pay_requests_to_member_id_group_members_id_fk" FOREIGN KEY ("to_member_id") REFERENCES "public"."group_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_requests" ADD CONSTRAINT "pay_requests_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_from_member_id_group_members_id_fk" FOREIGN KEY ("from_member_id") REFERENCES "public"."group_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_to_member_id_group_members_id_fk" FOREIGN KEY ("to_member_id") REFERENCES "public"."group_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_pay_request_id_pay_requests_id_fk" FOREIGN KEY ("pay_request_id") REFERENCES "public"."pay_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_recorded_by_user_id_users_id_fk" FOREIGN KEY ("recorded_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_ledger_entry_id_ledger_entries_id_fk" FOREIGN KEY ("ledger_entry_id") REFERENCES "public"."ledger_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pay_request_items_uq" ON "pay_request_items" USING btree ("request_id","member_id");--> statement-breakpoint
CREATE INDEX "pay_requests_group_idx" ON "pay_requests" USING btree ("group_id","created_at");--> statement-breakpoint
CREATE INDEX "settlements_group_idx" ON "settlements" USING btree ("group_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "settlements_external_uq" ON "settlements" USING btree ("external_source","external_id");--> statement-breakpoint
CREATE INDEX "bills_external_idx" ON "bills" USING btree ("external_source","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "group_members_external_uq" ON "group_members" USING btree ("group_id","external_source","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "groups_external_uq" ON "groups" USING btree ("external_source","external_id");