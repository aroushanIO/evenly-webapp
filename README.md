# Evenly

**Splitwise records who owes what. Evenly collects it.**

Shared bills (rent, utilities, groceries, subscriptions) are split once, members get a 24-hour heads-up, then their saved payment method is charged and whoever paid is reimbursed. First users: Purdue roommates.

> **Test mode only.** No real money moves. The app refuses to run with live Stripe keys.

## Build status

| Phase | What | Status |
|---|---|---|
| 1 | Database, ledger, accounts, groups, bills, splits | ✅ Done |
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

Covers split rounding, ledger balance and append-only rules, idempotency (double-submits, repeated recurring runs), sign-in codes (expiry, wrong tries, rate limits), access control and test-mode safety.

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

## Environment variables

See `.env.example`.
