import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db, pool } from "../db/index.js";
import {
  balls,
  matches,
  predictions,
  type BallRow,
  type MatchRow,
} from "../db/schema.js";
import {
  buildScoreboard,
  computeBucket,
  computeChaseResultText,
  computePredictionPoints,
  formatOvers,
  type PredictionBucket,
  type Scoreboard,
} from "./scoring.js";
import { getSquadForTeam } from "./squads.js";
import { wsHub } from "./wsHub.js";
import {
  generateBallCommentary,
  generateInningsSummary,
  type InningsHighlightSummary,
} from "./gemini.js";

export type DeliveryOutcome =
  | { kind: "runs"; runs: 0 | 1 | 2 | 3 | 4 | 6 }
  | { kind: "wicket"; wicketType: string }
  | { kind: "wide"; extraRuns: 1 | 2 }
  | { kind: "noball"; batRuns: 0 | 1 | 2 | 4 | 6 }
  | { kind: "bye"; runs: 1 | 2 | 4 }
  | { kind: "legbye"; runs: 1 | 2 | 4 };

const WICKET_TYPES = [
  "caught",
  "bowled",
  "lbw",
  "caught behind",
  "run out",
  "stumped",
];

function pickWeightedOutcome(
  currentOver: number,
  oversPerInnings: number,
  wickets: number,
  isChasing: boolean,
  requiredRate: number | null
): DeliveryOutcome {
  const r = Math.random();
  const isDeathOver = currentOver >= oversPerInnings;
  const highPressure = isChasing && requiredRate !== null && requiredRate > 10;

  // Slightly higher aggression in death overs / steep chases
  const wicketProb = wickets >= 9 ? 0.04 : highPressure ? 0.085 : 0.065;
  const wideProb = 0.045;
  const noBallProb = 0.02;
  const byeProb = 0.015;
  const legByeProb = 0.02;
  const sixProb = isDeathOver || highPressure ? 0.14 : 0.08;
  const fourProb = isDeathOver || highPressure ? 0.18 : 0.14;
  const dotProb = isDeathOver ? 0.16 : 0.27;
  const doubleProb = 0.11;
  const tripleProb = 0.02;

  let acc = 0;
  if (r < (acc += wicketProb)) {
    const wicketType =
      WICKET_TYPES[Math.floor(Math.random() * WICKET_TYPES.length)];
    return { kind: "wicket", wicketType };
  }
  if (r < (acc += wideProb)) {
    return { kind: "wide", extraRuns: Math.random() < 0.12 ? 2 : 1 };
  }
  if (r < (acc += noBallProb)) {
    const batPool: Array<0 | 1 | 2 | 4 | 6> = [0, 1, 1, 2, 4, 6];
    return {
      kind: "noball",
      batRuns: batPool[Math.floor(Math.random() * batPool.length)],
    };
  }
  if (r < (acc += byeProb)) {
    return { kind: "bye", runs: Math.random() < 0.15 ? 4 : Math.random() < 0.4 ? 2 : 1 };
  }
  if (r < (acc += legByeProb)) {
    return { kind: "legbye", runs: Math.random() < 0.15 ? 4 : Math.random() < 0.4 ? 2 : 1 };
  }
  if (r < (acc += sixProb)) return { kind: "runs", runs: 6 };
  if (r < (acc += fourProb)) return { kind: "runs", runs: 4 };
  if (r < (acc += dotProb)) return { kind: "runs", runs: 0 };
  if (r < (acc += doubleProb)) return { kind: "runs", runs: 2 };
  if (r < (acc += tripleProb)) return { kind: "runs", runs: 3 };
  return { kind: "runs", runs: 1 };
}

const lastTemplateByMatch = new Map<string, { indexKey: string; text: string }>();

function pickVariedLine(
  matchId: string,
  categoryKey: string,
  pool: string[],
  previousBallCommentary?: string | null
): string {
  const prev = lastTemplateByMatch.get(matchId);
  const filtered = pool.filter(
    (line) =>
      line !== previousBallCommentary &&
      !(prev && prev.indexKey === categoryKey && prev.text === line)
  );
  const candidates = filtered.length > 0 ? filtered : pool;
  const chosen = candidates[Math.floor(Math.random() * candidates.length)];
  lastTemplateByMatch.set(matchId, { indexKey: categoryKey, text: chosen });
  return chosen;
}

