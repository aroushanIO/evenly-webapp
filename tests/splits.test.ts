import { describe, expect, it } from "vitest";
import { applyBps, formatCents, parseDollars, parsePercentToBps } from "@/lib/money";
import { computeSplit, SplitError, splitEqual, splitExact, splitPercent } from "@/lib/splits";

const sum = (r: { amountCents: number }[]) => r.reduce((s, x) => s + x.amountCents, 0);

describe("equal split rounding", () => {
  it("$100 three ways is 33.34 / 33.33 / 33.33", () => {
    expect(splitEqual(10_000, ["a", "b", "c"]).map((r) => r.amountCents)).toEqual([3334, 3333, 3333]);
  });
  it("1 cent four ways gives the cent to the first person", () => {
    expect(splitEqual(1, ["a", "b", "c", "d"]).map((r) => r.amountCents)).toEqual([1, 0, 0, 0]);
  });
  it("always sums exactly, for every total and group size", () => {
    for (let n = 1; n <= 12; n++) {
      const ids = Array.from({ length: n }, (_, i) => `m${i}`);
      for (const total of [1, 2, 7, 99, 100, 101, 999, 1000, 3333, 10_001, 123_457]) {
        const r = splitEqual(total, ids);
        expect(sum(r)).toBe(total);
        const amounts = r.map((x) => x.amountCents);
        expect(Math.max(...amounts) - Math.min(...amounts)).toBeLessThanOrEqual(1);
      }
    }
  });
  it("rejects empty and duplicate member lists", () => {
    expect(() => splitEqual(100, [])).toThrow(SplitError);
    expect(() => splitEqual(100, ["a", "a"])).toThrow(SplitError);
  });
});

describe("exact split", () => {
  it("accepts shares that add up exactly", () => {
    expect(sum(splitExact(5000, [{ memberId: "a", amountCents: 2000 }, { memberId: "b", amountCents: 3000 }]))).toBe(5000);
  });
  it("rejects shares that are short or over, and says by how much", () => {
    expect(() => splitExact(5000, [{ memberId: "a", amountCents: 2000 }, { memberId: "b", amountCents: 2999 }])).toThrow(/\$0.01 short/);
    expect(() => splitExact(5000, [{ memberId: "a", amountCents: 2001 }, { memberId: "b", amountCents: 3000 }])).toThrow(/\$0.01 over/);
  });
  it("rejects negative and fractional shares", () => {
    expect(() => splitExact(100, [{ memberId: "a", amountCents: 150 }, { memberId: "b", amountCents: -50 }])).toThrow();
    expect(() => splitExact(100, [{ memberId: "a", amountCents: 50.5 }, { memberId: "b", amountCents: 49.5 }])).toThrow();
  });
});

describe("percent split rounding", () => {
  it("$100 at 33.33 / 33.33 / 33.34% sums exactly", () => {
    const r = splitPercent(10_000, [
      { memberId: "a", bps: 3333 },
      { memberId: "b", bps: 3333 },
      { memberId: "c", bps: 3334 },
    ]);
    expect(r.map((x) => x.amountCents)).toEqual([3333, 3333, 3334]);
  });
  it("hands leftover cents to the largest remainders", () => {
    // $10.01 at 50/50: 500.5 each → one person gets 501, the first in line on a tie.
    expect(splitPercent(1001, [{ memberId: "a", bps: 5000 }, { memberId: "b", bps: 5000 }]).map((x) => x.amountCents)).toEqual([501, 500]);
    // $1.00 at 60/40 is exact.
    expect(splitPercent(100, [{ memberId: "a", bps: 6000 }, { memberId: "b", bps: 4000 }]).map((x) => x.amountCents)).toEqual([60, 40]);
  });
  it("always sums exactly for messy percentages", () => {
    const parts = [1234, 2345, 3456, 2965].map((bps, i) => ({ memberId: `m${i}`, bps }));
    for (const total of [1, 3, 17, 999, 10_000, 98_765, 1_000_000]) expect(sum(splitPercent(total, parts))).toBe(total);
  });
  it("rejects percentages that don't add to 100", () => {
    expect(() => splitPercent(100, [{ memberId: "a", bps: 5000 }, { memberId: "b", bps: 4999 }])).toThrow(/99.99%/);
  });
});

describe("computeSplit", () => {
  it("dispatches each method and rejects a $0 total", () => {
    expect(sum(computeSplit(900, { method: "equal", memberIds: ["a", "b"] }))).toBe(900);
    expect(() => computeSplit(0, { method: "equal", memberIds: ["a"] })).toThrow();
  });
});

describe("money parsing and fees", () => {
  it("parses dollars into cents without float errors", () => {
    expect(parseDollars("12")).toBe(1200);
    expect(parseDollars("12.5")).toBe(1250);
    expect(parseDollars("$1,234.56")).toBe(123_456);
    expect(parseDollars("0.10")).toBe(10);
    expect(() => parseDollars("1.234")).toThrow();
    expect(() => parseDollars("-5")).toThrow();
    expect(() => parseDollars("abc")).toThrow();
  });
  it("formats cents", () => {
    expect(formatCents(123_456)).toBe("$1,234.56");
    expect(formatCents(-5)).toBe("−$0.05");
  });
  it("parses percentages into basis points", () => {
    expect(parsePercentToBps("33.33")).toBe(3333);
    expect(parsePercentToBps("100")).toBe(10_000);
    expect(() => parsePercentToBps("100.01")).toThrow();
  });
  it("applies fee rates with half-up rounding", () => {
    expect(applyBps(4000, 88)).toBe(35); // 0.88% of $40 = $0.352 → $0.35
    expect(applyBps(2000, 300)).toBe(60); // 3% of $20
    expect(applyBps(50, 300)).toBe(2); // 1.5 cents → 2
  });
});
