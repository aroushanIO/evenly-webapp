import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { config } from "@/config";
import { getDb } from "@/db/client";
import { userForSession } from "@/domain/auth";

export const SESSION_COOKIE = "evenly_session";
export const LOGIN_DEST_COOKIE = "evenly_login_dest";

const secure = process.env.NODE_ENV === "production";

export async function currentUser() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return userForSession(await getDb(), token);
}

/** For pages that need a signed-in payer. Sends people without a name to set one first. */
export async function requireUser(opts: { allowNoName?: boolean } = {}) {
  const user = await currentUser();
  if (!user) redirect("/login");
  if (!user.name && !opts.allowNoName) redirect("/welcome");
  return user;
}

export async function setSessionCookie(token: string) {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: config.auth.sessionDays * 86_400,
  });
}

export async function clearSessionCookie() {
  (await cookies()).delete(SESSION_COOKIE);
}

/** Remembers which email/phone is signing in, without putting it in the URL. */
export async function setLoginDestination(value: string) {
  (await cookies()).set(LOGIN_DEST_COOKIE, value, { httpOnly: true, secure, sameSite: "lax", path: "/login", maxAge: 15 * 60 });
}
export async function getLoginDestination() {
  return (await cookies()).get(LOGIN_DEST_COOKIE)?.value ?? null;
}
