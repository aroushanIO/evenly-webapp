/**
 * Every fee, limit and time window in Evenly lives here.
 * Change a number here and the whole app follows.
 * Money is always in integer cents. Rates are in basis points (1 bp = 0.01%).
 */
export const config = {
  /** Hard safety switch: the app refuses to start with live payment keys while this is true. */
  testModeOnly: true,

  currency: "usd",

  /** "Today" for bill dates and recurring bills is decided in this time zone. */
  timeZone: "America/Indiana/Indianapolis",

  fees: {
    /** Passed on to a member who pays with a credit card: 3% of their share. */
    creditCardSurchargeBps: 300,
    /** Bank debits and debit cards are free for members. */
    bankDebitFeeBps: 0,
    debitCardFeeBps: 0,
    /** Instant reimbursement fee on the amount Evenly fronts: 0.88%. */
    instantPayoutBps: 88,
  },

  /** Members can dispute a charge for this long after being notified. */
  vetoWindowHours: 24,

  reimbursement: {
    /** Standard payout lands about this many days after money is collected. */
    standardPayoutDays: 3,
  },

  trustTiers: {
    /** Max outstanding fronted money per user, by tier (index = tier). */
    limitsCents: [0, 2_500, 10_000, 50_000],
    /** On-time settlements needed to reach tier 1, 2 and 3. */
    upgradeAtOnTimeSettlements: [1, 3, 6],
    startingTier: 0,
  },

  fronting: {
    /** Default for the admin on/off switch (the admin dashboard can override it). */
    enabledByDefault: true,
    /** Default global cap on all outstanding fronted money. */
    globalOutstandingCapCents: 500_000,
  },

  failedCharges: {
    /** Hours after a failed charge to retry it. After the last retry, the member gets a pay-another-way link. */
    retryScheduleHours: [24, 72, 120],
  },

  settle: {
    /** How long the person who paid (or whose rule paid) can undo a settlement. The receiver can always flag it. */
    undoWindowHours: 24,
    /** Paying within this many days of a bill's date counts as "on time" for streaks. */
    onTimeGraceDays: 3,
  },

  reminders: {
    /** Paying within this long of being asked counts as responding to that nudge. */
    responseWindowHours: 48,
    /** Local hour to send the day after payday, and for everything else. */
    paydayHour: 10,
    defaultHour: 18,
  },

  autoSettle: {
    maxRulesPerUser: 5,
    /** A rule can't auto-settle debts of this size or more. */
    maxAmountCents: 20_000,
    maxDaysOverdue: 60,
  },

  auth: {
    otpLength: 6,
    otpTtlMinutes: 10,
    otpMaxAttempts: 5,
    otpMaxPerHour: 5,
    sessionDays: 30,
  },

  bills: {
    maxTotalCents: 1_000_000, // $10,000
    /** Recurring bills can be due on day 1–28 so every month has that day. */
    recurringMaxDayOfMonth: 28,
    maxMembersPerGroup: 12,
  },

  urls: {
    /** Public URL of the app. Set APP_URL in production. */
    appUrl: process.env.APP_URL ?? "http://localhost:3000",
    /** Base for pay links. Becomes https://givemy.cash once that domain is owned. */
    payLinkBase: process.env.PAY_LINK_BASE ?? `${process.env.APP_URL ?? "http://localhost:3000"}/pay`,
  },
} as const;

export type Config = typeof config;