function buildQuickCommentary(
  matchId: string,
  batter: string,
  bowler: string,
  outcome: DeliveryOutcome,
  previousBallCommentary?: string | null
): string {
  // Strictly ball-data-only templates: batter, bowler, runs off bat, extras type/runs,
  // wicket type/dismissed batter. No delivery types, shots, directions, fielders, crowd, or stats.
  switch (outcome.kind) {
    case "wicket": {
      const wType = outcome.wicketType;
      const pool = [
        `Wicket! ${batter} is out (${wType}), bowler ${bowler}.`,
        `${bowler} dismisses ${batter} (${wType}).`,
        `Out (${wType}): ${batter} off ${bowler}.`,
        `${batter} loses the wicket (${wType}) to ${bowler}.`,
      ];
      return pickVariedLine(matchId, `w:${wType}`, pool, previousBallCommentary);
    }
    case "wide": {
      const unit = outcome.extraRuns === 1 ? "run" : "runs";
      const pool = [
        `Wide by ${bowler} to ${batter}, ${outcome.extraRuns} extra ${unit}.`,
        `${bowler} bowls a wide to ${batter} (${outcome.extraRuns} ${unit}).`,
        `Extra: wide from ${bowler} to ${batter}, ${outcome.extraRuns} ${unit} added.`,
        `Wide ball from ${bowler} facing ${batter}: ${outcome.extraRuns} ${unit}.`,
      ];
      return pickVariedLine(matchId, "wide", pool, previousBallCommentary);
    }
    case "noball": {
      const batNote =
        outcome.batRuns > 0
          ? ` and ${outcome.batRuns} off the bat`
          : "";
      const pool = [
        `No-ball by ${bowler} to ${batter}: 1 extra run${batNote}.`,
        `${bowler} bowls a no-ball to ${batter}, 1 extra${batNote}.`,
        `Extra: no-ball from ${bowler} to ${batter} (1 extra${batNote}).`,
        `No-ball recorded off ${bowler} to ${batter}, 1 extra${batNote}.`,
      ];
      return pickVariedLine(matchId, "noball", pool, previousBallCommentary);
    }
    case "bye": {
      const unit = outcome.runs === 1 ? "bye" : "byes";
      const pool = [
        `${outcome.runs} ${unit} recorded off ${bowler} to ${batter}.`,
        `Extras: ${outcome.runs} ${unit} from ${bowler} to ${batter}.`,
        `${batter} and ${bowler}: ${outcome.runs} ${unit} added.`,
      ];
      return pickVariedLine(matchId, "bye", pool, previousBallCommentary);
    }
    case "legbye": {
      const unit = outcome.runs === 1 ? "leg bye" : "leg byes";
      const pool = [
        `${outcome.runs} ${unit} recorded off ${bowler} to ${batter}.`,
        `Extras: ${outcome.runs} ${unit} from ${bowler} to ${batter}.`,
        `${batter} and ${bowler}: ${outcome.runs} ${unit} added.`,
      ];
      return pickVariedLine(matchId, "legbye", pool, previousBallCommentary);
    }
    case "runs":
      if (outcome.runs === 6) {
        const sixLines = [
          `Six runs for ${batter} off ${bowler}.`,
          `${batter} scores 6 off ${bowler}.`,
          `Maximum: 6 runs to ${batter} against ${bowler}.`,
          `${bowler} concedes 6 runs to ${batter}.`,
        ];
        return pickVariedLine(matchId, "r6", sixLines, previousBallCommentary);
      }
      if (outcome.runs === 4) {
        const fourLines = [
          `Four runs for ${batter} off ${bowler}.`,
          `${batter} scores 4 off ${bowler}.`,
          `Boundary: 4 runs to ${batter} against ${bowler}.`,
          `${bowler} concedes 4 runs to ${batter}.`,
        ];
        return pickVariedLine(matchId, "r4", fourLines, previousBallCommentary);
      }
      if (outcome.runs === 0) {
        const dotLines = [
          `Dot ball: ${bowler} to ${batter}, 0 runs.`,
          `No run scored by ${batter} off ${bowler}.`,
          `${bowler} delivers to ${batter}, 0 runs off the bat.`,
          `${batter} takes 0 runs from ${bowler}.`,
        ];
        return pickVariedLine(matchId, "r0", dotLines, previousBallCommentary);
      }
      if (outcome.runs === 1) {
        const oneLines = [
          `1 run to ${batter} off ${bowler}.`,
          `${batter} picks up a single off ${bowler}.`,
          `${bowler} concedes 1 run to ${batter}.`,
          `Single recorded: ${batter} off ${bowler}.`,
        ];
        return pickVariedLine(matchId, "r1", oneLines, previousBallCommentary);
      }
      if (outcome.runs === 2) {
        const twoLines = [
          `2 runs to ${batter} off ${bowler}.`,
          `${batter} scores a pair of runs off ${bowler}.`,
          `${bowler} concedes 2 runs to ${batter}.`,
          `Two runs added by ${batter} against ${bowler}.`,
        ];
        return pickVariedLine(matchId, "r2", twoLines, previousBallCommentary);
      }
      {
        const threeLines = [
          `3 runs to ${batter} off ${bowler}.`,
          `${batter} takes three runs off ${bowler}.`,
          `${bowler} concedes 3 runs to ${batter}.`,
        ];
        return pickVariedLine(matchId, "r3", threeLines, previousBallCommentary);
      }
  }
}

