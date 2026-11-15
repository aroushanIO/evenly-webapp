import { addDays, weekdayOf } from "./dates";

/**
 * Picks when to ask someone to pay, from what Evenly remembers about them:
 * their payday if they've entered one, otherwise the day of the week they've
 * tended to pay on. Pure: dates in, dates out.
 */

export type Payday = { type: "monthly"; day: number } | { type: "weekly"; weekday: number } | null;

export type NudgeSuggestion = { date: string; hour: number; reason: "day_after_payday" | "usual_day" | "default" };

export type TimingOptions = { paydayHour: number; defaultHour: number };

function isPayday(payday: NonNullable<Payday>, iso: string): boolean {
  if (payday.type === "weekly") return weekdayOf(iso) === payday.weekday;
  const [y, m, d] = iso.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d === Math.min(payday.day, lastDay); // "the 31st" means the last day of shorter months
}

/** The next payday on or after the given date. */
export function nextPayday(payday: NonNullable<Payday>, from: string): string {
  for (let i = 0; i <= 31; i++) {
    const d = addDays(from, i);
    if (isPayday(payday, d)) return d;
  }
  return from;
}

function mode(values: number[]): number | null {
  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: number | null = null;
  for (const [v, c] of counts) if (best === null || c > counts.get(best)! || (c === counts.get(best)! && v < best)) best = v;
  return best;
}

export function suggestNudge(input: { payday: Payday; paymentWeekdays: number[]; today: string }, opts: TimingOptions): NudgeSuggestion {
  const { payday, paymentWeekdays, today } = input;
  if (payday) {
    // The day after the most recent or next payday, whichever is the first that isn't already past.
    const date = addDays(nextPayday(payday, addDays(today, -1)), 1);
    return { date, hour: opts.paydayHour, reason: "day_after_payday" };
  }
  const usual = paymentWeekdays.length >= 2 ? mode(paymentWeekdays) : null;
  if (usual !== null) {
    let date = addDays(today, 1);
    while (weekdayOf(date) !== usual) date = addDays(date, 1);
    return { date, hour: opts.defaultHour, reason: "usual_day" };
  }
  return { date: addDays(today, 1), hour: opts.defaultHour, reason: "default" };
}

/**
 * One time to post in the group chat when several people owe: the date that
 * suits the most money, earliest on a tie.
 */
export function combineSuggestions(list: { suggestion: NudgeSuggestion; weightCents: number }[]): NudgeSuggestion | null {
  const byDate = new Map<string, { weight: number; suggestion: NudgeSuggestion }>();
  for (const { suggestion, weightCents } of list) {
    const cur = byDate.get(suggestion.date);
    if (cur) cur.weight += weightCents;
    else byDate.set(suggestion.date, { weight: weightCents, suggestion });
  }
  let best: { weight: number; suggestion: NudgeSuggestion } | null = null;
  for (const v of byDate.values()) {
    if (!best || v.weight > best.weight || (v.weight === best.weight && v.suggestion.date < best.suggestion.date)) best = v;
  }
  return best?.suggestion ?? null;
}

export function describeSuggestion(s: NudgeSuggestion, today: string): string {
  const part = s.hour < 12 ? "morning" : s.hour < 17 ? "afternoon" : "evening";
  if (s.date === today) return `today, ${part}`;
  if (s.date === addDays(today, 1)) return `tomorrow ${part}`;
  const d = new Date(`${s.date}T12:00:00Z`);
  return `${d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })}, ${part}`;
}

export function describePayday(p: Payday): string {
  if (!p) return "Not set";
  if (p.type === "weekly") return `Every ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][p.weekday]}`;
  const n = p.day;
  const suffix = n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th";
  return `The ${n}${suffix} of each month`;
}
