/**
 * Provider interfaces. Everything that touches money, messages or files goes
 * through one of these, so a licensed partner (or Stripe, Circle, Coinbase,
 * Resend, Twilio…) can be swapped in without touching the rest of the app.
 */
import type { Cents } from "@/lib/money";

/* ---------- Messages ---------- */
export type OutgoingMessage = {
  channel: "email" | "sms";
  destination: string;
  template: string;
  subject?: string;
  body: string;
};
export interface Notifier {
  readonly name: string;
  send(msg: OutgoingMessage): Promise<void>;
}

/* ---------- Files (receipt photos) ---------- */
export interface FileStorage {
  readonly name: string;
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<{ bytes: Uint8Array; contentType: string } | null>;
}

/* ---------- Collecting money from members (Phase 2) ---------- */
export type PaymentMethodKind = "bank" | "debit_card" | "credit_card" | "apple_pay";
export type ChargeRequest = {
  idempotencyKey: string;
  customerRef: string;
  methodRef: string;
  amountCents: Cents;
  description: string;
};
export type ChargeResult =
  | { status: "succeeded" | "processing"; providerRef: string }
  | { status: "failed"; providerRef: string | null; reason: string };
export interface PaymentProvider {
  readonly name: string;
  charge(req: ChargeRequest): Promise<ChargeResult>;
  /** Throws if the signature is not valid. Returns the parsed event. */
  verifyWebhook(rawBody: string, signatureHeader: string | null): Promise<{ id: string; type: string; data: unknown }>;
}

/* ---------- Paying out to the person who paid (Phase 3) ---------- */
export type PayoutRequest = { idempotencyKey: string; destinationRef: string; amountCents: Cents; speed: "instant" | "standard" };
export interface PayoutProvider {
  readonly name: string;
  payout(req: PayoutRequest): Promise<{ status: "paid" | "pending" | "failed"; providerRef: string | null }>;
}

/**
 * Settlement rail: how Evenly moves its own funds between partners behind the
 * scenes. Mocked for the MVP; a USDC rail (Circle or Coinbase) can implement
 * this later without users ever seeing crypto.
 */
export interface SettlementRail {
  readonly name: string;
  transfer(req: { idempotencyKey: string; amountCents: Cents; from: string; to: string }): Promise<{ status: "settled" | "pending"; ref: string }>;
}
