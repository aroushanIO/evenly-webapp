/** Money helpers. Every amount is an integer number of cents. No floats, ever. */

export type Cents = number;

export function assertCents(n: number, label = "amount"): asserts n is Cents {
  if (!Number.isSafeInteger(n)) throw new Error(`${label} must be a whole number of cents`);
}

/**
 * Parse what a person typed ("12", "12.5", "$1,234.56") into cents
 * using string math only, so 0.1 + 0.2 problems can't happen.
 */
export function parseDollars(input: string): Cents {
  const cleaned = input.trim().replace(/[$,\s]/g, "");
  const m = /^(\d{1,9})(?:\.(\d{0,2}))?$/.exec(cleaned);
  if (!m) throw new Error("Enter an amount like 12.50");
  const dollars = Number(m[1]);
  const cents = Number((m[2] ?? "").padEnd(2, "0"));
  return dollars * 100 + cents;
}

export function formatCents(cents: Cents, opts: { sign?: boolean } = {}): string {
  assertCents(cents);
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toLocaleString("en-US");
  const frac = String(abs % 100).padStart(2, "0");
  const prefix = neg ? "−" : opts.sign && cents > 0 ? "+" : "";
  return `${prefix}$${whole}.${frac}`;
}

/** Apply a basis-point rate and round half up to the nearest cent. */
export function applyBps(cents: Cents, bps: number): Cents {
  assertCents(cents);
  if (!Number.isInteger(bps) || bps < 0) throw new Error("bps must be a non-negative integer");
  return Math.floor((cents * bps + 5_000) / 10_000);
}

/** Parse a percentage like "33.33" into basis points (3333). */
export function parsePercentToBps(input: string): number {
  const cleaned = input.trim().replace(/[%\s]/g, "");
  const m = /^(\d{1,3})(?:\.(\d{0,2}))?$/.exec(cleaned);
  if (!m) throw new Error("Enter a percentage like 33.33");
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  if (bps > 10_000) throw new Error("A percentage can't be over 100");
  return bps;
}
