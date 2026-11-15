import { formatCents, type Cents } from "./money";

/** "$420" for whole dollars, "$41.50" otherwise. Friendlier in a chat message. */
export function chatAmount(cents: Cents): string {
  return formatCents(cents).replace(/\.00$/, "");
}

export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

const EMOJI: [RegExp, string][] = [
  [/rent|lease|apartment|housing/i, "🏠"],
  [/electric|power|utilit|duke|gas|water|energy/i, "⚡"],
  [/internet|wi-?fi|xfinity|comcast|at&t|spectrum/i, "📶"],
  [/grocer|kroger|walmart|aldi|costco|target|food|meijer/i, "🛒"],
  [/netflix|spotify|hulu|disney|youtube|subscription|prime|hbo/i, "📺"],
  [/pizza|dinner|lunch|takeout|doordash|uber eats|restaurant/i, "🍕"],
];

export function emojiFor(title: string | null | undefined): string {
  if (title) for (const [re, e] of EMOJI) if (re.test(title)) return e;
  return "💸";
}

const dayNumber = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);

/** "due Friday", "due today", "was due Nov 1" … relative to today (both YYYY-MM-DD). */
export function duePhrase(dueDate: string, today: string): string {
  const diff = dayNumber(dueDate) - dayNumber(today);
  const d = new Date(`${dueDate}T12:00:00Z`);
  const short = d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  if (diff === 0) return "due today";
  if (diff === 1) return "due tomorrow";
  if (diff > 1 && diff <= 6) return `due ${d.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })}`;
  if (diff > 6) return `due ${short}`;
  if (diff === -1) return "was due yesterday";
  return `was due ${short}`;
}

export type PayMessageInput = {
  title?: string | null;
  dueDate?: string | null;
  today: string;
  /** First names of the people who still owe. */
  debtors: string[];
  totalCents: Cents;
  link: string;
  /** For a message sent to one person directly: "You still owe…". */
  secondPerson?: boolean;
};

/**
 * The message a roommate drops into the group chat, e.g.
 * "Rent's due Friday 🏠 Riya and Sam still owe $420. Tap to settle: <link>"
 */
export function buildPayMessage(m: PayMessageInput): string {
  const title = m.title?.trim();
  const emoji = emojiFor(title);
  let lead: string;
  if (title && m.dueDate) {
    const due = duePhrase(m.dueDate, m.today);
    lead = due.startsWith("was") ? `${title} ${due} ${emoji}` : `${title}${/s$/i.test(title) ? "'" : "'s"} ${due} ${emoji}`;
  } else if (title) lead = `${title} ${emoji}`;
  else if (m.dueDate) lead = `Settle-up ${duePhrase(m.dueDate, m.today)} ${emoji}`;
  else lead = `Time to settle up ${emoji}`;

  const who = m.secondPerson ? "You" : joinNames(m.debtors);
  const owe = m.debtors.length === 1 && !m.secondPerson ? "owes" : "owe";
  return `${lead} ${who} still ${owe} ${chatAmount(m.totalCents)}. Tap to settle: ${m.link}`;
}
