import { closePayRequestAction } from "@/app/actions/pay";
import type { Member } from "@/domain/groups";
import type { PayRequestView } from "@/domain/payRequests";
import { canUndo, METHOD_LABEL, type DebtPlans, type Settlement } from "@/domain/settlements";
import { formatDate, todayISO } from "@/lib/dates";
import type { Transfer } from "@/lib/debts";
import { formatCents } from "@/lib/money";
import { duePhrase } from "@/lib/payMessage";
import { payOptions, type PayHandles } from "@/lib/paylinks";
import type { MemberBehavior, RequestTiming } from "@/domain/reminders";
import { describeSuggestion } from "@/lib/nudgeTiming";
import { ReceivedForm, RequestShare, ScheduleForm, SettleForm, SimplifyForm, UndoForm } from "./pay";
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
export function PayRequests({ groupId, me, requests, today, timing }: { groupId: string; me: Member; requests: PayRequestView[]; today: string; timing: Map<string, RequestTiming> }) {
  if (requests.length === 0) return null;
  return (
    <div className="stack mt">
      {requests.map((r) => {
        const mine = r.payee.memberId === me.id;
        const canManage = mine || me.role === "owner";
        const t = timing.get(r.request.id);
        return (
          <div className="card" key={r.request.id}>
            <p className="title">{r.request.title ?? "Settle up"}{mine ? "" : ` · pay ${r.payee.name}`}</p>
            <p className="sub">{r.request.dueDate ? `${duePhrase(r.request.dueDate, today)} · ` : ""}{r.remainingCents > 0 ? `${formatCents(r.remainingCents)} still out` : "Everyone's paid 🎉"}</p>
            <div className="mt"><Progress done={r.paidCount} total={r.items.length} /></div>
            {r.message && canManage && (
              <div className="mt">
                <RequestShare requestId={r.request.id} message={r.message} />
                {t?.combined && (
                  <div className="besttime mt">
                    <p><b>Best time to send:</b> {describeSuggestion(t.combined, today)}</p>
                    <p className="sub">Picked from when the people still pending tend to pay.</p>
                    <div className="mt"><ScheduleForm requestId={r.request.id} groupId={groupId} scheduled={t.scheduled} /></div>
                  </div>
                )}
              </div>
            )}
            {canManage && (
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

/**
 * Someone's own payment track record. Shown only to that person and, on the
 * group page, to the group owner.
 */
export function ReliabilityCard({ b, own = true }: { b: MemberBehavior | undefined; own?: boolean }) {
  const s = b?.stats;
  if (!b || b.score == null || !s) {
    return own ? <div className="card"><p className="title">No track record yet</p><p className="sub">Pay your next share within 3 days to start a streak.</p></div> : null;
  }
  return (
    <div className="card">
      <div className="statline">
        <span>{own ? "Your reliability" : "Reliability"} · {b.label}</span>
        <b>{b.score}<span className="muted" style={{ fontSize: 12 }}> / 100</span></b>
      </div>
      <div className="progress"><i style={{ width: `${b.score}%` }} /></div>
      <div className="stats mt">
        <div><b>{s.streak > 0 ? `🔥 ${s.streak}` : "0"}</b><span>on-time streak</span></div>
        <div><b>{s.avgDaysLate == null ? "–" : s.avgDaysLate.toFixed(1)}</b><span>avg days to pay</span></div>
        <div><b>{s.nudgeResponseRate == null ? "–" : `${Math.round(s.nudgeResponseRate * 100)}%`}</b><span>paid when asked</span></div>
      </div>
    </div>
  );
}

/** Compact version for the owner's member list. */
export function ReliabilityTag({ b }: { b: MemberBehavior | undefined }) {
  if (!b || b.score == null) return null;
  return (
    <>
      {" "}
      <span className={`tag ${b.score >= 65 ? "good" : b.score >= 40 ? "warn" : "bad"}`} title="Only you (the group owner) and they can see this">
        {b.score} · {b.label}{b.stats.streak > 1 ? ` · 🔥${b.stats.streak}` : ""}
      </span>
    </>
  );
}

function TransferList({ transfers, nameOf }: { transfers: Transfer[]; nameOf: Map<string, string> }) {
  if (transfers.length === 0) return <p className="sub">Nobody pays anything. All even.</p>;
  return (
    <div>
      {transfers.map((t) => (
        <p className="transfer sub" key={`${t.from}-${t.to}`}>
          <span style={{ color: "var(--text)" }}>{nameOf.get(t.from)}</span>
          <span className="arrow">→</span>
          <span style={{ color: "var(--text)" }}>{nameOf.get(t.to)}</span>
          <span style={{ marginLeft: "auto" }}>{formatCents(t.amountCents)}</span>
        </p>
      ))}
    </div>
  );
}

/** Debt netting: the payments needed now vs. the fewest that settle everyone. */
export function SimplifyDebts({ groupId, me, plans, nameOf }: { groupId: string; me: Member; plans: DebtPlans; nameOf: Map<string, string> }) {
  const saves = plans.pairwise.length - plans.simplified.length;
  if (saves <= 0 && !plans.simplify) return null;
  const n = (k: number) => `${k} ${k === 1 ? "payment" : "payments"}`;
  return (
    <>
      <div className="section"><h2>Simplify debts</h2></div>
      <div className="card">
        <p className="title" style={{ whiteSpace: "normal" }}>
          {plans.simplify ? `Simplified: ${n(plans.simplified.length)} settle everyone` : `${n(plans.pairwise.length)} could be ${plans.simplified.length === 0 ? "none" : n(plans.simplified.length)}`}
        </p>
        <p className="sub">Debts that cancel out are netted, so less money changes hands. Everyone still ends up paying or getting exactly their net amount.</p>
        <div className="beforeafter mt">
          <div className={plans.simplify ? "" : "on"}>
            <p className="eyebrow">Before · {n(plans.pairwise.length)}</p>
            <TransferList transfers={plans.pairwise} nameOf={nameOf} />
          </div>
          <div className={plans.simplify ? "on" : ""}>
            <p className="eyebrow">After · {n(plans.simplified.length)}</p>
            <TransferList transfers={plans.simplified} nameOf={nameOf} />
          </div>
        </div>
        <div className="mt">
          {me.role === "owner" ? <SimplifyForm groupId={groupId} on={plans.simplify} /> : <p className="sub">{plans.simplify ? "Turned on by the group owner." : "The group owner can turn this on."}</p>}
        </div>
      </div>
    </>
  );
}
