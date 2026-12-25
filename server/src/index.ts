import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { env } from "./config.js";
import { pool } from "./db/index.js";
import { runSeed } from "./db/seed.js";
import authRouter from "./routes/auth.js";
import matchesRouter from "./routes/matches.js";
import { matchSimulator } from "./services/simulator.js";
import {
  reconcileUnsettledPredictions,
  warmupMatchState,
} from "./services/matchEngine.js";
import { demoRetention } from "./services/retention.js";
import {
  startLlmMetricsLogger,
  stopLlmMetricsLogger,
} from "./services/gemini.js";
import { wsHub } from "./services/wsHub.js";
import { redisPubSub } from "./services/redisPubSub.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

// Trust upstream reverse proxy headers (Render, Railway, Fly, Nginx, etc.)
app.set("trust proxy", 1);

const allowedOrigins = env.CORS_ORIGIN.split(",")
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes("*") || allowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      // Allow localhost dev ports smoothly
      if (/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: true,
  })
);
app.use(express.json({ limit: "1mb" }));

// Required health check endpoint
app.get("/api/health", (_req: Request, res: Response) => {
  res.status(200).json({ status: "ok" });
});

app.use("/api/auth", authRouter);
app.use("/api/matches", matchesRouter);

// 404 handler for unknown API routes
app.use("/api/*", (_req: Request, res: Response) => {
  res.status(404).json({ error: "API route not found" });
});

// Serve built frontend (/web/dist) on the same origin in single-service production mode
const webDistDir = path.resolve(__dirname, "../../web/dist");
const webIndexPath = path.join(webDistDir, "index.html");

if (fs.existsSync(webIndexPath)) {
  app.use(
    express.static(webDistDir, {
      index: false,
      maxAge: "1h",
    })
  );

  // SPA fallback for all non-/api, non-/ws GET routes
  app.get("*", (req: Request, res: Response, next: NextFunction) => {
    if (
      req.path.startsWith("/api") ||
      req.path.startsWith("/ws")
    ) {
      next();
      return;
    }
    res.sendFile(webIndexPath);
  });
}

// Centralized error handler
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error("[server] Unhandled error:", err);
  if ((err as { type?: string }).type === "entity.parse.failed") {
    res.status(400).json({ error: "Invalid JSON request body" });
    return;
  }
  res.status(500).json({ error: "Internal server error" });
});

const server = http.createServer(app);
wsHub.attach(server);

async function bootstrap(): Promise<void> {
  // Verify DB connectivity & ensure seed rows exist
  await pool.query("SELECT 1");
  console.log("[db] Connected to Neon PostgreSQL");

  await runSeed();
  await reconcileUnsettledPredictions();
  await warmupMatchState("demo");
  await redisPubSub.connect((matchId, payload) => {
    wsHub.deliverRemote(matchId, payload);
  });

  server.listen(env.PORT, () => {
    console.log(`[server] Krikbuzz Live listening on http://localhost:${env.PORT}`);
    console.log(`[server] WebSocket endpoint ready at ws://localhost:${env.PORT}/ws`);
    console.log(
      `[web] Static SPA serving: ${
        fs.existsSync(webIndexPath)
          ? `enabled (${webDistDir})`
          : "not built (run 'npm run build')"
      }`
    );
    console.log(
      `[ai] Gemini integration: ${
        env.GEMINI_API_KEY
          ? `enabled (models: ${env.GEMINI_MODELS.join(", ")})`
          : "not configured (set GEMINI_API_KEY in .env; smart fallback active)"
      }`
    );

    if (env.ENABLE_DEMO_SIMULATOR) {
      matchSimulator.start("demo", env.DEMO_SIMULATOR_INTERVAL_MS);
    }
    demoRetention.start();
    startLlmMetricsLogger(() => wsHub.getClientCount());
  });
}

function shutdown(): void {
  console.log("[server] Shutting down gracefully...");
  matchSimulator.stopAll();
  demoRetention.stop();
  stopLlmMetricsLogger();
  wsHub.close();
  server.close(() => {
    void redisPubSub
      .close()
      .finally(() => pool.end().finally(() => process.exit(0)));
  });
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on("unhandledRejection", (reason) => {
  console.error("[process] Unhandled promise rejection:", reason);
});

process.on("uncaughtException", (err) => {
  console.error("[process] Uncaught exception:", err);
});

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

bootstrap().catch((err) => {
  console.error("[server] Failed to bootstrap:", err);
  process.exit(1);
});
