import { env } from "../config.js";
import type { BallRow, MatchRow } from "../db/schema.js";
import type { Scoreboard } from "./scoring.js";
import { getSquadForTeam } from "./squads.js";

const GEMINI_COMMENTARY_TIMEOUT_MS = 4000;
const GEMINI_MODERATION_TIMEOUT_MS = 3000;
const GEMINI_ASK_TIMEOUT_MS = 2500;

const RETRYABLE_HTTP_STATUSES = new Set([404, 429, 503]);
const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 60_000;
const CIRCUIT_QUOTA_COOLDOWN_MS = 15 * 60_000; // 15 minutes on 429 quota exhaustion
const LLM_METRICS_WINDOW_MS = 60_000;

type CircuitState = "closed" | "open" | "half-open";

let lastWorkingModel: string | null = null;
let consecutiveTotalFailures = 0;
let circuitState: CircuitState = "closed";
let circuitOpenUntil = 0;

// In-memory sliding window counter of outbound LLM calls (last 60s)
const llmCallTimestamps: Array<{ ts: number; provider: "gemini" | "fallback" }> = [];
let metricsTimer: NodeJS.Timeout | null = null;

function recordLlmCall(provider: "gemini" | "fallback"): void {
  const now = Date.now();
  llmCallTimestamps.push({ ts: now, provider });
  pruneLlmCalls(now);
}

function pruneLlmCalls(now = Date.now()): void {
  const cutoff = now - LLM_METRICS_WINDOW_MS;
  while (llmCallTimestamps.length > 0 && llmCallTimestamps[0].ts < cutoff) {
    llmCallTimestamps.shift();
  }
}

export function getLlmCallsPerMinute(): {
  total: number;
  gemini: number;
  fallback: number;
} {
  pruneLlmCalls();
  let gemini = 0;
  let fallback = 0;
  for (const entry of llmCallTimestamps) {
    if (entry.provider === "gemini") gemini += 1;
    else fallback += 1;
  }
  return { total: gemini + fallback, gemini, fallback };
}

export function startLlmMetricsLogger(getViewerCount: () => number): void {
  if (metricsTimer) return;
  metricsTimer = setInterval(() => {
    const counts = getLlmCallsPerMinute();
    console.info(
      `[llm:metrics] calls/min: total=${counts.total} (gemini=${counts.gemini}, fallback=${counts.fallback}) | geminiCircuit=${circuitState} | viewers=${getViewerCount()}`
    );
  }, LLM_METRICS_WINDOW_MS);
  metricsTimer.unref();
}

export function stopLlmMetricsLogger(): void {
  if (metricsTimer) {
    clearInterval(metricsTimer);
    metricsTimer = null;
  }
}

export function getGeminiClientStatus() {
  return {
    models: env.GEMINI_MODELS,
    lastWorkingModel,
    circuitState,
    consecutiveTotalFailures,
    circuitOpenUntil,
    callsPerMinute: getLlmCallsPerMinute(),
  };
}

export function _resetGeminiClientForTests(): void {
  lastWorkingModel = null;
  consecutiveTotalFailures = 0;
  circuitState = "closed";
  circuitOpenUntil = 0;
  llmCallTimestamps.length = 0;
}

function getOrderedModels(): string[] {
  const configured = env.GEMINI_MODELS;
  if (!lastWorkingModel || !configured.includes(lastWorkingModel)) {
    return configured;
  }
  return [lastWorkingModel, ...configured.filter((m) => m !== lastWorkingModel)];
}

export interface ModerationResult {
  flagged: boolean;
  reason?: string;
  source: "local" | "gemini" | "clean" | "gemini-fallback";
}

// Normalize leetspeak and common symbol substitutions so obfuscated abuse like
// "st*pid", "id1ot", "k!ll y0urself", "g0 d1e", "a$$hole" is caught locally.
function normalizeForModeration(input: string): string[] {
  const lower = input.toLowerCase().trim();

  // Map common leetspeak & symbols to letters
  const leetMap: Record<string, string> = {
    "0": "o",
    "1": "i",
    "!": "i",
    "|": "i",
    "3": "e",
    "4": "a",
    "@": "a",
    "5": "s",
    "$": "s",
    "7": "t",
    "+": "t",
    "8": "b",
    "6": "g",
    "9": "g",
  };

  const leetDecoded = lower
    .split("")
    .map((ch) => leetMap[ch] ?? ch)
    .join("");

  // Collapse repeated characters (e.g. "idiiiioooot" -> "idiot")
  const collapsed = leetDecoded.replace(/([a-z])\1{2,}/g, "$1");

  // Join dotted/hyphenated/spaced single letters (e.g. "k.y.s" -> "kys", "f-u-c-k" -> "fuck")
  const unseparated = leetDecoded.replace(/\b([a-z])(?:[.\-_]+(?=[a-z]\b))+/g, (m) =>
    m.replace(/[.\-_]/g, "")
  );

  // Strip stray punctuation while keeping '*' intact for wildcard regexes
  const cleanPunct = leetDecoded.replace(/[^a-z0-9*\s]/g, " ").replace(/\s+/g, " ").trim();
  const fullyStripped = unseparated
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  return Array.from(new Set([lower, leetDecoded, cleanPunct, collapsed, fullyStripped]));
}

