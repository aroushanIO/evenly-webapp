import { getDb } from "@/db/client";
import { runAutoSettleAll } from "@/domain/autoSettle";
import { sendDueNudges } from "@/domain/reminders";
import { isCronAuthorized } from "@/lib/cron";
import { getProviders } from "@/providers";

/**
 * Scheduled job for collecting: checks every user's auto-settle rules, then
 * sends reminders whose best time has come. Both also run when someone opens
 * the app, so this covers people who don't. Safe to call repeatedly.
 */
export async function GET(req: Request) {
  if (!isCronAuthorized(req)) return new Response("Unauthorized", { status: 401 });
  const db = await getDb();
  const autoSettle = await runAutoSettleAll(db);
  const nudges = await sendDueNudges(db, getProviders(db).notifier);
  return Response.json({ autoSettle, nudges });
}
