import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Avatar, Balance, Logo } from "@/components/ui";
import { getDb } from "@/db/client";
import { listBills } from "@/domain/bills";
import { groupBalances, listMembers, memberForToken } from "@/domain/groups";
import { formatDate } from "@/lib/dates";
import { formatCents } from "@/lib/money";

export const metadata: Metadata = { title: "Your share · Evenly", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/** A member's personal page. The link is the key: no account or password. */
export default async function MemberPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const db = await getDb();
  const found = await memberForToken(db, token);
  if (!found) notFound();
  const { member, group } = found;

  const [members, bills, balances] = await Promise.all([listMembers(db, group.id), listBills(db, group.id), groupBalances(db, group.id)]);
  const nameOf = new Map(members.map((m) => [m.member.id, m.member.id === member.id ? "You" : m.member.displayName]));
  const mine = balances.get(member.id) ?? 0;
  const myBills = bills.filter((b) => b.bill.status === "active" && (b.bill.paidByMemberId === member.id || b.shares.some((s) => s.memberId === member.id && s.amountCents > 0)));

  return (
    <main className="page">
      <header className="topbar">
        <Logo />
        <Avatar name={member.displayName} seed={member.id} />
      </header>
      <p className="eyebrow">Hi {member.displayName} · {group.name}</p>
      <div className="card mt">
        <p className="muted" style={{ fontSize: 13 }}>{mine > 0 ? "You're owed" : mine < 0 ? "Your share due" : "You're all even"}</p>
        <Balance cents={mine} size="lg" />
      </div>

      <div className="notice mt">
        Soon you&apos;ll add a bank or card here so your share is paid automatically. You&apos;ll always get a 24-hour heads-up and can dispute any charge.
      </div>

      <div className="section"><h2>Your bills</h2></div>
      {myBills.length === 0 ? (
        <div className="card empty">Nothing yet.</div>
      ) : (
        <div className="list">
          {myBills.map(({ bill, shares }) => {
            const share = shares.find((s) => s.memberId === member.id)?.amountCents ?? 0;
            const paid = bill.paidByMemberId === member.id;
            return (
              <div className="item" key={bill.id}>
                <span className="emoji">{bill.recurringBillId ? "🔁" : "💳"}</span>
                <div className="grow">
                  <p className="title">{bill.title}</p>
                  <p className="sub">{nameOf.get(bill.paidByMemberId)} paid {formatCents(bill.totalCents)} · {formatDate(bill.billDate)}</p>
                </div>
                <div className={`right ${paid ? "owed" : "owe"}`} style={{ fontSize: 13 }}>
                  {paid ? `you lent ${formatCents(bill.totalCents - share)}` : `your share ${formatCents(share)}`}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="section"><h2>In this group</h2></div>
      <div className="list">
        {members.map((m) => (
          <div className="item" key={m.member.id}>
            <Avatar name={m.member.displayName} seed={m.member.id} />
            <div className="grow"><p className="title">{nameOf.get(m.member.id)}</p></div>
          </div>
        ))}
      </div>
      <p className="fineprint">This link is just for you. Don&apos;t share it — anyone with it can act as you in {group.name}.</p>
    </main>
  );
}
