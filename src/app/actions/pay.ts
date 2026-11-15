"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { NotAllowedError, UserError } from "@/domain/errors";
import { memberForToken, requireMembership, type Member } from "@/domain/groups";
import { closePayRequest, createPayRequest, markPaidFromLink } from "@/domain/payRequests";
import { saveHandles } from "@/domain/profile";
import { METHODS, recordSettlement, setSimplifyDebts, undoSettlement, type SettlementMethod } from "@/domain/settlements";
import { requireUser } from "@/lib/session";
import { attempt, str, type FormState } from "./result";

const method = (fd: FormData): SettlementMethod => {
  const m = str(fd, "method") as SettlementMethod;
  return METHODS.includes(m) && m !== "mock" ? m : "other";
};

/**
 * Who is acting: a signed-in user (forms send groupId) or a roommate using
 * their personal link (forms send token). Both can settle their own debts.
 */
async function actingMember(fd: FormData): Promise<{ member: Member; userId: string; path: string }> {
  const db = await getDb();
  const token = str(fd, "token");
  if (token) {
    const found = await memberForToken(db, token);
    if (!found) throw new NotAllowedError();
    return { member: found.member, userId: found.member.userId, path: `/m/${token}` };
  }
  const user = await requireUser();
  const groupId = str(fd, "groupId");
  return { member: await requireMembership(db, groupId, user.id), userId: user.id, path: `/app/groups/${groupId}` };
}

/** "Mark as paid" (I paid them) or "Mark received" (they paid me). */
export async function settleAction(_: FormState, fd: FormData): Promise<FormState> {
  if (!str(fd, "token")) await requireUser();
  const db = await getDb();
  let path = "";
  const res = await attempt(async () => {
    const who = await actingMember(fd);
    path = who.path;
    const fromMemberId = str(fd, "fromMemberId");
    const toMemberId = str(fd, "toMemberId");
    if (who.member.id !== fromMemberId && who.member.id !== toMemberId) throw new NotAllowedError("You can only settle your own balances");
    const amountCents = Number(str(fd, "amountCents"));
    if (!Number.isSafeInteger(amountCents)) throw new UserError("Check the amount");
    const key = str(fd, "key");
    return recordSettlement(db, {
      groupId: who.member.groupId,
      fromMemberId,
      toMemberId,
      amountCents,
      method: method(fd),
      source: "manual",
      recordedByUserId: who.userId,
      idempotencyKey: key ? `manual:${who.member.id}:${key}` : undefined,
    });
  });
  if (!res.ok) return { error: res.error };
  revalidatePath(path);
  return { ok: true };
}

export async function undoSettlementAction(_: FormState, fd: FormData): Promise<FormState> {
  if (!str(fd, "token")) await requireUser();
  const db = await getDb();
  let path = "";
  const res = await attempt(async () => {
    const who = await actingMember(fd);
    path = who.path;
    return undoSettlement(db, str(fd, "settlementId"), who.member);
  });
  if (!res.ok) return { error: res.error };
  revalidatePath(path);
  return { ok: true };
}

export async function createPayRequestAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const db = await getDb();
  const groupId = str(fd, "groupId");
  const res = await attempt(() => createPayRequest(db, { groupId, actingUserId: user.id, title: str(fd, "title"), dueDate: str(fd, "dueDate") }));
  if (!res.ok) return { error: res.error };
  revalidatePath(`/app/groups/${groupId}`);
  return { ok: true };
}

export async function closePayRequestAction(fd: FormData) {
  const user = await requireUser();
  const db = await getDb();
  await attempt(() => closePayRequest(db, str(fd, "requestId"), user.id));
  revalidatePath(`/app/groups/${str(fd, "groupId")}`);
}

/** Public: tapped from the shared pay link, no sign-in. */
export async function markPaidFromLinkAction(_: FormState, fd: FormData): Promise<FormState> {
  const db = await getDb();
  const slug = str(fd, "slug");
  const res = await attempt(() => markPaidFromLink(db, { slug, memberId: str(fd, "memberId"), method: method(fd), idempotencyKey: str(fd, "key") || undefined }));
  if (!res.ok) return { error: res.error };
  revalidatePath(`/pay/${slug}`);
  return { ok: true };
}

export async function saveHandlesAction(_: FormState, fd: FormData): Promise<FormState> {
  const db = await getDb();
  const token = str(fd, "token");
  let userId: string;
  if (token) {
    const found = await memberForToken(db, token);
    if (!found) return { error: "You don't have access to that" };
    userId = found.member.userId;
  } else userId = (await requireUser()).id;
  const res = await attempt(() => saveHandles(db, userId, { venmo: str(fd, "venmo"), cashapp: str(fd, "cashapp"), zelle: str(fd, "zelle") }));
  if (!res.ok) return { error: res.error };
  revalidatePath(token ? `/m/${token}` : "/app/settings");
  return { ok: true, message: "Saved" };
}

export async function setSimplifyAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const db = await getDb();
  const groupId = str(fd, "groupId");
  const res = await attempt(() => setSimplifyDebts(db, groupId, user.id, str(fd, "on") === "1"));
  if (!res.ok) return { error: res.error };
  revalidatePath(`/app/groups/${groupId}`);
  return { ok: true };
}
