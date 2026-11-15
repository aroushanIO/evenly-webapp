import { and, eq, inArray, isNotNull, lte, ne } from "drizzle-orm";
import { config } from "@/config";
import type { DB } from "@/db/client";
import { groupMembers, nudges, settlements, users } from "@/db/schema";
import { todayISO, weekdayOf, zonedDateTime } from "@/lib/dates";
import { combineSuggestions, suggestNudge, type NudgeSuggestion, type Payday } from "@/lib/nudgeTiming";
import { buildPayMessage } from "@/lib/payMessage";
import { behaviorStats, reliabilityLabel, reliabilityScore, type BehaviorStats, type NudgeRecord, type PaymentRecord } from "@/lib/reliability";
import type { Notifier } from "@/providers/types";
import { NotAllowedError, UserError } from "./errors";
import { requireMembership } from "./groups";
import { payRequestById, type PayRequestView } from "./payRequests";

export function paydayOf(u: { paydayType: "monthly" | "weekly" | null; paydayValue: number | null }): Payday {
  if (u.paydayType === "monthly" && u.paydayValue) return { type: "monthly", day: u.paydayValue };
  if (u.paydayType === "weekly" && u.paydayValue != null) return { type: "weekly", weekday: u.paydayValue };
  return null;
}

export async function savePayday(db: DB, userId: string, input: { type: string; value: number }) {
  if (!input.type) {
    await db.update(users).set({ paydayType: null, paydayValue: null }).where(eq(users.id, userId));
    return null;
  }
  const ok = (input.type === "monthly" && Number.isInteger(input.value) && input.value >= 1 && input.value <= 31) || (input.type === "weekly" && Number.isInteger(input.value) && input.value >= 0 && input.value <= 6);
  if (!ok) throw new UserError(input.type === "monthly" ? "Pick a day between 1 and 31" : "Pick a day of the week");
  await db.update(users).set({ paydayType: input.type as "monthly" | "weekly", paydayValue: input.value }).where(eq(users.id, userId));
  return paydayOf({ paydayType: input.type as "monthly" | "weekly", paydayValue: input.value });
}

export type MemberBehavior = { stats: BehaviorStats; score: number | null; label: string; payday: Payday; paymentWeekdays: number[] };

/**
 * What Evenly remembers about how these people pay, across all their groups:
 * lateness, streaks and how they respond to being asked. Auto-settle rule
 * payments are left out — a rule firing says nothing about the person's habits.
 */
export async function behaviorForUsers(db: DB, userIds: string[], now = new Date()): Promise<Map<string, MemberBehavior>> {
  const out = new Map<string, MemberBehavior>();
  if (userIds.length === 0) return out;
  const [people, paid, asked] = await Promise.all([
    db.select({ id: users.id, paydayType: users.paydayType, paydayValue: users.paydayValue }).from(users).where(inArray(users.id, userIds)),
    db
      .select({ userId: groupMembers.userId, daysLate: settlements.daysLate, at: settlements.createdAt })
      .from(settlements)
      .innerJoin(groupMembers, eq(groupMembers.id, settlements.fromMemberId))
      .where(and(inArray(groupMembers.userId, userIds), eq(settlements.status, "recorded"), ne(settlements.source, "auto_rule"))),
    db
      .select({ userId: groupMembers.userId, sentAt: nudges.sentAt, respondedAt: nudges.respondedAt })
      .from(nudges)
      .innerJoin(groupMembers, eq(groupMembers.id, nudges.memberId))
      .where(and(inArray(groupMembers.userId, userIds), eq(nudges.status, "sent"), isNotNull(nudges.sentAt))),
  ]);
  for (const u of people) {
    const payments: PaymentRecord[] = paid.filter((p) => p.userId === u.id);
    const nudgeRecords: NudgeRecord[] = asked.filter((n) => n.userId === u.id).map((n) => ({ sentAt: n.sentAt!, respondedAt: n.respondedAt }));
    const stats = behaviorStats(payments, nudgeRecords, { graceDays: config.settle.onTimeGraceDays, responseWindowHours: config.reminders.responseWindowHours }, now);
    const score = reliabilityScore(stats);
    out.set(u.id, { stats, score, label: reliabilityLabel(score), payday: paydayOf(u), paymentWeekdays: payments.map((p) => weekdayOf(todayISO(p.at))) });
  }
  return out;
}

export function suggestionFor(b: MemberBehavior | undefined, today: string): NudgeSuggestion {
  return suggestNudge({ payday: b?.payday ?? null, paymentWeekdays: b?.paymentWeekdays ?? [], today }, config.reminders);
}

export type RequestTiming = {
  /** Best single time to post in the group chat. null when everyone has paid. */
  combined: NudgeSuggestion | null;
  perMember: Map<string, { suggestion: NudgeSuggestion; contact: { channel: "email" | "sms"; destination: string } | null }>;
  scheduled: number;
};

