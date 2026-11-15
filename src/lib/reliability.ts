/**
 * What Evenly remembers about how someone pays, and the score built from it.
 * Pure functions: the database layer feeds them plain records.
 */

export type PaymentRecord = { daysLate: number | null; at: Date };
export type NudgeRecord = { sentAt: Date; respondedAt: Date | null };

export type BehaviorStats = {
  payments: number;
  /** Average days a share waited before being paid. null with no history. */
  avgDaysLate: number | null;
  /** Share of payments made within the grace period, 0–1. */
  onTimeRate: number | null;
  /** On-time payments in a row, counting back from the most recent. */
  streak: number;
  nudges: number;
  /** Share of nudges answered with a payment inside the response window, 0–1. */
  nudgeResponseRate: number | null;
  medianResponseHours: number | null;
};

export type BehaviorOptions = { graceDays: number; responseWindowHours: number };

export function behaviorStats(payments: PaymentRecord[], nudges: NudgeRecord[], opts: BehaviorOptions, now = new Date()): BehaviorStats {
  const dated = payments.filter((p) => p.daysLate != null).sort((a, b) => b.at.getTime() - a.at.getTime());
  const onTime = (p: PaymentRecord) => (p.daysLate ?? 0) <= opts.graceDays;
  let streak = 0;
  for (const p of dated) {
    if (!onTime(p)) break;
    streak++;
  }

  const windowMs = opts.responseWindowHours * 3_600_000;
  // A nudge sent less than a window ago and not yet answered is still open: don't count it either way.
  const judged = nudges.filter((n) => n.respondedAt || now.getTime() - n.sentAt.getTime() > windowMs);
  const hours = judged
    .filter((n) => n.respondedAt && n.respondedAt.getTime() - n.sentAt.getTime() <= windowMs)
    .map((n) => (n.respondedAt!.getTime() - n.sentAt.getTime()) / 3_600_000)
    .sort((a, b) => a - b);

  return {
    payments: dated.length,
    avgDaysLate: dated.length ? dated.reduce((s, p) => s + (p.daysLate ?? 0), 0) / dated.length : null,
    onTimeRate: dated.length ? dated.filter(onTime).length / dated.length : null,
    streak,
    nudges: judged.length,
    nudgeResponseRate: judged.length ? hours.length / judged.length : null,
    medianResponseHours: hours.length ? (hours[Math.floor((hours.length - 1) / 2)] + hours[Math.ceil((hours.length - 1) / 2)]) / 2 : null,
  };
}

/**
 * 0–100, or null when there's nothing to go on yet.
 * 60% on-time rate, 25% how late on average (two weeks late or worse scores 0),
 * 15% how often a nudge leads to a payment. Missing parts are left out and the
 * rest re-weighted, so a new person isn't punished for having no nudges.
 */
export function reliabilityScore(s: BehaviorStats): number | null {
  const parts: [number, number][] = [];
  if (s.onTimeRate != null) parts.push([0.6, s.onTimeRate]);
  if (s.avgDaysLate != null) parts.push([0.25, 1 - Math.min(s.avgDaysLate, 14) / 14]);
  if (s.nudgeResponseRate != null) parts.push([0.15, s.nudgeResponseRate]);
  if (parts.length === 0) return null;
  const weight = parts.reduce((t, [w]) => t + w, 0);
  return Math.round((parts.reduce((t, [w, v]) => t + w * v, 0) / weight) * 100);
}

export function reliabilityLabel(score: number | null): string {
  if (score == null) return "New here";
  if (score >= 85) return "Rock solid";
  if (score >= 65) return "Usually on time";
  if (score >= 40) return "Sometimes late";
  return "Often late";
}
