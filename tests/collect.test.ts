import { beforeAll, describe, expect, it } from "vitest";
import type { DB } from "@/db/client";
import { createBill, voidBill } from "@/domain/bills";
import { groupBalances } from "@/domain/groups";
import { closePayRequest, createPayRequest, listOpenPayRequests, markPaidFromLink, payRequestBySlug } from "@/domain/payRequests";
import { saveHandles } from "@/domain/profile";
import { groupTransfers, recordSettlement, undoSettlement } from "@/domain/settlements";
import { trialBalance } from "@/ledger/ledger";
import { netPositions, pairwiseDebts } from "@/lib/debts";
import { buildPayMessage, duePhrase } from "@/lib/payMessage";
import { cashAppLink, cleanCashtag, cleanVenmo, payOptions, venmoLink } from "@/lib/paylinks";
import type { OutboxNotifier } from "@/providers/dev";
import { apartment, freshDb } from "./factory";

let db: DB;
let notifier: OutboxNotifier;
beforeAll(async () => {
  ({ db, notifier } = await freshDb());
});

type Apt = Awaited<ReturnType<typeof apartment>>;
const rent = (a: Apt, totalCents = 126_000, paidBy = a.ownerMember.id) =>
  createBill(db, {
    groupId: a.group.id,
    actingUserId: a.user.id,
    title: "Rent",
    totalCents,
    billDate: "2026-11-01",
    paidByMemberId: paidBy,
    split: { method: "equal", memberIds: [a.ownerMember.id, a.rahul.id, a.sam.id] },
  });

describe("group chat message", () => {
  const link = "https://givemy.cash/abc";
  it("writes the rent example", () => {
    // 2026-11-16 is a Monday, so the 20th is "Friday".
    expect(buildPayMessage({ title: "Rent", dueDate: "2026-11-20", today: "2026-11-16", debtors: ["Riya", "Sam"], totalCents: 42_000, link })).toBe(
      `Rent's due Friday 🏠 Riya and Sam still owe $420. Tap to settle: ${link}`,
    );
  });
  it("handles one person, cents, no title and overdue dates", () => {
    expect(buildPayMessage({ today: "2026-11-16", debtors: ["Sam"], totalCents: 4_150, link })).toBe(`Time to settle up 💸 Sam still owes $41.50. Tap to settle: ${link}`);
    expect(buildPayMessage({ title: "Utilities", dueDate: "2026-11-10", today: "2026-11-16", debtors: ["A", "B", "C"], totalCents: 9_000, link })).toBe(
      `Utilities was due Nov 10 ⚡ A, B and C still owe $90. Tap to settle: ${link}`,
    );
    expect(duePhrase("2026-11-16", "2026-11-16")).toBe("due today");
    expect(duePhrase("2026-11-17", "2026-11-16")).toBe("due tomorrow");
    expect(duePhrase("2026-12-20", "2026-11-16")).toBe("due Dec 20");
  });
});

describe("pay-now links", () => {
  it("builds Venmo and Cash App links with the amount filled in", () => {
    expect(venmoLink("abhi-r", 42_000, "Evenly: Rent")).toBe("https://venmo.com/?txn=pay&audience=private&recipients=abhi-r&amount=420.00&note=Evenly%3A+Rent");
    expect(cashAppLink("abhir", 4_150)).toBe("https://cash.app/$abhir/41.50");
    expect(payOptions({ venmoHandle: null, cashappTag: null, zelleContact: "a@purdue.edu" }, 100, "x")).toEqual([{ method: "zelle", label: "Zelle", copy: "a@purdue.edu" }]);
  });
  it("cleans and validates handles", () => {
    expect(cleanVenmo(" @abhi-r ")).toBe("abhi-r");
    expect(cleanCashtag("$abhir")).toBe("abhir");
    expect(cleanVenmo("")).toBeNull();
    expect(() => cleanVenmo("a b")).toThrow();
    expect(() => cleanCashtag("https://evil.example/x")).toThrow();
  });
});

describe("pairwise debts", () => {
  it("nets each pair and drops zeros", () => {
    const out = pairwiseDebts([
      { from: "a", to: "b", amountCents: 3000 },
      { from: "b", to: "a", amountCents: 1000 },
      { from: "c", to: "a", amountCents: 500 },
      { from: "a", to: "c", amountCents: 500 },
    ]);
    expect(out).toEqual([{ from: "a", to: "b", amountCents: 2000 }]);
  });
});