function deriveCreaseState(
  match: MatchRow,
  innings: number,
  inningsBalls: BallRow[]
) {
  const battingTeam = innings === 1 ? match.teamA : match.teamB;
  const bowlingTeam = innings === 1 ? match.teamB : match.teamA;
  const batSquad = getSquadForTeam(match.id, battingTeam);
  const bowlSquad = getSquadForTeam(match.id, bowlingTeam);

  let striker = batSquad.batters[0];
  let nonStriker = batSquad.batters[1];
  let nextBatterIdx = 2;
  let legalBalls = 0;

  for (const b of inningsBalls) {
    striker = b.batter;
    nonStriker = b.nonStriker;

    if (b.isWicket) {
      const replacement =
        batSquad.batters[nextBatterIdx] ?? `Batter ${nextBatterIdx + 1}`;
      nextBatterIdx += 1;
      if (b.dismissedBatter === nonStriker) {
        nonStriker = replacement;
      } else {
        striker = replacement;
      }
    }

    // Strike rotates on odd runs (including odd byes/legbyes/noball bat runs)
    const rotatingRuns = b.extraType === "wide" ? Math.max(0, b.extras - 1) : b.runs + (b.extraType === "bye" || b.extraType === "legbye" ? b.extras : 0);
    if (rotatingRuns % 2 === 1) {
      const tmp = striker;
      striker = nonStriker;
      nonStriker = tmp;
    }

    if (b.isLegal) {
      legalBalls += 1;
      // Rotate strike at end of over
      if (legalBalls % 6 === 0) {
        const tmp = striker;
        striker = nonStriker;
        nonStriker = tmp;
      }
    }
  }

  const currentOverIndex = Math.floor(legalBalls / 6); // 0-indexed
  const bowler = bowlSquad.bowlers[currentOverIndex % bowlSquad.bowlers.length];

  return {
    battingTeam,
    bowlingTeam,
    striker,
    nonStriker,
    bowler,
    legalBalls,
    currentOver: currentOverIndex + 1,
    wickets: inningsBalls.filter((b) => b.isWicket).length,
  };
}

interface CachedMatchState {
  match: MatchRow;
  cycleBalls: BallRow[];
  lastSeq: number;
  currentCycle: number;
  currentInnings: number;
  status: string;
  resultText: string | null;
  previousCommentary: string | null;
}

const matchStateCache = new Map<string, CachedMatchState>();
const matchLocks = new Map<string, Promise<unknown>>();
const persistQueues = new Map<string, Promise<void>>();
const lastBroadcastSeqByMatch = new Map<string, number>();
const inningsSummariesByMatch = new Map<string, InningsHighlightSummary[]>();

export function getMatchInningsSummaries(
  matchId: string
): InningsHighlightSummary[] {
  return inningsSummariesByMatch.get(matchId) ?? [];
}

const IDEMPOTENT_BALL_RETURN_COLS = `
  id,
  match_id AS "matchId",
  seq,
  cycle,
  innings,
  over,
  ball_in_over AS "ballInOver",
  over_display AS "overDisplay",
  batting_team AS "battingTeam",
  bowling_team AS "bowlingTeam",
  batter,
  non_striker AS "nonStriker",
  bowler,
  runs,
  extras,
  extra_type AS "extraType",
  total_runs AS "totalRuns",
  is_legal AS "isLegal",
  is_wicket AS "isWicket",
  wicket_type AS "wicketType",
  dismissed_batter AS "dismissedBatter",
  commentary,
  ai_commentary AS "aiCommentary",
  created_at AS "createdAt"
`;

interface NewBallParams {
  matchId: string;
  seq: number;
  cycle: number;
  innings: number;
  over: number;
  ballInOver: number;
  overDisplay: string;
  battingTeam: string;
  bowlingTeam: string;
  batter: string;
  nonStriker: string;
  bowler: string;
  runs: number;
  extras: number;
  extraType: string | null;
  totalRuns: number;
  isLegal: boolean;
  isWicket: boolean;
  wicketType: string | null;
  dismissedBatter: string | null;
  commentary: string;
  aiCommentary: boolean;
}

/**
 * Idempotent single-ball insert with fresh-client retry & max(seq) check.
 * - Uses ON CONFLICT (match_id, seq) DO NOTHING RETURNING * so a unique violation
 *   on our own seq is never a failure (returns existing row instead).
 * - On transient connection error (e.g. ECONNRESET right after COMMIT), discards
 *   the broken client via client.release(err), grabs a fresh client, re-checks
 *   MAX(seq) before inserting, and returns the already-committed row if present.
 */
