import { desc } from "drizzle-orm";
import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { outbox } from "@/db/schema";

export const dynamic = "force-dynamic";

/** Test-mode inbox: every email/SMS Evenly "sent". Hidden in production unless SHOW_DEV_OUTBOX=true. */
export default async function Outbox({ searchParams }: { searchParams: Promise<{ key?: string }> }) {
  if (process.env.NODE_ENV === "production") {
    // On a deployed test site the outbox shows sign-in codes, so it also needs a secret key.
    const key = process.env.DEV_OUTBOX_KEY;
    if (process.env.SHOW_DEV_OUTBOX !== "true" || !key || key.length < 16 || (await searchParams).key !== key) notFound();
  }
  const db = await getDb();
  const msgs = await db.select().from(outbox).orderBy(desc(outbox.createdAt)).limit(50);
  return (
    <main className="page">
      <h1 style={{ fontSize: 26 }}>Test outbox</h1>
      <p className="muted mt" style={{ marginBottom: 16 }}>Messages Evenly would have sent. Newest first. Refresh to update.</p>
      {msgs.length === 0 ? (
        <div className="card empty">Nothing sent yet.</div>
      ) : (
        <div className="list">
          {msgs.map((m) => (
            <div className="item" key={m.id} style={{ display: "block" }}>
              <p className="sub">
                {m.channel.toUpperCase()} → {m.destination} · {m.template} · {m.createdAt.toLocaleTimeString("en-US")}
              </p>
              <p style={{ marginTop: 4, wordBreak: "break-word" }}>{m.body}</p>
            </div>
          ))}
        </div>
      )}
    </main>
  );
}
