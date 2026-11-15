import { deleteRuleAction, toggleRuleAction } from "@/app/actions/rules";
import { HandlesForm, PaydayForm } from "@/components/pay";
import { ReliabilityCard } from "@/components/settle";
import { behaviorForUsers } from "@/domain/reminders";
import { RuleForm, UndoAutoForm } from "@/components/rules";
import { Back } from "@/components/ui";
import { getDb } from "@/db/client";
import { autoSettleActivity, listRules, runAutoSettleForUser } from "@/domain/autoSettle";
import { listGroupsForUser } from "@/domain/groups";
import { describeRule } from "@/lib/autoSettle";
import { formatDate, todayISO } from "@/lib/dates";
import { formatCents } from "@/lib/money";
import { requireUser } from "@/lib/session";

export default async function SettingsPage() {
  const user = await requireUser();
  const db = await getDb();
  await runAutoSettleForUser(db, user.id);
  const [rules, activity, groups] = await Promise.all([listRules(db, user.id), autoSettleActivity(db, user.id), listGroupsForUser(db, user.id)]);

  const behavior = (await behaviorForUsers(db, [user.id])).get(user.id);

  return (
    <main className="page">
      <Back href="/app">Groups</Back>
      <header className="topbar">
        <h1>Settings</h1>
      </header>

      <div className="section"><h2>How you get paid</h2></div>
      <div className="card">
        <p className="sub" style={{ marginBottom: 14 }}>
          Roommates see these as &quot;Pay now&quot; buttons on your pay links. Evenly never moves the money.
        </p>
        <HandlesForm initial={{ venmo: user.venmoHandle ?? "", cashapp: user.cashappTag ?? "", zelle: user.zelleContact ?? "" }} />
      </div>

      <div className="section"><h2>Reminder timing</h2></div>
      <ReliabilityCard b={behavior} />
      <div className="card mt">
        <p className="sub" style={{ marginBottom: 14 }}>
          Tell Evenly when you get paid and reminders reach you the day after, not at random. Your payday and score are private: only you and your group&apos;s owner see the score, and nobody else sees your payday.
        </p>
        <PaydayForm initial={{ type: user.paydayType ?? "", value: user.paydayValue ?? null }} />
      </div>

      <div className="section" id="auto-settle"><h2>Auto-settle rules</h2></div>
      <div className="notice">
        <b>Mock payments.</b> In test mode a rule marks the debt as settled without charging you or sending anyone money. Everything a rule does is listed below, with 24 hours to undo it.
      </div>
      {rules.length > 0 && (
        <div className="list mt">
          {rules.map(({ rule, groupName }) => (
            <div className="item" key={rule.id}>
              <span className="emoji">⚡</span>
              <div className="grow">
                <p className="title" style={{ whiteSpace: "normal" }}>{describeRule(rule)}</p>
                <p className="sub">{groupName ?? "All my groups"} · {rule.active ? <span className="tag good">On</span> : <span className="tag warn">Paused</span>}</p>
                <div className="row mt" style={{ maxWidth: 220 }}>
                  <form action={toggleRuleAction}>
                    <input type="hidden" name="ruleId" value={rule.id} />
                    <input type="hidden" name="active" value={rule.active ? "0" : "1"} />
                    <button className="btn sm" type="submit">{rule.active ? "Pause" : "Turn on"}</button>
                  </form>
                  <form action={deleteRuleAction}>
                    <input type="hidden" name="ruleId" value={rule.id} />
                    <button className="btn sm ghost danger" type="submit">Delete</button>
                  </form>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="card mt">
        <RuleForm groups={groups.map((g) => ({ id: g.group.id, name: g.group.name }))} />
      </div>

      <div className="section"><h2>What your rules did</h2></div>
      {activity.length === 0 ? (
        <div className="card empty">Nothing yet. When a rule settles something, it shows up here.</div>
      ) : (
        <div className="list">
          {activity.map((a) => {
            const undone = a.settlement.status === "undone";
            return (
              <div className="item" key={a.settlement.id}>
                <span className="emoji">{undone ? "↩️" : "⚡"}</span>
                <div className="grow">
                  <p className="title" style={{ whiteSpace: "normal" }}>
                    {undone ? "Undone: " : "Settled "}{formatCents(a.settlement.amountCents)} to {a.toName}
                  </p>
                  <p className="sub">
                    {a.groupName} · rule &quot;{describeRule(a.rule)}&quot; · {formatDate(todayISO(a.settlement.createdAt))} · mock payment
                    {undone ? " · rule paused" : ""}
                  </p>
                  {a.canUndo && (
                    <div className="mt">
                      <UndoAutoForm settlementId={a.settlement.id} hoursLeft={a.hoursLeft} />
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </main>
  );
}
