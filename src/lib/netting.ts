import { netPositions, type Transfer } from "./debts";
import { assertCents, type Cents } from "./money";

/**
 * Debt netting: turn a tangle of who-owes-whom into the fewest payments that
 * leave everyone exactly as well off. A → B → C → A in a circle cancels out;
 * A → B → C becomes A → C.
 *
 * Only net positions matter, so the result may ask someone to pay a person
 * they never shared a bill with. Nobody pays or receives more than their net.
 */

/** Largest debtor pays largest creditor until everyone is even. At most n−1 payments. */
function settleGreedy(people: { id: string; cents: Cents }[]): Transfer[] {
  const debtors = people.filter((p) => p.cents < 0).map((p) => ({ id: p.id, left: -p.cents }));
  const creditors = people.filter((p) => p.cents > 0).map((p) => ({ id: p.id, left: p.cents }));
  const biggest = (a: { id: string; left: number }, b: { id: string; left: number }) => b.left - a.left || a.id.localeCompare(b.id);
  const out: Transfer[] = [];
  while (debtors.length && creditors.length) {
    debtors.sort(biggest);
    creditors.sort(biggest);
    const d = debtors[0];
    const c = creditors[0];
    const amountCents = Math.min(d.left, c.left);
    out.push({ from: d.id, to: c.id, amountCents });
    d.left -= amountCents;
    c.left -= amountCents;
    if (d.left === 0) debtors.shift();
    if (c.left === 0) creditors.shift();
  }
  return out;
}

/** Above this many people with a balance, fall back to greedy (still correct, just not provably fewest). */
const EXACT_LIMIT = 16;

/**
 * The fewest transfers that settle these net positions (positive = is owed).
 *
 * The fewest possible is (people with a balance) − (the most separate
 * sub-groups that each net to zero on their own), because a sub-group of k
 * people can always settle among themselves in k−1 payments. Finding those
 * sub-groups is done exactly by checking every subset, which is instant for
 * a household (a group is capped at 12 people).
 */
export function minimalTransfers(positions: Map<string, Cents>): Transfer[] {
  const people = [...positions].filter(([, c]) => c !== 0).map(([id, cents]) => ({ id, cents })).sort((a, b) => a.id.localeCompare(b.id));
  let total = 0;
  for (const p of people) {
    assertCents(p.cents, "balance");
    total += p.cents;
  }
  if (total !== 0) throw new Error(`Balances must add up to zero (off by ${total} cents)`);
  const n = people.length;
  if (n === 0) return [];
  if (n > EXACT_LIMIT) return settleGreedy(people);

  const full = (1 << n) - 1;
  const sum = new Array<number>(full + 1).fill(0);
  const best = new Int8Array(full + 1); // most zero-sum sub-groups inside this subset
  for (let mask = 1; mask <= full; mask++) {
    const low = mask & -mask;
    sum[mask] = sum[mask ^ low] + people[31 - Math.clz32(low)].cents;
    let m = 0;
    for (let rest = mask; rest; rest &= rest - 1) m = Math.max(m, best[mask ^ (rest & -rest)]);
    best[mask] = m + (sum[mask] === 0 ? 1 : 0);
  }

  // Walk back from everyone to no one. Each time the remaining set nets to zero, the people removed since the last such point form one sub-group.
  const out: Transfer[] = [];
  let boundary = full;
  for (let mask = full; mask; ) {
    const need = best[mask] - (sum[mask] === 0 ? 1 : 0);
    let next = mask;
    for (let rest = mask; rest; rest &= rest - 1) {
      const without = mask ^ (rest & -rest);
      if (best[without] === need) {
        next = without;
        break;
      }
    }
    mask = next;
    if (sum[mask] === 0) {
      const group = boundary ^ mask;
      out.push(...settleGreedy(people.filter((_, i) => group & (1 << i))));
      boundary = mask;
    }
  }
  return out.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
}

/** Simplify a set of debts into the fewest payments with the same net effect. */
export function simplifyDebts(transfers: Transfer[]): Transfer[] {
  return minimalTransfers(netPositions(transfers));
}