describe("settlements", () => {
  it("marking a share paid updates balances through the ledger", async () => {
    const a = await apartment(db, notifier, "s1@purdue.edu");
    await rent(a);
    expect(await groupTransfers(db, a.group.id)).toEqual(
      [
        { from: a.rahul.id, to: a.ownerMember.id, amountCents: 42_000 },
        { from: a.sam.id, to: a.ownerMember.id, amountCents: 42_000 },
      ].sort((x, y) => x.from.localeCompare(y.from)),
    );
    const { settlement } = await recordSettlement(db, { groupId: a.group.id, fromMemberId: a.rahul.id, toMemberId: a.ownerMember.id, amountCents: 42_000, method: "venmo" });
    expect(settlement.ledgerEntryId).toBeTruthy();
    const bal = await groupBalances(db, a.group.id);
    expect(bal.get(a.rahul.id)).toBe(0);
    expect(bal.get(a.ownerMember.id)).toBe(42_000);
    expect(bal.get(a.sam.id)).toBe(-42_000);
    expect(await trialBalance(db)).toBe(0);
    expect(await groupTransfers(db, a.group.id)).toEqual([{ from: a.sam.id, to: a.ownerMember.id, amountCents: 42_000 }]);
  });

  it("who-owes-whom always nets to the ledger balances", async () => {
    const a = await apartment(db, notifier, "s2@purdue.edu");
    await rent(a);
    await rent(a, 9_001, a.rahul.id);
    const groceries = await rent(a, 6_420, a.sam.id);
    await recordSettlement(db, { groupId: a.group.id, fromMemberId: a.sam.id, toMemberId: a.ownerMember.id, amountCents: 10_000 });
    await voidBill(db, groceries.bill.id, a.user.id);
    const net = netPositions(await groupTransfers(db, a.group.id));
    for (const [memberId, cents] of await groupBalances(db, a.group.id)) expect(net.get(memberId) ?? 0).toBe(cents);
  });

  it("refuses overpaying, paying yourself and people outside the group", async () => {
    const a = await apartment(db, notifier, "s3@purdue.edu");
    const other = await apartment(db, notifier, "s3b@purdue.edu");
    await rent(a);
    const base = { groupId: a.group.id, fromMemberId: a.rahul.id, toMemberId: a.ownerMember.id };
    await expect(recordSettlement(db, { ...base, amountCents: 42_001 })).rejects.toThrow(/only owes \$420\.00/);
    await expect(recordSettlement(db, { ...base, amountCents: 0 })).rejects.toThrow(/more than \$0/);
    await expect(recordSettlement(db, { ...base, toMemberId: a.rahul.id, amountCents: 100 })).rejects.toThrow(/yourself/);
    await expect(recordSettlement(db, { ...base, toMemberId: other.ownerMember.id, amountCents: 100 })).rejects.toThrow(/in this group/);
    await expect(recordSettlement(db, { ...base, fromMemberId: a.ownerMember.id, toMemberId: a.rahul.id, amountCents: 100 })).rejects.toThrow(/already settled up/);
  });

  it("a double-tap records one payment", async () => {
    const a = await apartment(db, notifier, "s4@purdue.edu");
    await rent(a);
    const input = { groupId: a.group.id, fromMemberId: a.rahul.id, toMemberId: a.ownerMember.id, amountCents: 42_000, idempotencyKey: "tap-1" };
    const first = await recordSettlement(db, input);
    const second = await recordSettlement(db, input);
    expect(second.duplicate).toBe(true);
    expect(second.settlement.id).toBe(first.settlement.id);
    expect((await groupBalances(db, a.group.id)).get(a.rahul.id)).toBe(0);
  });

  it("undo reverses the ledger; the payer has 24 hours, the receiver always can", async () => {
    const a = await apartment(db, notifier, "s5@purdue.edu");
    await rent(a);
    const { settlement } = await recordSettlement(db, { groupId: a.group.id, fromMemberId: a.rahul.id, toMemberId: a.ownerMember.id, amountCents: 42_000 });
    const later = new Date(settlement.createdAt.getTime() + 25 * 3_600_000);
    await expect(undoSettlement(db, settlement.id, a.sam, later)).rejects.toThrow(/access/);
    await expect(undoSettlement(db, settlement.id, a.rahul, later)).rejects.toThrow(/24 hours/);
    const undone = await undoSettlement(db, settlement.id, a.ownerMember, later);
    expect(undone.status).toBe("undone");
    expect((await groupBalances(db, a.group.id)).get(a.rahul.id)).toBe(-42_000);
    expect(await trialBalance(db)).toBe(0);
    // Undoing twice changes nothing.
    await undoSettlement(db, settlement.id, a.ownerMember, later);
    expect((await groupBalances(db, a.group.id)).get(a.rahul.id)).toBe(-42_000);

    const again = await recordSettlement(db, { groupId: a.group.id, fromMemberId: a.rahul.id, toMemberId: a.ownerMember.id, amountCents: 42_000 });
    expect((await undoSettlement(db, again.settlement.id, a.rahul)).status).toBe("undone");
  });
});

