import { beforeAll, describe, expect, it } from "vitest";
import type { DB } from "@/db/client";
import { createBill } from "@/domain/bills";
import { groupBalances } from "@/domain/groups";
import { createPayRequest, payRequestBySlug } from "@/domain/payRequests";
import { debtPlans, groupTransfers, recordSettlement, setSimplifyDebts } from "@/domain/settlements";
import { netPositions, type Transfer } from "@/lib/debts";
import { minimalTransfers, simplifyDebts } from "@/lib/netting";
import type { OutboxNotifier } from "@/providers/dev";
import { apartment, freshDb } from "./factory";

const t = (from: string, to: string, amountCents: number): Transfer => ({ from, to, amountCents });
const positions = (o: Record<string, number>) => new Map(Object.entries(o));

/** Same net result for every person, before and after. */
function expectSameNet(before: Transfer[], after: Transfer[]) {
  const a = netPositions(before);
  const b = netPositions(after);
  for (const id of new Set([...a.keys(), ...b.keys()])) expect(b.get(id) ?? 0).toBe(a.get(id) ?? 0);
}

describe("debt netting", () => {
  it("a circle A → B → C → A of equal debts cancels completely", () => {
    expect(simplifyDebts([t("a", "b", 2_000), t("b", "c", 2_000), t("c", "a", 2_000)])).toEqual([]);
  });

  it("an uneven circle leaves only the differences", () => {
    const before = [t("a", "b", 3_000), t("b", "c", 2_000), t("c", "a", 1_000)];
    const after = simplifyDebts(before);
    // a is down 2000, b is up 1000, c is up 1000.
    expect(after).toEqual([t("a", "b", 1_000), t("a", "c", 1_000)]);
    expectSameNet(before, after);
  });

  it("a chain A → B → C skips the middle person", () => {
    expect(simplifyDebts([t("a", "b", 1_500), t("b", "c", 1_500)])).toEqual([t("a", "c", 1_500)]);
  });

  it("nets opposite debts between the same two people", () => {
    expect(simplifyDebts([t("a", "b", 5_000), t("b", "a", 1_250)])).toEqual([t("a", "b", 3_750)]);
    expect(simplifyDebts([t("a", "b", 5_000), t("b", "a", 5_000)])).toEqual([]);
  });

  it("handles nothing owed, and one person owing several", () => {
    expect(simplifyDebts([])).toEqual([]);
    expect(minimalTransfers(positions({ a: 0, b: 0 }))).toEqual([]);
    expect(minimalTransfers(positions({ a: -3_000, b: 1_000, c: 2_000 }))).toEqual([t("a", "b", 1_000), t("a", "c", 2_000)]);
  });

  it("finds the true minimum where pairing biggest-with-biggest would not", () => {
    // {c, e} cancel exactly (−$5 / +$5) and {a, b, d, f} settle in 3: 4 payments.
    // Largest-first would start with c → f, break up that pair, and need 5.
    const pos = positions({ a: -400, b: -400, c: -500, d: 100, e: 500, f: 700 });
    const out = minimalTransfers(pos);
    expect(out).toHaveLength(4);
    expect(out).toContainEqual(t("c", "e", 500));
    const net = netPositions(out);
    for (const [id, cents] of pos) expect(net.get(id)).toBe(cents);
  });

  it("splits into separate pairs when they exist", () => {
    // Three independent pairs → exactly 3 payments, not 5.
    const out = minimalTransfers(positions({ a: -100, b: 100, c: -250, d: 250, e: -999, f: 999 }));
    expect(out).toEqual([t("a", "b", 100), t("c", "d", 250), t("e", "f", 999)]);
  });

  it("never needs more than people − 1 payments, never more than before, and always preserves everyone's net", () => {
    let seed = 42;
    const rand = (n: number) => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % n;
    for (let round = 0; round < 200; round++) {
      const people = Array.from({ length: 2 + rand(9) }, (_, i) => `m${i}`);
      const before: Transfer[] = [];
      for (let i = 0; i < 1 + rand(20); i++) {
        const from = people[rand(people.length)];
        const to = people[rand(people.length)];
        if (from !== to) before.push(t(from, to, 1 + rand(50_000)));
      }
      const after = simplifyDebts(before);
      expectSameNet(before, after);
      const involved = [...netPositions(before).values()].filter((c) => c !== 0).length;
      expect(after.length).toBeLessThanOrEqual(Math.max(0, involved - 1));
      expect(after.every((x) => x.amountCents > 0 && x.from !== x.to)).toBe(true);
      // Nobody both pays and receives.
      const payers = new Set(after.map((x) => x.from));
      expect(after.some((x) => payers.has(x.to))).toBe(false);
    }
  });

  it("is deterministic and still works for a big group", () => {
    const pos = positions(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`m${String(i).padStart(2, "0")}`, i < 10 ? -(100 + i) : 100 + (i - 10)])));
    const a = minimalTransfers(pos);
    expect(minimalTransfers(pos)).toEqual(a);
    const net = netPositions(a);
    for (const [id, cents] of pos) expect(net.get(id)).toBe(cents);
  });

  it("refuses balances that don't add up to zero", () => {
    expect(() => minimalTransfers(positions({ a: -100, b: 99 }))).toThrow(/add up to zero/);
  });
});

