import { and, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { config } from "@/config";
import type { DB } from "@/db/client";
import { billShares, bills, groupMembers, groups, nudges, settlements, users } from "@/db/schema";
import { daysOverdue } from "@/lib/aging";
import { todayISO } from "@/lib/dates";
import { pairwiseDebts, type Transfer } from "@/lib/debts";
import { formatCents, type Cents } from "@/lib/money";
import { simplifyDebts } from "@/lib/netting";
import type { PayHandles } from "@/lib/paylinks";
import { accountCodes, postEntry, reverseEntry } from "@/ledger/ledger";
import { NotAllowedError, UserError } from "./errors";
import { groupBalances, requireMembership, type Member } from "./groups";

export type Settlement = typeof settlements.$inferSelect;
export type SettlementMethod = Settlement["method"];
export type SettlementSource = Settlement["source"];

export const METHODS: SettlementMethod[] = ["venmo", "cashapp", "zelle", "cash", "other", "mock"];
export const METHOD_LABEL: Record<SettlementMethod, string> = {
  venmo: "Venmo",
  cashapp: "Cash App",
  zelle: "Zelle",
  cash: "cash",
  other: "outside Evenly",
  mock: "mock payment",
};

/**
 * Every debt in a group as raw edges: each unpaid share points at whoever paid
 * the bill, and each settlement cancels part of one. Netting these per member
 * always equals the ledger balances (tests check this).
 */
export async function debtEdges(db: DB, groupId: string): Promise<Transfer[]> {
  const shares = await db
    .select({ from: billShares.memberId, to: bills.paidByMemberId, amountCents: billShares.amountCents })
    .from(billShares)
    .innerJoin(bills, eq(bills.id, billShares.billId))
    .where(and(eq(bills.groupId, groupId), eq(bills.status, "active")));
  const paid = await db
    .select({ from: settlements.toMemberId, to: settlements.fromMemberId, amountCents: settlements.amountCents })
    .from(settlements)
    .where(and(eq(settlements.groupId, groupId), eq(settlements.status, "recorded")));
  return [...shares.filter((s) => s.from !== s.to && s.amountCents > 0), ...paid];
}

export type DebtPlans = {
  /** One line per pair of people who aren't even ("before"). */
  pairwise: Transfer[];
  /** The fewest payments that settle everyone ("after"). */
  simplified: Transfer[];
  /** Whether this group has "Simplify debts" turned on. */
  simplify: boolean;
  /** The plan in use: what pay links, settle-up and rules follow. */
  active: Transfer[];
};

export async function debtPlans(db: DB, groupId: string): Promise<DebtPlans> {
  const [[group], edges] = await Promise.all([db.select({ simplify: groups.simplifyDebts }).from(groups).where(eq(groups.id, groupId)), debtEdges(db, groupId)]);
  const pairwise = pairwiseDebts(edges);
  const simplified = simplifyDebts(pairwise);
  const simplify = group?.simplify ?? false;
  return { pairwise, simplified, simplify, active: simplify ? simplified : pairwise };
}

/** Who should pay whom right now, following the group's "Simplify debts" setting. */
export async function groupTransfers(db: DB, groupId: string): Promise<Transfer[]> {
  return (await debtPlans(db, groupId)).active;
}

/** Turn debt netting on or off for a group. Only the owner can, since it changes who pays whom. */
export async function setSimplifyDebts(db: DB, groupId: string, actingUserId: string, on: boolean) {
  const me = await requireMembership(db, groupId, actingUserId);
  if (me.role !== "owner") throw new NotAllowedError("Only the group owner can change this");
  await db.update(groups).set({ simplifyDebts: on }).where(eq(groups.id, groupId));
}

/** Saved "pay me here" handles for everyone in a group, by member id. */
export async function memberHandles(db: DB, groupId: string): Promise<Map<string, PayHandles>> {
  const rows = await db
    .select({ memberId: groupMembers.id, venmoHandle: users.venmoHandle, cashappTag: users.cashappTag, zelleContact: users.zelleContact })
    .from(groupMembers)
    .innerJoin(users, eq(users.id, groupMembers.userId))
    .where(eq(groupMembers.groupId, groupId));
  return new Map(rows.map(({ memberId, ...h }) => [memberId, h]));
}

export type SettleInput = {
  groupId: string;
  fromMemberId: string;
  toMemberId: string;
  amountCents: Cents;
  method?: SettlementMethod;
  source?: SettlementSource;
  payRequestId?: string | null;
  recordedByUserId?: string | null;
  /** Stops a double-tap (or a job that runs twice) from recording the payment twice. */
  idempotencyKey?: string;
  /** Extra columns set by features that build on settlements. */
  extra?: Partial<typeof settlements.$inferInsert>;
  now?: Date;
};

/**
 * Record that one member paid another back. No money moves through Evenly:
 * this is a statement that it happened (or a labelled mock). Balances update
 * through a ledger entry, exactly like a bill.
 */
export async function recordSettlement(db: DB, input: SettleInput): Promise<{ settlement: Settlement; duplicate: boolean }> {
  const { groupId, fromMemberId, toMemberId, amountCents } = input;
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new UserError("The amount must be more than $0");
  if (fromMemberId === toMemberId) throw new UserError("You can't pay yourself back");

  return db.transaction(async (tx) => {
    if (input.idempotencyKey) {
      const [existing] = await tx.select().from(settlements).where(eq(settlements.idempotencyKey, input.idempotencyKey));
      if (existing) return { settlement: existing, duplicate: true };
    }
    const people = await tx
      .select()
      .from(groupMembers)
      .where(and(eq(groupMembers.groupId, groupId), inArray(groupMembers.id, [fromMemberId, toMemberId]), ne(groupMembers.status, "removed")));
    const from = people.find((p) => p.id === fromMemberId);
    if (!from || people.length !== 2) throw new UserError("Both people have to be in this group");

    const owes = Math.max(0, -((await groupBalances(tx, groupId)).get(fromMemberId) ?? 0));
    if (owes === 0) throw new UserError(`${from.displayName} is already settled up`);
    if (amountCents > owes) throw new UserError(`${from.displayName} only owes ${formatCents(owes)}`);

    const now = input.now ?? new Date();
    const source = input.source ?? "manual";
    // Remember how long this had been waiting: it feeds streaks and reminder timing.
    const daysLate = await memberDaysOverdue(tx, groupId, fromMemberId, todayISO(now));

    const [row] = await tx
      .insert(settlements)
      .values({
        ...input.extra,
        daysLate,
        groupId,
        fromMemberId,
        toMemberId,
        amountCents,
        method: input.method ?? "other",
        source,
        payRequestId: input.payRequestId ?? null,
        recordedByUserId: input.recordedByUserId ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
      })
      .returning();

    const { entryId } = await postEntry(tx, {
      kind: "settlement.recorded",
      idempotencyKey: `settlement:${row.id}`,
      description: `Settlement of ${formatCents(amountCents)} (${row.method}, ${row.source})`,
      refType: "settlement",
      refId: row.id,
      groupId,
      lines: [
        { accountCode: accountCodes.memberPayable(toMemberId), accountType: "liability", amountCents, groupId, memberId: toMemberId },
        { accountCode: accountCodes.memberReceivable(fromMemberId), accountType: "asset", amountCents: -amountCents, groupId, memberId: fromMemberId },
      ],
    });
    const [settlement] = await tx.update(settlements).set({ ledgerEntryId: entryId }).where(eq(settlements.id, row.id)).returning();
    if (source !== "auto_rule") {
      // Paying answers any nudges this person had waiting. (A rule firing isn't a response.)
      await tx
        .update(nudges)
        .set({ respondedAt: now })
        .where(and(eq(nudges.groupId, groupId), eq(nudges.memberId, fromMemberId), eq(nudges.status, "sent"), isNull(nudges.respondedAt)));
    }
    return { settlement, duplicate: false };
  });
}

/** Can this member undo this settlement right now? The receiver and the group owner always can; the payer for 24 hours. */
export function canUndo(s: Settlement, acting: Pick<Member, "id" | "role">, now = new Date()): boolean {
  if (s.status !== "recorded") return false;
  if (acting.id === s.toMemberId || acting.role === "owner") return true;
  return acting.id === s.fromMemberId && now.getTime() - s.createdAt.getTime() <= config.settle.undoWindowHours * 3_600_000;
}

/** Undo a settlement. The ledger keeps the original entry and adds its reversal. */
export async function undoSettlement(db: DB, settlementId: string, acting: Pick<Member, "id" | "role" | "groupId">, now = new Date()) {
  const [s] = await db.select().from(settlements).where(eq(settlements.id, settlementId));
  if (!s || s.groupId !== acting.groupId) throw new UserError("Payment not found");
  if (s.status === "undone") return s;
  if (!canUndo(s, acting, now)) {
    throw new NotAllowedError(
      acting.id === s.fromMemberId ? `Payments can be undone for ${config.settle.undoWindowHours} hours. Ask whoever was paid to flag it instead.` : undefined,
    );
  }
  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(settlements)
      .set({ status: "undone", undoneAt: now })
      .where(and(eq(settlements.id, settlementId), eq(settlements.status, "recorded")))
      .returning();
    if (!updated) return s;
    if (s.ledgerEntryId) await reverseEntry(tx, s.ledgerEntryId, "settlement undone");
    return updated;
  });
}

