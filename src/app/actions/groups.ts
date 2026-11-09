"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { createBill, createRecurringBill, stopRecurring, voidBill } from "@/domain/bills";
import { UserError } from "@/domain/errors";
import { createGroup, inviteMember, regenerateMemberLink, requireMembership } from "@/domain/groups";
import { isISODate } from "@/lib/dates";
import { parseDollars, parsePercentToBps } from "@/lib/money";
import type { SplitInput } from "@/lib/splits";
import { getProviders } from "@/providers";
import { requireUser } from "@/lib/session";
import { attempt, str, type FormState } from "./result";

export async function createGroupAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const db = await getDb();
  const res = await attempt(() => createGroup(db, user.id, str(fd, "name")));
  if (!res.ok) return { error: res.error };
  redirect(`/app/groups/${res.value.group.id}`);
}

export async function inviteMemberAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const db = await getDb();
  const groupId = str(fd, "groupId");
  const res = await attempt(() =>
    inviteMember(db, getProviders(db).notifier, { groupId, actingUserId: user.id, name: str(fd, "name"), contact: str(fd, "contact") }),
  );
  if (!res.ok) return { error: res.error };
  revalidatePath(`/app/groups/${groupId}`);
  return { link: res.value.link, name: res.value.member.displayName };
}

export async function regenerateLinkAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const db = await getDb();
  const res = await attempt(() => regenerateMemberLink(db, str(fd, "memberId"), user.id));
  if (!res.ok) return { error: res.error };
  return { link: res.value };
}

const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;
const RECEIPT_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic" };

/** Reads the split the bill form sends as JSON and turns typed dollars/percents into cents/bps. */
function parseSplit(fd: FormData): SplitInput {
  const method = str(fd, "method");
  const members: string[] = JSON.parse(str(fd, "members") || "[]");
  if (!Array.isArray(members) || members.some((m) => typeof m !== "string")) throw new UserError("Pick who's splitting");
  if (method === "equal") return { method, memberIds: members };
  const values: Record<string, string> = JSON.parse(str(fd, "values") || "{}");
  if (method === "exact") return { method, amounts: members.map((memberId) => ({ memberId, amountCents: parseDollars(values[memberId] || "0") })) };
  if (method === "percent") return { method, parts: members.map((memberId) => ({ memberId, bps: parsePercentToBps(values[memberId] || "0") })) };
  throw new UserError("Pick how to split");
}

export async function createBillAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const db = await getDb();
  const groupId = str(fd, "groupId");
  const recurring = str(fd, "recurring") === "1";

  const res = await attempt(async () => {
    await requireMembership(db, groupId, user.id);
    let totalCents: number;
    try {
      totalCents = parseDollars(str(fd, "amount"));
    } catch {
      throw new UserError("Enter the total, like 64.20");
    }
    let split: SplitInput;
    try {
      split = parseSplit(fd);
    } catch (e) {
      throw e instanceof UserError ? e : new UserError(e instanceof Error ? e.message : "Check the split");
    }
    const base = { groupId, actingUserId: user.id, title: str(fd, "title"), totalCents, paidByMemberId: str(fd, "paidBy"), split };

    if (recurring) {
      const startsOn = str(fd, "date");
      if (!isISODate(startsOn)) throw new UserError("Pick a start date");
      return createRecurringBill(db, { ...base, startsOn, dayOfMonth: Number(str(fd, "dayOfMonth")) });
    }

    let receiptKey: string | null = null;
    const file = fd.get("receipt");
    if (file instanceof File && file.size > 0) {
      if (file.size > MAX_RECEIPT_BYTES) throw new UserError("Receipt photo must be under 5 MB");
      const ext = RECEIPT_TYPES[file.type];
      if (!ext) throw new UserError("Receipt must be a JPG, PNG, WebP or HEIC photo");
      receiptKey = `receipts/${groupId}/${randomUUID()}.${ext}`;
      await getProviders(db).storage.put(receiptKey, new Uint8Array(await file.arrayBuffer()), file.type);
    }
    return createBill(db, { ...base, billDate: str(fd, "date"), receiptKey, idempotencyKey: str(fd, "idempotencyKey") || undefined });
  });
  if (!res.ok) return { error: res.error };
  revalidatePath(`/app/groups/${groupId}`);
  redirect(`/app/groups/${groupId}`);
}

export async function voidBillAction(fd: FormData) {
  const user = await requireUser();
  const db = await getDb();
  const groupId = str(fd, "groupId");
  await attempt(() => voidBill(db, str(fd, "billId"), user.id));
  revalidatePath(`/app/groups/${groupId}`);
}

export async function stopRecurringAction(fd: FormData) {
  const user = await requireUser();
  const db = await getDb();
  await attempt(() => stopRecurring(db, str(fd, "recurringId"), user.id));
  revalidatePath(`/app/groups/${str(fd, "groupId")}`);
}
