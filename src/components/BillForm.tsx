"use client";

import { useActionState, useMemo, useState } from "react";
import { createBillAction } from "@/app/actions/groups";
import { formatCents, parseDollars, parsePercentToBps } from "@/lib/money";
import { computeSplit, type SplitInput, type SplitMethod } from "@/lib/splits";
import { Submit } from "./forms";

type M = { id: string; name: string };

export default function BillForm(props: { groupId: string; members: M[]; meId: string; today: string; recurring: boolean; idempotencyKey: string }) {
  const { members, recurring } = props;
  const [state, action] = useActionState(createBillAction, undefined);
  // Every field is controlled so nothing is lost if the server rejects the form.
  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("");
  const [paidBy, setPaidBy] = useState(props.meId);
  const [method, setMethod] = useState<SplitMethod>("equal");
  const [included, setIncluded] = useState<string[]>(members.map((m) => m.id));
  const [values, setValues] = useState<Record<string, string>>({});
  const [date, setDate] = useState(props.today);
  const [day, setDay] = useState(String(Math.min(28, Number(props.today.slice(8, 10)))));

  const inOrder = members.filter((m) => included.includes(m.id)).map((m) => m.id);

  const preview = useMemo(() => {
    let total: number;
    try {
      total = parseDollars(amount);
    } catch {
      return { error: amount ? "Enter the total, like 64.20" : null, shares: null, total: 0, entered: 0 };
    }
    if (total <= 0) return { error: "The total must be more than $0", shares: null, total, entered: 0 };
    let entered = 0;
    try {
      let input: SplitInput;
      if (method === "equal") input = { method, memberIds: inOrder };
      else if (method === "exact") {
        const amounts = inOrder.map((memberId) => ({ memberId, amountCents: values[memberId] ? parseDollars(values[memberId]) : 0 }));
        entered = amounts.reduce((s, a) => s + a.amountCents, 0);
        input = { method, amounts };
      } else {
        const parts = inOrder.map((memberId) => ({ memberId, bps: values[memberId] ? parsePercentToBps(values[memberId]) : 0 }));
        entered = parts.reduce((s, p) => s + p.bps, 0);
        input = { method, parts };
      }
      const shares = computeSplit(total, input);
      return { error: null, shares: new Map(shares.map((s) => [s.memberId, s.amountCents])), total, entered };
    } catch (e) {
      return { error: e instanceof Error ? e.message : "Check the split", shares: null, total, entered };
    }
  }, [amount, method, inOrder.join(","), JSON.stringify(values)]); // eslint-disable-line react-hooks/exhaustive-deps

  function toggle(id: string) {
    setIncluded((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }

  function fillEvenly() {
    if (method === "percent") {
      const n = inOrder.length;
      const base = Math.floor(10_000 / n);
      const next: Record<string, string> = {};
      inOrder.forEach((id, i) => (next[id] = ((base + (i < 10_000 - base * n ? 1 : 0)) / 100).toFixed(2)));
      setValues(next);
    } else if (preview.total > 0) {
      const shares = computeSplit(preview.total, { method: "equal", memberIds: inOrder });
      setValues(Object.fromEntries(shares.map((s) => [s.memberId, (s.amountCents / 100).toFixed(2)])));
    }
  }

  return (
    <form action={action} encType="multipart/form-data">
      <input type="hidden" name="groupId" value={props.groupId} />
      <input type="hidden" name="idempotencyKey" value={props.idempotencyKey} />
      <input type="hidden" name="recurring" value={recurring ? "1" : "0"} />
      <input type="hidden" name="method" value={method} />
      <input type="hidden" name="members" value={JSON.stringify(inOrder)} />
      <input type="hidden" name="values" value={JSON.stringify(values)} />

      {state?.error && <p className="error" role="alert">{state.error}</p>}

      <label className="field">
        <span>What&apos;s it for?</span>
        <input className="input" name="title" placeholder={recurring ? "Rent" : "Kroger run"} maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} required />
      </label>
      <div className="row">
        <label className="field">
          <span>Total</span>
          <input className="input" name="amount" inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} required />
        </label>
        {recurring ? (
          <label className="field">
            <span>Due every month on day</span>
            <select className="input" name="dayOfMonth" value={day} onChange={(e) => setDay(e.target.value)}>
              {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          </label>
        ) : (
          <label className="field">
            <span>Date</span>
            <input className="input" type="date" name="date" value={date} max={props.today} onChange={(e) => setDate(e.target.value)} required />
          </label>
        )}
      </div>
      {recurring && (
        <label className="field">
          <span>First month starts</span>
          <input className="input" type="date" name="date" value={date} onChange={(e) => setDate(e.target.value)} required />
        </label>
      )}

      <label className="field">
        <span>Who paid?</span>
        <select className="input" name="paidBy" value={paidBy} onChange={(e) => setPaidBy(e.target.value)}>
          {members.map((m) => (
            <option key={m.id} value={m.id}>{m.id === props.meId ? `${m.name} (you)` : m.name}</option>
          ))}
        </select>
      </label>

      <div className="field">
        <span>How to split</span>
        <div className="chips">
          {(["equal", "exact", "percent"] as const).map((m) => (
            <button key={m} type="button" className="chip" aria-pressed={method === m} onClick={() => { setMethod(m); setValues({}); }}>
              {m === "equal" ? "Equally" : m === "exact" ? "Exact amounts" : "By percent"}
            </button>
          ))}
        </div>
      </div>

      <div className="card">
        {members.map((m) => {
          const on = included.includes(m.id);
          const share = preview.shares?.get(m.id);
          return (
            <div className="split-row" key={m.id}>
              <input className="check" type="checkbox" checked={on} onChange={() => toggle(m.id)} aria-label={`Include ${m.name}`} />
              <div className="grow">
                <b>{m.id === props.meId ? "You" : m.name}</b>
                {method === "percent" && on && share !== undefined && <p className="sub">{formatCents(share)}</p>}
              </div>
              {on && method !== "equal" ? (
                <input
                  className="small"
                  inputMode="decimal"
                  placeholder={method === "percent" ? "%" : "0.00"}
                  value={values[m.id] ?? ""}
                  onChange={(e) => setValues({ ...values, [m.id]: e.target.value })}
                  aria-label={`${m.name}'s ${method === "percent" ? "percent" : "amount"}`}
                />
              ) : (
                <b className="display">{on ? (share !== undefined ? formatCents(share) : "—") : "not in"}</b>
              )}
            </div>
          );
        })}
        <div className="total-line">
          <span>
            {method === "exact" ? `Entered ${formatCents(preview.entered)} of ${formatCents(preview.total)}` : method === "percent" ? `Entered ${(preview.entered / 100).toFixed(2)}% of 100%` : "Total"}
          </span>
          <span className={preview.error ? "owe" : ""}>{preview.shares ? formatCents(preview.total) : "—"}</span>
        </div>
        {method !== "equal" && (
          <button type="button" className="btn sm ghost mt" onClick={fillEvenly} disabled={inOrder.length === 0}>
            Fill in evenly
          </button>
        )}
        {preview.error && amount && <p className="owe mt" style={{ fontSize: 13 }}>{preview.error}</p>}
      </div>

      {!recurring && (
        <label className="field mt2">
          <span>Receipt photo (optional)</span>
          <input className="input" style={{ paddingTop: 12 }} type="file" name="receipt" accept="image/jpeg,image/png,image/webp,image/heic" capture="environment" />
        </label>
      )}

      <div className="mt2">
        <Submit>{recurring ? "Save monthly bill" : "Save bill"}</Submit>
      </div>
      <p className="fineprint">Shares always add up to the total, to the cent.</p>
    </form>
  );
}
