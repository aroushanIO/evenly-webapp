import { redirect } from "next/navigation";
import { NameForm } from "@/components/forms";
import { Logo } from "@/components/ui";
import { requireUser } from "@/lib/session";

export default async function Welcome() {
  const user = await requireUser({ allowNoName: true });
  if (user.name) redirect("/app");
  return (
    <main className="page">
      <Logo />
      <h1 style={{ fontSize: 30, margin: "40px 0 8px" }}>What should roommates call you?</h1>
      <p className="muted" style={{ marginBottom: 24 }}>This shows on bills and in messages Evenly sends for you.</p>
      <NameForm />
    </main>
  );
}
