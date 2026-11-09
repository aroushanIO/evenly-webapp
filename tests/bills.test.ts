import { beforeAll, describe, expect, it } from "vitest";
import type { DB } from "@/db/client";
import { createBill, createRecurringBill, generateDueRecurringBills, listBills, voidBill } from "@/domain/bills";
import { groupBalances } from "@/domain/groups";
import { trialBalance } from "@/ledger/ledger";
import type { OutboxNotifier } from "@/providers/dev";
import { apartment, freshDb, signUp } from "./factory";

let db: DB;
let notifier: OutboxNotifier;
beforeAll(async () => {
  ({ db, notifier } = await freshDb());
});

describe("bills and the ledger", () => {
  it("a $90 bill paid by the owner, split 3 ways: each roommate owes $30, owner is owed $60", async () => {
    const a = await apartment(db, notifier, "b1@purdue.edu");
    const { bill, shares } = await createBill(db, {
      groupId: a.group.id,
      actingUserId: a.user.id,
      title: "Internet",
      totalCents: 9000,
      billDate: "2026-11-01",
      paidByMemberId: a.ownerMember.id,
      split: { method: "equal", memberIds: [a.ownerMember.id, a.rahul.id, a.sam.id] },
    });
    expect(bill.totalCents).toBe(9000);
    expect(shares.reduce((s, x) => s + x.amountCents, 0)).toBe(9000);
    const bal = await groupBalances(db, a.group.id);
    expect(bal.get(a.ownerMember.id)).toBe(6000);
    expect(bal.get(a.rahul.id)).toBe(-3000);
    expect(bal.get(a.sam.id)).toBe(-3000);
    expect([...bal.values()].reduce((s, x) => s + x, 0)).toBe(0);
    expect(await trialBalance(db)).toBe(0);
  });

  it("handles a bill paid by a roommate, split by percent", async () => {
    const a = await apartment(db, notifier, "b2@purdue.edu");
    await createBill(db, {
      groupId: a.group.id,
      actingUserId: a.user.id,
      title: "Rent",
      totalCents: 180_001,
      billDate: "2026-11-01",
      paidByMemberId: a.rahul.id,
      split: { method: "percent", parts: [{ memberId: a.ownerMember.id, bps: 4000 }, { memberId: a.rahul.id, bps: 3000 }, { memberId: a.sam.id, bps: 3000 }] },
    });
    const bal = await groupBalances(db, a.group.id);
    expect(bal.get(a.ownerMember.id)! + bal.get(a.sam.id)!).toBe(-bal.get(a.rahul.id)!);
    expect([...bal.values()].reduce((s, x) => s + x, 0)).toBe(0);
  });

  it("rejects exact splits that don't add up", async () => {
    const a = await apartment(db, notifier, "b3@purdue.edu");
    await expect(
      createBill(db, {
        groupId: a.group.id,
        actingUserId: a.user.id,
        title: "Groceries",
        totalCents: 5000,
        billDate: "2026-11-02",
        paidByMemberId: a.ownerMember.id,
        split: { method: "exact", amounts: [{ memberId: a.ownerMember.id, amountCents: 2500 }, { memberId: a.rahul.id, amountCents: 2400 }] },
      }),
    ).rejects.toThrow(/\$1.00 short/);
    expect(await listBills(db, a.group.id)).toHaveLength(0);
  });

  it("saving the same form twice (same idempotency key) creates one bill", async () => {
    const a = await apartment(db, notifier, "b4@purdue.edu");
    const input = {
      groupId: a.group.id,
      actingUserId: a.user.id,
      title: "Costco",
      totalCents: 7500,
      billDate: "2026-11-03",
      paidByMemberId: a.ownerMember.id,
      split: { method: "equal" as const, memberIds: [a.ownerMember.id, a.rahul.id, a.sam.id] },
      idempotencyKey: "form-abc-123",
    };
    const [one, two] = await Promise.all([createBill(db, input), createBill(db, input)]);
    expect(new Set([one.bill.id, two.bill.id]).size).toBe(1);
    expect(await listBills(db, a.group.id)).toHaveLength(1);
    expect((await groupBalances(db, a.group.id)).get(a.ownerMember.id)).toBe(5000);
  });

  it("voiding a bill reverses it in the ledger without deleting history", async () => {
    const a = await apartment(db, notifier, "b5@purdue.edu");
    const { bill } = await createBill(db, {
      groupId: a.group.id,
      actingUserId: a.user.id,
      title: "Pizza",
      totalCents: 3000,
      billDate: "2026-11-04",
      paidByMemberId: a.ownerMember.id,
      split: { method: "equal", memberIds: [a.ownerMember.id, a.rahul.id, a.sam.id] },
    });
    await voidBill(db, bill.id, a.user.id);
    await voidBill(db, bill.id, a.user.id); // second void is a no-op
    const bal = await groupBalances(db, a.group.id);
    for (const v of bal.values()) expect(v).toBe(0);
    const [row] = await listBills(db, a.group.id);
    expect(row.bill.status).toBe("voided");
    expect(await trialBalance(db)).toBe(0);
  });

  it("people outside the group can't add bills, and splits can't include outsiders", async () => {
    const a = await apartment(db, notifier, "b6@purdue.edu");
    const b = await apartment(db, notifier, "b7@purdue.edu");
    const { user: stranger } = await signUp(db, notifier, "nosy@purdue.edu", "Nosy");
    const base = { groupId: a.group.id, title: "X", totalCents: 1000, billDate: "2026-11-05", paidByMemberId: a.ownerMember.id };
    await expect(createBill(db, { ...base, actingUserId: stranger.id, split: { method: "equal", memberIds: [a.ownerMember.id] } })).rejects.toThrow();
    await expect(createBill(db, { ...base, actingUserId: a.user.id, split: { method: "equal", memberIds: [a.ownerMember.id, b.rahul.id] } })).rejects.toThrow(/in this group/);
  });

  it("validates title, amount and date", async () => {
    const a = await apartment(db, notifier, "b8@purdue.edu");
    const base = { groupId: a.group.id, actingUserId: a.user.id, paidByMemberId: a.ownerMember.id, split: { method: "equal" as const, memberIds: [a.ownerMember.id, a.rahul.id] } };
    await expect(createBill(db, { ...base, title: "", totalCents: 100, billDate: "2026-11-05" })).rejects.toThrow(/title/);
    await expect(createBill(db, { ...base, title: "A", totalCents: 0, billDate: "2026-11-05" })).rejects.toThrow(/more than/);
    await expect(createBill(db, { ...base, title: "A", totalCents: 100, billDate: "2026-02-30" })).rejects.toThrow(/date/);
  });
});

