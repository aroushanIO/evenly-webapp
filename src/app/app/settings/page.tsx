import { HandlesForm } from "@/components/pay";
import { Back } from "@/components/ui";
import { requireUser } from "@/lib/session";

export default async function SettingsPage() {
  const user = await requireUser();
  return (
    <main className="page">
      <Back href="/app">Groups</Back>
      <header className="topbar">
        <h1>Settings</h1>
      </header>

      <div className="section"><h2>How you get paid</h2></div>
      <div className="card">
        <p className="sub" style={{ marginBottom: 14 }}>
          Roommates see these as &quot;Pay now&quot; buttons on your pay links. Evenly never moves the money.
        </p>
        <HandlesForm initial={{ venmo: user.venmoHandle ?? "", cashapp: user.cashappTag ?? "", zelle: user.zelleContact ?? "" }} />
      </div>
    </main>
  );
}