async function insertBallIdempotent(
  params: NewBallParams
): Promise<{ ball: BallRow; alreadyExisted: boolean; retried: boolean }> {
  const maxAttempts = 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const client = await pool.connect();
    let destroyErr: Error | undefined;
    const onClientError = (err: Error) => {
      destroyErr = err;
    };
    client.on("error", onClientError);

    try {
      // On retry after a connection drop, re-check MAX(seq) before inserting again
      if (attempt > 1) {
        const maxRes = await client.query<{ max_seq: number }>(
          `SELECT COALESCE(MAX(seq), 0)::int AS max_seq FROM balls WHERE match_id = $1`,
          [params.matchId]
        );
        const currentMaxSeq = Number(maxRes.rows[0]?.max_seq ?? 0);
        if (currentMaxSeq >= params.seq) {
          const existing = await client.query<BallRow>(
            `SELECT ${IDEMPOTENT_BALL_RETURN_COLS}
             FROM balls
             WHERE match_id = $1 AND seq = $2
             LIMIT 1`,
            [params.matchId, params.seq]
          );
          if (existing.rows[0]) {
            console.info(
              `[matchEngine:${params.matchId}] Retry confirmed seq=${params.seq} already committed; reusing existing row`
            );
            return { ball: existing.rows[0], alreadyExisted: true, retried: true };
          }
        }
      }

      const insertRes = await client.query<BallRow>(
        `INSERT INTO balls (
           match_id, seq, cycle, innings, over, ball_in_over, over_display,
           batting_team, bowling_team, batter, non_striker, bowler,
           runs, extras, extra_type, total_runs, is_legal, is_wicket,
           wicket_type, dismissed_batter, commentary, ai_commentary
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11, $12,
           $13, $14, $15, $16, $17, $18,
           $19, $20, $21, $22
         )
         ON CONFLICT (match_id, seq) DO NOTHING
         RETURNING ${IDEMPOTENT_BALL_RETURN_COLS}`,
        [
          params.matchId,
          params.seq,
          params.cycle,
          params.innings,
          params.over,
          params.ballInOver,
          params.overDisplay,
          params.battingTeam,
          params.bowlingTeam,
          params.batter,
          params.nonStriker,
          params.bowler,
          params.runs,
          params.extras,
          params.extraType,
          params.totalRuns,
          params.isLegal,
          params.isWicket,
          params.wicketType,
          params.dismissedBatter,
          params.commentary,
          params.aiCommentary,
        ]
      );

      if (insertRes.rows[0]) {
        return {
          ball: insertRes.rows[0],
          alreadyExisted: false,
          retried: attempt > 1,
        };
      }

      // Row already existed for (match_id, seq) — fetch and treat as success
      const existing = await client.query<BallRow>(
        `SELECT ${IDEMPOTENT_BALL_RETURN_COLS}
         FROM balls
         WHERE match_id = $1 AND seq = $2
         LIMIT 1`,
        [params.matchId, params.seq]
      );
      if (existing.rows[0]) {
        return {
          ball: existing.rows[0],
          alreadyExisted: true,
          retried: attempt > 1,
        };
      }

      throw new Error(
        `Ball insert returned no row and no existing row found for (${params.matchId}, ${params.seq})`
      );
    } catch (err) {
      if (isTransientDbConnectionError(err)) {
        // Discard broken connection so the next attempt gets a fresh client
        destroyErr = err instanceof Error ? err : new Error(String(err));
        if (attempt < maxAttempts) {
          console.warn(
            `[matchEngine:${params.matchId}] Connection error on seq=${params.seq} (${destroyErr.message}); discarding client and retrying on fresh connection`
          );
          continue;
        }
      }
      throw err;
    } finally {
      client.off("error", onClientError);
      client.release(destroyErr);
    }
  }

  throw new Error(`Failed to insert ball (${params.matchId}, ${params.seq})`);
}

export function withMatchLock<T>(matchId: string, fn: () => Promise<T>): Promise<T> {
  const prev = matchLocks.get(matchId) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  matchLocks.set(matchId, next);
  return next.finally(() => {
    if (matchLocks.get(matchId) === next) {
      matchLocks.delete(matchId);
    }
  });
}

async function loadMatchStateFromDb(matchId: string): Promise<CachedMatchState | null> {
  const [match] = await db
    .select()
    .from(matches)
    .where(eq(matches.id, matchId))
    .limit(1);

  if (!match) return null;

  const [cycleBalls, maxSeqRes] = await Promise.all([
    db
      .select()
      .from(balls)
      .where(and(eq(balls.matchId, matchId), eq(balls.cycle, match.currentCycle)))
      .orderBy(asc(balls.seq)),
    pool.query<{ max_seq: number }>(
      `SELECT COALESCE(MAX(seq), 0)::int AS max_seq FROM balls WHERE match_id = $1`,
      [matchId]
    ),
  ]);

  // Ensure lastSeq reflects MAX(balls.seq) across ALL cycles even if matches.last_seq lagged
  const maxBallSeq = Math.max(
    cycleBalls.length > 0 ? cycleBalls[cycleBalls.length - 1].seq : 0,
    Number(maxSeqRes.rows[0]?.max_seq ?? 0)
  );
  const maxSeq = Math.max(match.lastSeq, maxBallSeq);
  const previousCommentary =
    cycleBalls.length > 0 ? cycleBalls[cycleBalls.length - 1].commentary : null;

  const state: CachedMatchState = {
    match: { ...match, lastSeq: maxSeq },
    cycleBalls,
    lastSeq: maxSeq,
    currentCycle: match.currentCycle,
    currentInnings: match.currentInnings,
    status: match.status,
    resultText: match.resultText,
    previousCommentary,
  };
  matchStateCache.set(matchId, state);
  return state;
}

export async function warmupMatchState(matchId: string): Promise<void> {
  await loadMatchStateFromDb(matchId);
}

export function invalidateMatchState(matchId: string): void {
  matchStateCache.delete(matchId);
}

