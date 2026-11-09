import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createEmbeddedDb, type DB } from "@/db/client";
import { ledgerLines } from "@/db/schema";
import { errorText } from "./helpers";
import { accountCodes, balances, LedgerError, postEntry, reverseEntry, trialBalance } from "@/ledger/ledger";

let db: DB;
beforeAll(async () => {
  db = await createEmbeddedDb();
});

const line = (code: string, amountCents: number) => ({ accountCode: code, accountType: "asset" as const, amountCents });

describe("ledger", () => {
  it("posts a balanced entry and keeps the books at zero", async () => {
    await db.transaction((tx) =>
      postEntry(tx, {
        kind: "test",
        idempotencyKey: "t1",
        description: "test",
        lines: [line("a", 1234), line("b", -1234)],
      }),
    );
    const b = await balances(db, ["a", "b", "never_used"]);
    expect(b.get("a")).toBe(1234);
    expect(b.get("b")).toBe(-1234);
    expect(b.get("never_used")).toBe(0);
    expect(await trialBalance(db)).toBe(0);
  });

  it("rejects unbalanced entries in code", async () => {
    await expect(
      postEntry(db, { kind: "t", idempotencyKey: "bad1", description: "x", lines: [line("a", 100), line("b", -99)] }),
    ).rejects.toThrow(LedgerError);
  });

  it("rejects fractional cents, zero lines and single-line entries", async () => {
    await expect(postEntry(db, { kind: "t", idempotencyKey: "bad2", description: "x", lines: [line("a", 1.5), line("b", -1.5)] })).rejects.toThrow();
    await expect(postEntry(db, { kind: "t", idempotencyKey: "bad3", description: "x", lines: [line("a", 0), line("b", 0)] })).rejects.toThrow();
    await expect(postEntry(db, { kind: "t", idempotencyKey: "bad4", description: "x", lines: [line("a", 0)] })).rejects.toThrow();
  });

  it("the database itself refuses an unbalanced entry, even bypassing the code", async () => {
    const msg = await errorText(() =>
      db.transaction(async (tx) => {
        const { entryId } = await postEntry(tx, { kind: "t", idempotencyKey: "raw1", description: "x", lines: [line("a", 5), line("b", -5)] });
        const res = (await tx.execute(sql`select id from ledger_accounts where code = 'a'`)) as unknown as { rows: { id: string }[] };
        const [acct] = res.rows;
        await tx.insert(ledgerLines).values({ entryId, accountId: acct.id, amountCents: 1 });
      }),
    );
    expect(msg).toMatch(/does not balance/);
    expect(await trialBalance(db)).toBe(0);
  });

  it("is append-only: updates and deletes are blocked by the database", async () => {
    expect(await errorText(() => db.execute(sql`update ledger_lines set amount_cents = 1`))).toMatch(/append-only/);
    expect(await errorText(() => db.execute(sql`delete from ledger_lines`))).toMatch(/append-only/);
    expect(await errorText(() => db.execute(sql`delete from ledger_entries`))).toMatch(/append-only/);
    expect(await errorText(() => db.execute(sql`truncate ledger_lines cascade`))).toMatch(/append-only/);
  });

  it("is idempotent: posting the same key twice changes nothing", async () => {
    const input = { kind: "t", idempotencyKey: "same-key", description: "x", lines: [line("c", 700), line("d", -700)] };
    const first = await db.transaction((tx) => postEntry(tx, input));
    const second = await db.transaction((tx) => postEntry(tx, input));
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.entryId).toBe(first.entryId);
    expect((await balances(db, ["c"])).get("c")).toBe(700);
  });

  it("reverses an entry exactly once", async () => {
    const { entryId } = await db.transaction((tx) =>
      postEntry(tx, { kind: "t", idempotencyKey: "rev-me", description: "x", lines: [line("e", 250), line("f", -250)] }),
    );
    await db.transaction((tx) => reverseEntry(tx, entryId, "oops"));
    const again = await db.transaction((tx) => reverseEntry(tx, entryId, "oops"));
    expect(again.duplicate).toBe(true);
    const b = await balances(db, ["e", "f"]);
    expect(b.get("e")).toBe(0);
    expect(b.get("f")).toBe(0);
    expect(await trialBalance(db)).toBe(0);
  });

  it("builds account codes per member", () => {
    expect(accountCodes.memberReceivable("m1")).toBe("member_receivable:m1");
    expect(accountCodes.memberPayable("m1")).toBe("member_payable:m1");
  });
});
