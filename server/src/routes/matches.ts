import crypto from "node:crypto";
import { gzip } from "node:zlib";
import { promisify } from "node:util";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { db, pool } from "../db/index.js";
import {
  balls,
  chatMessages,
  matches,
  predictions,
  users,
} from "../db/schema.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { createSlidingWindowLimiter } from "../middleware/rateLimit.js";
import {
  bowlNextBall,
  getCachedMatchMeta,
  getMatchInningsSummaries,
  getMatchScoreboard,
  withMatchLock,
  type DeliveryOutcome,
} from "../services/matchEngine.js";
import { answerMatchQuestion, moderateChatText } from "../services/gemini.js";
import { matchSimulator } from "../services/simulator.js";
import { BALL_SELECT_COLUMNS, wsHub } from "../services/wsHub.js";

const gzipAsync = promisify(gzip);

const router = Router();

function paramId(req: Request): string {
  const raw = req.params.id;
  return Array.isArray(raw) ? raw[0] : String(raw ?? "");
}

const chatRateLimiter = createSlidingWindowLimiter({
  maxRequests: 5,
  windowMs: 10_000,
  keyFn: (req) => req.user?.id ?? req.ip ?? "anon",
  message: "Chat rate limit exceeded (max 5 messages per 10 seconds)",
});

const askRateLimiter = createSlidingWindowLimiter({
  maxRequests: 15,
  windowMs: 30_000,
  keyFn: (req) => req.user?.id ?? req.ip ?? "anon",
  message: "Too many AI questions. Please wait a few seconds.",
});

const predictionSchema = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(1).max(50),
  bucket: z.enum(["0-5", "6-10", "11+"]),
});

const chatSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, "Message cannot be empty")
    .max(500, "Message must be 500 characters or fewer"),
});

const askSchema = z.object({
  question: z
    .string()
    .trim()
    .min(2, "Question is too short")
    .max(400, "Question must be 400 characters or fewer"),
});

const simulateSchema = z
  .object({
    action: z.enum(["ball", "start", "stop"]).optional().default("ball"),
    count: z.number().int().min(1).max(12).optional().default(1),
    intervalMs: z.number().int().min(1000).max(10000).optional(),
    outcome: z
      .discriminatedUnion("kind", [
        z.object({
          kind: z.literal("runs"),
          runs: z.union([
            z.literal(0),
            z.literal(1),
            z.literal(2),
            z.literal(3),
            z.literal(4),
            z.literal(6),
          ]),
        }),
        z.object({
          kind: z.literal("wicket"),
          wicketType: z.string().min(1).max(40).default("caught"),
        }),
        z.object({
          kind: z.literal("wide"),
          extraRuns: z.union([z.literal(1), z.literal(2)]).default(1),
        }),
        z.object({
          kind: z.literal("noball"),
          batRuns: z
            .union([
              z.literal(0),
              z.literal(1),
              z.literal(2),
              z.literal(4),
              z.literal(6),
            ])
            .default(0),
        }),
      ])
      .optional(),
  })
  .optional();

// GET /api/matches — lightweight match summaries (use GET /api/matches/:id for full scoreboard)
router.get("/", asyncHandler(async (_req: Request, res: Response) => {
  const allMatches = await db
    .select()
    .from(matches)
    .orderBy(asc(matches.createdAt));

  const enriched = await Promise.all(
    allMatches.map(async (m) => {
      const data = await getMatchScoreboard(m.id);
      const sb = data?.scoreboard ?? null;
      return {
        id: m.id,
        title: m.title,
        shortTitle: m.shortTitle,
        teamA: m.teamA,
        teamAShort: m.teamAShort,
        teamB: m.teamB,
        teamBShort: m.teamBShort,
        format: m.format,
        oversPerInnings: m.oversPerInnings,
        venue: m.venue,
        status: sb?.status ?? m.status,
        tossInfo: m.tossInfo,
        currentCycle: m.currentCycle,
        currentInnings: m.currentInnings,
        lastSeq: m.lastSeq,
        resultText: sb?.resultText ?? m.resultText,
        simulatorRunning: matchSimulator.isRunning(m.id),
        wsViewers: wsHub.getClientCount(m.id),
        score: sb
          ? {
              battingTeam: sb.battingTeam,
              bowlingTeam: sb.bowlingTeam,
              runs: sb.runs,
              wickets: sb.wickets,
              overs: sb.overs,
              runRate: sb.runRate,
              target: sb.target,
              runsNeeded: sb.runsNeeded,
              ballsRemaining: sb.ballsRemaining,
            }
          : null,
      };
    })
  );

  res.status(200).json({ matches: enriched });
}));