describe("recurring monthly bills", () => {
  it("creates each month's bill exactly once, on or after its day", async () => {
    const a = await apartment(db, notifier, "r1@purdue.edu");
    await createRecurringBill(db, {
      groupId: a.group.id,
      actingUserId: a.user.id,
      title: "Rent",
      totalCents: 150_000,
      dayOfMonth: 5,
      startsOn: "2026-11-01",
      paidByMemberId: a.ownerMember.id,
      split: { method: "equal", memberIds: [a.ownerMember.id, a.rahul.id, a.sam.id] },
    });
    const nov4 = new Date("2026-11-04T17:00:00Z");
    const nov5 = new Date("2026-11-05T17:00:00Z");
    const nov20 = new Date("2026-11-20T17:00:00Z");
    const dec6 = new Date("2026-12-06T17:00:00Z");

    expect((await generateDueRecurringBills(db, nov4, a.group.id)).created).toHaveLength(0);
    expect((await generateDueRecurringBills(db, nov5, a.group.id)).created).toHaveLength(1);
    expect((await generateDueRecurringBills(db, nov20, a.group.id)).created).toHaveLength(0);
    const [r1, r2] = await Promise.all([generateDueRecurringBills(db, dec6, a.group.id), generateDueRecurringBills(db, dec6, a.group.id)]);
    expect(r1.created.length + r2.created.length).toBe(1);

    const list = await listBills(db, a.group.id);
    expect(list.map((b) => b.bill.billDate).sort()).toEqual(["2026-11-05", "2026-12-05"]);
    expect((await groupBalances(db, a.group.id)).get(a.ownerMember.id)).toBe(200_000);
  });

  it("rejects a recurring day that some months don't have", async () => {
    const a = await apartment(db, notifier, "r2@purdue.edu");
    await expect(
      createRecurringBill(db, {
        groupId: a.group.id, actingUserId: a.user.id, title: "Rent", totalCents: 1000, dayOfMonth: 31, startsOn: "2026-11-01",
        paidByMemberId: a.ownerMember.id, split: { method: "equal", memberIds: [a.ownerMember.id] },
      }),
    ).rejects.toThrow(/between 1 and 28/);
  });
});
