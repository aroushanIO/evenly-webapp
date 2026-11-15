"use client";

import { useActionState, useState } from "react";
import type { FormState } from "@/app/actions/result";
import { createRuleAction, undoAutoSettleAction } from "@/app/actions/rules";
import { Submit } from "./forms";

function Err({ state }: { state: FormState }) {
  return state?.error ? <p className="error" role="alert">{state.error}</p> : null;
}

export function RuleForm({ groups }: { groups: { id: string; name: string }[] }) {
  const [state, action] = useActionState(createRuleAction, undefined);
  const [amount, setAmount] = useState("20");
  const [days, setDays] = useState("3");
  const [groupId, setGroupId] = useState("");
  return (
    <form action={action}>
      <Err state={state} />
      <div className="row">
        <label className="field">
          <span>If I owe less than</span>
          <input className="input" name="amount" inputMode="decimal" placeholder="20" value={amount} onChange={(e) => setAmount(e.target.value)} required />
        </label>
        <label className="field">
          <span>and it&apos;s this many days overdue</span>
          <input className="input" name="days" inputMode="numeric" placeholder="3" value={days} onChange={(e) => setDays(e.target.value)} required />
        </label>
      </div>
      <label className="field">
        <span>In</span>
        <select className="input" name="groupId" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
          <option value="">All my groups</option>
          {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
      </label>
      <Submit>Settle it automatically</Submit>
    </form>
  );
}

export function UndoAutoForm({ settlementId, hoursLeft }: { settlementId: string; hoursLeft: number }) {
  const [state, action] = useActionState(undoAutoSettleAction, undefined);
  return (
    <form action={action}>
      <input type="hidden" name="settlementId" value={settlementId} />
      <Err state={state} />
      <Submit className="btn sm ghost danger">Undo ({hoursLeft}h left)</Submit>
    </form>
  );
}
