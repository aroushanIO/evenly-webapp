"use client";

import { useActionState, useEffect, useState } from "react";
import { createPayRequestAction, markPaidFromLinkAction, saveHandlesAction, setSimplifyAction, settleAction, undoSettlementAction } from "@/app/actions/pay";
import { logShareAction, savePaydayAction, scheduleNudgesAction } from "@/app/actions/reminders";
import type { FormState } from "@/app/actions/result";
import type { PayOption } from "@/lib/paylinks";
import { Submit } from "./forms";

function Err({ state }: { state: FormState }) {
  return state?.error ? <p className="error" role="alert">{state.error}</p> : null;
}

/** A new key each time the form is shown, so a double-tap can't record two payments. */
function useKey() {
  const [key] = useState(() => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2)));
  return key;
}

export function CopyButton({ text, children, className = "btn sm" }: { text: string; children: React.ReactNode; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        } catch {
          /* clipboard blocked: the text is still selectable on screen */
        }
      }}
    >
      {copied ? "Copied ✓" : children}
    </button>
  );
}

/** The pre-written group chat message with one-tap copy and the phone's share sheet. */
export function ShareMessage({ message, onShared }: { message: string; onShared?: () => void }) {
  const [canShare, setCanShare] = useState(false);
  useEffect(() => setCanShare(typeof navigator !== "undefined" && typeof navigator.share === "function"), []);
  return (
    <div>
      <p className="msg">{message}</p>
      <div className="row mt">
        <span onClick={onShared}>
          <CopyButton text={message} className="btn block">Copy message</CopyButton>
        </span>
        {canShare && (
          <button
            type="button"
            className="btn primary"
            onClick={async () => {
              try {
                await navigator.share({ text: message });
                onShared?.();
              } catch {
                /* share sheet closed */
              }
            }}
          >
            Share
          </button>
        )}
      </div>
    </div>
  );
}

const METHOD_CHOICES: [string, string][] = [["venmo", "Venmo"], ["cashapp", "Cash App"], ["zelle", "Zelle"], ["cash", "Cash"], ["other", "Other"]];

/**
 * "Pay now" buttons that open the payer's own app, then "Mark as paid".
 * `fields` are the hidden inputs for whichever action this posts to.
 */
