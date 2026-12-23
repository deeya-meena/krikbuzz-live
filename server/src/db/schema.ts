import {
  pgTable,
  text,
  integer,
  boolean,
  timestamp,
  serial,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  role: text("role").notNull().default("fan"), // "fan" | "admin"
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const matches = pgTable("matches", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  shortTitle: text("short_title").notNull(),
  teamA: text("team_a").notNull(),
  teamAShort: text("team_a_short").notNull(),
  teamB: text("team_b").notNull(),
  teamBShort: text("team_b_short").notNull(),
  format: text("format").notNull().default("T6"),
  oversPerInnings: integer("overs_per_innings").notNull().default(6),
  venue: text("venue").notNull(),
  status: text("status").notNull().default("live"), // "live" | "upcoming" | "completed"
  tossInfo: text("toss_info").notNull().default(""),
  currentCycle: integer("current_cycle").notNull().default(1),
  currentInnings: integer("current_innings").notNull().default(1),
  lastSeq: integer("last_seq").notNull().default(0),
  resultText: text("result_text"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const balls = pgTable(
  "balls",
  {
    id: serial("id").primaryKey(),
    matchId: text("match_id")
      .notNull()
      .references(() => matches.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    cycle: integer("cycle").notNull().default(1),
    innings: integer("innings").notNull(),
    over: integer("over").notNull(), // 1-indexed over number (1..N)
    ballInOver: integer("ball_in_over").notNull(), // 1..6 for legal balls (for illegal, current legal count)
    overDisplay: text("over_display").notNull(), // e.g. "0.1", "0.6", "1.0"
    battingTeam: text("batting_team").notNull(),
    bowlingTeam: text("bowling_team").notNull(),
    batter: text("batter").notNull(),
    nonStriker: text("non_striker").notNull(),
    bowler: text("bowler").notNull(),
    runs: integer("runs").notNull().default(0),
    extras: integer("extras").notNull().default(0),
    extraType: text("extra_type"), // "wide" | "noball" | "bye" | "legbye" | null
    totalRuns: integer("total_runs").notNull().default(0),
    isLegal: boolean("is_legal").notNull().default(true),
    isWicket: boolean("is_wicket").notNull().default(false),
    wicketType: text("wicket_type"),
    dismissedBatter: text("dismissed_batter"),
    commentary: text("commentary").notNull(),
    aiCommentary: boolean("ai_commentary").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("balls_match_seq_idx").on(table.matchId, table.seq),
    index("balls_match_cycle_innings_idx").on(
      table.matchId,
      table.cycle,
      table.innings,
      table.over
    ),
  ]
);

export const predictions = pgTable(
  "predictions",
  {
    id: text("id").primaryKey(),
    matchId: text("match_id")
      .notNull()
      .references(() => matches.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    cycle: integer("cycle").notNull().default(1),
    innings: integer("innings").notNull(),
    over: integer("over").notNull(),
    bucket: text("bucket").notNull(), // "0-5" | "6-10" | "11+"
    status: text("status").notNull().default("pending"), // "pending" | "won" | "partial" | "lost" | "void"
    actualRuns: integer("actual_runs"),
    actualBucket: text("actual_bucket"),
    pointsAwarded: integer("points_awarded").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("predictions_unique_idx").on(
      table.userId,
      table.matchId,
      table.cycle,
      table.innings,
      table.over
    ),
    index("predictions_match_settle_idx").on(
      table.matchId,
      table.cycle,
      table.innings,
      table.over,
      table.status
    ),
  ]
);

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: text("id").primaryKey(),
    matchId: text("match_id")
      .notNull()
      .references(() => matches.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    userName: text("user_name").notNull(),
    userRole: text("user_role").notNull().default("fan"),
    text: text("text").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("chat_match_created_idx").on(table.matchId, table.createdAt)]
);

export type UserRow = typeof users.$inferSelect;
export type MatchRow = typeof matches.$inferSelect;
export type BallRow = typeof balls.$inferSelect;
export type PredictionRow = typeof predictions.$inferSelect;
export type ChatMessageRow = typeof chatMessages.$inferSelect;
