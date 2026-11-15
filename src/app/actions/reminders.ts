"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { memberForToken } from "@/domain/groups";
import { logShareNudges, savePayday, scheduleNudges } from "@/domain/reminders";
import { requireUser } from "@/lib/session";
import { attempt, str, type FormState } from "./result";

/** Called when the requester copies or shares the chat message. Best-effort: never blocks the share. */
export async function logShareAction(requestId: string) {
  const user = await requireUser();
  const db = await getDb();
  await attempt(() => logShareNudges(db, requestId, user.id));
}

export async function scheduleNudgesAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const db = await getDb();
  const res = await attempt(() => scheduleNudges(db, str(fd, "requestId"), user.id));
  if (!res.ok) return { error: res.error };
  revalidatePath(`/app/groups/${str(fd, "groupId")}`);
  const { scheduled, unreachable, alreadyScheduled } = res.value;
  if (scheduled === 0 && alreadyScheduled === 0) return { ok: true, message: "Nobody pending has an email or phone on file, so Evenly can't message them. Share the message in your chat instead." };
  return {
    ok: true,
    message: `${scheduled + alreadyScheduled} ${scheduled + alreadyScheduled === 1 ? "reminder is" : "reminders are"} lined up.${unreachable ? ` ${unreachable} ${unreachable === 1 ? "person has" : "people have"} no email or phone on file.` : ""}`,
  };
}

export async function savePaydayAction(_: FormState, fd: FormData): Promise<FormState> {
  const db = await getDb();
  const token = str(fd, "token");
  let userId: string;
  if (token) {
    const found = await memberForToken(db, token);
    if (!found) return { error: "You don't have access to that" };
    userId = found.member.userId;
  } else userId = (await requireUser()).id;
  const type = str(fd, "type");
  const res = await attempt(() => savePayday(db, userId, { type, value: Number(str(fd, type === "weekly" ? "weekday" : "day")) }));
  if (!res.ok) return { error: res.error };
  revalidatePath(token ? `/m/${token}` : "/app/settings");
  return { ok: true };
}