function PayThenMark({ options, fields, action, state, label, big }: { options: PayOption[]; fields: Record<string, string>; action: (fd: FormData) => void; state: FormState; label: string; big?: boolean }) {
  const key = useKey();
  const [method, setMethod] = useState(options[0]?.method ?? "other");
  return (
    <div>
      {options.length > 0 ? (
        <div className="paybtns">
          {options.map((o) =>
            o.href ? (
              <a key={o.method} className="btn" href={o.href} target="_blank" rel="noopener noreferrer" onClick={() => setMethod(o.method)}>
                Pay with {o.label}
              </a>
            ) : (
              <span key={o.method} onClick={() => setMethod(o.method)}>
                <CopyButton text={o.copy ?? ""} className="btn block">{o.label}: copy {o.copy}</CopyButton>
              </span>
            ),
          )}
        </div>
      ) : (
        <p className="sub">No Venmo, Cash App or Zelle saved for them yet. Pay however you usually do.</p>
      )}
      <form action={action} className="mt">
        {Object.entries(fields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <input type="hidden" name="key" value={key} />
        <Err state={state} />
        <label className="field">
          <span>Paid with</span>
          <select className="input" name="method" value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
            {METHOD_CHOICES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <Submit className={`btn primary block${big ? " big" : ""}`}>{label}</Submit>
      </form>
    </div>
  );
}

type Scope = { groupId?: string; token?: string };
const scopeFields = (s: Scope): Record<string, string> => (s.token ? { token: s.token } : { groupId: s.groupId ?? "" });

/** In the app or on a personal link: pay one person back and mark it. */
export function SettleForm({ scope, fromMemberId, toMemberId, amountCents, options, label }: { scope: Scope; fromMemberId: string; toMemberId: string; amountCents: number; options: PayOption[]; label: string }) {
  const [state, action] = useActionState(settleAction, undefined);
  return <PayThenMark options={options} action={action} state={state} label={label} fields={{ ...scopeFields(scope), fromMemberId, toMemberId, amountCents: String(amountCents) }} />;
}

/** For the person being paid: "they paid me". */
export function ReceivedForm({ scope, fromMemberId, toMemberId, amountCents }: { scope: Scope; fromMemberId: string; toMemberId: string; amountCents: number }) {
  const [state, action] = useActionState(settleAction, undefined);
  const key = useKey();
  return (
    <form action={action}>
      {Object.entries({ ...scopeFields(scope), fromMemberId, toMemberId, amountCents: String(amountCents), method: "other", key }).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <Err state={state} />
      <Submit className="btn sm">Mark received</Submit>
    </form>
  );
}

export function UndoForm({ scope, settlementId, label = "Undo" }: { scope: Scope; settlementId: string; label?: string }) {
  const [state, action] = useActionState(undoSettlementAction, undefined);
  return (
    <form action={action}>
      {Object.entries({ ...scopeFields(scope), settlementId }).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <Err state={state} />
      <Submit className="btn sm ghost danger">{label}</Submit>
    </form>
  );
}

export function RequestForm({ groupId }: { groupId: string }) {
  const [state, action] = useActionState(createPayRequestAction, undefined);
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  return (
    <form action={action}>
      <input type="hidden" name="groupId" value={groupId} />
      <Err state={state} />
      <div className="row">
        <label className="field">
          <span>What&apos;s it for? (optional)</span>
          <input className="input" name="title" placeholder="Rent" maxLength={40} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="field">
          <span>Due (optional)</span>
          <input className="input" type="date" name="dueDate" value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
      </div>
      <Submit>Make a pay link</Submit>
    </form>
  );
}

export function HandlesForm({ initial, token }: { initial: { venmo: string; cashapp: string; zelle: string }; token?: string }) {
  const [state, action] = useActionState(saveHandlesAction, undefined);
  const [v, setV] = useState(initial);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: e.target.value });
  return (
    <form action={action}>
      {token && <input type="hidden" name="token" value={token} />}
      <Err state={state} />
      <label className="field">
        <span>Venmo username</span>
        <input className="input" name="venmo" placeholder="@your-name" autoCapitalize="none" autoCorrect="off" value={v.venmo} onChange={set("venmo")} />
      </label>
      <label className="field">
        <span>Cash App $Cashtag</span>
        <input className="input" name="cashapp" placeholder="$yourname" autoCapitalize="none" autoCorrect="off" value={v.cashapp} onChange={set("cashapp")} />
      </label>
      <label className="field">
        <span>Zelle email or phone</span>
        <input className="input" name="zelle" placeholder="you@purdue.edu" autoCapitalize="none" autoCorrect="off" value={v.zelle} onChange={set("zelle")} />
      </label>
      <Submit>{state?.ok ? "Saved ✓" : "Save"}</Submit>
    </form>
  );
}

export type PanelItem = { memberId: string; name: string; amount: string; options: PayOption[] };

/** The public pay page: pick your name, pay in your own app, mark it paid. */
export function PayPanel({ slug, payeeName, pending }: { slug: string; payeeName: string; pending: PanelItem[] }) {
  const [state, action] = useActionState(markPaidFromLinkAction, undefined);
  const [picked, setPicked] = useState<string | null>(pending.length === 1 ? pending[0].memberId : null);
  const [justPaid, setJustPaid] = useState<string | null>(null);
  const me = pending.find((p) => p.memberId === picked);

  useEffect(() => {
    if (state?.ok && picked && !pending.some((p) => p.memberId === picked)) {
      setJustPaid(picked);
      setPicked(null);
    }
  }, [state, picked, pending]);

  if (justPaid && !me) {
    return (
      <div className="notice mt2" role="status">
        <b>Marked as paid ✅</b> Thanks for squaring up. {payeeName} can see it now.
      </div>
    );
  }
  return (
    <div className="card mt2">
      {pending.length > 1 && (
        <>
          <p className="sub">Which one are you?</p>
          <div className="chips mt">
            {pending.map((p) => (
              <button key={p.memberId} type="button" className="chip" aria-pressed={picked === p.memberId} onClick={() => setPicked(p.memberId)}>
                {p.name}
              </button>
            ))}
          </div>
        </>
      )}
      {me ? (
        <div className={pending.length > 1 ? "mt2" : ""}>
          <p className="muted" style={{ fontSize: 13 }}>{me.name}, you owe {payeeName}</p>
          <p className="display" style={{ fontSize: 38, fontWeight: 700 }}>{me.amount}</p>
          <div className="mt">
            <PayThenMark key={me.memberId} options={me.options} action={action} state={state} label="Mark as paid" big fields={{ slug, memberId: me.memberId }} />
          </div>
        </div>
      ) : (
        pending.length > 1 && <p className="sub mt">Tap your name to pay.</p>
      )}
    </div>
  );
}

/** The chat message for a pay request. Copying or sharing it is remembered as "asked", so Evenly can learn what timing works. */
export function RequestShare({ requestId, message }: { requestId: string; message: string }) {
  return <ShareMessage message={message} onShared={() => void logShareAction(requestId)} />;
}

export function ScheduleForm({ requestId, groupId, scheduled }: { requestId: string; groupId: string; scheduled: number }) {
  const [state, action] = useActionState(scheduleNudgesAction, undefined);
  return (
    <form action={action}>
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="groupId" value={groupId} />
      <Err state={state} />
      {state?.message ? <p className="sub">{state.message}</p> : <Submit className="btn sm">{scheduled > 0 ? `${scheduled} scheduled · add the rest` : "Remind each person at their best time"}</Submit>}
    </form>
  );
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function PaydayForm({ initial, token }: { initial: { type: string; value: number | null }; token?: string }) {
  const [state, action] = useActionState(savePaydayAction, undefined);
  const [type, setType] = useState(initial.type);
  const [day, setDay] = useState(String(initial.type === "monthly" && initial.value ? initial.value : 1));
  const [weekday, setWeekday] = useState(String(initial.type === "weekly" && initial.value != null ? initial.value : 5));
  return (
    <form action={action}>
      {token && <input type="hidden" name="token" value={token} />}
      <Err state={state} />
      <div className="row">
        <label className="field">
          <span>I get paid</span>
          <select className="input" name="type" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Not set</option>
            <option value="monthly">Monthly</option>
            <option value="weekly">Weekly</option>
          </select>
        </label>
        {type === "monthly" && (
          <label className="field">
            <span>On day</span>
            <input className="input" name="day" inputMode="numeric" value={day} onChange={(e) => setDay(e.target.value)} />
          </label>
        )}
        {type === "weekly" && (
          <label className="field">
            <span>On</span>
            <select className="input" name="weekday" value={weekday} onChange={(e) => setWeekday(e.target.value)}>
              {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
            </select>
          </label>
        )}
      </div>
      <Submit>{state?.ok ? "Saved ✓" : "Save payday"}</Submit>
    </form>
  );
}

export function SimplifyForm({ groupId, on }: { groupId: string; on: boolean }) {
  const [state, action] = useActionState(setSimplifyAction, undefined);
  return (
    <form action={action}>
      <input type="hidden" name="groupId" value={groupId} />
      <input type="hidden" name="on" value={on ? "0" : "1"} />
      <Err state={state} />
      <Submit className={on ? "btn block" : "btn primary block"}>{on ? "Go back to one payment per pair" : "Simplify debts"}</Submit>
    </form>
  );
}