// GET /api/matches/:id
router.get("/:id", asyncHandler(async (req: Request, res: Response) => {
  const matchId = paramId(req);
  const data = await getMatchScoreboard(matchId);
  if (!data) {
    res.status(404).json({ error: `Match '${matchId}' not found` });
    return;
  }

  res.status(200).json({
    match: {
      ...data.match,
      status: data.scoreboard.status,
      resultText: data.scoreboard.resultText,
      simulatorRunning: matchSimulator.isRunning(matchId),
      wsViewers: wsHub.getClientCount(matchId),
    },
    scoreboard: data.scoreboard,
    inningsSummaries: getMatchInningsSummaries(matchId),
  });
}));

// GET /api/matches/:id/balls?since=<seq>
// Uses indexed (match_id, seq) query, no hidden limit, fast JSON serialization + gzip when accepted.
router.get("/:id/balls", asyncHandler(async (req: Request, res: Response) => {
  const matchId = paramId(req);
  const cached = getCachedMatchMeta(matchId);
  let lastSeq = cached?.lastSeq;

  if (lastSeq === undefined) {
    const [match] = await db
      .select({ id: matches.id, lastSeq: matches.lastSeq })
      .from(matches)
      .where(eq(matches.id, matchId))
      .limit(1);

    if (!match) {
      res.status(404).json({ error: `Match '${matchId}' not found` });
      return;
    }
    lastSeq = match.lastSeq;
  }

  let since = 0;
  if (req.query.since !== undefined) {
    const raw = String(req.query.since).trim();
    if (raw !== "") {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 0) {
        res.status(400).json({
          error: "Query parameter 'since' must be a non-negative integer",
        });
        return;
      }
      since = n;
    }
  }

  const result = await pool.query(
    `SELECT ${BALL_SELECT_COLUMNS}
     FROM balls
     WHERE match_id = $1 AND seq > $2
     ORDER BY seq ASC`,
    [matchId, since]
  );

  const payloadJson = JSON.stringify({
    balls: result.rows,
    lastSeq,
  });

  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Vary", "Accept-Encoding");

  const acceptEncoding = String(req.headers["accept-encoding"] ?? "");
  if (/\bgzip\b/i.test(acceptEncoding) && payloadJson.length > 1024) {
    const compressed = await gzipAsync(Buffer.from(payloadJson, "utf8"));
    res.setHeader("Content-Encoding", "gzip");
    res.setHeader("Content-Length", String(compressed.length));
    res.status(200).send(compressed);
    return;
  }

  res.status(200).send(payloadJson);
}));

