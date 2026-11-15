import { closePayRequestAction } from "@/app/actions/pay";
import type { Member } from "@/domain/groups";
import type { PayRequestView } from "@/domain/payRequests";
import { canUndo, METHOD_LABEL, type Settlement } from "@/domain/settlements";
import { formatDate, todayISO } from "@/lib/dates";
import type { Transfer } from "@/lib/debts";
import { formatCents } from "@/lib/money";
import { duePhrase } from "@/lib/payMessage";
import { payOptions, type PayHandles } from "@/lib/paylinks";
import { ReceivedForm, SettleForm, ShareMessage, UndoForm } from "./pay";
import { Avatar } from "./ui";

type Scope = { groupId?: string; token?: string };
const NO_HANDLES: PayHandles = { venmoHandle: null, cashappTag: null, zelleContact: null };

export function Progress({ done, total, label }: { done: number; total: number; label?: string }) {
  const pct = total === 0 ? 100 : Math.round((done / total) * 100);
  return (
    <div>
      <div className="statline">
        <span>{label ?? "Paid so far"}</span>
        <b>{done} of {total}</b>
      </div>
      <div className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <i style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function PaidList({ items }: { items: PayRequestView["items"] }) {
  return (
    <div className="list">
      {items.map((it) => (
        <div className="item" key={it.memberId}>
          <Avatar name={it.name} seed={it.memberId} />
          <div className="grow">
            <p className="title">{it.name}</p>
            <p className="sub">{it.paid ? <span className="tag good">Paid ✅</span> : <span className="tag warn">Pending ⏳</span>}</p>
          </div>
          <div className={`right ${it.paid ? "muted" : "owe"}`}>{formatCents(it.paid ? it.originalCents : it.remainingCents)}</div>
        </div>
      ))}
    </div>
  );
}

/** What the viewer owes and is owed, with pay / mark-received controls. */
export function SettleUp({ scope, me, transfers, nameOf, handles, groupName }: { scope: Scope; me: Member; transfers: Transfer[]; nameOf: Map<string, string>; handles: Map<string, PayHandles>; groupName: string }) {
  const iOwe = transfers.filter((t) => t.from === me.id);
  const owedToMe = transfers.filter((t) => t.to === me.id);
  if (iOwe.length + owedToMe.length === 0) return null;
  return (
    <>
      <div className="section"><h2>Settle up</h2></div>
      <div className="stack">
        {iOwe.map((t) => (
          <div className="card" key={t.to}>
            <p className="muted" style={{ fontSize: 13 }}>You owe {nameOf.get(t.to)}</p>
            <p className="display owe" style={{ fontSize: 30, fontWeight: 700 }}>{formatCents(t.amountCents)}</p>
            <div className="mt">
              <SettleForm scope={scope} fromMemberId={t.from} toMemberId={t.to} amountCents={t.amountCents} label="Mark as paid" options={payOptions(handles.get(t.to) ?? NO_HANDLES, t.amountCents, `Evenly: ${groupName}`)} />
            </div>
          </div>
        ))}
        {owedToMe.length > 0 && (
          <div className="list">
            {owedToMe.map((t) => (
              <div className="item" key={t.from}>
                <Avatar name={nameOf.get(t.from) ?? "?"} seed={t.from} />
                <div className="grow">
                  <p className="title">{nameOf.get(t.from)} owes you</p>
                  <p className="sub owed">{formatCents(t.amountCents)}</p>
                </div>
                <ReceivedForm scope={scope} fromMemberId={t.from} toMemberId={t.to} amountCents={t.amountCents} />
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

/** Open pay links in a group, each with its ready-to-paste chat message. */
export function PayRequests({ groupId, me, requests, today }: { groupId: string; me: Member; requests: PayRequestView[]; today: string }) {
  if (requests.length === 0) return null;
  return (
    <div className="stack mt">
      {requests.map((r) => {
        const mine = r.payee.memberId === me.id;
        return (
          <div className="card" key={r.request.id}>
            <p className="title">{r.request.title ?? "Settle up"}{mine ? "" : ` · pay ${r.payee.name}`}</p>
            <p className="sub">{r.request.dueDate ? `${duePhrase(r.request.dueDate, today)} · ` : ""}{r.remainingCents > 0 ? `${formatCents(r.remainingCents)} still out` : "Everyone's paid 🎉"}</p>
            <div className="mt"><Progress done={r.paidCount} total={r.items.length} /></div>
            {r.message && (
              <div className="mt">
                <ShareMessage message={r.message} />
              </div>
            )}
            {(mine || me.role === "owner") && (
              <form action={closePayRequestAction} className="mt">
                <input type="hidden" name="requestId" value={r.request.id} />
                <input type="hidden" name="groupId" value={groupId} />
                <button className="btn sm ghost" type="submit">{r.remainingCents > 0 ? "Close this link" : "Done, clear it"}</button>
              </form>
            )}
          </div>
        );
      })}
    </div>
  );
}

const SOURCE_NOTE: Record<Settlement["source"], string> = { manual: "", pay_link: "via pay link", auto_rule: "auto-settle rule", import: "imported" };

export function Activity({ scope, me, settlements, nameOf, now = new Date() }: { scope: Scope; me: Member; settlements: Settlement[]; nameOf: Map<string, string>; now?: Date }) {
  if (settlements.length === 0) return null;
  return (
    <>
      <div className="section"><h2>Payments</h2></div>
      <div className="list">
        {settlements.map((s) => {
          const undone = s.status === "undone";
          return (
            <div className="item" key={s.id} style={{ opacity: undone ? 0.5 : 1 }}>
              <span className="emoji">{undone ? "↩️" : s.source === "auto_rule" ? "⚡" : "✅"}</span>
              <div className="grow">
                <p className="title" style={{ whiteSpace: "normal" }}>{nameOf.get(s.fromMemberId)} paid {nameOf.get(s.toMemberId)}{undone ? " (undone)" : ""}</p>
                <p className="sub">{[METHOD_LABEL[s.method], SOURCE_NOTE[s.source], formatDate(todayISO(s.createdAt))].filter(Boolean).join(" · ")}</p>
                {canUndo(s, me, now) && (
                  <div className="mt">
                    <UndoForm scope={scope} settlementId={s.id} label={s.toMemberId === me.id && s.fromMemberId !== me.id ? "Didn't get it" : "Undo"} />
                  </div>
                )}
              </div>
              <div className="right">{formatCents(s.amountCents)}</div>
            </div>
          );
        })}
      </div>
    </>
  );
}
