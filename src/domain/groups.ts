import { and, asc, eq, ne, sql } from "drizzle-orm";
import { config } from "@/config";
import type { DB } from "@/db/client";
import { groupMembers, groups, users } from "@/db/schema";
import { hashToken, newToken } from "@/lib/crypto";
import type { Cents } from "@/lib/money";
import { accountCodes, balances } from "@/ledger/ledger";
import type { Notifier } from "@/providers/types";
import { normalizeDestination } from "./auth";
import { NotAllowedError, UserError } from "./errors";

export type Member = typeof groupMembers.$inferSelect;

function slugify(name: string) {
  const base = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 20) || "pay";
  return `${base}-${newToken(3).toLowerCase().replace(/[^a-z0-9]/g, "x")}`;
}

export function memberLink(token: string) {
  return `${config.urls.appUrl}/m/${token}`;
}
export function payLink(slug: string) {
  return `${config.urls.payLinkBase}/${slug}`;
}

async function insertMember(
  db: DB,
  v: { groupId: string; userId: string; displayName: string; role: "owner" | "member"; status: "invited" | "active" },
) {
  const token = newToken();
  const [member] = await db
    .insert(groupMembers)
    .values({ ...v, linkTokenHash: hashToken(token), payLinkSlug: slugify(v.displayName) })
    .returning();
  return { member, token };
}

export async function createGroup(db: DB, userId: string, rawName: string) {
  const name = rawName.trim().slice(0, 60);
  if (!name) throw new UserError("Give the group a name");
  return db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId));
    if (!user?.verifiedAt) throw new NotAllowedError("Sign in to create a group");
    if (!user.name) throw new UserError("Add your name first");
    const [group] = await tx.insert(groups).values({ name, createdByUserId: userId }).returning();
    const { member } = await insertMember(tx, { groupId: group.id, userId, displayName: user.name, role: "owner", status: "active" });
    return { group, owner: member };
  });
}

/** The signed-in user's membership in a group, or an error if they aren't in it. */
export async function requireMembership(db: DB, groupId: string, userId: string): Promise<Member> {
  const [m] = await db
    .select()
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId), ne(groupMembers.status, "removed")));
  if (!m) throw new NotAllowedError();
  return m;
}

export async function listGroupsForUser(db: DB, userId: string) {
  return db
    .select({ group: groups, member: groupMembers })
    .from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .where(and(eq(groupMembers.userId, userId), ne(groupMembers.status, "removed")))
    .orderBy(asc(groups.createdAt));
}

export async function getGroup(db: DB, groupId: string) {
  const [g] = await db.select().from(groups).where(eq(groups.id, groupId));
  if (!g) throw new UserError("Group not found");
  return g;
}

export async function listMembers(db: DB, groupId: string) {
  return db
    .select({ member: groupMembers, user: { id: users.id, email: users.email, phone: users.phone, verifiedAt: users.verifiedAt } })
    .from(groupMembers)
    .innerJoin(users, eq(users.id, groupMembers.userId))
    .where(and(eq(groupMembers.groupId, groupId), ne(groupMembers.status, "removed")))
    .orderBy(asc(groupMembers.createdAt));
}

/**
 * Add someone to a group. Contact is optional: without it, the inviter gets a
 * link to share themselves. The returned link is shown once — only its hash is stored.
 */
export async function inviteMember(
  db: DB,
  notifier: Notifier,
  input: { groupId: string; actingUserId: string; name: string; contact?: string },
) {
  const displayName = input.name.trim().slice(0, 40);
  if (!displayName) throw new UserError("Enter their name");
  const dest = input.contact?.trim() ? normalizeDestination(input.contact) : null;

  const result = await db.transaction(async (tx) => {
    const inviter = await requireMembership(tx, input.groupId, input.actingUserId);
    const [{ count }] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(groupMembers)
      .where(and(eq(groupMembers.groupId, input.groupId), ne(groupMembers.status, "removed")));
    if (count >= config.bills.maxMembersPerGroup) throw new UserError(`A group can have up to ${config.bills.maxMembersPerGroup} people`);

    let userId: string | null = null;
    if (dest) {
      const col = dest.channel === "email" ? users.email : users.phone;
      const [existing] = await tx.select().from(users).where(eq(col, dest.value));
      userId = existing?.id ?? null;
    }
    if (!userId) {
      const [u] = await tx
        .insert(users)
        .values({
          name: displayName,
          email: dest?.channel === "email" ? dest.value : null,
          phone: dest?.channel === "sms" ? dest.value : null,
          tier: config.trustTiers.startingTier,
        })
        .returning();
      userId = u.id;
    } else {
      const [already] = await tx
        .select()
        .from(groupMembers)
        .where(and(eq(groupMembers.groupId, input.groupId), eq(groupMembers.userId, userId)));
      if (already && already.status !== "removed") throw new UserError(`${already.displayName} is already in this group`);
    }
    const { member, token } = await insertMember(tx, { groupId: input.groupId, userId, displayName, role: "member", status: "invited" });
    const [group] = await tx.select().from(groups).where(eq(groups.id, input.groupId));
    return { member, token, group, inviterName: inviter.displayName };
  });

  const link = memberLink(result.token);
  if (dest) {
    await notifier.send({
      channel: dest.channel,
      destination: dest.value,
      template: "member_invited",
      subject: `${result.inviterName} added you to ${result.group.name} on Evenly`,
      body: `${result.inviterName} added you to "${result.group.name}" on Evenly to split shared bills. See your share here (no app or password needed): ${link}`,
    });
  }
  return { member: result.member, link };
}

/** Make a fresh personal link for a member (the old one stops working). */
export async function regenerateMemberLink(db: DB, memberId: string, actingUserId: string) {
  const [m] = await db.select().from(groupMembers).where(eq(groupMembers.id, memberId));
  if (!m) throw new UserError("Member not found");
  const acting = await requireMembership(db, m.groupId, actingUserId);
  if (acting.role !== "owner" && acting.id !== m.id) throw new NotAllowedError("Only the group owner can do that");
  const token = newToken();
  await db.update(groupMembers).set({ linkTokenHash: hashToken(token) }).where(eq(groupMembers.id, memberId));
  return memberLink(token);
}

/** Look up the member behind a personal link. Opening the link marks them active. */
export async function memberForToken(db: DB, token: string) {
  if (!token || token.length < 20) return null;
  const [row] = await db
    .select({ member: groupMembers, group: groups })
    .from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .where(and(eq(groupMembers.linkTokenHash, hashToken(token)), ne(groupMembers.status, "removed")));
  if (!row) return null;
  if (row.member.status === "invited") {
    await db.update(groupMembers).set({ status: "active" }).where(eq(groupMembers.id, row.member.id));
    row.member.status = "active";
  }
  return row;
}

/**
 * Each member's net position in a group, read from the ledger.
 * Positive = the group owes them. Negative = they owe the group.
 */
export async function groupBalances(db: DB, groupId: string): Promise<Map<string, Cents>> {
  const members = await db.select({ id: groupMembers.id }).from(groupMembers).where(eq(groupMembers.groupId, groupId));
  const codes = members.flatMap((m) => [accountCodes.memberReceivable(m.id), accountCodes.memberPayable(m.id)]);
  const b = await balances(db, codes);
  const out = new Map<string, Cents>();
  for (const m of members) {
    const recv = b.get(accountCodes.memberReceivable(m.id)) ?? 0; // + means they owe
    const pay = b.get(accountCodes.memberPayable(m.id)) ?? 0; // − means they are owed
    out.set(m.id, -(recv + pay) || 0); // `|| 0` turns −0 into 0
  }
  return out;
}
