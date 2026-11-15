import type { Cents } from "./money";

/**
 * "Pay now" links that open the payer's own payment app with the amount filled in.
 * These are plain deep links: Evenly never touches the money and can't see whether
 * it was sent, which is why the payer then taps "Mark as paid".
 */

const dollars = (cents: Cents) => (cents / 100).toFixed(2);

export class HandleError extends Error {}

export function cleanVenmo(input: string): string | null {
  const h = input.trim().replace(/^@/, "");
  if (!h) return null;
  if (!/^[A-Za-z0-9_-]{5,30}$/.test(h)) throw new HandleError("A Venmo username is 5–30 letters, numbers, - or _");
  return h;
}

export function cleanCashtag(input: string): string | null {
  const h = input.trim().replace(/^\$/, "");
  if (!h) return null;
  if (!/^[A-Za-z][A-Za-z0-9_]{0,19}$/.test(h)) throw new HandleError("A $Cashtag starts with a letter and is up to 20 letters or numbers");
  return h;
}

export function venmoLink(handle: string, cents: Cents, note: string): string {
  const q = new URLSearchParams({ txn: "pay", audience: "private", recipients: handle, amount: dollars(cents), note });
  return `https://venmo.com/?${q.toString()}`;
}

export function cashAppLink(tag: string, cents: Cents): string {
  return `https://cash.app/$${encodeURIComponent(tag)}/${dollars(cents)}`;
}

export type PayHandles = { venmoHandle: string | null; cashappTag: string | null; zelleContact: string | null };
export type PayOption = { method: "venmo" | "cashapp" | "zelle"; label: string; href?: string; copy?: string };

/** The ways to pay someone, given the handles they saved. Zelle has no universal link, so it's copy-only. */
export function payOptions(h: PayHandles, cents: Cents, note: string): PayOption[] {
  const out: PayOption[] = [];
  if (h.venmoHandle) out.push({ method: "venmo", label: "Venmo", href: venmoLink(h.venmoHandle, cents, note) });
  if (h.cashappTag) out.push({ method: "cashapp", label: "Cash App", href: cashAppLink(h.cashappTag, cents) });
  if (h.zelleContact) out.push({ method: "zelle", label: "Zelle", copy: h.zelleContact });
  return out;
}
