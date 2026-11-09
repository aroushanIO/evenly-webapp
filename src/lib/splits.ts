import { assertCents, formatCents, type Cents } from "./money";

/**
 * Split math. Every function returns shares that add up to the total exactly,
 * to the cent. Leftover cents are handed out deterministically so the same
 * input always gives the same split.
 */

export type SplitMethod = "equal" | "exact" | "percent";

export type ShareResult = { memberId: string; amountCents: Cents; percentBps?: number }[];

export class SplitError extends Error {}

function checkTotal(total: Cents) {
  assertCents(total, "total");
  if (total <= 0) throw new SplitError("The total must be more than $0");
}

function checkMembers(ids: string[]) {
  if (ids.length === 0) throw new SplitError("Pick at least one person to split with");
  if (new Set(ids).size !== ids.length) throw new SplitError("Someone is listed twice");
}

/** Equal split. Extra cents go one each to the first people in the list. */
export function splitEqual(total: Cents, memberIds: string[]): ShareResult {
  checkTotal(total);
  checkMembers(memberIds);
  const n = memberIds.length;
  const base = Math.floor(total / n);
  const extra = total - base * n;
  return memberIds.map((memberId, i) => ({ memberId, amountCents: base + (i < extra ? 1 : 0) }));
}

/** Exact amounts. They must add up to the total — no silent fixing. */
export function splitExact(total: Cents, amounts: { memberId: string; amountCents: Cents }[]): ShareResult {
  checkTotal(total);
  checkMembers(amounts.map((a) => a.memberId));
  let sum = 0;
  for (const a of amounts) {
    assertCents(a.amountCents, "share");
    if (a.amountCents < 0) throw new SplitError("A share can't be negative");
    sum += a.amountCents;
  }
  if (sum !== total) {
    const diff = total - sum;
    throw new SplitError(diff > 0 ? `Shares are ${formatCents(diff)} short of the total` : `Shares are ${formatCents(-diff)} over the total`);
  }
  return amounts.map((a) => ({ memberId: a.memberId, amountCents: a.amountCents }));
}

/**
 * Percentage split in basis points (10000 = 100%). Uses the largest-remainder
 * method: everyone gets their rounded-down share, then the leftover cents go to
 * the people whose exact share had the biggest fraction cut off.
 */
export function splitPercent(total: Cents, parts: { memberId: string; bps: number }[]): ShareResult {
  checkTotal(total);
  checkMembers(parts.map((p) => p.memberId));
  let bpsSum = 0;
  for (const p of parts) {
    if (!Number.isInteger(p.bps) || p.bps < 0) throw new SplitError("Percentages must be 0 or more");
    bpsSum += p.bps;
  }
  if (bpsSum !== 10_000) {
    throw new SplitError(`Percentages add up to ${(bpsSum / 100).toFixed(2)}%, not 100%`);
  }
  const rows = parts.map((p, index) => {
    const raw = total * p.bps; // exact share × 10000
    return { ...p, index, floor: Math.floor(raw / 10_000), rem: raw % 10_000 };
  });
  let leftover = total - rows.reduce((s, r) => s + r.floor, 0);
  const order = [...rows].sort((a, b) => b.rem - a.rem || a.index - b.index);
  for (const r of order) {
    if (leftover === 0) break;
    if (r.rem === 0) continue;
    r.floor += 1;
    leftover -= 1;
  }
  return rows.map((r) => ({ memberId: r.memberId, amountCents: r.floor, percentBps: r.bps }));
}

export type SplitInput =
  | { method: "equal"; memberIds: string[] }
  | { method: "exact"; amounts: { memberId: string; amountCents: Cents }[] }
  | { method: "percent"; parts: { memberId: string; bps: number }[] };

export function computeSplit(total: Cents, input: SplitInput): ShareResult {
  let shares: ShareResult;
  switch (input.method) {
    case "equal":
      shares = splitEqual(total, input.memberIds);
      break;
    case "exact":
      shares = splitExact(total, input.amounts);
      break;
    case "percent":
      shares = splitPercent(total, input.parts);
      break;
    default:
      throw new SplitError("Unknown split method");
  }
  // Belt and braces: never let a split leave the building unless it sums exactly.
  const sum = shares.reduce((s, r) => s + r.amountCents, 0);
  if (sum !== total) throw new Error("Internal split error: shares do not sum to total");
  return shares;
}
