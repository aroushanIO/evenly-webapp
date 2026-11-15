import type { Cents } from "./money";

/** "If I owe less than maxAmountCents and it is minDaysOverdue days overdue, settle automatically." */
export type AutoSettleRule = {
  id: string;
  /** null = every group the person is in. */
  groupId: string | null;
  maxAmountCents: Cents;
  minDaysOverdue: number;
  active: boolean;
};

/** Something the rule's owner owes right now. */
export type OpenDebt = { groupId: string; fromMemberId: string; toMemberId: string; amountCents: Cents; daysOverdue: number };

export type AutoSettleDecision = { rule: AutoSettleRule; debt: OpenDebt };

export function ruleMatches(rule: AutoSettleRule, debt: OpenDebt): boolean {
  return (
    rule.active &&
    (rule.groupId === null || rule.groupId === debt.groupId) &&
    debt.amountCents > 0 &&
    debt.amountCents < rule.maxAmountCents && // "less than $X": exactly $X does not qualify
    debt.daysOverdue >= rule.minDaysOverdue
  );
}

/**
 * Decide which debts to settle. Pure: no database, no clock.
 * Each debt is settled at most once; a rule for that specific group wins over
 * an all-groups rule, then the earlier rule in the list wins.
 */
export function evaluateAutoSettle(rules: AutoSettleRule[], debts: OpenDebt[]): AutoSettleDecision[] {
  const ordered = [...rules].sort((a, b) => Number(a.groupId === null) - Number(b.groupId === null));
  const out: AutoSettleDecision[] = [];
  for (const debt of debts) {
    const rule = ordered.find((r) => ruleMatches(r, debt));
    if (rule) out.push({ rule, debt });
  }
  return out;
}

export function describeRule(rule: Pick<AutoSettleRule, "maxAmountCents" | "minDaysOverdue">): string {
  const amount = `$${(rule.maxAmountCents / 100).toFixed(2).replace(/\.00$/, "")}`;
  const when = rule.minDaysOverdue === 0 ? "as soon as it's due" : `${rule.minDaysOverdue} ${rule.minDaysOverdue === 1 ? "day" : "days"} overdue`;
  return `Under ${amount}, ${when}`;
}
