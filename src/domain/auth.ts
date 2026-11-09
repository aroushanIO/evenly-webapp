import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { config } from "@/config";
import type { DB } from "@/db/client";
import { otpCodes, sessions, users } from "@/db/schema";
import { hashCode, hashToken, newNumericCode, newToken, safeEqualHex } from "@/lib/crypto";
import type { Notifier } from "@/providers/types";
import { UserError } from "./errors";

export type Destination = { channel: "email" | "sms"; value: string };

/** Accepts an email or a US phone number and returns a normalized form. */
export function normalizeDestination(input: string): Destination {
  const s = input.trim();
  if (s.includes("@")) {
    const email = s.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 254) throw new UserError("That email doesn't look right");
    return { channel: "email", value: email };
  }
  const digits = s.replace(/[^\d+]/g, "");
  let e164: string | null = null;
  if (/^\+[1-9]\d{7,14}$/.test(digits)) e164 = digits;
  else if (/^\d{10}$/.test(digits)) e164 = `+1${digits}`;
  else if (/^1\d{10}$/.test(digits)) e164 = `+${digits}`;
  if (!e164) throw new UserError("Enter an email or a phone number");
  return { channel: "sms", value: e164 };
}

/** Step 1 of sign-in: send a one-time code. */
export async function requestCode(db: DB, notifier: Notifier, rawDestination: string, now = new Date()) {
  const dest = normalizeDestination(rawDestination);
  const hourAgo = new Date(now.getTime() - 3_600_000);
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(otpCodes)
    .where(and(eq(otpCodes.destination, dest.value), gt(otpCodes.createdAt, hourAgo)));
  if (count >= config.auth.otpMaxPerHour) throw new UserError("Too many codes requested. Try again in an hour.");

  const code = newNumericCode(config.auth.otpLength);
  await db.insert(otpCodes).values({
    destination: dest.value,
    channel: dest.channel,
    codeHash: hashCode(dest.value, code),
    expiresAt: new Date(now.getTime() + config.auth.otpTtlMinutes * 60_000),
    createdAt: now,
  });
  await notifier.send({
    channel: dest.channel,
    destination: dest.value,
    template: "otp",
    subject: "Your Evenly code",
    body: `Your Evenly sign-in code is ${code}. It expires in ${config.auth.otpTtlMinutes} minutes.`,
  });
  return dest;
}

/** Step 2 of sign-in: check the code, create the account if needed, open a session. */
export async function verifyCode(db: DB, rawDestination: string, rawCode: string, now = new Date()) {
  const dest = normalizeDestination(rawDestination);
  const code = rawCode.replace(/\s/g, "");
  const [otp] = await db
    .select()
    .from(otpCodes)
    .where(and(eq(otpCodes.destination, dest.value), isNull(otpCodes.consumedAt), gt(otpCodes.expiresAt, now)))
    .orderBy(desc(otpCodes.createdAt))
    .limit(1);
  if (!otp) throw new UserError("That code has expired. Request a new one.");
  if (otp.attempts >= config.auth.otpMaxAttempts) throw new UserError("Too many wrong tries. Request a new code.");

  if (!safeEqualHex(otp.codeHash, hashCode(dest.value, code))) {
    await db.update(otpCodes).set({ attempts: otp.attempts + 1 }).where(eq(otpCodes.id, otp.id));
    throw new UserError("That code isn't right");
  }

  return db.transaction(async (tx) => {
    const consumed = await tx
      .update(otpCodes)
      .set({ consumedAt: now })
      .where(and(eq(otpCodes.id, otp.id), isNull(otpCodes.consumedAt)))
      .returning({ id: otpCodes.id });
    if (consumed.length === 0) throw new UserError("That code was already used");

    const col = dest.channel === "email" ? users.email : users.phone;
    let [user] = await tx.select().from(users).where(eq(col, dest.value));
    let isNew = false;
    if (!user) {
      [user] = await tx
        .insert(users)
        .values({
          name: "",
          email: dest.channel === "email" ? dest.value : null,
          phone: dest.channel === "sms" ? dest.value : null,
          verifiedAt: now,
          tier: config.trustTiers.startingTier,
        })
        .returning();
      isNew = true;
    } else if (!user.verifiedAt) {
      // Someone was invited as a member before and is now creating an account: claim it.
      [user] = await tx.update(users).set({ verifiedAt: now }).where(eq(users.id, user.id)).returning();
    }

    const token = newToken();
    await tx.insert(sessions).values({
      tokenHash: hashToken(token),
      userId: user.id,
      expiresAt: new Date(now.getTime() + config.auth.sessionDays * 86_400_000),
    });
    return { token, user, isNew };
  });
}

export async function userForSession(db: DB, token: string | undefined, now = new Date()) {
  if (!token) return null;
  const [row] = await db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, now)));
  return row?.user ?? null;
}

export async function endSession(db: DB, token: string) {
  await db.update(sessions).set({ expiresAt: new Date(0) }).where(eq(sessions.tokenHash, hashToken(token)));
}

export async function setName(db: DB, userId: string, name: string) {
  const clean = name.trim().slice(0, 60);
  if (!clean) throw new UserError("Enter your name");
  await db.update(users).set({ name: clean }).where(eq(users.id, userId));
}
