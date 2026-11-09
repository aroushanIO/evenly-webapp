"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { endSession, requestCode, setName, verifyCode } from "@/domain/auth";
import { getProviders } from "@/providers";
import { clearSessionCookie, getLoginDestination, requireUser, SESSION_COOKIE, setLoginDestination, setSessionCookie } from "@/lib/session";
import { attempt, str, type FormState } from "./result";

export async function requestCodeAction(_: FormState, fd: FormData): Promise<FormState> {
  const db = await getDb();
  const res = await attempt(() => requestCode(db, getProviders(db).notifier, str(fd, "destination")));
  if (!res.ok) return { error: res.error };
  await setLoginDestination(res.value.value);
  redirect("/login/verify");
}

export async function resendCodeAction(): Promise<FormState> {
  const dest = await getLoginDestination();
  if (!dest) redirect("/login");
  const db = await getDb();
  const res = await attempt(() => requestCode(db, getProviders(db).notifier, dest));
  return res.ok ? { error: undefined, name: "sent" } : { error: res.error };
}

export async function verifyCodeAction(_: FormState, fd: FormData): Promise<FormState> {
  const dest = await getLoginDestination();
  if (!dest) redirect("/login");
  const db = await getDb();
  const res = await attempt(() => verifyCode(db, dest, str(fd, "code")));
  if (!res.ok) return { error: res.error };
  await setSessionCookie(res.value.token);
  (await cookies()).delete({ name: "evenly_login_dest", path: "/login" });
  redirect(res.value.user.name ? "/app" : "/welcome");
}

export async function saveNameAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser({ allowNoName: true });
  const db = await getDb();
  const res = await attempt(() => setName(db, user.id, str(fd, "name")));
  if (!res.ok) return { error: res.error };
  redirect("/app");
}

export async function logoutAction() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (token) await endSession(await getDb(), token);
  await clearSessionCookie();
  redirect("/");
}