/** When to ask the people still pending on a pay request. */
export async function requestTiming(db: DB, view: PayRequestView, now = new Date()): Promise<RequestTiming> {
  const pending = view.items.filter((i) => !i.paid);
  const perMember: RequestTiming["perMember"] = new Map();
  if (pending.length === 0) return { combined: null, perMember, scheduled: 0 };
  const rows = await db
    .select({ memberId: groupMembers.id, userId: users.id, email: users.email, phone: users.phone })
    .from(groupMembers)
    .innerJoin(users, eq(users.id, groupMembers.userId))
    .where(inArray(groupMembers.id, pending.map((p) => p.memberId)));
  const behavior = await behaviorForUsers(db, rows.map((r) => r.userId), now);
  const today = todayISO(now);
  for (const r of rows) {
    perMember.set(r.memberId, {
      suggestion: suggestionFor(behavior.get(r.userId), today),
      contact: r.email ? { channel: "email", destination: r.email } : r.phone ? { channel: "sms", destination: r.phone } : null,
    });
  }
  const waiting = await db.select({ id: nudges.id }).from(nudges).where(and(eq(nudges.payRequestId, view.request.id), eq(nudges.status, "scheduled")));
  return {
    combined: combineSuggestions(pending.filter((p) => perMember.has(p.memberId)).map((p) => ({ suggestion: perMember.get(p.memberId)!.suggestion, weightCents: p.remainingCents }))),
    perMember,
    scheduled: waiting.length,
  };
}

async function requestForActor(db: DB, requestId: string, actingUserId: string, now: Date) {
  const view = await payRequestById(db, requestId, now);
  if (!view || view.request.status !== "open") throw new UserError("This pay link is no longer active");
  const me = await requireMembership(db, view.group.id, actingUserId);
  if (me.id !== view.payee.memberId && me.role !== "owner") throw new NotAllowedError();
  return view;
}

/** The requester copied or shared the chat message: remember that everyone pending was just asked. */
export async function logShareNudges(db: DB, requestId: string, actingUserId: string, now = new Date()) {
  const view = await requestForActor(db, requestId, actingUserId, now);
  const pending = view.items.filter((i) => !i.paid);
  if (pending.length === 0) return 0;
  // Copy then Share a minute later is one ask, not two.
  const recent = await db
    .select({ memberId: nudges.memberId, sentAt: nudges.sentAt })
    .from(nudges)
    .where(and(eq(nudges.payRequestId, requestId), eq(nudges.channel, "share")));
  const justAsked = new Set(recent.filter((r) => r.sentAt && now.getTime() - r.sentAt.getTime() < 3_600_000).map((r) => r.memberId));
  const fresh = pending.filter((p) => !justAsked.has(p.memberId));
  if (fresh.length) {
    await db.insert(nudges).values(fresh.map((p) => ({ groupId: view.group.id, memberId: p.memberId, payRequestId: requestId, channel: "share" as const, status: "sent" as const, sentAt: now })));
  }
  return fresh.length;
}

/**
 * Queue a personal reminder for each pending person at their own best time.
 * Only people with an email or phone on file can be reached this way.
 */
export async function scheduleNudges(db: DB, requestId: string, actingUserId: string, now = new Date()) {
  const view = await requestForActor(db, requestId, actingUserId, now);
  const timing = await requestTiming(db, view, now);
  const already = new Set(
    (await db.select({ memberId: nudges.memberId }).from(nudges).where(and(eq(nudges.payRequestId, requestId), eq(nudges.status, "scheduled")))).map((r) => r.memberId),
  );
  let scheduled = 0;
  let unreachable = 0;
  for (const item of view.items.filter((i) => !i.paid)) {
    const t = timing.perMember.get(item.memberId);
    if (!t?.contact) {
      unreachable++;
      continue;
    }
    if (already.has(item.memberId)) continue;
    const at = zonedDateTime(t.suggestion.date, t.suggestion.hour);
    await db.insert(nudges).values({ groupId: view.group.id, memberId: item.memberId, payRequestId: requestId, channel: t.contact.channel, status: "scheduled", scheduledFor: at < now ? now : at });
    scheduled++;
  }
  return { scheduled, unreachable, alreadyScheduled: already.size };
}

/**
 * Send every scheduled reminder whose time has come. Runs from the daily job
 * and when a group page is opened. People who paid in the meantime are skipped.
 */
export async function sendDueNudges(db: DB, notifier: Notifier, now = new Date(), groupId?: string) {
  const conds = [eq(nudges.status, "scheduled"), lte(nudges.scheduledFor, now)];
  if (groupId) conds.push(eq(nudges.groupId, groupId));
  const due = await db.select().from(nudges).where(and(...conds));
  let sent = 0;
  let skipped = 0;
  for (const n of due) {
    const view = n.payRequestId ? await payRequestById(db, n.payRequestId, now) : null;
    const item = view?.request.status === "open" ? view.items.find((i) => i.memberId === n.memberId && !i.paid) : undefined;
    const [contact] = await db.select({ email: users.email, phone: users.phone }).from(groupMembers).innerJoin(users, eq(users.id, groupMembers.userId)).where(eq(groupMembers.id, n.memberId));
    const destination = n.channel === "email" ? contact?.email : contact?.phone;
    // Claim the row first so two runs at once can't both send it.
    const [claimed] = await db
      .update(nudges)
      .set(view && item && destination ? { status: "sent", sentAt: now } : { status: "skipped" })
      .where(and(eq(nudges.id, n.id), eq(nudges.status, "scheduled")))
      .returning();
    if (!claimed) continue;
    if (!view || !item || !destination || n.channel === "share") {
      skipped++;
      continue;
    }
    await notifier.send({
      channel: n.channel,
      destination,
      template: "pay_nudge",
      subject: `${view.payee.name} is waiting on ${view.request.title ?? "a shared bill"}`,
      body: buildPayMessage({ title: view.request.title, dueDate: view.request.dueDate, today: todayISO(now), debtors: [item.name], totalCents: item.remainingCents, link: view.link, secondPerson: true }),
    });
    sent++;
  }
  return { sent, skipped };
}
