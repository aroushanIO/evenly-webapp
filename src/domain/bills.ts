import { and, desc, eq, inArray, lte } from "drizzle-orm";
import { config } from "@/config";
import type { DB } from "@/db/client";
import { billShares, bills, groupMembers, recurringBills } from "@/db/schema";
import { isISODate, todayISO } from "@/lib/dates";
import type { Cents } from "@/lib/money";
import { computeSplit, SplitError, type ShareResult, type SplitInput } from "@/lib/splits";
import { accountCodes, entriesFor, postEntry, reverseEntry, type LineInput } from "@/ledger/ledger";
import { UserError } from "./errors";
import { requireMembership } from "./groups";

export type Bill = typeof bills.$inferSelect;
export type BillShare = typeof billShares.$inferSelect;

export type NewBillInput = {
  groupId: string;
  actingUserId: string;
  title: string;
  totalCents: Cents;
  billDate: string;
  paidByMemberId: string;
  split: SplitInput;
  receiptKey?: string | null;
  /** Sent by the form so a double-tap on "Save" can't create two bills. */
  idempotencyKey?: string;
};

function splitMemberIds(split: SplitInput): string[] {
  if (split.method === "equal") return split.memberIds;
  if (split.method === "exact") return split.amounts.map((a) => a.memberId);
  return split.parts.map((p) => p.memberId);
}

function validateBasics(title: string, totalCents: Cents, billDate: string) {
  const t = title.trim();
  if (!t) throw new UserError("Give the bill a title");
  if (t.length > 80) throw new UserError("Keep the title under 80 characters");
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0) throw new UserError("The total must be more than $0");
  if (totalCents > config.bills.maxTotalCents) throw new UserError("That bill is over the limit for now");
  if (!isISODate(billDate)) throw new UserError("Pick a valid date");
  return t;
}

async function checkMembersInGroup(db: DB, groupId: string, memberIds: string[]) {
  const rows = await db
    .select({ id: groupMembers.id, status: groupMembers.status })
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), inArray(groupMembers.id, memberIds)));
  const ok = new Set(rows.filter((r) => r.status !== "removed").map((r) => r.id));
  for (const id of memberIds) if (!ok.has(id)) throw new UserError("Everyone in the split has to be in this group");
}

/** The ledger entry for a bill: each non-payer now owes their share, and the payer is owed the sum. */
function billLines(groupId: string, payerId: string, shares: ShareResult): LineInput[] {
  const lines: LineInput[] = [];
  let owedToPayer = 0;
  for (const s of shares) {
    if (s.memberId === payerId || s.amountCents === 0) continue;
    lines.push({ accountCode: accountCodes.memberReceivable(s.memberId), accountType: "asset", amountCents: s.amountCents, groupId, memberId: s.memberId });
    owedToPayer += s.amountCents;
  }
  if (owedToPayer > 0) {
    lines.push({ accountCode: accountCodes.memberPayable(payerId), accountType: "liability", amountCents: -owedToPayer, groupId, memberId: payerId });
  }
  return lines;
}

/** Inner create, shared by one-time and recurring bills. Assumes the caller checked access. */
async function insertBill(
  db: DB,
  v: Omit<NewBillInput, "actingUserId"> & { createdByUserId: string; recurringBillId?: string; periodKey?: string },
): Promise<{ bill: Bill; shares: BillShare[]; duplicate: boolean }> {
  const title = validateBasics(v.title, v.totalCents, v.billDate);
  const memberIds = splitMemberIds(v.split);

  let shares: ShareResult;
  try {
    shares = computeSplit(v.totalCents, v.split);
  } catch (e) {
    if (e instanceof SplitError) throw new UserError(e.message);
    throw e;
  }

  return db.transaction(async (tx) => {
    await checkMembersInGroup(tx, v.groupId, [...new Set([...memberIds, v.paidByMemberId])]);

    const inserted = await tx
      .insert(bills)
      .values({
        groupId: v.groupId,
        title,
        totalCents: v.totalCents,
        billDate: v.billDate,
        paidByMemberId: v.paidByMemberId,
        splitMethod: v.split.method,
        receiptKey: v.receiptKey ?? null,
        recurringBillId: v.recurringBillId ?? null,
        periodKey: v.periodKey ?? null,
        idempotencyKey: v.idempotencyKey ?? null,
        createdByUserId: v.createdByUserId,
      })
      .onConflictDoNothing()
      .returning();

    if (inserted.length === 0) {
      // Same idempotency key, or this recurring month already exists.
      const where = v.idempotencyKey
        ? eq(bills.idempotencyKey, v.idempotencyKey)
        : and(eq(bills.recurringBillId, v.recurringBillId!), eq(bills.periodKey, v.periodKey!));
      const [existing] = await tx.select().from(bills).where(where);
      if (!existing) throw new Error("Bill conflict without a matching bill");
      const existingShares = await tx.select().from(billShares).where(eq(billShares.billId, existing.id));
      return { bill: existing, shares: existingShares, duplicate: true };
    }

    const bill = inserted[0];
    const shareRows = await tx
      .insert(billShares)
      .values(shares.map((s) => ({ billId: bill.id, memberId: s.memberId, amountCents: s.amountCents, percentBps: s.percentBps ?? null })))
      .returning();

    const lines = billLines(v.groupId, v.paidByMemberId, shares);
    if (lines.length >= 2) {
      await postEntry(tx, {
        kind: "bill.created",
        idempotencyKey: `bill:${bill.id}`,
        description: `${title} — ${shareRows.length} way split`,
        refType: "bill",
        refId: bill.id,
        groupId: v.groupId,
        lines,
      });
    }
    return { bill, shares: shareRows, duplicate: false };
  });
}

