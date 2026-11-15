import Link from "next/link";
import { notFound } from "next/navigation";
import { stopRecurringAction, voidBillAction } from "@/app/actions/groups";
import { InviteForm, RegenerateLinkForm } from "@/components/forms";
import { RequestForm } from "@/components/pay";
import { Activity, PayRequests, ReliabilityCard, ReliabilityTag, SettleUp, SimplifyDebts } from "@/components/settle";
import { Avatar, Back, Balance } from "@/components/ui";
import { getDb } from "@/db/client";
import { runAutoSettleForUser } from "@/domain/autoSettle";
import { generateDueRecurringBills, listBills, listRecurring } from "@/domain/bills";
import { NotAllowedError, UserError } from "@/domain/errors";
import { getGroup, groupBalances, listMembers, requireMembership } from "@/domain/groups";
import { listOpenPayRequests } from "@/domain/payRequests";
import { behaviorForUsers, requestTiming, sendDueNudges } from "@/domain/reminders";
import { getProviders } from "@/providers";
import { debtPlans, listSettlements, memberHandles } from "@/domain/settlements";
import { formatDate, todayISO } from "@/lib/dates";
import { formatCents } from "@/lib/money";
import { requireUser } from "@/lib/session";

export default async function GroupPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser();
  const db = await getDb();
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();

  let me;
  try {
    me = await requireMembership(db, id, user.id);
  } catch (e) {
    if (e instanceof NotAllowedError || e instanceof UserError) notFound();
    throw e;
  }
  await generateDueRecurringBills(db, new Date(), id);
  await runAutoSettleForUser(db, user.id); // check-on-load; the daily job covers people who don't open the app
  await sendDueNudges(db, getProviders(db).notifier, new Date(), id);

  const [group, members, bills, recurring, balances, plans, handles, requests, payments] = await Promise.all([
    getGroup(db, id),
    listMembers(db, id),
    listBills(db, id),
    listRecurring(db, id),
    groupBalances(db, id),
    debtPlans(db, id),
    memberHandles(db, id),
    listOpenPayRequests(db, id),
    listSettlements(db, id),
  ]);
  const transfers = plans.active;
  const owedToMe = transfers.some((t) => t.to === me.id);
  // Reliability is private: you see your own; the group owner sees everyone's.
  const behavior = await behaviorForUsers(db, me.role === "owner" ? members.map((m) => m.user.id) : [user.id]);
  const timing = new Map(await Promise.all(requests.map(async (r) => [r.request.id, await requestTiming(db, r)] as const)));
  const nameOf = new Map(members.map((m) => [m.member.id, m.member.id === me.id ? "You" : m.member.displayName]));
  const mine = balances.get(me.id) ?? 0;

  return (
    <main className="page">
      <Back href="/app">Groups</Back>
      <header className="topbar">
        <div>
          <p className="eyebrow">{members.length} people</p>
          <h1>{group.name}</h1>
        </div>
        <Avatar name={group.name} seed={group.id} />
      </header>

      <div className="card">
        <p className="muted" style={{ fontSize: 13 }}>{mine > 0 ? "You're owed" : mine < 0 ? "You owe" : "You're even"}</p>
        <Balance cents={mine} size="lg" />
        <div className="row mt">
          <Link className="btn primary" href={`/app/groups/${id}/bills/new`}>Add a bill</Link>
          <Link className="btn" href={`/app/groups/${id}/bills/new?recurring=1`}>Monthly bill</Link>
        </div>
      </div>

      <div className="mt"><ReliabilityCard b={behavior.get(user.id)} /></div>

      <SettleUp scope={{ groupId: id }} me={me} transfers={transfers} nameOf={nameOf} handles={handles} groupName={group.name} />

      {(owedToMe || requests.length > 0) && (
        <>
          <div className="section"><h2>Collect</h2></div>
          {owedToMe && (
            <details className="card" open={requests.length === 0}>
              <summary>Make a pay link for the group chat</summary>
              <p className="sub mt">One link for everyone who owes you. It shows who&apos;s paid and who hasn&apos;t.</p>
              <div className="mt">
                <RequestForm groupId={id} />
              </div>
            </details>
          )}
          <PayRequests groupId={id} me={me} requests={requests} today={todayISO()} timing={timing} />
        </>
      )}

      <SimplifyDebts groupId={id} me={me} plans={plans} nameOf={new Map(members.map((m) => [m.member.id, m.member.displayName]))} />

      <div className="section"><h2>Members</h2></div>
      <div className="list">
        {members.map(({ member, user: u }) => (
          <div className="item" key={member.id}>
            <Avatar name={member.displayName} seed={member.id} />
            <div className="grow">
              <p className="title">{member.id === me.id ? `${member.displayName} (you)` : member.displayName}</p>
              <p className="sub">
                {member.role === "owner" ? <span className="tag good">Owner</span> : u.verifiedAt ? <span className="tag good">Has account</span> : member.status === "active" ? <span className="tag">Opened link</span> : <span className="tag warn">Invited</span>}
                {me.role === "owner" && member.id !== me.id && <ReliabilityTag b={behavior.get(u.id)} />}
              </p>
            </div>
            <Balance cents={balances.get(member.id) ?? 0} />
          </div>
        ))}
      </div>

      <details className="card mt">
        <summary>Add someone</summary>
        <div className="mt">
          <InviteForm groupId={id} />
        </div>
      </details>
      {me.role === "owner" && members.length > 1 && (
        <details className="card mt">
          <summary>Someone lost their link?</summary>
          <p className="sub mt">Making a new link stops the old one from working.</p>
          <div className="stack mt">
            {members.filter((m) => m.member.id !== me.id).map((m) => (
              <RegenerateLinkForm key={m.member.id} memberId={m.member.id} name={m.member.displayName} />
            ))}
          </div>
        </details>
      )}

      {recurring.length > 0 && (
        <>
          <div className="section"><h2>Every month</h2></div>
          <div className="list">
            {recurring.map((r) => (
              <div className="item" key={r.id}>
                <span className="emoji">🔁</span>
                <div className="grow">
                  <p className="title">{r.title}</p>
                  <p className="sub">Day {r.dayOfMonth} · {r.paidByMemberId === me.id ? "You pay" : `${nameOf.get(r.paidByMemberId) ?? "Someone"} pays`} · split {r.splitMethod === "equal" ? "equally" : r.splitMethod === "exact" ? "by amount" : "by percent"}</p>
                </div>
                <div className="right">{formatCents(r.totalCents)}</div>
                <form action={stopRecurringAction}>
                  <input type="hidden" name="recurringId" value={r.id} />
                  <input type="hidden" name="groupId" value={id} />
                  <button className="btn sm ghost danger" type="submit">Stop</button>
                </form>
              </div>
            ))}
          </div>
        </>
      )}

      <div className="section"><h2>Bills</h2></div>
      {bills.length === 0 ? (
        <div className="card empty">No bills yet.</div>
      ) : (
        <div className="list">
          {bills.map(({ bill, shares }) => {
            const myShare = shares.find((s) => s.memberId === me.id)?.amountCents ?? 0;
            const iPaid = bill.paidByMemberId === me.id;
            const voided = bill.status === "voided";
            return (
              <details className="item" key={bill.id} style={{ display: "block", opacity: voided ? 0.5 : 1 }}>
                <summary style={{ display: "flex", alignItems: "center", gap: 12, listStyle: "none", color: "var(--text)" }}>
                  <span className="emoji">{bill.recurringBillId ? "🔁" : bill.receiptKey ? "🧾" : "💳"}</span>
                  <div className="grow">
                    <p className="title">{bill.title}{voided ? " (cancelled)" : ""}</p>
                    <p className="sub">{nameOf.get(bill.paidByMemberId)} paid {formatCents(bill.totalCents)} · {formatDate(bill.billDate)}</p>
                  </div>
                  <div className={`right ${voided ? "muted" : iPaid ? "owed" : myShare ? "owe" : "muted"}`} style={{ fontSize: 13 }}>
                    {iPaid ? `you lent ${formatCents(bill.totalCents - myShare)}` : myShare ? `your share ${formatCents(myShare)}` : "not in"}
                  </div>
                </summary>
                <div className="mt" style={{ paddingLeft: 52 }}>
                  {shares.map((s) => (
                    <p className="sub" key={s.id}>
                      {nameOf.get(s.memberId)}: {formatCents(s.amountCents)}
                      {s.percentBps != null ? ` (${(s.percentBps / 100).toFixed(2)}%)` : ""}
                    </p>
                  ))}
                  {bill.receiptKey && (
                    <p className="sub mt"><a href={`/api/receipts/${bill.receiptKey}`} target="_blank">View receipt</a></p>
                  )}
                  {!voided && (
                    <form action={voidBillAction} className="mt">
                      <input type="hidden" name="billId" value={bill.id} />
                      <input type="hidden" name="groupId" value={id} />
                      <button className="btn sm ghost danger" type="submit">Cancel this bill</button>
                    </form>
                  )}
                </div>
              </details>
            );
          })}
        </div>
      )}

      <Activity scope={{ groupId: id }} me={me} settlements={payments} nameOf={nameOf} />
    </main>
  );
}
