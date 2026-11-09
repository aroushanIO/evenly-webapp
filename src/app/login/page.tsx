import { redirect } from "next/navigation";
import { LoginForm } from "@/components/forms";
import { Back } from "@/components/ui";
import { currentUser } from "@/lib/session";

export default async function Login() {
  if (await currentUser()) redirect("/app");
  return (
    <main className="page">
      <Back href="/">Back</Back>
      <h1 style={{ fontSize: 30, marginBottom: 8 }}>Sign in or sign up</h1>
      <p className="muted" style={{ marginBottom: 24 }}>We&apos;ll send a one-time code. No password.</p>
      <LoginForm />
      {process.env.NODE_ENV !== "production" || process.env.SHOW_DEV_OUTBOX === "true" ? (
        <p className="fineprint">
          Test mode: codes aren&apos;t really sent. Read them at <a href="/dev/outbox">/dev/outbox</a>.
        </p>
      ) : null}
    </main>
  );
}
