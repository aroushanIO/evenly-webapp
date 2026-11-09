import { redirect } from "next/navigation";
import { VerifyForm } from "@/components/forms";
import { Back } from "@/components/ui";
import { getLoginDestination } from "@/lib/session";

export default async function Verify() {
  const dest = await getLoginDestination();
  if (!dest) redirect("/login");
  return (
    <main className="page">
      <Back href="/login">Use a different email or phone</Back>
      <h1 style={{ fontSize: 30, marginBottom: 8 }}>Enter your code</h1>
      <VerifyForm destination={dest} />
      {process.env.NODE_ENV !== "production" || process.env.SHOW_DEV_OUTBOX === "true" ? (
        <p className="fineprint">
          Test mode: find the code at <a href="/dev/outbox" target="_blank">/dev/outbox</a>.
        </p>
      ) : null}
    </main>
  );
}
