import { describe, expect, it } from "vitest";
import { config } from "@/config";
import { assertTestMode } from "@/providers";

describe("test-mode safety", () => {
  it("is in test mode", () => {
    expect(config.testModeOnly).toBe(true);
  });
  it("refuses live Stripe keys and accepts test keys", () => {
    expect(() => assertTestMode({ STRIPE_SECRET_KEY: "sk_live_abc" })).toThrow(/LIVE key/);
    expect(() => assertTestMode({ STRIPE_PUBLISHABLE_KEY: "pk_live_abc" })).toThrow(/LIVE key/);
    expect(() => assertTestMode({ STRIPE_SECRET_KEY: "sk_test_abc" })).not.toThrow();
  });
  it("keeps every fee, limit and window in config", () => {
    expect(config.fees.creditCardSurchargeBps).toBe(300);
    expect(config.fees.instantPayoutBps).toBe(88);
    expect(config.vetoWindowHours).toBe(24);
    expect(config.trustTiers.limitsCents).toEqual([0, 2_500, 10_000, 50_000]);
    expect(config.trustTiers.upgradeAtOnTimeSettlements).toEqual([1, 3, 6]);
  });
});
