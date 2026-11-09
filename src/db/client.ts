import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema";

/** A database handle or an open transaction. Domain functions accept either. */
export type DB = PgDatabase<PgQueryResultHKT, typeof schema>;

declare global {
  var __evenlyDb: Promise<DB> | undefined;
}

/**
 * With DATABASE_URL set (production, Vercel), connects to real Postgres.
 * Without it (local dev), runs an embedded Postgres stored in .data/ so there
 * is nothing to install.
 */
export function getDb(): Promise<DB> {
  if (!globalThis.__evenlyDb) globalThis.__evenlyDb = connect();
  return globalThis.__evenlyDb;
}

async function connect(): Promise<DB> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const { Pool } = await import("pg");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const pool = new Pool({ connectionString: url, max: 5 });
    return drizzle(pool, { schema }) as unknown as DB;
  }
  if (process.env.NODE_ENV === "production" && process.env.ALLOW_EMBEDDED_DB !== "true") {
    throw new Error("DATABASE_URL is required in production");
  }
  return createEmbeddedDb(process.env.PGLITE_DIR ?? path.join(process.cwd(), ".data", "pglite"));
}

/** Embedded Postgres (PGlite). In-memory when no directory is given — used by tests. */
export async function createEmbeddedDb(dataDir?: string): Promise<DB> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  if (dataDir) await mkdir(dataDir, { recursive: true });
  const client = dataDir ? new PGlite(dataDir) : new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  return db as unknown as DB;
}
