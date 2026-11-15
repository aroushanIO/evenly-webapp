import { beforeAll, describe, expect, it } from "vitest";
import type { DB } from "@/db/client";
import { autoSettleActivity, createRule, deleteRule, listRules, runAutoSettleAll, runAutoSettleForUser, setRuleActive, undoAutoSettlement } from "@/domain/autoSettle";
import { createBill } from "@/domain/bills";
import { groupBalances } from "@/domain/groups";
import { memberDaysOverdue, recordSettlement } from "@/domain/settlements";
import { trialBalance } from "@/ledger/ledger";
import { daysBetween, daysOverdue, oldestUnpaidDate } from "@/lib/aging";
import { describeRule, evaluateAutoSettle, ruleMatches, type AutoSettleRule, type OpenDebt } from "@/lib/autoSettle";
import type { OutboxNotifier } from "@/providers/dev";
import { apartment, freshDb, signUp } from "./factory";

const rule = (o: Partial<AutoSettleRule> = {}): AutoSettleRule => ({ id: "r1", groupId: null, maxAmountCents: 2_000, minDaysOverdue: 3, active: true, ...o });
const debt = (o: Partial<OpenDebt> = {}): OpenDebt => ({ groupId: "g1", fromMemberId: "me", toMemberId: "them", amountCents: 1_500, daysOverdue: 5, ...o });

describe("auto-settle rule evaluation (pure)", () => {
  it("settles a debt under the amount that is overdue enough", () => {
    expect(evaluateAutoSettle([rule()], [debt()])).toEqual([{ rule: rule(), debt: debt() }]);
  });
  it('"less than $X" is strict: exactly $X does not qualify, one cent under does', () => {
    expect(ruleMatches(rule(), debt({ amountCents: 2_000 }))).toBe(false);
    expect(ruleMatches(rule(), debt({ amountCents: 1_999 }))).toBe(true);
    expect(ruleMatches(rule(), debt({ amountCents: 0 }))).toBe(false);
  });
  it("waits until the debt is Y days overdue", () => {
    expect(ruleMatches(rule(), debt({ daysOverdue: 2 }))).toBe(false);
    expect(ruleMatches(rule(), debt({ daysOverdue: 3 }))).toBe(true);
    expect(ruleMatches(rule({ minDaysOverdue: 0 }), debt({ daysOverdue: 0 }))).toBe(true);
  });
  it("ignores paused rules and rules for another group", () => {
    expect(evaluateAutoSettle([rule({ active: false })], [debt()])).toEqual([]);
    expect(evaluateAutoSettle([rule({ groupId: "g2" })], [debt()])).toEqual([]);
    expect(evaluateAutoSettle([rule({ groupId: "g1" })], [debt()])).toHaveLength(1);
  });
  it("settles each debt once; a group's own rule wins over an all-groups rule", () => {
    const all = rule({ id: "all" });
    const g1 = rule({ id: "g1-rule", groupId: "g1", maxAmountCents: 5_000 });
    const out = evaluateAutoSettle([all, g1], [debt(), debt({ groupId: "g2", toMemberId: "x" }), debt({ amountCents: 4_000, toMemberId: "y" }), debt({ groupId: "g2", amountCents: 4_000 })]);
    expect(out.map((d) => [d.rule.id, d.debt.groupId, d.debt.amountCents])).toEqual([
      ["g1-rule", "g1", 1_500],
      ["all", "g2", 1_500],
      ["g1-rule", "g1", 4_000],
    ]);
  });
  it("describes a rule in plain words", () => {
    expect(describeRule(rule())).toBe("Under $20, 3 days overdue");
    expect(describeRule(rule({ maxAmountCents: 1_250, minDaysOverdue: 1 }))).toBe("Under $12.50, 1 day overdue");
    expect(describeRule(rule({ minDaysOverdue: 0 }))).toBe("Under $20, as soon as it's due");
  });
});

