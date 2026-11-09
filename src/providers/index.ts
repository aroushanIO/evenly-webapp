import { config } from "@/config";
import type { DB } from "@/db/client";
import { LocalFileStorage, MockSettlementRail, OutboxNotifier } from "./dev";
import type { FileStorage, Notifier, SettlementRail } from "./types";

/** Refuse to run with live payment keys while Evenly is in test mode. */
export function assertTestMode(env: Record<string, string | undefined> = process.env) {
  if (!config.testModeOnly) return;
  for (const [name, value] of Object.entries(env)) {
    if (value && /^(sk|rk|pk)_live_/.test(value)) {
      throw new Error(`${name} is a LIVE key. Evenly is in test mode only — use test keys.`);
    }
  }
}

/**
 * Picks which provider to use. Today everything is a test/dev provider.
 * Real ones (Stripe test mode, Resend, Twilio, Blob storage) plug in here.
 */
export function getProviders(db: DB): { notifier: Notifier; storage: FileStorage; rail: SettlementRail } {
  assertTestMode();
  return {
    notifier: new OutboxNotifier(db),
    storage: new LocalFileStorage(),
    rail: new MockSettlementRail(),
  };
}

export type { Notifier, FileStorage, SettlementRail } from "./types";
