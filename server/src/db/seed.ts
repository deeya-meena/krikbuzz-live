import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { env } from "../config.js";
import { db } from "./index.js";
import { matches, users } from "./schema.js";

export async function runSeed(): Promise<void> {
  // 1. Seed always-live "demo" match
  await db
    .insert(matches)
    .values({
      id: "demo",
      title: "India vs Australia — Live Thriller",
      shortTitle: "IND vs AUS",
      teamA: "India",
      teamAShort: "IND",
      teamB: "Australia",
      teamBShort: "AUS",
      format: "T6",
      oversPerInnings: 6,
      venue: "Wankhede Stadium, Mumbai",
      status: "live",
      tossInfo: "India won the toss and elected to bat",
      currentCycle: 1,
      currentInnings: 1,
      lastSeq: 0,
    })
    .onConflictDoNothing({ target: matches.id });

  // 2. Seed secondary match for multi-match match centre UX
  await db
    .insert(matches)
    .values({
      id: "eng-sa-clash",
      title: "England vs South Africa — Super Sixes",
      shortTitle: "ENG vs SA",
      teamA: "England",
      teamAShort: "ENG",
      teamB: "South Africa",
      teamBShort: "SA",
      format: "T6",
      oversPerInnings: 6,
      venue: "Lord's, London",
      status: "upcoming",
      tossInfo: "England won the toss and elected to bat",
      currentCycle: 1,
      currentInnings: 1,
      lastSeq: 0,
    })
    .onConflictDoNothing({ target: matches.id });

  // Ensure secondary showcase match is marked upcoming (no active simulator)
  await db
    .update(matches)
    .set({ status: "upcoming", updatedAt: new Date() })
    .where(eq(matches.id, "eng-sa-clash"));

  // 3. Seed admin user when ADMIN_PASSWORD is configured in env
  if (env.ADMIN_PASSWORD) {
    const email = env.ADMIN_EMAIL.toLowerCase();
    const [existing] = await db
      .select({ id: users.id, role: users.role })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    if (!existing) {
      const passwordHash = await bcrypt.hash(env.ADMIN_PASSWORD, 10);
      await db.insert(users).values({
        id: crypto.randomUUID(),
        email,
        name: env.ADMIN_NAME,
        passwordHash,
        role: "admin",
      });
      console.log(`[seed] Created admin account: ${email}`);
    } else if (existing.role !== "admin") {
      await db
        .update(users)
        .set({ role: "admin" })
        .where(eq(users.id, existing.id));
    }
  }

  console.log("[seed] Matches and accounts ensured.");
}

// Run standalone when invoked directly (`npm run db:seed`)
const isDirectRun =
  process.argv[1]?.replace(/\\/g, "/").endsWith("/src/db/seed.ts") ||
  process.argv[1]?.replace(/\\/g, "/").endsWith("/dist/db/seed.js");

if (isDirectRun) {
  runSeed()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("[seed] Failed:", err);
      process.exit(1);
    });
}