export function getCachedMatchMeta(
  matchId: string
): { id: string; lastSeq: number; currentCycle: number } | null {
  const cached = matchStateCache.get(matchId);
  if (!cached) return null;
  return {
    id: cached.match.id,
    lastSeq: cached.lastSeq,
    currentCycle: cached.currentCycle,
  };
}

export async function getMatchScoreboard(matchId: string): Promise<{
  match: MatchRow;
  scoreboard: Scoreboard;
} | null> {
  const cached = matchStateCache.get(matchId);
  if (cached) {
    return {
      match: {
        ...cached.match,
        currentCycle: cached.currentCycle,
        currentInnings: cached.currentInnings,
        lastSeq: cached.lastSeq,
        status: cached.status,
        resultText: cached.resultText,
      },
      scoreboard: buildScoreboard(
        {
          ...cached.match,
          currentCycle: cached.currentCycle,
          currentInnings: cached.currentInnings,
          lastSeq: cached.lastSeq,
          status: cached.status,
          resultText: cached.resultText,
        },
        cached.cycleBalls
      ),
    };
  }

  const loaded = await loadMatchStateFromDb(matchId);
  if (!loaded) return null;

  return {
    match: loaded.match,
    scoreboard: buildScoreboard(loaded.match, loaded.cycleBalls),
  };
}

export interface BowlResult {
  ball: BallRow;
  scoreboard: Scoreboard;
  settledPredictions: number;
}

function isTransientDbConnectionError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const code = e.code ?? e.cause?.code ?? "";
  const msg = `${e.message ?? ""} ${e.cause?.message ?? ""}`;
  return (
    ["ECONNRESET", "ETIMEDOUT", "EPIPE", "57P01", "08006", "08003", "08001"].includes(
      code
    ) ||
    /Connection terminated|ECONNRESET|ETIMEDOUT|Client has encountered a connection error|socket hang up/i.test(
      msg
    )
  );
}

export async function bowlNextBall(
  matchId: string,
  forcedOutcome?: DeliveryOutcome
): Promise<BowlResult> {
  return withMatchLock(matchId, async () => {
    return await bowlNextBallFast(matchId, forcedOutcome);
  });
}

