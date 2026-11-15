import { and, desc, eq, gte, ne } from "drizzle-orm";
import { config } from "@/config";
import type { DB } from "@/db/client";
import { groupMembers, groups, payRequestItems, payRequests, settlements } from "@/db/schema";
import { newToken } from "@/lib/crypto";
import { isISODate, todayISO } from "@/lib/dates";
import type { Cents } from "@/lib/money";
import { buildPayMessage } from "@/lib/payMessage";
import type { PayHandles } from "@/lib/paylinks";
import { NotAllowedError, UserError } from "./errors";
import { groupBalances, requireMembership } from "./groups";
import { groupTransfers, memberHandles, recordSettlement, type SettlementMethod } from "./settlements";

export type PayRequest = typeof payRequests.$inferSelect;

export function payRequestLink(slug: string) {
  return `${config.urls.payLinkBase}/${slug}`;
}

/**
 * Make a shareable pay link for everyone who currently owes the signed-in member.
 * It remembers who owed what at this moment; paid / pending is then worked out live.
 */
export async function createPayRequest(db: DB, input: { groupId: string; actingUserId: string; title?: string; dueDate?: string }) {
  const me = await requireMembership(db, input.groupId, input.actingUserId);
  const title = input.title?.trim().slice(0, 40) || null;
  const dueDate = input.dueDate?.trim() || null;
  if (dueDate && !isISODate(dueDate)) throw new UserError("Pick a valid due date");

  const owedToMe = (await groupTransfers(db, input.groupId)).filter((t) => t.to === me.id);
  if (owedToMe.length === 0) throw new UserError("Nobody owes you in this group right now");

  return db.transaction(async (tx) => {
    const [request] = await tx
      .insert(payRequests)
      .values({ slug: newToken(12), groupId: input.groupId, toMemberId: me.id, title, dueDate, createdByUserId: input.actingUserId })
      .returning();
    await tx.insert(payRequestItems).values(owedToMe.map((t) => ({ requestId: request.id, memberId: t.from, amountCents: t.amountCents })));
    return request;
  });
}

export async function closePayRequest(db: DB, requestId: string, actingUserId: string) {
  const [r] = await db.select().from(payRequests).where(eq(payRequests.id, requestId));
  if (!r) throw new UserError("Request not found");
  const me = await requireMembership(db, r.groupId, actingUserId);
  if (me.id !== r.toMemberId && me.role !== "owner") throw new NotAllowedError("Only the person being paid can close this");
  await db.update(payRequests).set({ status: "closed" }).where(eq(payRequests.id, requestId));
}

export type PayRequestItemView = { memberId: string; name: string; originalCents: Cents; remainingCents: Cents; paid: boolean };
export type PayRequestView = {
  request: PayRequest;
  group: { id: string; name: string };
  payee: { memberId: string; name: string; handles: PayHandles };
  items: PayRequestItemView[];
  remainingCents: Cents;
  paidCount: number;
  link: string;
  /** Ready-to-paste group chat message. Empty once everyone has paid. */
  message: string;
};

async function buildView(db: DB, request: PayRequest, now = new Date()): Promise<PayRequestView> {
  const [[group], members, items, paidSince, balances, handles] = await Promise.all([
    db.select({ id: groups.id, name: groups.name }).from(groups).where(eq(groups.id, request.groupId)),
    db.select().from(groupMembers).where(eq(groupMembers.groupId, request.groupId)),
    db.select().from(payRequestItems).where(eq(payRequestItems.requestId, request.id)),
    db
      .select({ from: settlements.fromMemberId, amountCents: settlements.amountCents })
      .from(settlements)
      .where(and(eq(settlements.groupId, request.groupId), eq(settlements.toMemberId, request.toMemberId), eq(settlements.status, "recorded"), gte(settlements.createdAt, request.createdAt))),
    groupBalances(db, request.groupId),
    memberHandles(db, request.groupId),
  ]);
  const nameOf = new Map(members.map((m) => [m.id, m.displayName]));
  const paidBy = new Map<string, Cents>();
  for (const p of paidSince) paidBy.set(p.from, (paidBy.get(p.from) ?? 0) + p.amountCents);

  const view: PayRequestItemView[] = items
    .map((it) => {
      // Never ask for more than the person still owes the group overall.
      const stillOwesGroup = Math.max(0, -(balances.get(it.memberId) ?? 0));
      const remainingCents = Math.max(0, Math.min(it.amountCents - (paidBy.get(it.memberId) ?? 0), stillOwesGroup));
      return { memberId: it.memberId, name: nameOf.get(it.memberId) ?? "Someone", originalCents: it.amountCents, remainingCents, paid: remainingCents === 0 };
    })
    .sort((a, b) => Number(a.paid) - Number(b.paid) || a.name.localeCompare(b.name));

  const pending = view.filter((v) => !v.paid);
  const remainingCents = pending.reduce((s, v) => s + v.remainingCents, 0);
  const link = payRequestLink(request.slug);
  return {
    request,
    group,
    payee: { memberId: request.toMemberId, name: nameOf.get(request.toMemberId) ?? "Someone", handles: handles.get(request.toMemberId) ?? { venmoHandle: null, cashappTag: null, zelleContact: null } },
    items: view,
    remainingCents,
    paidCount: view.length - pending.length,
    link,
    message: pending.length
      ? buildPayMessage({ title: request.title, dueDate: request.dueDate, today: todayISO(now), debtors: pending.map((p) => p.name), totalCents: remainingCents, link })
      : "",
  };
}

/** The public page behind a pay link. Returns null for unknown or closed links. */
export async function payRequestBySlug(db: DB, slug: string, now = new Date()): Promise<PayRequestView | null> {
  if (!slug || slug.length < 12 || slug.length > 40) return null;
  const [request] = await db.select().from(payRequests).where(and(eq(payRequests.slug, slug), ne(payRequests.status, "closed")));
  return request ? buildView(db, request, now) : null;
}

export async function payRequestById(db: DB, requestId: string, now = new Date()): Promise<PayRequestView | null> {
  const [request] = await db.select().from(payRequests).where(eq(payRequests.id, requestId));
  return request ? buildView(db, request, now) : null;
}

export async function listOpenPayRequests(db: DB, groupId: string, now = new Date()): Promise<PayRequestView[]> {
  const rows = await db.select().from(payRequests).where(and(eq(payRequests.groupId, groupId), eq(payRequests.status, "open"))).orderBy(desc(payRequests.createdAt)).limit(10);
  return Promise.all(rows.map((r) => buildView(db, r, now)));
}

/**
 * "Mark as paid" from the shared link. Anyone holding the link can tap it, so
 * the person being paid can always flag a payment that never arrived.
 */
export async function markPaidFromLink(db: DB, input: { slug: string; memberId: string; method?: SettlementMethod; idempotencyKey?: string }) {
  const view = await payRequestBySlug(db, input.slug);
  if (!view) throw new UserError("This pay link is no longer active");
  const item = view.items.find((i) => i.memberId === input.memberId);
  if (!item) throw new UserError("Pick your name from the list");
  if (item.paid) return { view, already: true };
  await recordSettlement(db, {
    groupId: view.group.id,
    fromMemberId: item.memberId,
    toMemberId: view.payee.memberId,
    amountCents: item.remainingCents,
    method: input.method,
    source: "pay_link",
    payRequestId: view.request.id,
    idempotencyKey: input.idempotencyKey ? `paylink:${view.request.id}:${item.memberId}:${input.idempotencyKey}` : undefined,
  });
  return { view: (await payRequestBySlug(db, input.slug))!, already: false };
}
