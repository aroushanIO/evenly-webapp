import { randomUUID } from "node:crypto";
import { notFound } from "next/navigation";
import BillForm from "@/components/BillForm";
import { Back } from "@/components/ui";
import { getDb } from "@/db/client";
import { getGroup, listMembers, requireMembership } from "@/domain/groups";
import { todayISO } from "@/lib/dates";
import { requireUser } from "@/lib/session";

export default async function NewBill({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ recurring?: string }> }) {
  const { id } = await params;
  const recurring = (await searchParams).recurring === "1";
  const user = await requireUser();
  const db = await getDb();
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const me = await requireMembership(db, id, user.id).catch(() => null);
  if (!me) notFound();
  const [group, members] = await Promise.all([getGroup(db, id), listMembers(db, id)]);

  return (
    <main className="page">
      <Back href={`/app/groups/${id}`}>{group.name}</Back>
      <h1 style={{ fontSize: 28, marginBottom: 20 }}>{recurring ? "New monthly bill" : "New bill"}</h1>
      {members.length < 2 && <p className="notice" style={{ marginBottom: 16 }}>Add a roommate to the group first, so there&apos;s someone to split with.</p>}
      <BillForm
        groupId={id}
        members={members.map((m) => ({ id: m.member.id, name: m.member.displayName }))}
        meId={me.id}
        today={todayISO()}
        recurring={recurring}
        idempotencyKey={randomUUID()}
      />
    </main>
  );
}
