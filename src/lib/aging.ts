import type { Cents } from "./money";

export type DatedAmount = { date: string; amountCents: Cents };

const dayNumber = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);

/** Whole days from one YYYY-MM-DD to another (negative if `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from);
}

/**
 * Which debt has been waiting longest? Payments are applied to the oldest
 * debts first (FIFO). Returns the date of the oldest debt that isn't fully
 * covered, or null if everything is paid.
 */
export function oldestUnpaidDate(debts: DatedAmount[], paidCents: Cents): string | null {
  let left = Math.max(0, paidCents);
  for (const d of [...debts].sort((a, b) => a.date.localeCompare(b.date))) {
    if (d.amountCents <= 0) continue;
    if (left >= d.amountCents) left -= d.amountCents;
    else return d.date;
  }
  return null;
}

/** Days a person's oldest unpaid debt has been waiting. 0 if nothing is owed or it's dated in the future. */
export function daysOverdue(debts: DatedAmount[], paidCents: Cents, today: string): number {
  const oldest = oldestUnpaidDate(debts, paidCents);
  return oldest ? Math.max(0, daysBetween(oldest, today)) : 0;
}