async function bowlNextBallFast(
  matchId: string,
  forcedOutcome?: DeliveryOutcome
): Promise<BowlResult> {
  const totalStart = performance.now();

  let state = matchStateCache.get(matchId);
  if (!state) {
    const loaded = await loadMatchStateFromDb(matchId);
    if (!loaded) {
      throw new Error(`Match '${matchId}' not found`);
    }
    state = loaded;
  }

  let activeCycle = state.currentCycle;
  let activeInnings = state.currentInnings;
  let resultText = state.resultText;
  let cycleBalls = state.cycleBalls;
  let rolledOverCycle = false;
  let rolledOverInnings = false;

  // If previous match cycle completed, start a fresh cycle in memory while keeping
  // seq strictly monotonically increasing forever!
  if (state.status === "completed") {
    activeCycle += 1;
    activeInnings = 1;
    resultText = null;
    cycleBalls = [];
    rolledOverCycle = true;
    inningsSummariesByMatch.delete(matchId);
  }

  const match = state.match;
  const maxLegalBalls = match.oversPerInnings * 6;
  const inn1Balls = cycleBalls.filter((b) => b.innings === 1);
  const inn2Balls = cycleBalls.filter((b) => b.innings === 2);

  const inn1Score = inn1Balls.reduce((sum, b) => sum + b.totalRuns, 0);
  const inn1Legal = inn1Balls.filter((b) => b.isLegal).length;
  const inn1Wickets = inn1Balls.filter((b) => b.isWicket).length;

  // Transition from innings 1 -> innings 2 automatically once innings 1 ends
  if (activeInnings === 1 && (inn1Legal >= maxLegalBalls || inn1Wickets >= 10)) {
    activeInnings = 2;
  }

  const currentInnBalls = activeInnings === 1 ? inn1Balls : inn2Balls;
  const crease = deriveCreaseState(match, activeInnings, currentInnBalls);

  const target = activeInnings === 2 ? inn1Score + 1 : null;
  const currentInnRuns = currentInnBalls.reduce((sum, b) => sum + b.totalRuns, 0);
  const ballsRemaining = maxLegalBalls - crease.legalBalls;
  const requiredRate =
    target !== null && ballsRemaining > 0
      ? ((target - currentInnRuns) * 6) / ballsRemaining
      : null;

  const outcome =
    forcedOutcome ??
    pickWeightedOutcome(
      crease.currentOver,
      match.oversPerInnings,
      crease.wickets,
      activeInnings === 2,
      requiredRate
    );

  let runs = 0;
  let extras = 0;
  let extraType: string | null = null;
  let isLegal = true;
  let isWicket = false;
  let wicketType: string | null = null;
  let dismissedBatter: string | null = null;

  switch (outcome.kind) {
    case "runs":
      runs = outcome.runs;
      break;
    case "wicket":
      isWicket = true;
      wicketType = outcome.wicketType;
      dismissedBatter = crease.striker;
      break;
    case "wide":
      extras = outcome.extraRuns;
      extraType = "wide";
      isLegal = false;
      break;
    case "noball":
      runs = outcome.batRuns;
      extras = 1;
      extraType = "noball";
      isLegal = false;
      break;
    case "bye":
      extras = outcome.runs;
      extraType = "bye";
      break;
    case "legbye":
      extras = outcome.runs;
      extraType = "legbye";
      break;
  }

  const totalRuns = runs + extras;
  const newLegalBalls = crease.legalBalls + (isLegal ? 1 : 0);
  const ballInOver = isLegal
    ? ((newLegalBalls - 1) % 6) + 1
    : crease.legalBalls % 6;
  const overDisplay = formatOvers(newLegalBalls);
  const nextSeq = state.lastSeq + 1;
  const commentary = buildQuickCommentary(
    matchId,
    crease.striker,
    crease.bowler,
    outcome,
    state.previousCommentary
  );

  // CRITICAL PATH: ONE idempotent INSERT for the ball row (handles ECONNRESET after COMMIT cleanly)
  const dbStart = performance.now();
  const { ball: insertedBall, alreadyExisted, retried } = await insertBallIdempotent({
    matchId,
    seq: nextSeq,
    cycle: activeCycle,
    innings: activeInnings,
    over: crease.currentOver,
    ballInOver,
    overDisplay,
    battingTeam: crease.battingTeam,
    bowlingTeam: crease.bowlingTeam,
    batter: crease.striker,
    nonStriker: crease.nonStriker,
    bowler: crease.bowler,
    runs,
    extras,
    extraType,
    totalRuns,
    isLegal,
    isWicket,
    wicketType,
    dismissedBatter,
    commentary,
    aiCommentary: false,
  });
  const dbMs = Math.round(performance.now() - dbStart);

  // Update in-memory match state EXACTLY ONCE per seq
  const alreadyInMemory = cycleBalls.some((b) => b.seq === insertedBall.seq);
  const cycleBallsAfter = alreadyInMemory
    ? cycleBalls
    : [...cycleBalls, insertedBall];
  let nextStatus = "live";
  let nextInnings = activeInnings;
  const updatedInnRuns = currentInnRuns + totalRuns;
  const updatedInnWickets = crease.wickets + (isWicket ? 1 : 0);

  if (activeInnings === 1) {
    if (newLegalBalls >= maxLegalBalls || updatedInnWickets >= 10) {
      nextInnings = 2;
      rolledOverInnings = true;
      resultText = computeChaseResultText({
        teamA: match.teamA,
        teamB: match.teamB,
        inn1Runs: updatedInnRuns,
        inn2Runs: 0,
        inn2Wickets: 0,
        inn2LegalBalls: 0,
        oversPerInnings: match.oversPerInnings,
      }).resultText;
    } else {
      resultText = null;
    }
  } else if (activeInnings === 2) {
    const chase = computeChaseResultText({
      teamA: match.teamA,
      teamB: match.teamB,
      inn1Runs: inn1Score,
      inn2Runs: updatedInnRuns,
      inn2Wickets: updatedInnWickets,
      inn2LegalBalls: newLegalBalls,
      oversPerInnings: match.oversPerInnings,
    });
    nextStatus = chase.status;
    resultText = chase.resultText;
  }

  const updatedMatchSnapshot: MatchRow = {
    ...match,
    currentCycle: activeCycle,
    currentInnings: nextInnings,
    lastSeq: insertedBall.seq,
    status: nextStatus,
    resultText,
    updatedAt: new Date(),
  };

  matchStateCache.set(matchId, {
    match: updatedMatchSnapshot,
    cycleBalls: cycleBallsAfter,
    lastSeq: Math.max(state.lastSeq, insertedBall.seq),
    currentCycle: activeCycle,
    currentInnings: nextInnings,
    status: nextStatus,
    resultText,
    previousCommentary: insertedBall.commentary,
  });

  const scoreboard = buildScoreboard(updatedMatchSnapshot, cycleBallsAfter);

  // Broadcast EXACTLY ONCE per seq even across retries
  const broadcastStart = performance.now();
  const prevBroadcastSeq = lastBroadcastSeqByMatch.get(matchId) ?? 0;
  if (insertedBall.seq > prevBroadcastSeq) {
    wsHub.broadcastBall(matchId, insertedBall, scoreboard);
    lastBroadcastSeqByMatch.set(matchId, insertedBall.seq);
  }
  const broadcastMs = Math.round(performance.now() - broadcastStart);
  const totalMs = Math.round(performance.now() - totalStart);

  const flags = `${retried ? " [RETRIED]" : ""}${alreadyExisted ? " [IDEMPOTENT-HIT]" : ""}`;
  const timingMsg = `[ball:${matchId}] seq=${insertedBall.seq} ov=${overDisplay} db=${dbMs}ms broadcast=${broadcastMs}ms total=${totalMs}ms${flags}`;
  if (totalMs > 1500) {
    console.warn(`${timingMsg} [SLOW >1500ms]`);
  } else {
    console.log(timingMsg);
  }

  // ASYNC OFF-CRITICAL-PATH WORK (runs after broadcast, never delays next tick):
  // 1) Persist matches metadata row sequentially (guarded by last_seq < nextSeq)
  enqueueMatchRowUpdate(matchId, {
    currentCycle: activeCycle,
    currentInnings: nextInnings,
    lastSeq: nextSeq,
    status: nextStatus,
    resultText,
  });

  // 2) Over-end prediction settlement
  const overCompleted = isLegal && newLegalBalls % 6 === 0;
  if (overCompleted) {
    const completedOver = crease.currentOver;
    const overRuns = cycleBallsAfter
      .filter((b) => b.innings === activeInnings && b.over === completedOver)
      .reduce((sum, b) => sum + b.totalRuns, 0);
    void settleOverPredictionsAsync(
      matchId,
      activeCycle,
      activeInnings,
      completedOver,
      overRuns
    );
  }

  // 3) Reconcile any unsettled predictions on innings/cycle rollover or match completion
  if (rolledOverCycle || rolledOverInnings || nextStatus === "completed") {
    void reconcileUnsettledPredictions(matchId)
      .then((res) => {
        if (res.settled + res.voided > 0) {
          wsHub.broadcastLeaderboardUpdated(matchId);
        }
      })
      .catch((err) => {
        console.error(`[predictions:${matchId}] Background reconcile error:`, err);
      });
  }

  // 4) Asynchronous AI commentary enrichment (ONLY when at least 1 WS viewer is watching)
  if (wsHub.getClientCount(matchId) > 0) {
    void enrichBallCommentaryAsync(insertedBall, scoreboard);
  }

  // 5) G2: Generate & broadcast AI innings summary with 3 highlights when an innings ends
  if (rolledOverInnings) {
    const inn1SummaryBalls = cycleBallsAfter.filter((b) => b.innings === 1);
    void generateAndBroadcastInningsSummaryAsync(
      updatedMatchSnapshot,
      scoreboard.innings1,
      inn1SummaryBalls
    );
  } else if (nextStatus === "completed" && scoreboard.innings2) {
    const inn2SummaryBalls = cycleBallsAfter.filter((b) => b.innings === 2);
    void generateAndBroadcastInningsSummaryAsync(
      updatedMatchSnapshot,
      scoreboard.innings2,
      inn2SummaryBalls
    );
  }

  return {
    ball: insertedBall,
    scoreboard,
    settledPredictions: 0,
  };
}

