import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const cents = (name: string) => bigint(name, { mode: "number" });
/**
 * Where a row came from when it was imported from another app (e.g. "splitwise")
 * and its id there. Nothing writes these yet; they exist so a later Splitwise
 * sync can upsert groups, members, bills and settlements without a schema change.
 */
const externalRef = () => ({ externalSource: text("external_source"), externalId: text("external_id") });

/* ---------------- People & access ---------------- */

/**
 * A person. Payers verify an email/phone (verifiedAt set) to get an account.
 * Members invited by link also get a row so their tier can follow them across groups,
 * but they never need a password.
 */
export const users = pgTable(
  "users",
  {
    id: id(),
    name: text("name").notNull(),
    email: text("email"),
    phone: text("phone"),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    tier: integer("tier").notNull().default(0),
    onTimeSettlements: integer("on_time_settlements").notNull().default(0),
    isAdmin: boolean("is_admin").notNull().default(false),
    /** Where this person likes to be paid. Used only to build "Pay now" links; Evenly never moves the money. */
    venmoHandle: text("venmo_handle"),
    cashappTag: text("cashapp_tag"),
    zelleContact: text("zelle_contact"),
    /** When money usually lands, entered by the person. monthly: value = day of month (1–31). weekly: value = weekday (0 = Sunday). */
    paydayType: text("payday_type", { enum: ["monthly", "weekly"] }),
    paydayValue: integer("payday_value"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("users_email_uq").on(t.email),
    uniqueIndex("users_phone_uq").on(t.phone),
    check("users_contact_ck", sql`${t.email} is not null or ${t.phone} is not null or ${t.verifiedAt} is null`),
    check("users_tier_ck", sql`${t.tier} between 0 and 3`),
  ],
);

/** One-time sign-in codes. Only a hash of the code is stored. */
export const otpCodes = pgTable(
  "otp_codes",
  {
    id: id(),
    destination: text("destination").notNull(),
    channel: text("channel", { enum: ["email", "sms"] }).notNull(),
    codeHash: text("code_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("otp_dest_idx").on(t.destination, t.createdAt)],
);

export const sessions = pgTable("sessions", {
  id: id(),
  tokenHash: text("token_hash").notNull().unique(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
});

/* ---------------- Groups ---------------- */

export const groups = pgTable(
  "groups",
  {
    id: id(),
    name: text("name").notNull(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id),
    /** When on, who-pays-whom is the fewest payments that settle everyone (debt netting) instead of one per pair. */
    simplifyDebts: boolean("simplify_debts").notNull().default(false),
    ...externalRef(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("groups_external_uq").on(t.externalSource, t.externalId)],
);

/**
 * Someone's membership in one group. linkTokenHash is the secure personal link
 * that lets a member act without an account. payLinkSlug is the short public
 * pay-link name (givemy.cash/<slug>), which only allows paying, not viewing.
 */
export const groupMembers = pgTable(
  "group_members",
  {
    id: id(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    displayName: text("display_name").notNull(),
    role: text("role", { enum: ["owner", "member"] }).notNull().default("member"),
    status: text("status", { enum: ["invited", "active", "removed"] }).notNull().default("invited"),
    linkTokenHash: text("link_token_hash").notNull().unique(),
    payLinkSlug: text("pay_link_slug").notNull().unique(),
    approveEachCharge: boolean("approve_each_charge").notNull().default(false),
    ...externalRef(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("group_members_group_user_uq").on(t.groupId, t.userId),
    uniqueIndex("group_members_external_uq").on(t.groupId, t.externalSource, t.externalId),
  ],
);

/* ---------------- Bills ---------------- */

export const recurringBills = pgTable(
  "recurring_bills",
  {
    id: id(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id),
    title: text("title").notNull(),
    totalCents: cents("total_cents").notNull(),
    dayOfMonth: integer("day_of_month").notNull(),
    paidByMemberId: uuid("paid_by_member_id")
      .notNull()
      .references(() => groupMembers.id),
    splitMethod: text("split_method", { enum: ["equal", "exact", "percent"] }).notNull(),
    /** The split inputs, re-applied every month (member ids, exact cents or basis points). */
    splitSpec: jsonb("split_spec").notNull(),
    startsOn: date("starts_on").notNull(),
    active: boolean("active").notNull().default(true),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    check("recurring_total_ck", sql`${t.totalCents} > 0`),
    check("recurring_day_ck", sql`${t.dayOfMonth} between 1 and 28`),
  ],
);

export const bills = pgTable(
  "bills",
  {
    id: id(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id),
    title: text("title").notNull(),
    totalCents: cents("total_cents").notNull(),
    billDate: date("bill_date").notNull(),
    paidByMemberId: uuid("paid_by_member_id")
      .notNull()
      .references(() => groupMembers.id),
    splitMethod: text("split_method", { enum: ["equal", "exact", "percent"] }).notNull(),
    receiptKey: text("receipt_key"),
    recurringBillId: uuid("recurring_bill_id").references(() => recurringBills.id),
    /** "2026-11" for a recurring bill's month; makes monthly generation idempotent. */
    periodKey: text("period_key"),
    status: text("status", { enum: ["active", "voided"] }).notNull().default("active"),
    idempotencyKey: text("idempotency_key").unique(),
    ...externalRef(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("bills_external_idx").on(t.externalSource, t.externalId),
    check("bills_total_ck", sql`${t.totalCents} > 0`),
    uniqueIndex("bills_recurring_period_uq").on(t.recurringBillId, t.periodKey),
    index("bills_group_idx").on(t.groupId, t.billDate),
  ],
);

/** One person's part of a bill. Shares always add up to the bill total. */
export const billShares = pgTable(
  "bill_shares",
  {
    id: id(),
    billId: uuid("bill_id")
      .notNull()
      .references(() => bills.id),
    memberId: uuid("member_id")
      .notNull()
      .references(() => groupMembers.id),
    amountCents: cents("amount_cents").notNull(),
    percentBps: integer("percent_bps"),
    /** Phase 2 adds scheduled / disputed / charged / failed. */
    status: text("status").notNull().default("open"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("bill_shares_bill_member_uq").on(t.billId, t.memberId),
    check("bill_shares_amount_ck", sql`${t.amountCents} >= 0`),
  ],
);

/* ---------------- Ledger (append-only, double-entry) ---------------- */

/**
 * Accounts are buckets of money. Codes look like:
 *   member_receivable:<memberId>   money a member owes (asset to Evenly)
 *   member_payable:<memberId>      money Evenly owes a member who paid (liability)
 *   platform:clearing              money in transit at the payment provider
 *   platform:fee_revenue           fees Evenly earned
 *   platform:fronted               money Evenly advanced to payers
 *   platform:losses                fronted money Evenly could not collect
 */
export const ledgerAccounts = pgTable("ledger_accounts", {
  id: id(),
  code: text("code").notNull().unique(),
  type: text("type", { enum: ["asset", "liability", "revenue", "expense"] }).notNull(),
  groupId: uuid("group_id").references(() => groups.id),
  memberId: uuid("member_id").references(() => groupMembers.id),
  createdAt: createdAt(),
});

/** A journal entry. Its lines always sum to zero. Rows can never be edited or deleted. */
export const ledgerEntries = pgTable(
  "ledger_entries",
  {
    id: id(),
    kind: text("kind").notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    description: text("description").notNull(),
    refType: text("ref_type"),
    refId: uuid("ref_id"),
    groupId: uuid("group_id").references(() => groups.id),
    createdAt: createdAt(),
  },
  (t) => [index("ledger_entries_ref_idx").on(t.refType, t.refId)],
);

/** Positive amount = debit, negative = credit. */
export const ledgerLines = pgTable(
  "ledger_lines",
  {
    id: id(),
    entryId: uuid("entry_id")
      .notNull()
      .references(() => ledgerEntries.id),
    accountId: uuid("account_id")
      .notNull()
      .references(() => ledgerAccounts.id),
    amountCents: cents("amount_cents").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    check("ledger_lines_nonzero_ck", sql`${t.amountCents} <> 0`),
    index("ledger_lines_account_idx").on(t.accountId),
    index("ledger_lines_entry_idx").on(t.entryId),
  ],
);

/* ---------------- Collecting: pay requests & settlements ---------------- */

/**
 * A shareable "pay me back" link for one person in a group. The slug is the
 * public link (dropped into a group chat), so the page behind it shows only
 * first names, amounts and paid / pending.
 */
export const payRequests = pgTable(
  "pay_requests",
  {
    id: id(),
    slug: text("slug").notNull().unique(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id),
    /** Who gets paid. */
    toMemberId: uuid("to_member_id")
      .notNull()
      .references(() => groupMembers.id),
    title: text("title"),
    dueDate: date("due_date"),
    status: text("status", { enum: ["open", "closed"] }).notNull().default("open"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("pay_requests_group_idx").on(t.groupId, t.createdAt)],
);

/** Who owed what when the request was made. Paid / pending is worked out live from settlements. */
export const payRequestItems = pgTable(
  "pay_request_items",
  {
    id: id(),
    requestId: uuid("request_id")
      .notNull()
      .references(() => payRequests.id),
    memberId: uuid("member_id")
      .notNull()
      .references(() => groupMembers.id),
    amountCents: cents("amount_cents").notNull(),
  },
  (t) => [uniqueIndex("pay_request_items_uq").on(t.requestId, t.memberId), check("pay_request_items_amount_ck", sql`${t.amountCents} > 0`)],
);

/**
 * "If I owe less than $X and it's Y days overdue, settle automatically."
 * Belongs to a user; applies to one group or (groupId null) all their groups.
 */
export const autoSettleRules = pgTable(
  "auto_settle_rules",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    groupId: uuid("group_id").references(() => groups.id),
    maxAmountCents: cents("max_amount_cents").notNull(),
    minDaysOverdue: integer("min_days_overdue").notNull(),
    active: boolean("active").notNull().default(true),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("auto_settle_rules_user_idx").on(t.userId),
    check("auto_settle_rules_amount_ck", sql`${t.maxAmountCents} > 0`),
    check("auto_settle_rules_days_ck", sql`${t.minDaysOverdue} >= 0`),
  ],
);

/**
 * One member paid another back. Evenly does not move this money (yet): the row
 * records that it happened outside the app, or via a clearly labelled mock.
 * Each settlement posts one ledger entry; undoing it posts the reversal.
 */
export const settlements = pgTable(
  "settlements",
  {
    id: id(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id),
    fromMemberId: uuid("from_member_id")
      .notNull()
      .references(() => groupMembers.id),
    toMemberId: uuid("to_member_id")
      .notNull()
      .references(() => groupMembers.id),
    amountCents: cents("amount_cents").notNull(),
    method: text("method", { enum: ["venmo", "cashapp", "zelle", "cash", "other", "mock"] }).notNull().default("other"),
    /** manual = marked in the app, pay_link = marked from a shared link, auto_rule = an auto-settle rule, import = synced from elsewhere. */
    source: text("source", { enum: ["manual", "pay_link", "auto_rule", "import"] }).notNull().default("manual"),
    status: text("status", { enum: ["recorded", "undone"] }).notNull().default("recorded"),
    payRequestId: uuid("pay_request_id").references(() => payRequests.id),
    /** Set when an auto-settle rule made this payment. */
    autoSettleRuleId: uuid("auto_settle_rule_id").references(() => autoSettleRules.id),
    recordedByUserId: uuid("recorded_by_user_id").references(() => users.id),
    /** How many days the payer's oldest unpaid share had been waiting when they paid. Feeds streaks and reminder timing. */
    daysLate: integer("days_late"),
    ledgerEntryId: uuid("ledger_entry_id").references(() => ledgerEntries.id),
    idempotencyKey: text("idempotency_key").unique(),
    ...externalRef(),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    check("settlements_amount_ck", sql`${t.amountCents} > 0`),
    check("settlements_parties_ck", sql`${t.fromMemberId} <> ${t.toMemberId}`),
    index("settlements_group_idx").on(t.groupId, t.createdAt),
    uniqueIndex("settlements_external_uq").on(t.externalSource, t.externalId),
  ],
);

/**
 * Every time someone is asked to pay: a message shared to the group chat, or a
 * reminder Evenly sends (or is waiting to send at a better time). respondedAt is
 * filled in when that person next pays, which is how Evenly learns what works.
 */
export const nudges = pgTable(
  "nudges",
  {
    id: id(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id),
    /** Who is being asked to pay. */
    memberId: uuid("member_id")
      .notNull()
      .references(() => groupMembers.id),
    payRequestId: uuid("pay_request_id").references(() => payRequests.id),
    channel: text("channel", { enum: ["share", "email", "sms"] }).notNull(),
    status: text("status", { enum: ["scheduled", "sent", "skipped"] }).notNull(),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("nudges_member_idx").on(t.memberId, t.createdAt), index("nudges_due_idx").on(t.status, t.scheduledFor)],
);

/* ---------------- Notifications outbox ---------------- */

/** Every message Evenly sends, kept for the activity log and the dev outbox. */
export const outbox = pgTable("outbox", {
  id: id(),
  channel: text("channel", { enum: ["email", "sms"] }).notNull(),
  destination: text("destination").notNull(),
  template: text("template").notNull(),
  subject: text("subject"),
  body: text("body").notNull(),
  status: text("status", { enum: ["queued", "sent", "failed"] }).notNull().default("queued"),
  provider: text("provider").notNull(),
  createdAt: createdAt(),
});
