import { timingSafeEqual } from "node:crypto";
import { getDb } from "@/db/client";
import { generateDueRecurringBills } from "@/domain/bills";

/**
 * Scheduled job: creates this month's recurring bills. Vercel Cron calls it daily
 * with "Authorization: Bearer <CRON_SECRET>". Safe to call repeatedly.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const given = req.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  if (!secret || given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
    return new Response("Unauthorized", { status: 401 });
  }
  const result = await generateDueRecurringBills(await getDb());
  return Response.json({ created: result.created.length, skipped: result.skipped });
}
