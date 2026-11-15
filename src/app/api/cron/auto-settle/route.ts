import { getDb } from "@/db/client";
import { runAutoSettleAll } from "@/domain/autoSettle";
import { isCronAuthorized } from "@/lib/cron";

/**
 * Scheduled job: checks every user's auto-settle rules once a day.
 * (Rules are also checked whenever their owner opens the app.) Safe to call repeatedly.
 */
export async function GET(req: Request) {
  if (!isCronAuthorized(req)) return new Response("Unauthorized", { status: 401 });
  return Response.json(await runAutoSettleAll(await getDb()));
}