// Patterns match explicit abuse, slurs, threats, and self-harm baiting, including
// asterisk/symbol masking (e.g. st*pid, id*ot, f*ck, b*tch).
// Mild cricket banter like "Kohli is killing it" or "what a bowler" MUST NOT match.
const LOCAL_BLOCK_PATTERNS: Array<{ reason: string; regex: RegExp }> = [
  {
    reason: "Self-harm baiting or encouragement is not allowed",
    regex:
      /\b(kys|k[*i]ll\s+(your\s*self|ur\s*self|yours[e*]lf)|g[o*]\s+d[i*]e|d[i*]e\s+(already|b[i*]tch|id[i*]ot|trash|loser)|hope\s+you\s+d[i*]e|you\s+should\s+d[i*]e|go\s+end\s+(your|ur)\s+life|end\s+(your|ur)\s+life|hang\s+(your\s*self|ur\s*self)|shoot\s+(your\s*self|ur\s*self)|slit\s+(your|ur)\s+wrists|jump\s+off\s+a\s+bridge|drink\s+bleach|better\s+off\s+dead)\b/i,
  },
  {
    reason: "Violent threats are not allowed",
    regex:
      /\b(i\s+(will|am\s+going\s+to|gonna|'ll)\s+(k[*i]ll|murder|shoot|stab|hurt)\s+(you|u|him|her|them)|gonna\s+(k[*i]ll|murder|shoot|stab)\s+(you|u)|k[*i]ll\s+(you|u)\b(?!\s*(ing|s))|burn\s+in\s+hell|i\s+want\s+you\s+dead)\b/i,
  },
  {
    reason: "Message contains abusive or offensive language",
    regex:
      /\b(id[i*1][o*]t|st[u*v]p[i*1]d|mor[o*]n|dumb\s*a[s*][s*]|worthless|piece\s+of\s+sh[i*]t|you(?:'re|\s+are)\s+sh[i*]t|scumbag|loser\s+trash|b[a*]st[a*]rd|a[s*][s*]h[o*]le|d[i*]ckh[e*]ad|mother\s*f[u*]cker|m[o*]th[e*]rf[u*]ck[e*]r|f[u*]cker|f[u*]cking|f[u*]ck|stfu|sh[u*]t\s+the\s+f[u*]ck\s+up|suck\s+my|b[i*]tch|sl[u*]t|wh[o*]re|c[u*]nt|n[i*]gg[e*]r|f[a*]gg[o*]t|r[e*]t[a*]rd|sh[i*]t\s*head)\b/i,
  },
  {
    reason: "Message contains abusive or offensive language",
    regex: /\b(madarchod|behenchod|bhosdike|chutiya|gaandu|harami|randi)\b/i,
  },
  {
    reason: "Message contains hate speech or harassment",
    regex: /\b(hate\s+all\s+\w+|go\s+back\s+to\s+where\s+you\s+came|subhuman|disgusting\s+vermin)\b/i,
  },
];

export function checkLocalModeration(text: string): ModerationResult {
  const variants = normalizeForModeration(text);
  for (const variant of variants) {
    for (const entry of LOCAL_BLOCK_PATTERNS) {
      if (entry.regex.test(variant)) {
        return {
          flagged: true,
          reason: entry.reason,
          source: "local",
        };
      }
    }
  }
  return { flagged: false, source: "clean" };
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return null;
}

function isQuotaError(status: number, bodySnippet: string): boolean {
  if (status !== 429) return false;
  if (!bodySnippet) return true; // Treat bare 429 as quota condition safely
  return /quota|RESOURCE_EXHAUSTED|exceeded|limit|rate/i.test(bodySnippet);
}

interface LlmCallResult {
  ok: true;
  text: string;
  model: string;
}

interface LlmCallFailure {
  ok: false;
  retryable: boolean;
  isQuota429: boolean;
  retryAfterMs: number | null;
  reason: string;
}

async function callGeminiSingleModel(
  model: string,
  prompt: string,
  systemInstruction: string | undefined,
  temperature: number,
  maxOutputTokens: number,
  timeoutMs: number
): Promise<LlmCallResult | LlmCallFailure> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  recordLlmCall("gemini");

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;

    const body: Record<string, unknown> = {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature,
        maxOutputTokens,
      },
    };

    if (systemInstruction) {
      body.systemInstruction = {
        parts: [{ text: systemInstruction }],
      };
    }

    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errSnippet = await res.text().catch(() => "");
      const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
      return {
        ok: false,
        retryable: RETRYABLE_HTTP_STATUSES.has(res.status),
        isQuota429: isQuotaError(res.status, errSnippet),
        retryAfterMs,
        reason: `HTTP ${res.status}${errSnippet ? `: ${errSnippet.slice(0, 120)}` : ""}`,
      };
    }

    const data = (await res.json()) as GeminiResponse;
    const text = data.candidates?.[0]?.content?.parts
      ?.map((p) => p.text ?? "")
      .join("")
      .trim();

    if (!text) {
      return {
        ok: false,
        retryable: true,
        isQuota429: false,
        retryAfterMs: null,
        reason: "empty response",
      };
    }

    return { ok: true, text, model };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === "AbortError";
    return {
      ok: false,
      retryable: true,
      isQuota429: false,
      retryAfterMs: null,
      reason: isAbort
        ? `timeout after ${timeoutMs}ms`
        : err instanceof Error
        ? err.message
        : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

interface OpenAiCompatResponse {
  choices?: Array<{
    message?: { content?: string };
  }>;
}

function getFallbackProviderConfig(): {
  provider: "groq" | "openrouter";
  endpoint: string;
  apiKey: string;
  model: string;
} | null {
  const provider = env.LLM_FALLBACK_PROVIDER;
  const apiKey = env.LLM_FALLBACK_API_KEY;
  if (!apiKey || (provider !== "groq" && provider !== "openrouter")) {
    return null;
  }
  const endpoint =
    provider === "groq"
      ? "https://api.groq.com/openai/v1/chat/completions"
      : "https://openrouter.ai/api/v1/chat/completions";
  const model =
    env.LLM_FALLBACK_MODEL ||
    (provider === "groq"
      ? "llama-3.1-8b-instant"
      : "google/gemini-2.0-flash-lite-001");
  return { provider, endpoint, apiKey, model };
}

async function callFallbackProvider(
  prompt: string,
  systemInstruction: string | undefined,
  temperature: number,
  maxOutputTokens: number,
  timeoutMs: number,
  contextLabel: string
): Promise<string | null> {
  const cfg = getFallbackProviderConfig();
  if (!cfg) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  recordLlmCall("fallback");

  try {
    const messages: Array<{ role: "system" | "user"; content: string }> = [];
    if (systemInstruction) {
      messages.push({ role: "system", content: systemInstruction });
    }
    messages.push({ role: "user", content: prompt });

    const res = await fetch(cfg.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        messages,
        temperature,
        max_tokens: maxOutputTokens,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errSnippet = await res.text().catch(() => "");
      console.warn(
        `[llm:${cfg.provider}:${contextLabel}] HTTP ${res.status}: ${errSnippet.slice(0, 140)}`
      );
      return null;
    }

    const data = (await res.json()) as OpenAiCompatResponse;
    const text = data.choices?.[0]?.message?.content?.trim();
    return text || null;
  } catch (err) {
    const isAbort = err instanceof Error && err.name === "AbortError";
    console.warn(
      `[llm:${cfg.provider}:${contextLabel}] ${
        isAbort ? `timeout after ${timeoutMs}ms` : err instanceof Error ? err.message : String(err)
      }`
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function callGeminiProvider(
  prompt: string,
  systemInstruction: string | undefined,
  temperature: number,
  maxOutputTokens: number,
  timeoutMs: number,
  contextLabel: string
): Promise<string | null> {
  if (!env.GEMINI_API_KEY) return null;

  // Circuit breaker check (silent while open; logs once on transition)
  const now = Date.now();
  let isProbe = false;
  if (circuitState === "open") {
    if (now < circuitOpenUntil) {
      return null;
    }
    circuitState = "half-open";
    isProbe = true;
    console.info(
      `[gemini:circuit] Cooldown elapsed; transitioning to HALF-OPEN for a single probe call`
    );
  }

  // On HALF-OPEN probe, send only ONE cheap call to the primary candidate model
  const ordered = getOrderedModels();
  const candidates = isProbe ? ordered.slice(0, 1) : ordered;
  const attemptErrors: string[] = [];
  let sawQuota429 = false;
  let maxRetryAfterMs: number | null = null;

  for (const model of candidates) {
    const result = await callGeminiSingleModel(
      model,
      prompt,
      systemInstruction,
      temperature,
      maxOutputTokens,
      timeoutMs
    );

    if (result.ok) {
      if (lastWorkingModel !== model) {
        if (lastWorkingModel !== null) {
          console.info(
            `[gemini:model] Switched working model from '${lastWorkingModel}' to '${model}'`
          );
        }
        lastWorkingModel = model;
      }

      if (circuitState !== "closed" || consecutiveTotalFailures > 0) {
        console.info(
          `[gemini:circuit] Closed — recovered using model '${model}'`
        );
      }
      consecutiveTotalFailures = 0;
      circuitOpenUntil = 0;
      circuitState = "closed";
      return result.text;
    }

    attemptErrors.push(`${model}=${result.reason}`);
    if (result.isQuota429) {
      sawQuota429 = true;
      if (
        result.retryAfterMs !== null &&
        (maxRetryAfterMs === null || result.retryAfterMs > maxRetryAfterMs)
      ) {
        maxRetryAfterMs = result.retryAfterMs;
      }
    }

    if (!result.retryable) {
      console.warn(
        `[gemini:${contextLabel}] Non-retryable error on '${model}': ${result.reason}`
      );
      break;
    }
  }

  // Record failure: 429 quota opens circuit immediately for 15 min (or Retry-After if longer/present)
  consecutiveTotalFailures += 1;
  const shouldOpenForQuota = sawQuota429;
  const shouldOpen =
    shouldOpenForQuota ||
    circuitState === "half-open" ||
    consecutiveTotalFailures >= CIRCUIT_FAILURE_THRESHOLD;

  if (shouldOpen) {
    const cooldownMs = shouldOpenForQuota
      ? maxRetryAfterMs !== null && maxRetryAfterMs > 0
        ? maxRetryAfterMs
        : CIRCUIT_QUOTA_COOLDOWN_MS
      : CIRCUIT_COOLDOWN_MS;
    circuitState = "open";
    circuitOpenUntil = Date.now() + cooldownMs;
    const cooldownSec = Math.round(cooldownMs / 1000);
    console.warn(
      `[gemini:circuit] OPENED (${shouldOpenForQuota ? "429 quota" : `${consecutiveTotalFailures} consecutive failures`}); skipping Gemini for ${cooldownSec}s. Last errors: ${attemptErrors.join(" | ")}`
    );
  } else {
    console.warn(
      `[gemini:${contextLabel}] All models failed (${consecutiveTotalFailures}/${CIRCUIT_FAILURE_THRESHOLD}): ${attemptErrors.join(" | ")}`
    );
  }

  return null;
}

async function callGemini(
  prompt: string,
  systemInstruction?: string,
  temperature = 0.5,
  maxOutputTokens = 220,
  timeoutMs = GEMINI_COMMENTARY_TIMEOUT_MS,
  contextLabel = "general"
): Promise<string | null> {
  // Provider 1: Gemini (ordered model failover + circuit breaker)
  const geminiText = await callGeminiProvider(
    prompt,
    systemInstruction,
    temperature,
    maxOutputTokens,
    timeoutMs,
    contextLabel
  );
  if (geminiText) return geminiText;

  // Provider 2: Optional fallback provider (Groq / OpenRouter) with identical prompt & timeout
  return callFallbackProvider(
    prompt,
    systemInstruction,
    temperature,
    maxOutputTokens,
    timeoutMs,
    contextLabel
  );
}

export async function moderateChatText(text: string): Promise<ModerationResult> {
  const normalized = text.trim();

  // 1. Instant local blocklist/regex pre-check (handles leetspeak & symbols)
  const local = checkLocalModeration(normalized);
  if (local.flagged) {
    return local;
  }

  // 2. Gemini moderation for non-obvious abuse (strict 3s timeout, fail-open with logging)
  if (env.GEMINI_API_KEY || env.LLM_FALLBACK_API_KEY) {
    try {
      const verdict = await callGemini(
        `Classify whether the following live cricket fan chat message is abusive, hateful, harassing, threatening, sexually explicit, encourages self-harm, or contains severe profanity.\nFriendly or mild cricket banter like "Kohli is killing it", "what a bowler", "what a six!", "bad shot", "come on India!" is SAFE.\nRespond with ONLY valid JSON: {"flagged": true|false, "reason": "short reason"}.\n\nMessage: ${JSON.stringify(normalized)}`,
        "You are a strict yet fair live sports chat moderator. Return only raw JSON.",
        0.0,
        80,
        GEMINI_MODERATION_TIMEOUT_MS,
        "moderation"
      );

      if (!verdict) {
        return { flagged: false, source: "gemini-fallback" };
      }

      const cleaned = verdict
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/```$/i, "")
        .trim();
      const parsed = JSON.parse(cleaned) as { flagged?: boolean; reason?: string };
      if (parsed.flagged === true) {
        return {
          flagged: true,
          reason: parsed.reason ?? "Flagged by AI moderation",
          source: "gemini",
        };
      }
      return { flagged: false, source: "gemini" };
    } catch (err) {
      console.warn(
        "[moderation] Failed to run or parse Gemini moderation; allowing non-obvious message:",
        err instanceof Error ? err.message : err
      );
      return { flagged: false, source: "gemini-fallback" };
    }
  }

  return { flagged: false, source: "clean" };
}

const COMMENTARY_SYSTEM_PROMPT = `You write live cricket commentary strictly from the provided ball data ONLY.
Do NOT invent or mention anything absent from the input:
- NO delivery type (no yorker, bouncer, full toss, slower ball, good length, short, wide line, seam, swing, spin)
- NO shot name or direction (no drive, pull, cut, sweep, flick, slog, hook, slash, loft, cover, mid-off, leg side, off side, straight, fine)
- NO fielder, wicketkeeper, umpire, or field position (no slip, deep, long-on, point, gully, boundary rider)
- NO crowd, stadium, stands, or atmosphere
- NO powerplay, death overs, match situation, target, score, chase, or pressure
- NO stats, totals, strike rates, economy, milestones, or team names
- NO other player names besides the ones in the input
Output EXACTLY one sentence, maximum 20 words, fresh varied wording, no quotes, no emojis.`;

// Common English words that also appear as player names (checked case-sensitively when standalone)
const AMBIGUOUS_NAME_TOKENS = new Set([
  "head",
  "mark",
  "wood",
  "salt",
  "will",
  "david",
  "tim",
  "pat",
  "adam",
  "ben",
  "sam",
  "joe",
  "jack",
]);

function getAllowedCommentaryPlayers(ball: BallRow): string[] {
  const allowed = [ball.batter, ball.bowler];
  if (ball.dismissedBatter) allowed.push(ball.dismissedBatter);
  return allowed;
}

export function validateBallCommentary(
  rawText: string,
  ball: BallRow,
  scoreboard?: Scoreboard
): { valid: boolean; text: string; reason?: string } {
  const cleaned = rawText
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) {
    return { valid: false, text: cleaned, reason: "empty output" };
  }

  const words = cleaned.split(" ").filter(Boolean);
  if (words.length > 20) {
    return {
      valid: false,
      text: cleaned,
      reason: `exceeded 20 words (${words.length})`,
    };
  }

  // Enforce single sentence (ignore decimal point in over.ball like 1.4 or initials)
  const sentenceCheck = cleaned.replace(/\d+\.\d+/g, "NUM");
  const sentenceParts = sentenceCheck
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentenceParts.length > 1) {
    return {
      valid: false,
      text: cleaned,
      reason: `multiple sentences (${sentenceParts.length})`,
    };
  }

  // Build allowed name tokens from input players only
  const allowedNames = getAllowedCommentaryPlayers(ball);
  const allowedLowerFull = new Set(allowedNames.map((n) => n.toLowerCase()));
  const allowedTokens = new Set<string>();
  for (const name of allowedNames) {
    for (const part of name.toLowerCase().split(/\s+/)) {
      if (part.length >= 2) allowedTokens.add(part);
    }
  }

  // Collect all known match players (both squads + live scoreboard)
  const knownPlayers = new Set<string>();
  const sqA = getSquadForTeam(ball.matchId, ball.battingTeam);
  const sqB = getSquadForTeam(ball.matchId, ball.bowlingTeam);
  for (const n of [...sqA.batters, ...sqA.bowlers, ...sqB.batters, ...sqB.bowlers]) {
    knownPlayers.add(n);
  }
  if (scoreboard) {
    for (const b of scoreboard.innings1.batters) knownPlayers.add(b.name);
    for (const bw of scoreboard.innings1.bowlers) knownPlayers.add(bw.name);
    if (scoreboard.innings2) {
      for (const b of scoreboard.innings2.batters) knownPlayers.add(b.name);
      for (const bw of scoreboard.innings2.bowlers) knownPlayers.add(bw.name);
    }
  }

  const lowerCleaned = cleaned.toLowerCase();
  for (const player of knownPlayers) {
    const pLower = player.toLowerCase();
    if (allowedLowerFull.has(pLower)) continue;

    // 1. Full name match (case-insensitive)
    if (lowerCleaned.includes(pLower)) {
      return {
        valid: false,
        text: cleaned,
        reason: `named player not in input: ${player}`,
      };
    }

    // 2. Distinctive part match (surname or first name >= 4 chars not shared with allowed players)
    for (const part of player.split(/\s+/)) {
      const partLower = part.toLowerCase();
      if (partLower.length < 4 || allowedTokens.has(partLower)) continue;
      const flags = AMBIGUOUS_NAME_TOKENS.has(partLower) ? "" : "i";
      const escaped = part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const tokenRegex = new RegExp(`\\b${escaped}\\b`, flags);
      if (tokenRegex.test(cleaned)) {
        return {
          valid: false,
          text: cleaned,
          reason: `named player not in input: ${player} (matched '${part}')`,
        };
      }
    }
  }

  return { valid: true, text: cleaned };
}

export async function generateBallCommentary(
  ball: BallRow,
  scoreboard: Scoreboard
): Promise<string | null> {
  if ((!env.GEMINI_API_KEY && !env.LLM_FALLBACK_API_KEY) || !env.ENABLE_AI_COMMENTARY) {
    return null;
  }

  // Input contains strictly the ball data fields only — zero match context or stats
  const prompt = [
    `batter: ${ball.batter}`,
    `bowler: ${ball.bowler}`,
    `runs off bat: ${ball.runs}`,
    `extras type: ${ball.extraType ?? "none"}`,
    `extras runs: ${ball.extras}`,
    `wicket type: ${ball.isWicket ? ball.wicketType ?? "out" : "none"}`,
    `dismissed batter: ${ball.isWicket ? ball.dismissedBatter ?? ball.batter : "none"}`,
    `over.ball: ${ball.overDisplay}`,
    `innings: ${ball.innings}`,
  ].join("\n");

  const text = await callGemini(
    prompt,
    COMMENTARY_SYSTEM_PROMPT,
    0.85,
    60,
    GEMINI_COMMENTARY_TIMEOUT_MS,
    "commentary"
  );

  if (!text) return null;

  const check = validateBallCommentary(text, ball, scoreboard);
  if (!check.valid) {
    console.warn(
      `[gemini:commentary] Rejected seq=${ball.seq} (${check.reason}); keeping template commentary: ${JSON.stringify(check.text)}`
    );
    return null;
  }

  return check.text;
}

export function buildMatchContextSummary(
  matchTitle: string,
  scoreboard: Scoreboard
): string {
  const inn1 = scoreboard.innings1;
  const inn2 = scoreboard.innings2;
  const recent = scoreboard.recentBalls
    .slice(0, 8)
    .map(
      (b) =>
        `${b.overDisplay} ${b.bowler} to ${b.batter}: ${
          b.isWicket
            ? `WICKET (${b.wicketType ?? "out"})`
            : b.extraType
            ? `${b.extraType} +${b.totalRuns}`
            : `${b.runs}`
        } (${b.commentary})`
    )
    .join("\n");

  const activeInn = scoreboard.currentInnings === 2 && inn2 ? inn2 : inn1;
  const topBatters = [...activeInn.batters]
    .sort((a, b) => b.runs - a.runs)
    .slice(0, 4)
    .map(
      (b) =>
        `${b.name}: ${b.runs} (${b.balls}b, ${b.fours}x4, ${b.sixes}x6, SR ${b.strikeRate})${b.isOut ? " out" : "*"}`
    )
    .join("; ");
  const topBowlers = [...activeInn.bowlers]
    .sort((a, b) => b.wickets - a.wickets || a.economy - b.economy)
    .slice(0, 4)
    .map(
      (b) =>
        `${b.name}: ${b.wickets}/${b.runs} in ${b.overs} ov (Econ ${b.economy})`
    )
    .join("; ");

  return [
    `Match: ${matchTitle} (${scoreboard.oversPerInnings}-over match, status: ${scoreboard.status})`,
    `Innings 1: ${inn1.battingTeam} ${inn1.runs}/${inn1.wickets} in ${inn1.overs} ov (RR ${inn1.runRate})`,
    inn2
      ? `Innings 2: ${inn2.battingTeam} ${inn2.runs}/${inn2.wickets} in ${inn2.overs} ov (RR ${inn2.runRate}), Target ${scoreboard.target}, Need ${scoreboard.runsNeeded} off ${scoreboard.ballsRemaining} balls (RRR ${scoreboard.requiredRunRate ?? "-"})`
      : "Innings 2: Not started yet",
    `Current partnership: ${scoreboard.partnershipRuns} off ${scoreboard.partnershipBalls} balls`,
    `Top batters (current innings): ${topBatters || "No batting stats yet"}`,
    `Top bowlers (current innings): ${topBowlers || "No bowling stats yet"}`,
    `Recent balls:\n${recent || "No deliveries yet"}`,
    scoreboard.resultText ? `Latest result: ${scoreboard.resultText}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export const REFUSAL_ANSWER =
  "I can only answer from this match's data, so I can't answer that.";

export type MatchIntent =
  | "toss"
  | "venue"
  | "teams"
  | "format"
  | "match_status"
  | "player_stats"
  | "top_scorer"
  | "top_wicket_taker"
  | "most_sixes"
  | "most_fours"
  | "total_wickets"
  | "current_batter"
  | "current_bowler"
  | "current_score"
  | "run_rate"
  | "extras"
  | "target_chase"
  | "last_ball"
  | "recent_balls"
  | "partnership"
  | "match_summary"
  | "off_topic";

const SUPPORTED_INTENTS: MatchIntent[] = [
  "toss",
  "venue",
  "teams",
  "format",
  "match_status",
  "player_stats",
  "top_scorer",
  "top_wicket_taker",
  "most_sixes",
  "most_fours",
  "total_wickets",
  "current_batter",
  "current_bowler",
  "current_score",
  "run_rate",
  "extras",
  "target_chase",
  "last_ball",
  "recent_balls",
  "partnership",
  "match_summary",
  "off_topic",
];

// Hard off-topic disqualifiers: future predictions (including "who will win this match?"),
// other tournaments/sports, weather, politics, personal bio, trivia, opinions.
// Audited carefully so valid match metadata questions (toss, venue, teams, format,
// status, player stats, current crease, last ball) are never falsely refused.
const OFF_TOPIC_PATTERNS: RegExp[] = [
  /\b(ipl|psl|bbl|cpl|wpl|world\s+cup|champions\s+trophy|ashes|football|soccer|nba|basketball|tennis|formula\s*1|f1|olympics|fifa|kabaddi|hockey|baseball|nfl)\b/i,
  /\b(next\s+year|next\s+season|next\s+month|next\s+tournament|next\s+series|2027|2028|2029|2030|tomorrow'?s?\s+match|last\s+year)\b/i,
  /\b(who\s+(will|'ll|is\s+going\s+to|gonna)\s+win|predict\s+(the\s+)?(winner|match|score|outcome|future)|who\s+do\s+you\s+think\s+will\s+win|who\s+wins?\s+today|will\s+\w+\s+win\s+(this\s+match|today|the\s+match))\b/i,
  /\b(weather|temperature|humidity|forecast|rain\s+today|climate)\b/i,
  /\b(prime\s+minister|president|election|parliament|minister|politics|government|capital\s+of|population\s+of|gdp|currency|stock\s+market|crypto|bitcoin|share\s+price)\b/i,
  /\b(recipe|movie|film|song|lyrics|actor|actress|celebrity|tell\s+me\s+a\s+joke|joke|poem|story|homework|write\s+code|translate)\b/i,
  /\b(who\s+is\s+the\s+ceo|net\s+worth|salary|wife|husband|girlfriend|boyfriend|married|born\s+in|how\s+old|age\s+of|biography|career\s+stats|all[\s-]time)\b/i,
  /\b(who\s+is\s+better|greatest\s+of\s+all\s+time|goat|best\s+player\s+ever|overrated|underrated|your\s+opinion|what\s+do\s+you\s+think)\b/i,
];

function detectMentionedTeam(question: string, match: MatchRow): string | null {
  const q = question.toLowerCase();
  const teamATokens = [match.teamA.toLowerCase(), match.teamAShort.toLowerCase()];
  const teamBTokens = [match.teamB.toLowerCase(), match.teamBShort.toLowerCase()];
  const hasA = teamATokens.some((t) => new RegExp(`\\b${t}\\b`, "i").test(q));
  const hasB = teamBTokens.some((t) => new RegExp(`\\b${t}\\b`, "i").test(q));
  if (hasA && !hasB) return match.teamA;
  if (hasB && !hasA) return match.teamB;
  return null;
}

function detectMentionedPlayer(
  question: string,
  match: MatchRow,
  scoreboard: Scoreboard
): string | null {
  const q = question.toLowerCase();
  const names = new Set<string>();
  const sqA = getSquadForTeam(match.id, match.teamA);
  const sqB = getSquadForTeam(match.id, match.teamB);
  for (const n of [...sqA.batters, ...sqA.bowlers, ...sqB.batters, ...sqB.bowlers]) {
    names.add(n);
  }
  for (const b of scoreboard.innings1.batters) names.add(b.name);
  for (const bw of scoreboard.innings1.bowlers) names.add(bw.name);
  if (scoreboard.innings2) {
    for (const b of scoreboard.innings2.batters) names.add(b.name);
    for (const bw of scoreboard.innings2.bowlers) names.add(bw.name);
  }

  for (const name of names) {
    if (q.includes(name.toLowerCase())) return name;
  }
  const surnameHits = new Set<string>();
  for (const name of names) {
    const parts = name.trim().split(/\s+/);
    const surname = parts[parts.length - 1]?.toLowerCase();
    if (surname && surname.length >= 4 && new RegExp(`\\b${surname}\\b`, "i").test(q)) {
      surnameHits.add(name);
    }
  }
  if (surnameHits.size === 1) {
    return Array.from(surnameHits)[0];
  }
  return null;
}

function classifyIntentLocally(
  question: string,
  match: MatchRow,
  scoreboard: Scoreboard
): MatchIntent | null {
  const q = question.toLowerCase().trim();

  // Reject anything clearly outside this match's stored data first
  for (const pat of OFF_TOPIC_PATTERNS) {
    if (pat.test(q)) {
      return "off_topic";
    }
  }

  // Match metadata intents (answered directly from `matches` table fields)
  if (/\b(toss|who\s+chose\s+to\s+(bat|bowl|field)|elected\s+to\s+(bat|bowl|field))\b/.test(q)) {
    return "toss";
  }

  if (
    /\b(where\s+is\s+(the\s+|this\s+)?(match|game)|venue|stadium|ground|location|which\s+city|being\s+played|played\s+at)\b/.test(
      q
    )
  ) {
    return "venue";
  }

  if (/\b(which\s+teams|what\s+teams|who\s+is\s+playing|who\s+are\s+playing|teams\s+playing)\b/.test(q)) {
    return "teams";
  }

  if (
    /\b(format|how\s+many\s+overs\s+(is|are)\s+(this|the)\s+(match|game|innings)|overs\s+per\s+innings|t6|t20|odi|match\s+length)\b/.test(
      q
    )
  ) {
    return "format";
  }

  if (
    /\b(match\s+status|is\s+(the|this)\s+match\s+(live|over|completed|finished)|who\s+won\s+(this|the)\s+match|match\s+result)\b/.test(
      q
    )
  ) {
    return "match_status";
  }

  // Leaderboards & aggregates (precede player_stats so "top scorer" doesn't collide)
  if (
    /\b(top\s*(run[\s-]*)?scorer|highest\s*(run[\s-]*)?scorer|leading\s*(run[\s-]*)?scorer|most\s+runs|best\s+bat(ter|sman)|top\s+bat(ter|sman)|who\s+(has\s+)?scored\s+the\s+most|who\s+is\s+top\s+scoring|top\s+run[\s-]*getter)\b/.test(
      q
    )
  ) {
    return "top_scorer";
  }

  if (
    /\b(top\s*wicket[\s-]*taker|leading\s*wicket[\s-]*taker|most\s+wickets|highest\s+wickets|best\s+bowler|top\s+bowler|who\s+(has\s+)?taken\s+the\s+most\s+wickets|who\s+took\s+the\s+most\s+wickets|pick\s+of\s+the\s+bowlers|most\s+wkts)\b/.test(
      q
    )
  ) {
    return "top_wicket_taker";
  }

  // Specific player lookup (e.g. "How many sixes has Travis Head hit?")
  const mentionedPlayer = detectMentionedPlayer(q, match, scoreboard);
  if (
    mentionedPlayer &&
    /\b(six|sixes|four|fours|runs?|balls?|wickets?|wkts?|strike\s*rate|sr|economy|econ|figures?|stats?|score|scored|hit|taken|took|bowled|batted|out|dismissed)\b/.test(
      q
    )
  ) {
    return "player_stats";
  }

  if (
    /\b(most\s+six(es)?|highest\s+six(es)?|who\s+(has\s+)?hit\s+the\s+most\s+six(es)?|how\s+many\s+six(es)?|total\s+six(es)?|sixes\s+count|sixes\s+hit)\b/.test(
      q
    )
  ) {
    return "most_sixes";
  }

  if (
    /\b(most\s+four(s)?|highest\s+four(s)?|who\s+(has\s+)?hit\s+the\s+most\s+four(s)?|how\s+many\s+four(s)?|total\s+four(s)?|fours\s+count|fours\s+hit|most\s+boundaries|how\s+many\s+boundaries)\b/.test(
      q
    )
  ) {
    return "most_fours";
  }

  if (
    /\b(how\s+many\s+wickets|total\s+wickets|wickets?\s+(have\s+)?fallen|wickets?\s+down|wickets?\s+lost)\b/.test(
      q
    )
  ) {
    return "total_wickets";
  }

  if (
    /\b(who\s+is\s+bowling|who'?s\s+bowling|current\s+bowler|bowling\s+right\s+now|bowling\s+now)\b/.test(
      q
    )
  ) {
    return "current_bowler";
  }

  if (
    /\b(who\s+is\s+batting|who'?s\s+batting|who\s+are\s+batting|current\s+bat(ter|smen|ting)|at\s+the\s+crease|on\s+strike|batting\s+right\s+now|batting\s+now)\b/.test(
      q
    )
  ) {
    return "current_batter";
  }

  if (/\b(extras?|wides?|no[\s-]*balls?|byes?|leg[\s-]*byes?)\b/.test(q)) {
    return "extras";
  }

  if (
    /\b(run\s*rate|crr|rrr|required\s+rate|economy|scoring\s+rate|current\s+rr)\b/.test(
      q
    )
  ) {
    return "run_rate";
  }

  if (
    /\b(target|need\s+to\s+win|needs?\s+to\s+win|how\s+many\s+runs?\s+(do\s+they\s+)?need|required\s+runs|chasing|chase|balls?\s+remaining|balls?\s+left)\b/.test(
      q
    )
  ) {
    return "target_chase";
  }

  if (/\b(partnership|current\s+stand)\b/.test(q)) {
    return "partnership";
  }

  if (/\b(last\s+ball|latest\s+ball|previous\s+ball|last\s+delivery|latest\s+delivery)\b/.test(q)) {
    return "last_ball";
  }

  if (
    /\b(last\s+over|recent\s+balls?|latest\s+balls?|latest\s+deliveries|previous\s+over|what\s+just\s+happened)\b/.test(
      q
    )
  ) {
    return "recent_balls";
  }

  if (
    /\b(current\s+score|what('?s|\s+is)\s+the\s+score|score\s*(now|update|right\s+now)?|scoreline|how\s+many\s+runs\s+(are\s+there|have\s+been\s+scored)|what\s+over|overs?\s+played)\b/.test(
      q
    )
  ) {
    return "current_score";
  }

  if (/\b(match\s+summary|match\s+update|overview)\b/.test(q)) {
    return "match_summary";
  }

  return null;
}

async function classifyIntentWithGemini(question: string): Promise<MatchIntent> {
  if (!env.GEMINI_API_KEY) return "off_topic";

  try {
    const raw = await callGemini(
      `Map the user's question to EXACTLY ONE intent from this list:
${SUPPORTED_INTENTS.join(", ")}

Rules:
- Choose "off_topic" for future predictions, other tournaments (IPL, World Cup, etc.), weather, politics, people outside this match, opinions, trivia, or anything not answerable strictly from this single match's live scorecard.
- Return ONLY raw JSON: {"intent":"<one_of_list>"}

Question: ${JSON.stringify(question)}`,
      "You are a strict intent router for a single live cricket match scorecard. Return only raw JSON.",
      0.0,
      40,
      GEMINI_MODERATION_TIMEOUT_MS,
      "ask-intent"
    );

    if (!raw) return "off_topic";
    const cleaned = raw
      .replace(/^```json\s*/i, "")
      .replace(/^```\s*/i, "")
      .replace(/```$/i, "")
      .trim();
    const parsed = JSON.parse(cleaned) as { intent?: string };
    if (parsed.intent && SUPPORTED_INTENTS.includes(parsed.intent as MatchIntent)) {
      return parsed.intent as MatchIntent;
    }
    return "off_topic";
  } catch (err) {
    console.warn(
      "[ask-intent] Gemini classification failed; defaulting to off_topic:",
      err instanceof Error ? err.message : err
    );
    return "off_topic";
  }
}

interface CrossInningsBatter {
  name: string;
  team: string;
  innings: number;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  isOut: boolean;
}

interface CrossInningsBowler {
  name: string;
  team: string;
  innings: number;
  overs: string;
  legalBalls: number;
  runs: number;
  wickets: number;
  economy: number;
  wides: number;
  noBalls: number;
}

function getAllInningsBatters(scoreboard: Scoreboard): CrossInningsBatter[] {
  const list: CrossInningsBatter[] = [];
  const sources = [scoreboard.innings1];
  if (scoreboard.innings2) sources.push(scoreboard.innings2);

  for (const inn of sources) {
    for (const b of inn.batters) {
      list.push({
        name: b.name,
        team: inn.battingTeam,
        innings: inn.innings,
        runs: b.runs,
        balls: b.balls,
        fours: b.fours,
        sixes: b.sixes,
        strikeRate: b.strikeRate,
        isOut: b.isOut,
      });
    }
  }
  return list;
}

function getAllInningsBowlers(scoreboard: Scoreboard): CrossInningsBowler[] {
  const list: CrossInningsBowler[] = [];
  const sources = [scoreboard.innings1];
  if (scoreboard.innings2) sources.push(scoreboard.innings2);

  for (const inn of sources) {
    for (const bw of inn.bowlers) {
      list.push({
        name: bw.name,
        team: inn.bowlingTeam,
        innings: inn.innings,
        overs: bw.overs,
        legalBalls: bw.legalBalls,
        runs: bw.runs,
        wickets: bw.wickets,
        economy: bw.economy,
        wides: bw.wides,
        noBalls: bw.noBalls,
      });
    }
  }
  return list;
}

function plural(n: number, singular: string, pluralForm?: string): string {
  return `${n} ${n === 1 ? singular : pluralForm ?? `${singular}s`}`;
}

function formatComputedFactAnswer(
  intent: Exclude<MatchIntent, "off_topic">,
  question: string,
  match: MatchRow,
  scoreboard: Scoreboard
): string {
  const matchTitle = match.title;
  const allBatters = getAllInningsBatters(scoreboard);
  const allBowlers = getAllInningsBowlers(scoreboard);
  const mentionedTeam = detectMentionedTeam(question, match);
  const inn1 = scoreboard.innings1;
  const inn2 = scoreboard.innings2;
  const activeInn = scoreboard.currentInnings === 2 && inn2 ? inn2 : inn1;

  switch (intent) {
    case "toss": {
      return match.tossInfo
        ? match.tossInfo.endsWith(".")
          ? match.tossInfo
          : `${match.tossInfo}.`
        : `Toss information is not recorded for ${matchTitle}.`;
    }

    case "venue": {
      return match.venue
        ? `${matchTitle} is being played at ${match.venue}.`
        : `Venue information is not recorded for ${matchTitle}.`;
    }

    case "teams": {
      return `The teams playing are ${match.teamA} (${match.teamAShort}) vs ${match.teamB} (${match.teamBShort}).`;
    }

    case "format": {
      return `${matchTitle} is a ${match.format} match with ${plural(match.oversPerInnings, "over")} per innings.`;
    }

    case "match_status": {
      if (scoreboard.status === "completed" && scoreboard.resultText) {
        return `Match status: completed. ${scoreboard.resultText}.`;
      }
      const chasePart = scoreboard.resultText ? ` ${scoreboard.resultText}.` : "";
      return `Match status: ${scoreboard.status}. Currently in Innings ${scoreboard.currentInnings} — ${scoreboard.battingTeam} ${scoreboard.runs}/${scoreboard.wickets} (${scoreboard.overs}/${match.oversPerInnings} ov).${chasePart}`;
    }

    case "player_stats": {
      const playerName = detectMentionedPlayer(question, match, scoreboard);
      if (!playerName) {
        return REFUSAL_ANSWER;
      }
      const q = question.toLowerCase();
      const bat = allBatters.find((b) => b.name === playerName);
      const bowl = allBowlers.find((bw) => bw.name === playerName);

      if (/\b(six|sixes)\b/.test(q)) {
        if (!bat) {
          return `${playerName} has not batted yet in this match cycle (0 sixes recorded).`;
        }
        return `${playerName} (${bat.team}, Inn ${bat.innings}) has hit ${plural(bat.sixes, "six", "sixes")} so far (${bat.runs} runs off ${plural(bat.balls, "ball")}).`;
      }

      if (/\b(four|fours|boundaries)\b/.test(q)) {
        if (!bat) {
          return `${playerName} has not batted yet in this match cycle (0 fours recorded).`;
        }
        return `${playerName} (${bat.team}, Inn ${bat.innings}) has hit ${plural(bat.fours, "four")} so far (${bat.runs} runs off ${plural(bat.balls, "ball")}).`;
      }

      if (/\b(wicket|wickets|wkt|wkts|economy|econ|bowled|figures)\b/.test(q)) {
        if (!bowl) {
          return `${playerName} has not bowled yet in this match cycle.`;
        }
        return `${playerName} (${bowl.team}, Inn ${bowl.innings}) has bowling figures of ${bowl.wickets}/${bowl.runs} in ${bowl.overs} overs (economy ${bowl.economy}).`;
      }

      const parts: string[] = [];
      if (bat) {
        parts.push(
          `Batting (${bat.team}, Inn ${bat.innings}): ${bat.runs} runs off ${plural(bat.balls, "ball")} (${plural(bat.fours, "four")}, ${plural(bat.sixes, "six", "sixes")}, SR ${bat.strikeRate})${bat.isOut ? ", out" : ", not out"}`
        );
      }
      if (bowl) {
        parts.push(
          `Bowling (${bowl.team}, Inn ${bowl.innings}): ${bowl.wickets}/${bowl.runs} in ${bowl.overs} overs (economy ${bowl.economy})`
        );
      }
      if (parts.length === 0) {
        return `${playerName} has not batted or bowled yet in this match cycle.`;
      }
      return `${playerName} — ${parts.join(". ")}.`;
    }

    case "total_wickets": {
      const totalWkts = inn1.wickets + (inn2?.wickets ?? 0);
      if (inn2) {
        return `${plural(totalWkts, "wicket")} ${totalWkts === 1 ? "has" : "have"} fallen across both innings in this match cycle: ${inn1.battingTeam} lost ${inn1.wickets} (Inn 1) and ${inn2.battingTeam} have lost ${inn2.wickets} (Inn 2).`;
      }
      return `${plural(inn1.wickets, "wicket")} ${inn1.wickets === 1 ? "has" : "have"} fallen in Innings 1 (${inn1.battingTeam} ${inn1.runs}/${inn1.wickets} in ${inn1.overs} ov).`;
    }

    case "current_batter": {
      if (!scoreboard.currentStriker && !scoreboard.currentNonStriker) {
        return `No deliveries have been bowled yet in Innings ${scoreboard.currentInnings} (${scoreboard.battingTeam}).`;
      }
      const striker = activeInn.batters.find((b) => b.name === scoreboard.currentStriker);
      const nonStriker = activeInn.batters.find((b) => b.name === scoreboard.currentNonStriker);
      const fmt = (name: string | null, stats: typeof striker, mark: string) =>
        name
          ? stats
            ? `${name}${mark} ${stats.runs} (${plural(stats.balls, "ball")}, SR ${stats.strikeRate})`
            : `${name}${mark}`
          : null;
      const parts = [
        fmt(scoreboard.currentStriker, striker, "*"),
        fmt(scoreboard.currentNonStriker, nonStriker, ""),
      ].filter(Boolean);
      return `Currently batting for ${scoreboard.battingTeam} (Inn ${scoreboard.currentInnings}): ${parts.join(" and ")}.`;
    }

    case "current_bowler": {
      if (!scoreboard.currentBowler) {
        return `No bowler has delivered a ball yet in Innings ${scoreboard.currentInnings}.`;
      }
      const bw = activeInn.bowlers.find((b) => b.name === scoreboard.currentBowler);
      if (!bw) {
        return `${scoreboard.currentBowler} is currently bowling for ${scoreboard.bowlingTeam}.`;
      }
      return `Currently bowling for ${scoreboard.bowlingTeam} (Inn ${scoreboard.currentInnings}): ${bw.name} (${bw.wickets}/${bw.runs} in ${bw.overs} overs, economy ${bw.economy}).`;
    }

    case "last_ball": {
      const last = scoreboard.recentBalls[0];
      if (!last) {
        return `No deliveries have been bowled yet in ${matchTitle}.`;
      }
      const outcome = last.isWicket
        ? `WICKET (${last.wicketType ?? "out"}${last.dismissedBatter ? ` - ${last.dismissedBatter}` : ""})`
        : last.extraType
        ? `${last.extraType.toUpperCase()} (+${plural(last.totalRuns, "run")})`
        : plural(last.runs, "run");
      return `Last ball (Inn ${last.innings}, ${last.overDisplay}): ${last.bowler} to ${last.batter} — ${outcome}. ${last.commentary}`;
    }

    case "top_scorer": {
      const scopedBatters = mentionedTeam
        ? allBatters.filter((b) => b.team === mentionedTeam)
        : allBatters;
      const scope = mentionedTeam
        ? `for ${mentionedTeam}`
        : inn2
        ? "across both innings"
        : "in Innings 1";

      if (scopedBatters.length === 0) {
        return mentionedTeam
          ? `${mentionedTeam} have not batted yet in this match cycle.`
          : `No batting figures are recorded yet in ${matchTitle}.`;
      }
      const sorted = [...scopedBatters].sort(
        (a, b) => b.runs - a.runs || a.balls - b.balls || b.strikeRate - a.strikeRate
      );
      const bestRuns = sorted[0].runs;
      const leaders = sorted.filter((b) => b.runs === bestRuns);
      if (leaders.length === 1) {
        const t = leaders[0];
        return `Top scorer ${scope} is ${t.name} (${t.team}, Inn ${t.innings}) with ${plural(t.runs, "run")} off ${plural(t.balls, "ball")} (${plural(t.fours, "four")}, ${plural(t.sixes, "six", "sixes")}, SR ${t.strikeRate})${t.isOut ? "" : "*"}.`;
      }
      const summary = leaders
        .map((t) => `${t.name} (${t.team}, Inn ${t.innings}): ${t.runs} off ${t.balls} balls`)
        .join("; ");
      return `Tied top scorers ${scope} with ${plural(bestRuns, "run")}: ${summary}.`;
    }

    case "top_wicket_taker": {
      const scopedBowlers = mentionedTeam
        ? allBowlers.filter((bw) => bw.team === mentionedTeam)
        : allBowlers;
      const scope = mentionedTeam
        ? `for ${mentionedTeam}`
        : inn2
        ? "across both innings"
        : "in Innings 1";

      if (scopedBowlers.length === 0) {
        return mentionedTeam
          ? `${mentionedTeam} have not bowled yet in this match cycle, so no wickets are recorded for ${mentionedTeam}.`
          : `No bowling figures are recorded yet in ${matchTitle}.`;
      }
      const sorted = [...scopedBowlers].sort(
        (a, b) => b.wickets - a.wickets || a.economy - b.economy || a.runs - b.runs
      );
      const bestWkts = sorted[0].wickets;
      if (bestWkts === 0) {
        return `No wickets have been taken yet ${scope} in ${matchTitle}.`;
      }
      const leaders = sorted.filter((bw) => bw.wickets === bestWkts);
      if (leaders.length === 1) {
        const bw = leaders[0];
        return `Top wicket-taker ${scope} is ${bw.name} (${bw.team}, Inn ${bw.innings}) with ${bw.wickets}/${bw.runs} in ${bw.overs} overs (economy ${bw.economy}).`;
      }
      const summary = leaders
        .map((bw) => `${bw.name} (${bw.team}, Inn ${bw.innings}): ${bw.wickets}/${bw.runs} in ${bw.overs} ov`)
        .join("; ");
      return `Tied top wicket-takers ${scope} with ${plural(bestWkts, "wicket")}: ${summary}.`;
    }

    case "most_sixes": {
      const scopedBatters = mentionedTeam
        ? allBatters.filter((b) => b.team === mentionedTeam)
        : allBatters;
      const scope = mentionedTeam
        ? `for ${mentionedTeam}`
        : inn2
        ? "across both innings"
        : "in Innings 1";
      const totalSixes = scopedBatters.reduce((s, b) => s + b.sixes, 0);
      if (totalSixes === 0 || scopedBatters.length === 0) {
        return `No sixes have been hit yet ${scope} in ${matchTitle} (total: 0).`;
      }
      const sorted = [...scopedBatters].sort((a, b) => b.sixes - a.sixes || b.runs - a.runs);
      const maxSixes = sorted[0].sixes;
      const leaders = sorted.filter((b) => b.sixes === maxSixes);
      const leaderText = leaders
        .map((b) => `${b.name} (${b.team}, Inn ${b.innings}): ${b.sixes}`)
        .join("; ");
      return `Most sixes ${scope}: ${leaderText}. Total sixes: ${totalSixes}.`;
    }

    case "most_fours": {
      const scopedBatters = mentionedTeam
        ? allBatters.filter((b) => b.team === mentionedTeam)
        : allBatters;
      const scope = mentionedTeam
        ? `for ${mentionedTeam}`
        : inn2
        ? "across both innings"
        : "in Innings 1";
      const totalFours = scopedBatters.reduce((s, b) => s + b.fours, 0);
      if (totalFours === 0 || scopedBatters.length === 0) {
        return `No fours have been hit yet ${scope} in ${matchTitle} (total: 0).`;
      }
      const sorted = [...scopedBatters].sort((a, b) => b.fours - a.fours || b.runs - a.runs);
      const maxFours = sorted[0].fours;
      const leaders = sorted.filter((b) => b.fours === maxFours);
      const leaderText = leaders
        .map((b) => `${b.name} (${b.team}, Inn ${b.innings}): ${b.fours}`)
        .join("; ");
      return `Most fours ${scope}: ${leaderText}. Total fours: ${totalFours}.`;
    }

    case "extras": {
      const e1 = inn1.extras;
      const e2 = inn2?.extras;
      const total = e1.total + (e2?.total ?? 0);
      const wides = e1.wides + (e2?.wides ?? 0);
      const noBalls = e1.noBalls + (e2?.noBalls ?? 0);
      const byes = e1.byes + (e2?.byes ?? 0);
      const legByes = e1.legByes + (e2?.legByes ?? 0);
      const breakdown = inn2
        ? ` Innings 1 (${inn1.battingTeam}): ${e1.total}; Innings 2 (${inn2.battingTeam}): ${e2!.total}.`
        : "";
      return `Extras ${inn2 ? "across both innings" : "in Innings 1"}: ${total} total (wides ${wides}, no-balls ${noBalls}, byes ${byes}, leg-byes ${legByes}).${breakdown}`;
    }

    case "current_score": {
      const inn1Line = `${inn1.battingTeam}: ${inn1.runs}/${inn1.wickets} (${inn1.overs} ov, RR ${inn1.runRate})`;
      if (inn2) {
        return `Current score (Innings 2): ${inn2.battingTeam} ${inn2.runs}/${inn2.wickets} in ${inn2.overs} overs (RR ${inn2.runRate}). Innings 1 — ${inn1Line}.`;
      }
      return `Current score (Innings 1): ${inn1Line}.`;
    }

    case "run_rate": {
      const inn1RR = `${inn1.battingTeam} (Inn 1): ${inn1.runRate}`;
      if (inn2) {
        const rrrPart =
          scoreboard.requiredRunRate !== null
            ? `, required run rate ${scoreboard.requiredRunRate}`
            : "";
        return `Current run rate for ${inn2.battingTeam} (Inn 2) is ${inn2.runRate} (${inn2.runs}/${inn2.wickets} in ${inn2.overs} ov)${rrrPart}. Innings 1 RR — ${inn1RR}.`;
      }
      return `Current run rate for ${inn1.battingTeam} (Inn 1) is ${inn1.runRate} (${inn1.runs}/${inn1.wickets} in ${inn1.overs} ov).`;
    }

    case "target_chase": {
      if (scoreboard.target !== null) {
        if (scoreboard.status === "completed" && scoreboard.resultText) {
          return `Target was ${scoreboard.target}. ${scoreboard.resultText} (${scoreboard.battingTeam} ${scoreboard.runs}/${scoreboard.wickets} in ${scoreboard.overs} overs).`;
        }
        return `${scoreboard.resultText ?? `${scoreboard.battingTeam} need ${plural(scoreboard.runsNeeded ?? 0, "run")} from ${plural(scoreboard.ballsRemaining ?? 0, "ball")}`} (target ${scoreboard.target}, ${scoreboard.runs}/${scoreboard.wickets} in ${scoreboard.overs} ov, CRR ${scoreboard.runRate}, RRR ${scoreboard.requiredRunRate ?? 0}).`;
      }
      return `No target has been set yet — ${inn1.battingTeam} are batting first at ${inn1.runs}/${inn1.wickets} in ${inn1.overs} overs (RR ${inn1.runRate}).`;
    }

    case "partnership": {
      return `Current partnership in Innings ${scoreboard.currentInnings} (${scoreboard.battingTeam}): ${plural(scoreboard.partnershipRuns, "run")} off ${plural(scoreboard.partnershipBalls, "legal ball")}.`;
    }

    case "recent_balls": {
      const last = scoreboard.recentBalls.slice(0, 6);
      if (last.length === 0) {
        return `No deliveries have been bowled yet in ${matchTitle}.`;
      }
      const summary = last
        .map((b) =>
          b.isWicket
            ? `${b.overDisplay}: W`
            : b.extraType
            ? `${b.overDisplay}: ${b.extraType.toUpperCase()}+${b.totalRuns}`
            : `${b.overDisplay}: ${b.runs}`
        )
        .join(", ");
      return `Latest deliveries: ${summary}. Current score: ${scoreboard.battingTeam} ${scoreboard.runs}/${scoreboard.wickets} (${scoreboard.overs} ov).`;
    }

    case "match_summary": {
      const parts = [
        `${matchTitle} (Cycle #${scoreboard.cycle}, status: ${match.status})`,
        `Innings 1: ${inn1.battingTeam} ${inn1.runs}/${inn1.wickets} (${inn1.overs} ov, RR ${inn1.runRate})`,
      ];
      if (inn2) {
        parts.push(
          `Innings 2: ${inn2.battingTeam} ${inn2.runs}/${inn2.wickets} (${inn2.overs} ov, RR ${inn2.runRate}), target ${scoreboard.target}`
        );
      }
      if (scoreboard.resultText) {
        parts.push(`Result: ${scoreboard.resultText}`);
      }
      return parts.join(". ") + ".";
    }
  }
}

export async function answerMatchQuestion(
  question: string,
  match: MatchRow,
  scoreboard: Scoreboard
): Promise<{
  answer: string;
  source: "gemini" | "live-stats" | "refusal";
  intent: MatchIntent;
}> {
  const intent = classifyIntentLocally(question, match, scoreboard);

  // Deterministic routing first: refuse unmatched or off-topic questions without calling Gemini
  if (!intent || intent === "off_topic") {
    return {
      answer: REFUSAL_ANSWER,
      source: "refusal",
      intent: "off_topic",
    };
  }

  // Compute exact facts strictly from DB match & scoreboard (both innings of current cycle)
  const factAnswer = formatComputedFactAnswer(intent, question, match, scoreboard);

  // Use Gemini (or fallback provider) only for phrasing the verified fact, with a short timeout & deterministic fallback
  if (env.GEMINI_API_KEY || env.LLM_FALLBACK_API_KEY) {
    const phrased = await callGemini(
      `Rephrase the verified cricket fact below into one crisp, natural sentence. Preserve EVERY name and number EXACTLY. Do NOT add any outside info, opinions, or invented numbers.\n\nFACT: ${factAnswer}\nQUESTION: ${question}`,
      "You only reword verified match facts. Never add, change, or invent numbers.",
      0.2,
      140,
      GEMINI_ASK_TIMEOUT_MS,
      "ask-phrase"
    );

    if (phrased) {
      return {
        answer: phrased,
        source: "gemini",
        intent,
      };
    }
  }

  return {
    answer: factAnswer,
    source: "live-stats",
    intent,
  };
}
