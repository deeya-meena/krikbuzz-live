import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { env } from "../config.js";
import * as schema from "./schema.js";

const { Pool } = pg;

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 6, // Small pool size suited for Neon pooled endpoint
  idleTimeoutMillis: 15_000, // Well below Neon's idle close limit
  connectionTimeoutMillis: 10_000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 5_000,
  ssl: env.DATABASE_URL.includes("localhost")
    ? false
    : { rejectUnauthorized: false },
});

// Prevent idle client errors from crashing the process when Neon closes connections
pool.on("error", (err) => {
  console.error("[db] Unexpected idle PostgreSQL client error:", err.message);
});

export const db = drizzle(pool, { schema });
