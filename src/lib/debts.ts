import { assertCents, type Cents } from "./money";

/** "from" should pay "to" this many cents. */
export type Transfer = { from: string; to: string; amountCents: Cents };

const byPeople = (a: Transfer, b: Transfer) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to);

/**
 * Collapse a pile of debts into at most one per pair of people.
 * A owes B $30 and B owes A $10 becomes A owes B $20. Order is stable.
 */
export function pairwiseDebts(edges: Transfer[]): Transfer[] {
  const net = new Map<string, number>(); // key "low|high", + means low owes high
  for (const e of edges) {
    assertCents(e.amountCents, "debt");
    if (e.from === e.to || e.amountCents === 0) continue;
    const [lo, hi] = e.from < e.to ? [e.from, e.to] : [e.to, e.from];
    const key = `${lo}|${hi}`;
    net.set(key, (net.get(key) ?? 0) + (e.from === lo ? e.amountCents : -e.amountCents));
  }
  const out: Transfer[] = [];
  for (const [key, v] of net) {
    if (v === 0) continue;
    const [lo, hi] = key.split("|");
    out.push(v > 0 ? { from: lo, to: hi, amountCents: v } : { from: hi, to: lo, amountCents: -v });
  }
  return out.sort(byPeople);
}

/** Each person's net position implied by a set of transfers. Positive = they are owed. */
export function netPositions(transfers: Transfer[]): Map<string, Cents> {
  const out = new Map<string, Cents>();
  for (const t of transfers) {
    out.set(t.from, (out.get(t.from) ?? 0) - t.amountCents);
    out.set(t.to, (out.get(t.to) ?? 0) + t.amountCents);
  }
  return out;
}
