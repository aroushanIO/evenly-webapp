import Link from "next/link";
import { logoutAction } from "@/app/actions/auth";
import { NewGroupForm } from "@/components/forms";
import { Avatar, Balance, Logo } from "@/components/ui";
import { getDb } from "@/db/client";
import { groupBalances, listGroupsForUser } from "@/domain/groups";
import { formatCents } from "@/lib/money";
import { requireUser } from "@/lib/session";

export default async function Dashboard() {
  const user = await requireUser();
  const db = await getDb();
  const rows = await listGroupsForUser(db, user.id);
  const withBalances = await Promise.all(
    rows.map(async (r) => ({ ...r, balance: (await groupBalances(db, r.group.id)).get(r.member.id) ?? 0 })),
  );
  const net = withBalances.reduce((s, r) => s + r.balance, 0);

  return (
    <main className="page">
      <header className="topbar">
        <Logo />
        <div style={{ display: "flex", gap: 8 }}>
          <Link className="btn sm" href="/app/settings">Settings</Link>
          <form action={logoutAction}>
            <button className="btn sm ghost" type="submit">Sign out</button>
          </form>
        </div>
      </header>

      <section className="hero">
        <small>Hey {user.name} · across {rows.length} {rows.length === 1 ? "group" : "groups"}</small>
        <p className="big">{net > 0 ? `You're owed ${formatCents(net)}` : net < 0 ? `You owe ${formatCents(-net)}` : "All even"}</p>
      </section>

      <div className="section"><h2>Your groups</h2></div>
      {withBalances.length === 0 ? (
        <div className="card empty">No groups yet. Make one for your apartment below.</div>
      ) : (
        <div className="list">
          {withBalances.map(({ group, balance }) => (
            <Link key={group.id} href={`/app/groups/${group.id}`} className="item">
              <Avatar name={group.name} seed={group.id} />
              <div className="grow">
                <p className="title">{group.name}</p>
                <p className="sub">{balance > 0 ? "You're owed" : balance < 0 ? "You owe" : "Settled up"}</p>
              </div>
              <Balance cents={balance} />
            </Link>
          ))}
        </div>
      )}

      <div className="section"><h2>New group</h2></div>
      <div className="card">
        <NewGroupForm />
      </div>
    </main>
  );
}