function enqueueMatchRowUpdate(
  matchId: string,
  patch: {
    currentCycle: number;
    currentInnings: number;
    lastSeq: number;
    status: string;
    resultText: string | null;
  }
): void {
  const prev = persistQueues.get(matchId) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      await db
        .update(matches)
        .set({
          currentCycle: patch.currentCycle,
          currentInnings: patch.currentInnings,
          lastSeq: patch.lastSeq,
          status: patch.status,
          resultText: patch.resultText,
          updatedAt: new Date(),
        })
        .where(and(eq(matches.id, matchId), sql`${matches.lastSeq} < ${patch.lastSeq}`));
    })
    .catch((err) => {
      console.error(
        `[matchEngine:${matchId}] Background matches row update failed for seq=${patch.lastSeq}:`,
        err instanceof Error ? err.message : err
      );
    });
  persistQueues.set(matchId, next);
}

async function settleOverPredictionsAsync(
  matchId: string,
  cycle: number,
  innings: number,
  completedOver: number,
  overRuns: number
): Promise<void> {
  try {
    const actualBucket = computeBucket(overRuns);
    const pending = await db
      .select()
      .from(predictions)
      .where(
        and(
          eq(predictions.matchId, matchId),
          eq(predictions.cycle, cycle),
          eq(predictions.innings, innings),
          eq(predictions.over, completedOver),
          eq(predictions.status, "pending")
        )
      );

    if (pending.length === 0) return;

    const now = new Date();
    await Promise.all(
      pending.map((pred) => {
        const pointsAwarded = computePredictionPoints(
          pred.bucket as PredictionBucket,
          actualBucket
        );
        const status =
          pointsAwarded === 10
            ? "won"
            : pointsAwarded === 3
            ? "partial"
            : "lost";
        return db
          .update(predictions)
          .set({
            status,
            actualRuns: overRuns,
            actualBucket,
            pointsAwarded,
            settledAt: now,
          })
          .where(eq(predictions.id, pred.id));
      })
    );

    wsHub.broadcastLeaderboardUpdated(matchId);
  } catch (err) {
    console.error(
      `[predictions:${matchId}] Async over settlement failed (cycle=${cycle} inn=${innings} ov=${completedOver}):`,
      err instanceof Error ? err.message : err
    );
  }
}

/**
 * Settle or void any prediction whose over is already finished (e.g. from earlier
 * cycles, passed innings, completed cycles, or already-finished overs).
 * Scores from stored balls if a full 6-legal-ball over exists; otherwise marks "void"
 * with 0 points so stale "pending" rows never linger.
 */
