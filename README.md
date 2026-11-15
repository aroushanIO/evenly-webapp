# Evenly

**Splitwise records who owes what. Evenly collects it.**

Shared bills (rent, utilities, groceries, subscriptions) are split once, members get a 24-hour heads-up, then their saved payment method is charged and whoever paid is reimbursed. First users: Purdue roommates.

> **Test mode only.** No real money moves. The app refuses to run with live Stripe keys.

## Build status

| Phase | What | Status |
|---|---|---|
| 1 | Database, ledger, accounts, groups, bills, splits | ✅ Done |
| 1.5 | Collecting without moving money: pay links, mark-as-paid, auto-settle rules, smart reminder timing, debt netting | ✅ Done |
| 2 | Payment methods, consent, 24h veto window, auto-charge | Next |
| 3 | Instant / standard reimbursement, trust tiers, failed charges | |
| 4 | Activity log, notifications, admin dashboard | |
| 5 | Polish, deployment, seeded demo data | |

## How it's built (plain English)

- **Next.js + TypeScript** web app, installable on a phone (PWA). Hosted on **Vercel**, which deploys automatically from this GitHub repo. (GitHub Pages can't run a database or receive payment webhooks.)
- **Postgres** database. Locally, a built-in database runs automatically — nothing to install.
- **Money is stored as whole cents**, never decimals, so rounding errors can't creep in.
- **Append-only, double-entry ledger** (`src/ledger`). Every money event is an entry whose lines add to exactly $0. The database itself refuses edits, deletes and unbalanced entries; mistakes are fixed with a reversing entry.
- **Swappable providers** (`src/providers`). Payments, payouts, a mock "settlement rail" (ready for Circle/Coinbase later — users never see crypto), email/SMS and file storage are all behind interfaces.
- **One config file** (`src/config.ts`) holds every fee, limit, tier and time window.

## Run it on your computer

Needs [Node.js 20+](https://nodejs.org).

```bash
npm install
npm run dev
```

Open http://localhost:3000. Sign-in codes aren't really sent in test mode — read them at http://localhost:3000/dev/outbox.

## Automated tests

```bash
npm run check   # type-check + lint + all tests
```

Covers debt netting (`tests/netting.test.ts`), auto-settle rule evaluation (`tests/auto-settle.test.ts`), pay links and settlements, reminder timing, split rounding, ledger balance and append-only rules, idempotency (double-submits, repeated recurring runs), sign-in codes (expiry, wrong tries, rate limits), access control and test-mode safety.

## Phase 1 — test script

1. **Sign up.** Go to `/`, tap *Get started*, enter your email. Open `/dev/outbox` in another tab, copy the 6-digit code, enter it. Try a wrong code first: you should see "That code isn't right".
2. **Name + group.** Enter your name, create a group called "Apt 4B".
3. **Invite.** Open *Add someone*. Add "Rahul" with an email: you get a personal link, and `/dev/outbox` shows the invite message. Add "Sam" with no contact: you get a link to share yourself.
4. **Equal bill.** *Add a bill* → "Kroger run", $64.20, Equally. Preview shows $21.40 each. Save. You're owed $42.80.
5. **Exact bill that doesn't add up.** $90, Exact amounts 30 / 30 / 29 → "Shares are $1.00 short of the total". Your typing is kept. Change 29 to 30 and save.
6. **Percent bill paid by someone else.** $60.01, Who paid: Rahul, By percent, *Fill in evenly*. Shares add to exactly $60.01.
7. **Monthly bill.** *Monthly bill* → "Rent", $1,500, day = today. It appears under *Every month* and as a bill. Reloading never creates a second one this month.
8. **Cancel.** Tap a bill → *Cancel this bill*. Balances update; the bill stays visible as "(cancelled)".
9. **Roommate view.** Open Rahul's link in a private window: he sees his share and bills with no account. Changing one character of the link shows "not found".
10. **Check the math.** Everyone's balances in the group add up to $0.00.

## Collecting (phase 1.5) — test script

No money moves in any of this. "Paid" means someone marked it paid.

1. **Handles.** *Settings* → add a Venmo username. Add two roommates to a group and a $630 rent bill split equally.
2. **Pay link.** On the group page, *Make a pay link* → "Rent", due this Friday. You get a message like "Rent's due Friday 🏠 Riya and Sam still owe $420. Tap to settle: …". *Copy message* (or *Share* on a phone).
3. **Public page.** Open the link in a private window: who owes what, Paid ✅ / Pending ⏳, a progress bar. Tap a name → *Pay with Venmo* opens Venmo with the amount filled in → *Mark as paid*. The group page now shows 1 of 2 paid, and a *Didn't get it* button next to the payment.
4. **Auto-settle.** As someone who owes under $20 from a bill dated 3+ days ago: *Settings* → rule "less than 20, 3 days overdue". Reload: the debt is settled (labelled *mock payment*) and listed under *What your rules did* with *Undo (24h left)*. Undo restores the debt and pauses the rule.
5. **Reminder timing.** *Settings* → set a payday. On a pay link, *Best time to send* follows the pending people's paydays; *Remind each person at their best time* queues a message per person (see `/dev/outbox` once it's due).
6. **Reliability.** After a few payments, your score and 🔥 streak show on the group page. The group owner sees everyone's; other members see only their own.
7. **Simplify debts.** Make A owe B, B owe C and C owe A. The group page shows before / after; the owner taps *Simplify debts* and pay links follow the shorter plan.

### What's mocked

| Thing | Today | Later |
|---|---|---|
| Paying | Deep link to Venmo / Cash App (Zelle: copy the contact), then the payer taps *Mark as paid* | Real charge through `PaymentProvider` |
| Auto-settle | Records the settlement with method `mock`; nothing is charged | Charges the saved payment method |
| Reminders | Go to the dev outbox (`OutboxNotifier`) | Resend / Twilio behind `Notifier` |
| Splitwise | `external_source` / `external_id` columns on groups, members, bills and settlements, and a settlement `source` of `import` | Sync job that upserts on those |

Daily jobs (Vercel Cron, need `CRON_SECRET`): `/api/cron/recurring` and `/api/cron/collect` (auto-settle rules + due reminders). Both also run when someone opens a group page.

## Environment variables

See `.env.example`.
