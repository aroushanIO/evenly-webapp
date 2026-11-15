"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { createRule, deleteRule, setRuleActive, undoAutoSettlement } from "@/domain/autoSettle";
import { UserError } from "@/domain/errors";
import { parseDollars } from "@/lib/money";
import { requireUser } from "@/lib/session";
import { attempt, str, type FormState } from "./result";

export async function createRuleAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const db = await getDb();
  const res = await attempt(async () => {
    let maxAmountCents: number;
    try {
      maxAmountCents = parseDollars(str(fd, "amount"));
    } catch {
      throw new UserError("Enter an amount like 20");
    }
    const days = str(fd, "days").trim();
    if (!/^\d{1,3}$/.test(days)) throw new UserError("Enter the number of days, like 3");
    return createRule(db, user.id, { groupId: str(fd, "groupId") || null, maxAmountCents, minDaysOverdue: Number(days) });
  });
  if (!res.ok) return { error: res.error };
  revalidatePath("/app/settings");
  return { ok: true };
}

export async function toggleRuleAction(fd: FormData) {
  const user = await requireUser();
  const db = await getDb();
  await attempt(() => setRuleActive(db, str(fd, "ruleId"), user.id, str(fd, "active") === "1"));
  revalidatePath("/app/settings");
}

export async function deleteRuleAction(fd: FormData) {
  const user = await requireUser();
  const db = await getDb();
  await attempt(() => deleteRule(db, str(fd, "ruleId"), user.id));
  revalidatePath("/app/settings");
}

export async function undoAutoSettleAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const db = await getDb();
  const res = await attempt(() => undoAutoSettlement(db, str(fd, "settlementId"), user.id));
  if (!res.ok) return { error: res.error };
  revalidatePath("/app/settings");
  return { ok: true };
}