export async function reconcileUnsettledPredictions(matchId?: string): Promise<{
  settled: number;
  voided: number;
}> {
  const pendingRows = await db
    .select()
    .from(predictions)
    .where(
      matchId
        ? and(
            eq(predictions.matchId, matchId),
            inArray(predictions.status, ["pending", "late"])
          )
        : inArray(predictions.status, ["pending", "late"])
    );

  if (pendingRows.length === 0) {
    return { settled: 0, voided: 0 };
  }

  const matchIds = Array.from(new Set(pendingRows.map((p) => p.matchId)));
  const matchRows = await db
    .select()
    .from(matches)
    .where(inArray(matches.id, matchIds));
  const matchById = new Map(matchRows.map((m) => [m.id, m]));

  const now = new Date();
  let settled = 0;
  let voided = 0;

  for (const pred of pendingRows) {
    const match = matchById.get(pred.matchId);
    if (!match) continue;

    // Legacy "late" rows are always voided
    if (pred.status === "late") {
      await db
        .update(predictions)
        .set({ status: "void", pointsAwarded: 0, settledAt: now })
        .where(eq(predictions.id, pred.id));
      voided += 1;
      continue;
    }

    const overBalls = await db
      .select({ totalRuns: balls.totalRuns, isLegal: balls.isLegal })
      .from(balls)
      .where(
        and(
          eq(balls.matchId, pred.matchId),
          eq(balls.cycle, pred.cycle),
          eq(balls.innings, pred.innings),
          eq(balls.over, pred.over)
        )
      );

    const legalCount = overBalls.filter((b) => b.isLegal).length;
    const overIsComplete = legalCount >= 6;
    const cycleFinished =
      pred.cycle < match.currentCycle ||
      (pred.cycle === match.currentCycle && match.status === "completed");
    const inningsPassed =
      pred.cycle === match.currentCycle && pred.innings < match.currentInnings;

    // Still pending / not finished yet
    if (!overIsComplete && !cycleFinished && !inningsPassed) {
      continue;
    }

    if (overIsComplete) {
      const overRuns = overBalls.reduce((sum, b) => sum + b.totalRuns, 0);
      const actualBucket = computeBucket(overRuns);
      const pointsAwarded = computePredictionPoints(
        pred.bucket as PredictionBucket,
        actualBucket
      );
      const status =
        pointsAwarded === 10
          ? "won"
          : pointsAwarded === 3
          ? "partial"
          : "lost";

      await db
        .update(predictions)
        .set({
          status,
          actualRuns: overRuns,
          actualBucket,
          pointsAwarded,
          settledAt: now,
        })
        .where(eq(predictions.id, pred.id));
      settled += 1;
    } else {
      await db
        .update(predictions)
        .set({
          status: "void",
          actualRuns: null,
          actualBucket: null,
          pointsAwarded: 0,
          settledAt: now,
        })
        .where(eq(predictions.id, pred.id));
      voided += 1;
    }
  }

  if (settled > 0 || voided > 0) {
    console.log(
      `[predictions] Reconciled unsettled predictions${matchId ? ` for '${matchId}'` : ""}: ${settled} settled, ${voided} voided`
    );
  }

  return { settled, voided };
}

async function enrichBallCommentaryAsync(
  ball: BallRow,
  scoreboard: Scoreboard
): Promise<void> {
  try {
    const aiText = await generateBallCommentary(ball, scoreboard);
    if (!aiText) return;

    await db
      .update(balls)
      .set({ commentary: aiText, aiCommentary: true })
      .where(eq(balls.id, ball.id));

    // Keep in-memory scoreboard cache in sync so GET /api/matches/:id and /ask reflect AI commentary
    const cached = matchStateCache.get(ball.matchId);
    if (cached && cached.currentCycle === ball.cycle) {
      const idx = cached.cycleBalls.findIndex((b) => b.id === ball.id);
      if (idx !== -1) {
        cached.cycleBalls[idx] = {
          ...cached.cycleBalls[idx],
          commentary: aiText,
          aiCommentary: true,
        };
        if (idx === cached.cycleBalls.length - 1) {
          cached.previousCommentary = aiText;
        }
      }
    }

    wsHub.broadcastCommentaryUpdate(ball.matchId, ball.seq, aiText);
  } catch {
    // Non-fatal: ball was already stored and broadcast with quick commentary
  }
}

async function generateAndBroadcastInningsSummaryAsync(
  match: MatchRow,
  inn: Scoreboard["innings1"],
  inningsBalls: BallRow[]
): Promise<void> {
  try {
    const summary = await generateInningsSummary(match, inn, inningsBalls);
    const existing = inningsSummariesByMatch.get(match.id) ?? [];
    const filtered = existing.filter(
      (s) => !(s.cycle === summary.cycle && s.innings === summary.innings)
    );
    inningsSummariesByMatch.set(match.id, [...filtered, summary]);
    wsHub.broadcastInningsSummary(match.id, summary);
  } catch (err) {
    console.warn(
      `[innings-summary:${match.id}] Failed to generate summary:`,
      err instanceof Error ? err.message : err
    );
  }
}
