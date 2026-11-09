import { and, eq, inArray, sql } from "drizzle-orm";
import type { DB } from "@/db/client";
import { ledgerAccounts, ledgerEntries, ledgerLines } from "@/db/schema";
import { assertCents, type Cents } from "@/lib/money";

/**
 * The ledger: every movement of money (or promise of money) is a journal entry
 * whose lines add up to zero. Positive = debit, negative = credit.
 *
 * Rules enforced here AND by the database:
 *  - amounts are whole cents, never zero
 *  - every entry balances to zero and has 2+ lines
 *  - entries are never edited or deleted (fix mistakes with a reversal)
 *  - every entry has an idempotency key; posting the same key twice is a no-op
 */

export type AccountType = "asset" | "liability" | "revenue" | "expense";

export const accountCodes = {
  memberReceivable: (memberId: string) => `member_receivable:${memberId}`,
  memberPayable: (memberId: string) => `member_payable:${memberId}`,
  clearing: "platform:clearing",
  feeRevenue: "platform:fee_revenue",
  fronted: "platform:fronted",
  losses: "platform:losses",
} as const;

export type LineInput = {
  accountCode: string;
  accountType: AccountType;
  amountCents: Cents;
  groupId?: string | null;
  memberId?: string | null;
};

export type EntryInput = {
  kind: string;
  idempotencyKey: string;
  description: string;
  refType?: string;
  refId?: string;
  groupId?: string | null;
  lines: LineInput[];
};

export class LedgerError extends Error {}

export function validateLines(lines: LineInput[]) {
  if (lines.length < 2) throw new LedgerError("An entry needs at least two lines");
  let sum = 0;
  for (const l of lines) {
    assertCents(l.amountCents, "line amount");
    if (l.amountCents === 0) throw new LedgerError("Ledger lines cannot be zero");
    sum += l.amountCents;
  }
  if (sum !== 0) throw new LedgerError(`Entry does not balance (off by ${sum} cents)`);
}

async function ensureAccounts(db: DB, lines: LineInput[]): Promise<Map<string, string>> {
  const unique = new Map<string, LineInput>();
  for (const l of lines) unique.set(l.accountCode, l);
  await db
    .insert(ledgerAccounts)
    .values(
      [...unique.values()].map((l) => ({
        code: l.accountCode,
        type: l.accountType,
        groupId: l.groupId ?? null,
        memberId: l.memberId ?? null,
      })),
    )
    .onConflictDoNothing({ target: ledgerAccounts.code });
  const rows = await db
    .select({ id: ledgerAccounts.id, code: ledgerAccounts.code })
    .from(ledgerAccounts)
    .where(inArray(ledgerAccounts.code, [...unique.keys()]));
  return new Map(rows.map((r) => [r.code, r.id]));
}

/**
 * Post an entry. Must be called inside a transaction (pass the tx).
 * Returns duplicate: true if this idempotency key was already posted.
 */
export async function postEntry(db: DB, input: EntryInput): Promise<{ entryId: string; duplicate: boolean }> {
  validateLines(input.lines);

  const inserted = await db
    .insert(ledgerEntries)
    .values({
      kind: input.kind,
      idempotencyKey: input.idempotencyKey,
      description: input.description,
      refType: input.refType ?? null,
      refId: input.refId ?? null,
      groupId: input.groupId ?? null,
    })
    .onConflictDoNothing({ target: ledgerEntries.idempotencyKey })
    .returning({ id: ledgerEntries.id });

  if (inserted.length === 0) {
    const [existing] = await db
      .select({ id: ledgerEntries.id })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.idempotencyKey, input.idempotencyKey));
    return { entryId: existing.id, duplicate: true };
  }

  const entryId = inserted[0].id;
  const accountIds = await ensureAccounts(db, input.lines);
  await db.insert(ledgerLines).values(
    input.lines.map((l) => ({
      entryId,
      accountId: accountIds.get(l.accountCode)!,
      amountCents: l.amountCents,
    })),
  );
  return { entryId, duplicate: false };
}

/** Post the exact opposite of an existing entry. Idempotent per original entry. */
export async function reverseEntry(db: DB, entryId: string, reason: string) {
  const [entry] = await db.select().from(ledgerEntries).where(eq(ledgerEntries.id, entryId));
  if (!entry) throw new LedgerError("Entry not found");
  const lines = await db
    .select({ amountCents: ledgerLines.amountCents, code: ledgerAccounts.code, type: ledgerAccounts.type, groupId: ledgerAccounts.groupId, memberId: ledgerAccounts.memberId })
    .from(ledgerLines)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerLines.accountId))
    .where(eq(ledgerLines.entryId, entryId));
  return postEntry(db, {
    kind: `${entry.kind}.reversal`,
    idempotencyKey: `reversal:${entryId}`,
    description: `Reversal: ${reason}`,
    refType: entry.refType ?? undefined,
    refId: entry.refId ?? undefined,
    groupId: entry.groupId,
    lines: lines.map((l) => ({
      accountCode: l.code,
      accountType: l.type,
      amountCents: -l.amountCents,
      groupId: l.groupId,
      memberId: l.memberId,
    })),
  });
}

/** Balances (debits minus credits) for a set of account codes. Missing accounts are 0. */
export async function balances(db: DB, codes: string[]): Promise<Map<string, Cents>> {
  const out = new Map<string, Cents>(codes.map((c) => [c, 0]));
  if (codes.length === 0) return out;
  const rows = await db
    .select({ code: ledgerAccounts.code, total: sql<string>`coalesce(sum(${ledgerLines.amountCents}), 0)` })
    .from(ledgerAccounts)
    .leftJoin(ledgerLines, eq(ledgerLines.accountId, ledgerAccounts.id))
    .where(inArray(ledgerAccounts.code, codes))
    .groupBy(ledgerAccounts.code);
  for (const r of rows) out.set(r.code, Number(r.total));
  return out;
}

/** Sum of every line in the ledger. Always 0 if the books are healthy. */
export async function trialBalance(db: DB): Promise<Cents> {
  const [row] = await db.select({ total: sql<string>`coalesce(sum(${ledgerLines.amountCents}), 0)` }).from(ledgerLines);
  return Number(row.total);
}

export async function entriesFor(db: DB, refType: string, refId: string) {
  return db
    .select()
    .from(ledgerEntries)
    .where(and(eq(ledgerEntries.refType, refType), eq(ledgerEntries.refId, refId)));
}
