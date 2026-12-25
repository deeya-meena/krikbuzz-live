import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load root .env first, then server/.env as fallback
dotenv.config({ path: path.resolve(__dirname, "../../.env") });
dotenv.config({ path: path.resolve(__dirname, "../.env") });

function requireEnv(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function parseModelList(rawList: string | undefined, fallbackModel: string): string[] {
  const fromList = (rawList ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  if (fromList.length > 0) {
    return Array.from(new Set(fromList));
  }
  return [fallbackModel.trim() || "gemini-flash-lite-latest"];
}

const defaultGeminiModel =
  process.env.GEMINI_MODEL ?? "gemini-flash-lite-latest";

export const env = {
  PORT: Number(process.env.PORT ?? 3001),
  CORS_ORIGIN: process.env.CORS_ORIGIN ?? "http://localhost:5173",
  DATABASE_URL: requireEnv("DATABASE_URL"),
  JWT_SECRET: requireEnv("JWT_SECRET"),
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN ?? "7d",
  ADMIN_EMAIL: process.env.ADMIN_EMAIL ?? "admin@krikbuzz.live",
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD ?? "",
  ADMIN_NAME: process.env.ADMIN_NAME ?? "Match Referee",
  GEMINI_API_KEY: process.env.GEMINI_API_KEY ?? "",
  GEMINI_MODEL: defaultGeminiModel,
  GEMINI_MODELS: parseModelList(process.env.GEMINI_MODELS, defaultGeminiModel),
  LLM_FALLBACK_PROVIDER: (process.env.LLM_FALLBACK_PROVIDER ?? "")
    .trim()
    .toLowerCase(),
  LLM_FALLBACK_API_KEY: process.env.LLM_FALLBACK_API_KEY ?? "",
  LLM_FALLBACK_MODEL: (process.env.LLM_FALLBACK_MODEL ?? "").trim(),
  DEMO_SIMULATOR_INTERVAL_MS: Math.max(
    1000,
    Number(process.env.DEMO_SIMULATOR_INTERVAL_MS ?? 2500)
  ),
  DEMO_RETENTION_DAYS: Math.max(1, Number(process.env.DEMO_RETENTION_DAYS ?? 3)),
  ENABLE_DEMO_SIMULATOR: (process.env.ENABLE_DEMO_SIMULATOR ?? "true") !== "false",
  ENABLE_AI_COMMENTARY: (process.env.ENABLE_AI_COMMENTARY ?? "true") !== "false",
  REDIS_URL: (process.env.REDIS_URL ?? "").trim(),
};