// POST /api/matches/:id/predictions
router.post(
  "/:id/predictions",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const matchId = paramId(req);
    const parsed = predictionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid prediction payload",
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const { innings, over, bucket } = parsed.data;
    const userId = req.user!.id;

    // Serialize check + insert with bowlNextBall for this match to prevent rollover races
    const outcome = await withMatchLock(matchId, async () => {
      const [match] = await db
        .select()
        .from(matches)
        .where(eq(matches.id, matchId))
        .limit(1);

      if (!match) {
        return { status: 404 as const, body: { error: `Match '${matchId}' not found` } };
      }

      if (match.status === "upcoming") {
        return {
          status: 409 as const,
          body: { error: "Predictions are not open until the match starts" },
        };
      }

      if (match.status === "completed" && match.id !== "demo") {
        return {
          status: 409 as const,
          body: { error: "Match has completed; predictions are closed" },
        };
      }

      if (over > match.oversPerInnings) {
        return {
          status: 400 as const,
          body: {
            error: `Over must be between 1 and ${match.oversPerInnings} for this match`,
          },
        };
      }

      // On the looping 'demo' match, if the current cycle just completed, queue
      // the prediction onto the upcoming cycle (currentCycle + 1) instead of
      // saving it to the finished cycle where rollover would immediately void it.
      const targetCycle =
        match.status === "completed" && match.id === "demo"
          ? match.currentCycle + 1
          : match.currentCycle;
      const isNextCycle = targetCycle > match.currentCycle;

      // Rule 1: Reject predictions for any over that has already started or completed
      // in the target cycle (or belongs to an innings already passed).
      if (!isNextCycle) {
        const inningsAlreadyPassed = innings < match.currentInnings;
        const existingOverBalls = await db
          .select({ id: balls.id })
          .from(balls)
          .where(
            and(
              eq(balls.matchId, matchId),
              eq(balls.cycle, targetCycle),
              eq(balls.innings, innings),
              eq(balls.over, over)
            )
          )
          .limit(1);

        if (inningsAlreadyPassed || existingOverBalls.length > 0) {
          return {
            status: 409 as const,
            body: { error: "Predictions for this over are locked" },
          };
        }
      }

      // Rule 2: One prediction per user per (match, cycle, innings, over). Never overwrite.
      const [existing] = await db
        .select({ id: predictions.id })
        .from(predictions)
        .where(
          and(
            eq(predictions.userId, userId),
            eq(predictions.matchId, matchId),
            eq(predictions.cycle, targetCycle),
            eq(predictions.innings, innings),
            eq(predictions.over, over)
          )
        )
        .limit(1);

      if (existing) {
        return {
          status: 409 as const,
          body: { error: "You have already submitted a prediction for this over" },
        };
      }

      try {
        const [created] = await db
          .insert(predictions)
          .values({
            id: crypto.randomUUID(),
            matchId,
            userId,
            cycle: targetCycle,
            innings,
            over,
            bucket,
            status: "pending",
            pointsAwarded: 0,
          })
          .returning();

        return {
          status: 201 as const,
          body: {
            prediction: created,
            note: isNextCycle
              ? `Queued for next match cycle (Match ${targetCycle}), Inn ${innings} Ov ${over}. Exact: 10 pts, adjacent: 3 pts.`
              : "Prediction locked in! Exact bucket: 10 pts, adjacent bucket: 3 pts.",
          },
        };
      } catch (err) {
        const pgCode =
          (err as { code?: string; cause?: { code?: string } })?.code ??
          (err as { cause?: { code?: string } })?.cause?.code;
        if (pgCode === "23505") {
          return {
            status: 409 as const,
            body: { error: "You have already submitted a prediction for this over" },
          };
        }
        throw err;
      }
    });

    res.status(outcome.status).json(outcome.body);
  })
);

// GET /api/matches/:id/predictions/me (convenience for UI)
router.get(
  "/:id/predictions/me",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const matchId = paramId(req);
    const rows = await db
      .select()
      .from(predictions)
      .where(
        and(
          eq(predictions.matchId, matchId),
          eq(predictions.userId, req.user!.id)
        )
      )
      .orderBy(desc(predictions.createdAt))
      .limit(20);

    res.status(200).json({ predictions: rows });
  })
);

// GET /api/matches/:id/leaderboard
router.get("/:id/leaderboard", asyncHandler(async (req: Request, res: Response) => {
  const matchId = paramId(req);
  const [match] = await db
    .select({ id: matches.id })
    .from(matches)
    .where(eq(matches.id, matchId))
    .limit(1);

  if (!match) {
    res.status(404).json({ error: `Match '${matchId}' not found` });
    return;
  }

  const rows = await db
    .select({
      userId: users.id,
      name: users.name,
      points: sql<number>`COALESCE(SUM(${predictions.pointsAwarded}), 0)::int`,
      correctPredictions: sql<number>`COUNT(*) FILTER (WHERE ${predictions.status} = 'won')::int`,
      partialPredictions: sql<number>`COUNT(*) FILTER (WHERE ${predictions.status} = 'partial')::int`,
      totalPredictions: sql<number>`COUNT(*) FILTER (WHERE ${predictions.status} <> 'void')::int`,
    })
    .from(predictions)
    .innerJoin(users, eq(predictions.userId, users.id))
    .where(eq(predictions.matchId, matchId))
    .groupBy(users.id, users.name)
    .orderBy(
      desc(sql`COALESCE(SUM(${predictions.pointsAwarded}), 0)`),
      desc(sql`COUNT(*) FILTER (WHERE ${predictions.status} = 'won')`),
      asc(users.name)
    )
    .limit(50);

  const leaderboard = rows.map((row, idx) => ({
    rank: idx + 1,
    userId: row.userId,
    name: row.name,
    points: Number(row.points),
    correctPredictions: Number(row.correctPredictions),
    partialPredictions: Number(row.partialPredictions),
    totalPredictions: Number(row.totalPredictions),
    accuracy:
      row.totalPredictions > 0
        ? Math.round((Number(row.correctPredictions) / Number(row.totalPredictions)) * 100)
        : 0,
  }));

  res.status(200).json({ leaderboard });
}));