export async function undoSettlementAsUser(db: DB, settlementId: string, userId: string, now = new Date()) {
  const [s] = await db.select({ groupId: settlements.groupId }).from(settlements).where(eq(settlements.id, settlementId));
  if (!s) throw new UserError("Payment not found");
  return undoSettlement(db, settlementId, await requireMembership(db, s.groupId, userId), now);
}

export async function listSettlements(db: DB, groupId: string, limit = 15) {
  return db.select().from(settlements).where(eq(settlements.groupId, groupId)).orderBy(desc(settlements.createdAt)).limit(limit);
}

/**
 * How long a member's oldest unpaid share has been waiting, in days.
 * Their payments and the money others owe them are applied to their oldest
 * shares first, so this is the age of the first share still uncovered.
 */
export async function memberDaysOverdue(db: DB, groupId: string, memberId: string, today: string): Promise<number> {
  const shares = await db
    .select({ memberId: billShares.memberId, paidBy: bills.paidByMemberId, amountCents: billShares.amountCents, date: bills.billDate })
    .from(billShares)
    .innerJoin(bills, eq(bills.id, billShares.billId))
    .where(and(eq(bills.groupId, groupId), eq(bills.status, "active")));
  const paid = await db
    .select({ from: settlements.fromMemberId, to: settlements.toMemberId, amountCents: settlements.amountCents })
    .from(settlements)
    .where(and(eq(settlements.groupId, groupId), eq(settlements.status, "recorded")));

  const debts = shares.filter((s) => s.memberId === memberId && s.paidBy !== memberId).map((s) => ({ date: s.date, amountCents: s.amountCents }));
  let covered = 0;
  for (const s of shares) if (s.paidBy === memberId && s.memberId !== memberId) covered += s.amountCents;
  for (const p of paid) covered += p.from === memberId ? p.amountCents : p.to === memberId ? -p.amountCents : 0;
  return daysOverdue(debts, covered, today);
}
