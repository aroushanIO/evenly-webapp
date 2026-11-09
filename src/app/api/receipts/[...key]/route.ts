import { getDb } from "@/db/client";
import { requireMembership } from "@/domain/groups";
import { getProviders } from "@/providers";
import { currentUser } from "@/lib/session";

/** Serves a receipt photo, only to signed-in members of that bill's group. */
export async function GET(_req: Request, { params }: { params: Promise<{ key: string[] }> }) {
  const parts = (await params).key;
  const key = parts.join("/");
  const user = await currentUser();
  if (!user || parts[0] !== "receipts" || !/^[0-9a-f-]{36}$/.test(parts[1] ?? "")) return new Response("Not found", { status: 404 });
  const db = await getDb();
  try {
    await requireMembership(db, parts[1], user.id);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  const file = await getProviders(db).storage.get(key);
  if (!file) return new Response("Not found", { status: 404 });
  return new Response(Buffer.from(file.bytes), {
    headers: { "Content-Type": file.contentType, "Cache-Control": "private, max-age=3600", "Content-Disposition": "inline" },
  });
}