describe("simplify debts in a group", () => {
  let db: DB;
  let notifier: OutboxNotifier;
  beforeAll(async () => {
    ({ db, notifier } = await freshDb());
  });

  it("shows before and after, and switching it on reroutes pay links without changing balances", async () => {
    const a = await apartment(db, notifier, "n1@purdue.edu");
    const bill = (title: string, totalCents: number, paidBy: string, owedBy: string) =>
      createBill(db, { groupId: a.group.id, actingUserId: a.user.id, title, totalCents, billDate: "2026-11-01", paidByMemberId: paidBy, split: { method: "exact", amounts: [{ memberId: owedBy, amountCents: totalCents }] } });
    // Rahul owes the owner $30, Sam owes Rahul $30, the owner owes Sam $10.
    await bill("Groceries", 3_000, a.ownerMember.id, a.rahul.id);
    await bill("Internet", 3_000, a.rahul.id, a.sam.id);
    await bill("Pizza", 1_000, a.sam.id, a.ownerMember.id);

    let plans = await debtPlans(db, a.group.id);
    expect(plans.simplify).toBe(false);
    expect(plans.pairwise).toHaveLength(3);
    expect(plans.active).toEqual(plans.pairwise);
    // Net: owner +$20, Rahul even, Sam −$20 → one payment.
    expect(plans.simplified).toEqual([t(a.sam.id, a.ownerMember.id, 2_000)]);
    const balancesBefore = await groupBalances(db, a.group.id);

    await expect(setSimplifyDebts(db, a.group.id, a.rahul.userId, true)).rejects.toThrow();
    await setSimplifyDebts(db, a.group.id, a.user.id, true);
    plans = await debtPlans(db, a.group.id);
    expect(plans.active).toEqual(plans.simplified);
    expect(await groupTransfers(db, a.group.id)).toEqual([t(a.sam.id, a.ownerMember.id, 2_000)]);
    expect(await groupBalances(db, a.group.id)).toEqual(balancesBefore);

    // The owner's pay link now asks only Sam, for $20.
    const req = await createPayRequest(db, { groupId: a.group.id, actingUserId: a.user.id });
    const view = (await payRequestBySlug(db, req.slug))!;
    expect(view.items.map((i) => [i.name, i.remainingCents])).toEqual([["Sam", 2_000]]);

    await recordSettlement(db, { groupId: a.group.id, fromMemberId: a.sam.id, toMemberId: a.ownerMember.id, amountCents: 2_000 });
    expect((await debtPlans(db, a.group.id)).simplified).toEqual([]);
    expect([...(await groupBalances(db, a.group.id)).values()].every((c) => c === 0)).toBe(true);
  });
});
