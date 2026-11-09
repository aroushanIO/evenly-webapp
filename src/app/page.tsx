import Link from "next/link";
import { redirect } from "next/navigation";
import { Logo } from "@/components/ui";
import { currentUser } from "@/lib/session";

export default async function Home() {
  if (await currentUser()) redirect("/app");
  return (
    <main className="page" style={{ display: "flex", flexDirection: "column" }}>
      <Logo />
      <div style={{ marginTop: "auto", paddingTop: 60 }}>
        <h1 style={{ fontSize: 44, lineHeight: 1.03 }}>
          Splitwise records who owes what. <span style={{ color: "var(--accent)" }}>Evenly collects it.</span>
        </h1>
        <p className="muted mt2" style={{ fontSize: 16, maxWidth: "36ch" }}>
          Add rent, utilities or groceries once. Roommates are charged automatically after a 24-hour heads-up, and whoever paid gets reimbursed.
        </p>
        <div className="stack mt2" style={{ fontSize: 14 }}>
          <p><b style={{ color: "var(--accent)" }}>01</b>&nbsp; Only the payer makes an account.</p>
          <p><b style={{ color: "var(--accent)" }}>02</b>&nbsp; Roommates use a personal link — no app, no password.</p>
          <p><b style={{ color: "var(--accent)" }}>03</b>&nbsp; Anyone can dispute within 24 hours.</p>
        </div>
        <Link href="/login" className="btn primary block" style={{ marginTop: 28 }}>
          Get started
        </Link>
        <p className="fineprint">Pilot for Purdue roommates · test mode</p>
      </div>
    </main>
  );
}