describe("pay requests", () => {
  it("makes one link for everyone who owes, with the chat message and live paid / pending", async () => {
    const a = await apartment(db, notifier, "p1@purdue.edu");
    await rent(a);
    await saveHandles(db, a.user.id, { venmo: "@abhi-r", cashapp: "", zelle: "" });
    const req = await createPayRequest(db, { groupId: a.group.id, actingUserId: a.user.id, title: "Rent", dueDate: "2026-11-20" });
    const now = new Date("2026-11-16T15:00:00Z");
    let view = (await payRequestBySlug(db, req.slug, now))!;
    expect(view.items.map((i) => [i.name, i.remainingCents, i.paid])).toEqual([["Rahul", 42_000, false], ["Sam", 42_000, false]]);
    expect(view.payee.handles.venmoHandle).toBe("abhi-r");
    expect(view.message).toBe(`Rent's due Friday 🏠 Rahul and Sam still owe $840. Tap to settle: ${view.link}`);
    expect(view.link.endsWith(`/pay/${req.slug}`)).toBe(true);

    const res = await markPaidFromLink(db, { slug: req.slug, memberId: a.sam.id, method: "venmo", idempotencyKey: "k" });
    expect(res.already).toBe(false);
    await markPaidFromLink(db, { slug: req.slug, memberId: a.sam.id, method: "venmo", idempotencyKey: "k" }); // second tap
    view = (await payRequestBySlug(db, req.slug, now))!;
    expect(view.paidCount).toBe(1);
    expect(view.items.find((i) => i.memberId === a.sam.id)).toMatchObject({ paid: true, remainingCents: 0, originalCents: 42_000 });
    expect(view.message).toBe(`Rent's due Friday 🏠 Rahul still owes $420. Tap to settle: ${view.link}`);
    expect((await groupBalances(db, a.group.id)).get(a.sam.id)).toBe(0);

    // Paying outside the link (marked in the app) also flips the status.
    await recordSettlement(db, { groupId: a.group.id, fromMemberId: a.rahul.id, toMemberId: a.ownerMember.id, amountCents: 42_000 });
    view = (await payRequestBySlug(db, req.slug, now))!;
    expect(view.paidCount).toBe(2);
    expect(view.message).toBe("");
  });

  it("only people in the request can be marked, and unknown or closed links show nothing", async () => {
    const a = await apartment(db, notifier, "p2@purdue.edu");
    await rent(a);
    const req = await createPayRequest(db, { groupId: a.group.id, actingUserId: a.user.id });
    await expect(markPaidFromLink(db, { slug: req.slug, memberId: a.ownerMember.id })).rejects.toThrow(/Pick your name/);
    expect(await payRequestBySlug(db, "definitely-not-a-link")).toBeNull();
    expect(await listOpenPayRequests(db, a.group.id)).toHaveLength(1);
    await closePayRequest(db, req.id, a.user.id);
    expect(await payRequestBySlug(db, req.slug)).toBeNull();
    await expect(markPaidFromLink(db, { slug: req.slug, memberId: a.sam.id })).rejects.toThrow(/no longer active/);
  });

  it("can't be made by someone nobody owes", async () => {
    const a = await apartment(db, notifier, "p3@purdue.edu");
    await expect(createPayRequest(db, { groupId: a.group.id, actingUserId: a.user.id })).rejects.toThrow(/Nobody owes you/);
  });
});
