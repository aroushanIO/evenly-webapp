import { and, asc, desc, eq, isNull, ne } from "drizzle-orm";
import { config } from "@/config";
import type { DB } from "@/db/client";
import { autoSettleRules, groupMembers, groups, settlements } from "@/db/schema";
import { evaluateAutoSettle, type OpenDebt } from "@/lib/autoSettle";
import { todayISO } from "@/lib/dates";
import { formatCents, type Cents } from "@/lib/money";
import { NotAllowedError, UserError } from "./errors";
import { requireMembership } from "./groups";
import { groupTransfers, memberDaysOverdue, recordSettlement, undoSettlement, type Settlement } from "./settlements";

export type Rule = typeof autoSettleRules.$inferSelect;

export async function listRules(db: DB, userId: string) {
  return db
    .select({ rule: autoSettleRules, groupName: groups.name })
    .from(autoSettleRules)
    .leftJoin(groups, eq(groups.id, autoSettleRules.groupId))
    .where(and(eq(autoSettleRules.userId, userId), isNull(autoSettleRules.deletedAt)))
    .orderBy(asc(autoSettleRules.createdAt));
}

export async function createRule(db: DB, userId: string, input: { groupId?: string | null; maxAmountCents: Cents; minDaysOverdue: number }) {
  const { maxAmountCents, minDaysOverdue } = input;
  const cap = config.autoSettle;
  if (!Number.isSafeInteger(maxAmountCents) || maxAmountCents < 100) throw new UserError("Set an amount of at least $1");
  if (maxAmountCents > cap.maxAmountCents) throw new UserError(`For now a rule can cover debts up to ${formatCents(cap.maxAmountCents)}`);
  if (!Number.isInteger(minDaysOverdue) || minDaysOverdue < 0 || minDaysOverdue > cap.maxDaysOverdue) throw new UserError(`Days overdue must be between 0 and ${cap.maxDaysOverdue}`);
  const groupId = input.groupId || null;
  if (groupId) await requireMembership(db, groupId, userId);
  if ((await listRules(db, userId)).length >= cap.maxRulesPerUser) throw new UserError(`You can have up to ${cap.maxRulesPerUser} rules`);
  const [rule] = await db.insert(autoSettleRules).values({ userId, groupId, maxAmountCents, minDaysOverdue }).returning();
  return rule;
}

async function ownRule(db: DB, ruleId: string, userId: string) {
  const [rule] = await db.select().from(autoSettleRules).where(and(eq(autoSettleRules.id, ruleId), isNull(autoSettleRules.deletedAt)));
  if (!rule) throw new UserError("Rule not found");
  if (rule.userId !== userId) throw new NotAllowedError();
  return rule;
}

export async function setRuleActive(db: DB, ruleId: string, userId: string, active: boolean) {
  await ownRule(db, ruleId, userId);
  await db.update(autoSettleRules).set({ active }).where(eq(autoSettleRules.id, ruleId));
}

/** Rules are kept (hidden) after deletion so the activity log can still say which rule acted. */
export async function deleteRule(db: DB, ruleId: string, userId: string, now = new Date()) {
  await ownRule(db, ruleId, userId);
  await db.update(autoSettleRules).set({ active: false, deletedAt: now }).where(eq(autoSettleRules.id, ruleId));
}

/** Everything this user owes right now, across their groups, with how overdue it is. */
export async function openDebtsForUser(db: DB, userId: string, today: string): Promise<OpenDebt[]> {
  const memberships = await db.select().from(groupMembers).where(and(eq(groupMembers.userId, userId), ne(groupMembers.status, "removed")));
  const out: OpenDebt[] = [];
  for (const m of memberships) {
    const mine = (await groupTransfers(db, m.groupId)).filter((t) => t.from === m.id);
    if (mine.length === 0) continue;
    const overdue = await memberDaysOverdue(db, m.groupId, m.id, today);
    for (const t of mine) out.push({ groupId: m.groupId, fromMemberId: t.from, toMemberId: t.to, amountCents: t.amountCents, daysOverdue: overdue });
  }
  return out;
}