// GET /api/matches/:id/chat (recent chat history for UI)
router.get("/:id/chat", asyncHandler(async (req: Request, res: Response) => {
  const matchId = paramId(req);
  const [match] = await db
    .select({ id: matches.id })
    .from(matches)
    .where(eq(matches.id, matchId))
    .limit(1);

  if (!match) {
    res.status(404).json({ error: `Match '${matchId}' not found` });
    return;
  }

  const rows = await db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.matchId, matchId))
    .orderBy(desc(chatMessages.createdAt))
    .limit(50);

  res.status(200).json({ messages: rows.reverse() });
}));

// POST /api/matches/:id/chat (auth + 5 msgs/10s + AI moderation -> 422 on abuse)
router.post(
  "/:id/chat",
  requireAuth,
  chatRateLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const matchId = paramId(req);
    const parsed = chatSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid chat payload",
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const [match] = await db
      .select({ id: matches.id })
      .from(matches)
      .where(eq(matches.id, matchId))
      .limit(1);

    if (!match) {
      res.status(404).json({ error: `Match '${matchId}' not found` });
      return;
    }

    let moderation;
    try {
      moderation = await moderateChatText(parsed.data.text);
    } catch (err) {
      console.error("[chat] Moderation threw unexpectedly; allowing non-obvious message:", err);
      moderation = { flagged: false, source: "gemini-fallback" as const };
    }
    if (moderation.flagged) {
      res.status(422).json({
        error: moderation.reason ?? "Message rejected by moderation",
        flagged: true,
        source: moderation.source,
      });
      return;
    }

    const [created] = await db
      .insert(chatMessages)
      .values({
        id: crypto.randomUUID(),
        matchId,
        userId: req.user!.id,
        userName: req.user!.name,
        userRole: req.user!.role,
        text: parsed.data.text,
      })
      .returning();

    wsHub.broadcastChat(matchId, created);
    res.status(201).json({ message: created });
  })
);

// POST /api/matches/:id/ask
router.post(
  "/:id/ask",
  askRateLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const matchId = paramId(req);
    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid question payload",
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const data = await getMatchScoreboard(matchId);
    if (!data) {
      res.status(404).json({ error: `Match '${matchId}' not found` });
      return;
    }

    const result = await answerMatchQuestion(
      parsed.data.question,
      data.match,
      data.scoreboard
    );

    res.status(200).json({
      answer: result.answer,
      source: result.source,
    });
  })
);

// POST /api/matches/:id/simulate (admin only)
router.post(
  "/:id/simulate",
  requireAuth,
  requireRole("admin"),
  asyncHandler(async (req: Request, res: Response) => {
    const matchId = paramId(req);
    const [match] = await db
      .select({ id: matches.id })
      .from(matches)
      .where(eq(matches.id, matchId))
      .limit(1);

    if (!match) {
      res.status(404).json({ error: `Match '${matchId}' not found` });
      return;
    }

    const parsed = simulateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid simulate payload",
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const action = parsed.data?.action ?? "ball";
    if (action === "start") {
      matchSimulator.start(matchId, parsed.data?.intervalMs);
      res.status(200).json({
        status: "running",
        matchId,
        simulatorRunning: true,
      });
      return;
    }

    if (action === "stop") {
      matchSimulator.stop(matchId);
      res.status(200).json({
        status: "stopped",
        matchId,
        simulatorRunning: false,
      });
      return;
    }

    const count = parsed.data?.count ?? 1;
    const forcedOutcome = parsed.data?.outcome as DeliveryOutcome | undefined;
    const createdBalls = [];
    let latestScoreboard = null;
    let totalSettled = 0;

    for (let i = 0; i < count; i++) {
      const result = await bowlNextBall(matchId, i === 0 ? forcedOutcome : undefined);
      createdBalls.push(result.ball);
      latestScoreboard = result.scoreboard;
      totalSettled += result.settledPredictions;
    }

    res.status(200).json({
      ball: createdBalls[createdBalls.length - 1],
      balls: createdBalls,
      scoreboard: latestScoreboard,
      settledPredictions: totalSettled,
      simulatorRunning: matchSimulator.isRunning(matchId),
    });
  })
);

export default router;
