import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { DB } from "@/db/client";
import { users } from "@/db/schema";
import { normalizeDestination, requestCode, userForSession, verifyCode } from "@/domain/auth";
import { createGroup, inviteMember, listGroupsForUser, memberForToken, regenerateMemberLink, requireMembership } from "@/domain/groups";
import type { OutboxNotifier } from "@/providers/dev";
import { apartment, freshDb, lastCode, signUp } from "./factory";

let db: DB;
let notifier: OutboxNotifier;
beforeAll(async () => {
  ({ db, notifier } = await freshDb());
});

describe("sign-in with a one-time code", () => {
  it("normalizes emails and US phone numbers", () => {
    expect(normalizeDestination(" Abhi@Purdue.EDU ")).toEqual({ channel: "email", value: "abhi@purdue.edu" });
    expect(normalizeDestination("(765) 555-0134")).toEqual({ channel: "sms", value: "+17655550134" });
    expect(() => normalizeDestination("hello")).toThrow();
  });

  it("creates an account on the first correct code and opens a session", async () => {
    await requestCode(db, notifier, "new@purdue.edu");
    const code = await lastCode(db, "new@purdue.edu");
    const { token, user, isNew } = await verifyCode(db, "new@purdue.edu", code);
    expect(isNew).toBe(true);
    expect(user.verifiedAt).not.toBeNull();
    expect(user.tier).toBe(0);
    expect((await userForSession(db, token))?.id).toBe(user.id);
    expect(await userForSession(db, "not-a-real-token")).toBeNull();
  });

  it("a code works only once", async () => {
    await requestCode(db, notifier, "once@purdue.edu");
    const code = await lastCode(db, "once@purdue.edu");
    await verifyCode(db, "once@purdue.edu", code);
    await expect(verifyCode(db, "once@purdue.edu", code)).rejects.toThrow();
  });

  it("locks the code after too many wrong tries", async () => {
    await requestCode(db, notifier, "guess@purdue.edu");
    const code = await lastCode(db, "guess@purdue.edu");
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) await expect(verifyCode(db, "guess@purdue.edu", wrong)).rejects.toThrow(/isn't right/);
    await expect(verifyCode(db, "guess@purdue.edu", code)).rejects.toThrow(/Too many/);
  });

  it("codes expire", async () => {
    const past = new Date(Date.now() - 20 * 60_000);
    await requestCode(db, notifier, "late@purdue.edu", past);
    const code = await lastCode(db, "late@purdue.edu");
    await expect(verifyCode(db, "late@purdue.edu", code)).rejects.toThrow(/expired/);
  });

  it("limits how many codes can be requested per hour", async () => {
    for (let i = 0; i < 5; i++) await requestCode(db, notifier, "spam@purdue.edu");
    await expect(requestCode(db, notifier, "spam@purdue.edu")).rejects.toThrow(/Too many codes/);
  });
});

describe("groups and personal links", () => {
  it("creates a group with the payer as owner and invites members", async () => {
    const a = await apartment(db, notifier, "owner1@purdue.edu");
    expect(a.ownerMember.role).toBe("owner");
    expect(a.rahul.status).toBe("invited");
    expect(a.rahulLink).toMatch(/\/m\/[A-Za-z0-9_-]{40,}$/);
    const groups = await listGroupsForUser(db, a.user.id);
    expect(groups.map((g) => g.group.name)).toContain("Apt 4B");
  });

  it("members act through their personal link with no account", async () => {
    const a = await apartment(db, notifier, "owner2@purdue.edu");
    const token = a.samLink.split("/m/")[1];
    const found = await memberForToken(db, token);
    expect(found?.member.id).toBe(a.sam.id);
    expect(found?.member.status).toBe("active");
    const [samUser] = await db.select().from(users).where(eq(users.id, a.sam.userId));
    expect(samUser.verifiedAt).toBeNull();
    expect(await memberForToken(db, "x".repeat(43))).toBeNull();
  });

  it("only the hash of a link is stored, and regenerating kills the old link", async () => {
    const a = await apartment(db, notifier, "owner3@purdue.edu");
    const oldToken = a.samLink.split("/m/")[1];
    expect(a.sam.linkTokenHash).not.toContain(oldToken);
    const newLink = await regenerateMemberLink(db, a.sam.id, a.user.id);
    expect(await memberForToken(db, oldToken)).toBeNull();
    expect((await memberForToken(db, newLink.split("/m/")[1]))?.member.id).toBe(a.sam.id);
  });

  it("outsiders can't see or change someone else's group", async () => {
    const a = await apartment(db, notifier, "owner4@purdue.edu");
    const { user: stranger } = await signUp(db, notifier, "stranger@purdue.edu", "Stranger");
    await expect(requireMembership(db, a.group.id, stranger.id)).rejects.toThrow();
    await expect(inviteMember(db, notifier, { groupId: a.group.id, actingUserId: stranger.id, name: "Eve" })).rejects.toThrow();
    await expect(regenerateMemberLink(db, a.sam.id, stranger.id)).rejects.toThrow();
  });

  it("won't add the same person twice, and an invited member can later claim an account", async () => {
    const { user } = await signUp(db, notifier, "owner5@purdue.edu", "Owner");
    const { group } = await createGroup(db, user.id, "House");
    await inviteMember(db, notifier, { groupId: group.id, actingUserId: user.id, name: "Priya", contact: "priya@purdue.edu" });
    await expect(inviteMember(db, notifier, { groupId: group.id, actingUserId: user.id, name: "Priya again", contact: "PRIYA@purdue.edu" })).rejects.toThrow(/already/);
    await requestCode(db, notifier, "priya@purdue.edu");
    const res = await verifyCode(db, "priya@purdue.edu", await lastCode(db, "priya@purdue.edu"));
    expect(res.isNew).toBe(false);
    expect(res.user.verifiedAt).not.toBeNull();
    expect((await listGroupsForUser(db, res.user.id)).map((g) => g.group.id)).toContain(group.id);
  });

  it("requires a name before creating a group", async () => {
    await requestCode(db, notifier, "noname@purdue.edu");
    const { user } = await verifyCode(db, "noname@purdue.edu", await lastCode(db, "noname@purdue.edu"));
    await expect(createGroup(db, user.id, "Apt")).rejects.toThrow(/name/);
  });
});
