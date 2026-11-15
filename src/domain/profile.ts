import { eq } from "drizzle-orm";
import type { DB } from "@/db/client";
import { users } from "@/db/schema";
import { cleanCashtag, cleanVenmo, HandleError } from "@/lib/paylinks";
import { normalizeDestination } from "./auth";
import { UserError } from "./errors";

/** Save where someone wants to be paid. Empty fields clear the handle. */
export async function saveHandles(db: DB, userId: string, input: { venmo: string; cashapp: string; zelle: string }) {
  let venmoHandle: string | null, cashappTag: string | null;
  try {
    venmoHandle = cleanVenmo(input.venmo);
    cashappTag = cleanCashtag(input.cashapp);
  } catch (e) {
    if (e instanceof HandleError) throw new UserError(e.message);
    throw e;
  }
  let zelleContact: string | null = null;
  if (input.zelle.trim()) {
    try {
      zelleContact = normalizeDestination(input.zelle).value;
    } catch {
      throw new UserError("Zelle needs the email or phone number you're enrolled with");
    }
  }
  await db.update(users).set({ venmoHandle, cashappTag, zelleContact }).where(eq(users.id, userId));
  return { venmoHandle, cashappTag, zelleContact };
}
