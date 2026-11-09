import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DB } from "@/db/client";
import { outbox } from "@/db/schema";
import type { FileStorage, Notifier, OutgoingMessage, SettlementRail } from "./types";

/**
 * Development notifier: nothing is really sent. Every message is saved to the
 * outbox table so you can read sign-in codes and notifications at /dev/outbox.
 */
export class OutboxNotifier implements Notifier {
  readonly name = "dev-outbox";
  constructor(private db: DB) {}
  async send(msg: OutgoingMessage) {
    await this.db.insert(outbox).values({ ...msg, subject: msg.subject ?? null, status: "sent", provider: this.name });
    if (process.env.NODE_ENV !== "test") console.log(`[outbox] ${msg.channel} → ${msg.destination}: ${msg.body}`);
  }
}

/** Saves receipt photos on local disk. Swap for Vercel Blob or S3 in production. */
export class LocalFileStorage implements FileStorage {
  readonly name = "local-disk";
  constructor(private root = path.join(process.cwd(), ".data", "uploads")) {}
  private file(key: string) {
    if (!/^[a-zA-Z0-9/_.-]+$/.test(key) || key.includes("..")) throw new Error("Bad file key");
    return path.join(this.root, key);
  }
  async put(key: string, bytes: Uint8Array, contentType: string) {
    const f = this.file(key);
    await mkdir(path.dirname(f), { recursive: true });
    await writeFile(f, bytes);
    await writeFile(`${f}.type`, contentType);
  }
  async get(key: string) {
    try {
      const f = this.file(key);
      return { bytes: new Uint8Array(await readFile(f)), contentType: (await readFile(`${f}.type`, "utf8")).trim() };
    } catch {
      return null;
    }
  }
}

/** Mock settlement rail. Records nothing on-chain; a USDC rail can replace it later. */
export class MockSettlementRail implements SettlementRail {
  readonly name = "mock-rail";
  async transfer(req: { idempotencyKey: string }) {
    return { status: "settled" as const, ref: `mock_${req.idempotencyKey}` };
  }
}
