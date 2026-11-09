import { desc, eq } from "drizzle-orm";
import { createEmbeddedDb, type DB } from "@/db/client";
import { outbox } from "@/db/schema";
import { requestCode, setName, verifyCode } from "@/domain/auth";
import { createGroup, inviteMember } from "@/domain/groups";
import { OutboxNotifier } from "@/providers/dev";

export async function freshDb() {
  const db = await createEmbeddedDb();
  return { db, notifier: new OutboxNotifier(db) };
}

/** Read the last code sent to a destination from the dev outbox. */
export async function lastCode(db: DB, destination: string) {
  const [msg] = await db.select().from(outbox).where(eq(outbox.destination, destination)).orderBy(desc(outbox.createdAt)).limit(1);
  return /(\d{6})/.exec(msg.body)![1];
}

export async function signUp(db: DB, notifier: OutboxNotifier, email: string, name: string) {
  await requestCode(db, notifier, email);
  const { user, token } = await verifyCode(db, email, await lastCode(db, email));
  await setName(db, user.id, name);
  return { user: { ...user, name }, token };
}

/** A payer with a group of three: owner + two invited roommates. */
export async function apartment(db: DB, notifier: OutboxNotifier, owner = "abhi@purdue.edu") {
  const { user } = await signUp(db, notifier, owner, "Abhishek");
  const { group, owner: ownerMember } = await createGroup(db, user.id, "Apt 4B");
  const rahul = await inviteMember(db, notifier, { groupId: group.id, actingUserId: user.id, name: "Rahul", contact: `rahul+${group.id.slice(0, 4)}@purdue.edu` });
  const sam = await inviteMember(db, notifier, { groupId: group.id, actingUserId: user.id, name: "Sam" });
  return { user, group, ownerMember, rahul: rahul.member, rahulLink: rahul.link, sam: sam.member, samLink: sam.link };
}