export async function createBill(db: DB, input: NewBillInput) {
  await requireMembership(db, input.groupId, input.actingUserId);
  const { actingUserId, ...rest } = input;
  return insertBill(db, { ...rest, createdByUserId: actingUserId });
}

/** Cancel a bill. The ledger keeps the original and adds a reversal. */
export async function voidBill(db: DB, billId: string, actingUserId: string) {
  const [bill] = await db.select().from(bills).where(eq(bills.id, billId));
  if (!bill) throw new UserError("Bill not found");
  await requireMembership(db, bill.groupId, actingUserId);
  if (bill.status === "voided") return bill;
  return db.transaction(async (tx) => {
    const [updated] = await tx.update(bills).set({ status: "voided" }).where(and(eq(bills.id, billId), eq(bills.status, "active"))).returning();
    if (!updated) return bill;
    await tx.update(billShares).set({ status: "voided" }).where(eq(billShares.billId, billId));
    for (const e of await entriesFor(tx, "bill", billId)) {
      if (e.kind === "bill.created") await reverseEntry(tx, e.id, `${bill.title} was cancelled`);
    }
    return updated;
  });
}

export async function listBills(db: DB, groupId: string) {
  const rows = await db.select().from(bills).where(eq(bills.groupId, groupId)).orderBy(desc(bills.billDate), desc(bills.createdAt));
  if (rows.length === 0) return [];
  const shares = await db.select().from(billShares).where(inArray(billShares.billId, rows.map((b) => b.id)));
  return rows.map((b) => ({ bill: b, shares: shares.filter((s) => s.billId === b.id) }));
}

/* ---------------- Recurring monthly bills ---------------- */

export type NewRecurringInput = Omit<NewBillInput, "billDate" | "receiptKey" | "idempotencyKey"> & {
  dayOfMonth: number;
  startsOn: string;
};

export async function createRecurringBill(db: DB, input: NewRecurringInput) {
  await requireMembership(db, input.groupId, input.actingUserId);
  const title = validateBasics(input.title, input.totalCents, input.startsOn);
  if (!Number.isInteger(input.dayOfMonth) || input.dayOfMonth < 1 || input.dayOfMonth > config.bills.recurringMaxDayOfMonth) {
    throw new UserError(`Pick a day between 1 and ${config.bills.recurringMaxDayOfMonth}`);
  }
  try {
    computeSplit(input.totalCents, input.split); // validate now, not next month
  } catch (e) {
    if (e instanceof SplitError) throw new UserError(e.message);
    throw e;
  }
  await checkMembersInGroup(db, input.groupId, [...new Set([...splitMemberIds(input.split), input.paidByMemberId])]);
  const [row] = await db
    .insert(recurringBills)
    .values({
      groupId: input.groupId,
      title,
      totalCents: input.totalCents,
      dayOfMonth: input.dayOfMonth,
      paidByMemberId: input.paidByMemberId,
      splitMethod: input.split.method,
      splitSpec: input.split,
      startsOn: input.startsOn,
      createdByUserId: input.actingUserId,
    })
    .returning();
  return row;
}

export async function listRecurring(db: DB, groupId: string) {
  return db.select().from(recurringBills).where(and(eq(recurringBills.groupId, groupId), eq(recurringBills.active, true)));
}

export async function stopRecurring(db: DB, recurringId: string, actingUserId: string) {
  const [r] = await db.select().from(recurringBills).where(eq(recurringBills.id, recurringId));
  if (!r) throw new UserError("Not found");
  await requireMembership(db, r.groupId, actingUserId);
  await db.update(recurringBills).set({ active: false }).where(eq(recurringBills.id, recurringId));
}

/**
 * Create this month's bill for every recurring bill that is due today or earlier.
 * Safe to run as often as you like: each month is created at most once.
 * Runs from a scheduled job (and when someone opens a group page).
 */
export async function generateDueRecurringBills(db: DB, now = new Date(), groupId?: string) {
  const today = todayISO(now);
  const [y, m, d] = today.split("-").map(Number);
  const periodKey = `${y}-${String(m).padStart(2, "0")}`;
  const conds = [eq(recurringBills.active, true), lte(recurringBills.startsOn, today), lte(recurringBills.dayOfMonth, d)];
  if (groupId) conds.push(eq(recurringBills.groupId, groupId));
  const due = await db.select().from(recurringBills).where(and(...conds));

  const created: Bill[] = [];
  const skipped: { recurringId: string; reason: string }[] = [];
  for (const r of due) {
    const billDate = `${periodKey}-${String(r.dayOfMonth).padStart(2, "0")}`;
    if (billDate < r.startsOn) continue;
    try {
      const res = await insertBill(db, {
        groupId: r.groupId,
        title: r.title,
        totalCents: r.totalCents,
        billDate,
        paidByMemberId: r.paidByMemberId,
        split: r.splitSpec as SplitInput,
        createdByUserId: r.createdByUserId,
        recurringBillId: r.id,
        periodKey,
      });
      if (!res.duplicate) created.push(res.bill);
    } catch (e) {
      skipped.push({ recurringId: r.id, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return { created, skipped };
}
