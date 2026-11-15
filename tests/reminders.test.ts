import { desc, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { DB } from "@/db/client";
import { nudges, outbox } from "@/db/schema";
import { runAutoSettleForUser, createRule } from "@/domain/autoSettle";
import { createBill } from "@/domain/bills";
import { createPayRequest, payRequestById } from "@/domain/payRequests";
import { behaviorForUsers, logShareNudges, requestTiming, savePayday, scheduleNudges, sendDueNudges } from "@/domain/reminders";
import { recordSettlement } from "@/domain/settlements";
import { zonedDateTime } from "@/lib/dates";
import { combineSuggestions, describePayday, describeSuggestion, nextPayday, suggestNudge } from "@/lib/nudgeTiming";
import { behaviorStats, reliabilityLabel, reliabilityScore } from "@/lib/reliability";
import type { OutboxNotifier } from "@/providers/dev";
import { apartment, freshDb, signUp } from "./factory";

const opts = { paydayHour: 10, defaultHour: 18 };
const at = (iso: string) => new Date(iso);

describe("reminder timing (pure)", () => {
  it("asks the day after payday", () => {
    // Paid on the 15th; today is Nov 14 → ask on the 16th.
    expect(suggestNudge({ payday: { type: "monthly", day: 15 }, paymentWeekdays: [], today: "2026-11-14" }, opts)).toEqual({ date: "2026-11-16", hour: 10, reason: "day_after_payday" });
    // Today IS the day after payday → ask today.
    expect(suggestNudge({ payday: { type: "monthly", day: 15 }, paymentWeekdays: [], today: "2026-11-16" }, opts).date).toBe("2026-11-16");
    // Just missed it → next month's.
    expect(suggestNudge({ payday: { type: "monthly", day: 15 }, paymentWeekdays: [], today: "2026-11-17" }, opts).date).toBe("2026-12-16");
    // Weekly on Friday (2026-11-20 is a Friday) → Saturday.
    expect(suggestNudge({ payday: { type: "weekly", weekday: 5 }, paymentWeekdays: [1, 1], today: "2026-11-16" }, opts).date).toBe("2026-11-21");
  });
  it('treats "the 31st" as the last day of shorter months', () => {
    expect(nextPayday({ type: "monthly", day: 31 }, "2026-11-05")).toBe("2026-11-30");
    expect(nextPayday({ type: "monthly", day: 31 }, "2027-02-01")).toBe("2027-02-28");
  });
  it("without a payday, uses the weekday they usually pay on; with no history, tomorrow evening", () => {
    // Usually pays on Tuesdays (2). 2026-11-14 is a Saturday → Tuesday the 17th.
    expect(suggestNudge({ payday: null, paymentWeekdays: [2, 5, 2], today: "2026-11-14" }, opts)).toEqual({ date: "2026-11-17", hour: 18, reason: "usual_day" });
    expect(suggestNudge({ payday: null, paymentWeekdays: [2], today: "2026-11-14" }, opts)).toEqual({ date: "2026-11-15", hour: 18, reason: "default" });
  });
  it("picks one time for the group chat: the date that suits the most money", () => {
    const s = (date: string) => ({ date, hour: 10, reason: "day_after_payday" as const });
    expect(combineSuggestions([{ suggestion: s("2026-11-16"), weightCents: 100 }, { suggestion: s("2026-11-21"), weightCents: 300 }, { suggestion: s("2026-11-16"), weightCents: 150 }])?.date).toBe("2026-11-21");
    expect(combineSuggestions([{ suggestion: s("2026-11-21"), weightCents: 100 }, { suggestion: s("2026-11-16"), weightCents: 100 }])?.date).toBe("2026-11-16");
    expect(combineSuggestions([])).toBeNull();
  });
  it("describes times and paydays in plain words", () => {
    expect(describeSuggestion({ date: "2026-11-21", hour: 10, reason: "default" }, "2026-11-14")).toBe("Sat, Nov 21, morning");
    expect(describeSuggestion({ date: "2026-11-15", hour: 18, reason: "default" }, "2026-11-14")).toBe("tomorrow evening");
    expect(describePayday({ type: "monthly", day: 22 })).toBe("The 22nd of each month");
    expect(describePayday({ type: "weekly", weekday: 5 })).toBe("Every Friday");
  });
  it("converts a local hour in Indiana to the right instant, in winter and summer", () => {
    expect(zonedDateTime("2026-11-16", 10).toISOString()).toBe("2026-11-16T15:00:00.000Z");
    expect(zonedDateTime("2026-07-01", 10).toISOString()).toBe("2026-07-01T14:00:00.000Z");
  });
});

describe("reliability score (pure)", () => {
  const cfg = { graceDays: 3, responseWindowHours: 48 };
  const now = at("2026-11-14T12:00:00Z");
  it("has no score with no history", () => {
    const s = behaviorStats([], [], cfg, now);
    expect(s).toMatchObject({ payments: 0, avgDaysLate: null, streak: 0, nudgeResponseRate: null });
    expect(reliabilityScore(s)).toBeNull();
    expect(reliabilityLabel(null)).toBe("New here");
  });
  it("counts the on-time streak back from the latest payment", () => {
    const s = behaviorStats(
      [
        { daysLate: 10, at: at("2026-09-01T00:00:00Z") },
        { daysLate: 0, at: at("2026-10-01T00:00:00Z") },
        { daysLate: 3, at: at("2026-11-01T00:00:00Z") },
      ],
      [],
      cfg,
      now,
    );
    expect(s.streak).toBe(2);
    expect(s.onTimeRate).toBeCloseTo(2 / 3);
    expect(s.avgDaysLate).toBeCloseTo(13 / 3);
  });
  it("scores a perfect payer 100 and a chronically late one low", () => {
    const good = behaviorStats([{ daysLate: 0, at: now }, { daysLate: 1, at: now }], [{ sentAt: at("2026-11-01T00:00:00Z"), respondedAt: at("2026-11-01T05:00:00Z") }], cfg, now);
    expect(good.medianResponseHours).toBe(5);
    expect(reliabilityScore(good)).toBe(Math.round((0.6 + 0.25 * (1 - 0.5 / 14) + 0.15) * 100));
    const late = behaviorStats([{ daysLate: 20, at: now }, { daysLate: 15, at: now }], [{ sentAt: at("2026-11-01T00:00:00Z"), respondedAt: null }], cfg, now);
    expect(reliabilityScore(late)).toBe(0);
    expect(reliabilityLabel(0)).toBe("Often late");
    expect(reliabilityLabel(90)).toBe("Rock solid");
  });
  it("ignores a nudge that's still fresh, and counts a slow payment as not responding", () => {
    const fresh = behaviorStats([], [{ sentAt: at("2026-11-14T00:00:00Z"), respondedAt: null }], cfg, now);
    expect(fresh.nudges).toBe(0);
    const slow = behaviorStats([], [{ sentAt: at("2026-11-01T00:00:00Z"), respondedAt: at("2026-11-08T00:00:00Z") }], cfg, now);
    expect(slow.nudgeResponseRate).toBe(0);
  });
});

describe("remembering payment behaviour", () => {
  let db: DB;
  let notifier: OutboxNotifier;
  beforeAll(async () => {
    ({ db, notifier } = await freshDb());
  });
  const bill = (a: Awaited<ReturnType<typeof apartment>>, billDate: string, totalCents = 9_000) =>
    createBill(db, { groupId: a.group.id, actingUserId: a.user.id, title: "Internet", totalCents, billDate, paidByMemberId: a.ownerMember.id, split: { method: "equal", memberIds: [a.ownerMember.id, a.rahul.id, a.sam.id] } });

  it("records how late each payment was and builds stats; rule payments don't count", async () => {
    const a = await apartment(db, notifier, "r1@purdue.edu");
    await bill(a, "2026-11-01");
    const pay = (from: string, day: number) => recordSettlement(db, { groupId: a.group.id, fromMemberId: from, toMemberId: a.ownerMember.id, amountCents: 3_000, now: at(`2026-11-${String(day).padStart(2, "0")}T17:00:00Z`) });
    expect((await pay(a.rahul.id, 3)).settlement.daysLate).toBe(2);
    expect((await pay(a.sam.id, 12)).settlement.daysLate).toBe(11);

    const b = await behaviorForUsers(db, [a.rahul.userId, a.sam.userId, a.user.id]);
    expect(b.get(a.rahul.userId)!.stats).toMatchObject({ payments: 1, avgDaysLate: 2, streak: 1, onTimeRate: 1 });
    expect(b.get(a.rahul.userId)!.label).toBe("Rock solid");
    expect(b.get(a.sam.userId)!.stats).toMatchObject({ avgDaysLate: 11, streak: 0, onTimeRate: 0 });
    expect(b.get(a.sam.userId)!.score).toBeLessThan(40);
    expect(b.get(a.user.id)!.score).toBeNull();

    const rahul = await signUp(db, notifier, `rahul+${a.group.id.slice(0, 4)}@purdue.edu`, "Rahul");
    await bill(a, "2026-11-02", 3_000);
    await createRule(db, rahul.user.id, { maxAmountCents: 2_000, minDaysOverdue: 0 });
    expect(await runAutoSettleForUser(db, rahul.user.id, at("2026-11-30T17:00:00Z"))).toHaveLength(1);
    expect((await behaviorForUsers(db, [rahul.user.id])).get(rahul.user.id)!.stats.payments).toBe(1);
  });

  it("logs a shared message as a nudge and marks it answered when the person pays", async () => {
    const a = await apartment(db, notifier, "r2@purdue.edu");
    await bill(a, "2026-11-01");
    const req = await createPayRequest(db, { groupId: a.group.id, actingUserId: a.user.id, title: "Internet" });
    const t0 = at("2026-11-05T15:00:00Z");
    expect(await logShareNudges(db, req.id, a.user.id, t0)).toBe(2);
    expect(await logShareNudges(db, req.id, a.user.id, at("2026-11-05T15:10:00Z"))).toBe(0); // copy, then share: one ask

    await recordSettlement(db, { groupId: a.group.id, fromMemberId: a.sam.id, toMemberId: a.ownerMember.id, amountCents: 3_000, now: at("2026-11-05T20:00:00Z") });
    const rows = await db.select().from(nudges).where(eq(nudges.payRequestId, req.id));
    expect(rows.find((n) => n.memberId === a.sam.id)!.respondedAt).toEqual(at("2026-11-05T20:00:00Z"));
    expect(rows.find((n) => n.memberId === a.rahul.id)!.respondedAt).toBeNull();

    const b = await behaviorForUsers(db, [a.sam.userId, a.rahul.userId], at("2026-11-10T00:00:00Z"));
    expect(b.get(a.sam.userId)!.stats).toMatchObject({ nudges: 1, nudgeResponseRate: 1, medianResponseHours: 5 });
    expect(b.get(a.rahul.userId)!.stats).toMatchObject({ nudges: 1, nudgeResponseRate: 0 });
  });

  it("schedules each reminder for the day after that person's payday and sends it when due", async () => {
    const a = await apartment(db, notifier, "r3@purdue.edu");
    await bill(a, "2026-11-01");
    await savePayday(db, a.rahul.userId, { type: "monthly", value: 15 });
    await expect(savePayday(db, a.rahul.userId, { type: "monthly", value: 40 })).rejects.toThrow(/between 1 and 31/);
    const req = await createPayRequest(db, { groupId: a.group.id, actingUserId: a.user.id, title: "Internet", dueDate: "2026-11-20" });
    const now = at("2026-11-14T17:00:00Z");

    const timing = await requestTiming(db, (await payRequestById(db, req.id, now))!, now);
    expect(timing.perMember.get(a.rahul.id)!.suggestion).toEqual({ date: "2026-11-16", hour: 10, reason: "day_after_payday" });
    expect(timing.perMember.get(a.sam.id)!.contact).toBeNull(); // Sam was added without an email or phone

    // Rahul has an email, Sam doesn't.
    expect(await scheduleNudges(db, req.id, a.user.id, now)).toEqual({ scheduled: 1, unreachable: 1, alreadyScheduled: 0 });
    expect(await scheduleNudges(db, req.id, a.user.id, now)).toEqual({ scheduled: 0, unreachable: 1, alreadyScheduled: 1 });
    await expect(scheduleNudges(db, req.id, a.rahul.userId, now)).rejects.toThrow(/access/);

    expect(await sendDueNudges(db, notifier, at("2026-11-16T14:59:00Z"))).toEqual({ sent: 0, skipped: 0 }); // 9:59 AM in Indiana
    expect(await sendDueNudges(db, notifier, at("2026-11-16T15:00:00Z"))).toEqual({ sent: 1, skipped: 0 });
    expect(await sendDueNudges(db, notifier, at("2026-11-16T15:05:00Z"))).toEqual({ sent: 0, skipped: 0 });
    const [msg] = await db.select().from(outbox).where(eq(outbox.template, "pay_nudge")).orderBy(desc(outbox.createdAt)).limit(1);
    expect(msg.body).toMatch(/^Internet's due Friday 📶 You still owe \$30\. Tap to settle: .*\/pay\//);
  });

  it("skips a scheduled reminder if the person already paid", async () => {
    const a = await apartment(db, notifier, "r4@purdue.edu");
    await bill(a, "2026-11-01");
    const req = await createPayRequest(db, { groupId: a.group.id, actingUserId: a.user.id });
    const now = at("2026-11-14T17:00:00Z");
    await scheduleNudges(db, req.id, a.user.id, now);
    await recordSettlement(db, { groupId: a.group.id, fromMemberId: a.rahul.id, toMemberId: a.ownerMember.id, amountCents: 3_000 });
    expect(await sendDueNudges(db, notifier, at("2026-12-01T00:00:00Z"), a.group.id)).toEqual({ sent: 0, skipped: 1 });
  });
});