describe("how overdue a debt is (pure)", () => {
  const debts = [
    { date: "2026-11-05", amountCents: 1_000 },
    { date: "2026-11-01", amountCents: 3_000 },
  ];
  it("applies payments to the oldest debts first", () => {
    expect(oldestUnpaidDate(debts, 0)).toBe("2026-11-01");
    expect(oldestUnpaidDate(debts, 2_999)).toBe("2026-11-01");
    expect(oldestUnpaidDate(debts, 3_000)).toBe("2026-11-05");
    expect(oldestUnpaidDate(debts, 4_000)).toBeNull();
  });
  it("counts days, never negative", () => {
    expect(daysBetween("2026-10-30", "2026-11-02")).toBe(3);
    expect(daysOverdue(debts, 0, "2026-11-10")).toBe(9);
    expect(daysOverdue(debts, 3_000, "2026-11-10")).toBe(5);
    expect(daysOverdue(debts, 0, "2026-10-01")).toBe(0);
    expect(daysOverdue([], 0, "2026-11-10")).toBe(0);
  });
});

describe("auto-settle against the database", () => {
  let db: DB;
  let notifier: OutboxNotifier;
  beforeAll(async () => {
    ({ db, notifier } = await freshDb());
  });

  /** Rahul (who has an account here) owes the owner $15 from a Nov 1 bill. */
  async function setup(email: string) {
    const a = await apartment(db, notifier, email);
    const rahulEmail = `rahul+${a.group.id.slice(0, 4)}@purdue.edu`;
    const rahul = await signUp(db, notifier, rahulEmail, "Rahul");
    await createBill(db, {
      groupId: a.group.id,
      actingUserId: a.user.id,
      title: "Internet",
      totalCents: 4_500,
      billDate: "2026-11-01",
      paidByMemberId: a.ownerMember.id,
      split: { method: "equal", memberIds: [a.ownerMember.id, a.rahul.id, a.sam.id] },
    });
    return { ...a, rahulUser: rahul.user };
  }
  const nov = (day: number) => new Date(`2026-11-${String(day).padStart(2, "0")}T17:00:00Z`);

  it("does nothing until the debt is overdue enough, then settles it once", async () => {
    const a = await setup("as1@purdue.edu");
    await createRule(db, a.rahulUser.id, { maxAmountCents: 2_000, minDaysOverdue: 3 });
    expect(await memberDaysOverdue(db, a.group.id, a.rahul.id, "2026-11-03")).toBe(2);

    expect(await runAutoSettleForUser(db, a.rahulUser.id, nov(3))).toEqual([]);
    const done = await runAutoSettleForUser(db, a.rahulUser.id, nov(4));
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ amountCents: 1_500, method: "mock", source: "auto_rule", fromMemberId: a.rahul.id, toMemberId: a.ownerMember.id });
    expect((await groupBalances(db, a.group.id)).get(a.rahul.id)).toBe(0);
    expect(await trialBalance(db)).toBe(0);

    // Running again (page reload, or the daily job) settles nothing more.
    expect(await runAutoSettleForUser(db, a.rahulUser.id, nov(4))).toEqual([]);
    expect((await runAutoSettleAll(db, nov(5))).settled).toBe(0);
  });

  it("leaves debts at or above the limit alone", async () => {
    const a = await setup("as2@purdue.edu");
    await createRule(db, a.rahulUser.id, { maxAmountCents: 1_500, minDaysOverdue: 0 });
    expect(await runAutoSettleForUser(db, a.rahulUser.id, nov(20))).toEqual([]);
    expect((await groupBalances(db, a.group.id)).get(a.rahul.id)).toBe(-1_500);
  });

  it("logs what the rule did; undo within 24 hours restores the debt and pauses the rule", async () => {
    const a = await setup("as3@purdue.edu");
    const r = await createRule(db, a.rahulUser.id, { groupId: a.group.id, maxAmountCents: 2_000, minDaysOverdue: 3 });
    const [s] = await runAutoSettleForUser(db, a.rahulUser.id, nov(10));

    let log = await autoSettleActivity(db, a.rahulUser.id, s.createdAt);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ toName: "Abhishek", groupName: "Apt 4B", canUndo: true, hoursLeft: 24 });
    expect(log[0].rule.id).toBe(r.id);
    expect(await autoSettleActivity(db, a.user.id)).toEqual([]); // other people don't see my log

    await expect(undoAutoSettlement(db, s.id, a.user.id)).rejects.toThrow(/access/);
    const tooLate = new Date(s.createdAt.getTime() + 24 * 3_600_000 + 1);
    await expect(undoAutoSettlement(db, s.id, a.rahulUser.id, tooLate)).rejects.toThrow(/24 hours/);
    expect((await autoSettleActivity(db, a.rahulUser.id, tooLate))[0].canUndo).toBe(false);

    const undone = await undoAutoSettlement(db, s.id, a.rahulUser.id, new Date(s.createdAt.getTime() + 23 * 3_600_000));
    expect(undone.status).toBe("undone");
    expect((await groupBalances(db, a.group.id)).get(a.rahul.id)).toBe(-1_500);
    expect(await trialBalance(db)).toBe(0);
    expect((await listRules(db, a.rahulUser.id))[0].rule.active).toBe(false);
    expect(await runAutoSettleForUser(db, a.rahulUser.id, nov(11))).toEqual([]); // paused: doesn't fire again
    log = await autoSettleActivity(db, a.rahulUser.id);
    expect(log[0].settlement.status).toBe("undone");
  });

  it("counts a manual part-payment before deciding", async () => {
    const a = await setup("as4@purdue.edu");
    await createBill(db, { groupId: a.group.id, actingUserId: a.user.id, title: "Rent", totalCents: 90_000, billDate: "2026-11-08", paidByMemberId: a.ownerMember.id, split: { method: "equal", memberIds: [a.ownerMember.id, a.rahul.id, a.sam.id] } });
    await createRule(db, a.rahulUser.id, { maxAmountCents: 2_000, minDaysOverdue: 3 });
    // Rahul owes $315: too big for the rule.
    expect(await runAutoSettleForUser(db, a.rahulUser.id, nov(9))).toEqual([]);
    // He pays $300. The Nov 1 share is covered first, so the $15 left dates from Nov 8.
    await recordSettlement(db, { groupId: a.group.id, fromMemberId: a.rahul.id, toMemberId: a.ownerMember.id, amountCents: 30_000 });
    expect(await memberDaysOverdue(db, a.group.id, a.rahul.id, "2026-11-10")).toBe(2);
    expect(await runAutoSettleForUser(db, a.rahulUser.id, nov(10))).toEqual([]);
    expect(await runAutoSettleForUser(db, a.rahulUser.id, nov(11))).toHaveLength(1);
  });

  it("validates rules and keeps them private to their owner", async () => {
    const a = await setup("as5@purdue.edu");
    const other = await apartment(db, notifier, "as5b@purdue.edu");
    await expect(createRule(db, a.rahulUser.id, { maxAmountCents: 50, minDaysOverdue: 1 })).rejects.toThrow(/at least \$1/);
    await expect(createRule(db, a.rahulUser.id, { maxAmountCents: 50_000, minDaysOverdue: 1 })).rejects.toThrow(/up to \$200/);
    await expect(createRule(db, a.rahulUser.id, { maxAmountCents: 2_000, minDaysOverdue: -1 })).rejects.toThrow(/between 0 and 60/);
    await expect(createRule(db, a.rahulUser.id, { groupId: other.group.id, maxAmountCents: 2_000, minDaysOverdue: 1 })).rejects.toThrow(/access/);
    const r = await createRule(db, a.rahulUser.id, { maxAmountCents: 2_000, minDaysOverdue: 1 });
    await expect(setRuleActive(db, r.id, a.user.id, false)).rejects.toThrow(/access/);
    await deleteRule(db, r.id, a.rahulUser.id);
    expect(await listRules(db, a.rahulUser.id)).toEqual([]);
    expect(await runAutoSettleForUser(db, a.rahulUser.id, nov(20))).toEqual([]);
  });
});
