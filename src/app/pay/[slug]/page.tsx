import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PayPanel } from "@/components/pay";
import { PaidList, Progress } from "@/components/settle";
import { Logo } from "@/components/ui";
import { getDb } from "@/db/client";
import { payRequestBySlug } from "@/domain/payRequests";
import { todayISO } from "@/lib/dates";
import { formatCents } from "@/lib/money";
import { duePhrase, emojiFor } from "@/lib/payMessage";
import { payOptions } from "@/lib/paylinks";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const view = await payRequestBySlug(await getDb(), slug);
  // Kept generic on purpose: this is what shows in the group chat's link preview.
  return { title: view ? `${view.request.title ?? "Settle up"} · ${view.group.name} · Evenly` : "Evenly", robots: { index: false, follow: false } };
}

/**
 * The page behind a shared pay link. Public: no sign-in. Shows first names,
 * amounts and paid / pending for one request, and lets someone mark their part paid.
 */
export default async function PayPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const view = await payRequestBySlug(await getDb(), slug);
  if (!view) notFound();
  const { request, payee, items } = view;
  const pending = items.filter((i) => !i.paid);
  const note = `Evenly: ${request.title ?? view.group.name}`;

  return (
    <main className="page">
      <header className="topbar">
        <Logo />
        <span className="tag">{view.group.name}</span>
      </header>

      <p className="eyebrow">{request.dueDate ? duePhrase(request.dueDate, todayISO()) : "Settle up"}</p>
      <h1 style={{ fontSize: 30 }}>{request.title ?? "Settle up"} {emojiFor(request.title)}</h1>
      <p className="muted mt">
        {pending.length === 0 ? `Everyone has paid ${payee.name} back.` : `${payee.name} covered this. ${formatCents(view.remainingCents)} still to collect.`}
      </p>

      <div className="card mt2">
        <Progress done={view.paidCount} total={items.length} label={pending.length === 0 ? "All paid 🎉" : "Paid so far"} />
      </div>

      <PayPanel
        slug={slug}
        payeeName={payee.name}
        pending={pending.map((p) => ({ memberId: p.memberId, name: p.name, amount: formatCents(p.remainingCents), options: payOptions(payee.handles, p.remainingCents, note) }))}
      />

      <div className="section"><h2>Who&apos;s paid</h2></div>
      <PaidList items={items} />

      <p className="fineprint">
        Evenly doesn&apos;t move money yet. Pay {payee.name} in your own app, then tap Mark as paid. {payee.name} can flag it if it never arrives.
      </p>
    </main>
  );
}