/**
 * Check one user's rules against what they owe and settle whatever qualifies.
 * Runs when they open the app and from the daily job. Safe to run repeatedly:
 * a settled debt no longer matches, and each rule fires at most once a day per debt.
 *
 * MOCK: this records the settlement with method "mock". No money is charged or
 * sent. When a real payment method exists, the charge goes here.
 */
export async function runAutoSettleForUser(db: DB, userId: string, now = new Date()): Promise<Settlement[]> {
  const rules = (await listRules(db, userId)).map((r) => r.rule).filter((r) => r.active);
  if (rules.length === 0) return [];
  const today = todayISO(now);
  const decisions = evaluateAutoSettle(rules, await openDebtsForUser(db, userId, today));
  const done: Settlement[] = [];
  for (const { rule, debt } of decisions) {
    try {
      const res = await recordSettlement(db, {
        groupId: debt.groupId,
        fromMemberId: debt.fromMemberId,
        toMemberId: debt.toMemberId,
        amountCents: debt.amountCents,
        method: "mock",
        source: "auto_rule",
        recordedByUserId: userId,
        idempotencyKey: `auto:${rule.id}:${debt.fromMemberId}:${debt.toMemberId}:${today}`,
        extra: { autoSettleRuleId: rule.id },
      });
      if (!res.duplicate) done.push(res.settlement);
    } catch (e) {
      if (!(e instanceof UserError)) throw e; // e.g. the balance changed a moment ago: skip, try again next run
    }
  }
  return done;
}

/** The daily job: every user with an active rule. */
export async function runAutoSettleAll(db: DB, now = new Date()) {
  const owners = await db.selectDistinct({ userId: autoSettleRules.userId }).from(autoSettleRules).where(and(eq(autoSettleRules.active, true), isNull(autoSettleRules.deletedAt)));
  let settled = 0;
  for (const o of owners) settled += (await runAutoSettleForUser(db, o.userId, now)).length;
  return { users: owners.length, settled };
}

export type AutoActivity = { settlement: Settlement; rule: Rule; groupName: string; toName: string; canUndo: boolean; hoursLeft: number };

/** What this user's rules have done, newest first. */
export async function autoSettleActivity(db: DB, userId: string, now = new Date()): Promise<AutoActivity[]> {
  const rows = await db
    .select({ settlement: settlements, rule: autoSettleRules, groupName: groups.name, toName: groupMembers.displayName })
    .from(settlements)
    .innerJoin(autoSettleRules, eq(autoSettleRules.id, settlements.autoSettleRuleId))
    .innerJoin(groups, eq(groups.id, settlements.groupId))
    .innerJoin(groupMembers, eq(groupMembers.id, settlements.toMemberId))
    .where(eq(autoSettleRules.userId, userId))
    .orderBy(desc(settlements.createdAt))
    .limit(30);
  const windowMs = config.settle.undoWindowHours * 3_600_000;
  return rows.map((r) => {
    const left = windowMs - (now.getTime() - r.settlement.createdAt.getTime());
    return { ...r, canUndo: r.settlement.status === "recorded" && left > 0, hoursLeft: Math.max(0, Math.ceil(left / 3_600_000)) };
  });
}

/**
 * Undo something a rule did, within 24 hours. The rule is paused as well,
 * otherwise it would settle the same debt again on the next check.
 */
export async function undoAutoSettlement(db: DB, settlementId: string, userId: string, now = new Date()) {
  const [row] = await db
    .select({ settlement: settlements, rule: autoSettleRules })
    .from(settlements)
    .innerJoin(autoSettleRules, eq(autoSettleRules.id, settlements.autoSettleRuleId))
    .where(eq(settlements.id, settlementId));
  if (!row) throw new UserError("Payment not found");
  if (row.rule.userId !== userId) throw new NotAllowedError();
  if (now.getTime() - row.settlement.createdAt.getTime() > config.settle.undoWindowHours * 3_600_000) {
    throw new UserError(`Auto-settled payments can be undone for ${config.settle.undoWindowHours} hours`);
  }
  const me = await requireMembership(db, row.settlement.groupId, userId);
  const undone = await undoSettlement(db, settlementId, me, now);
  await db.update(autoSettleRules).set({ active: false }).where(eq(autoSettleRules.id, row.rule.id));
  return undone;
}
