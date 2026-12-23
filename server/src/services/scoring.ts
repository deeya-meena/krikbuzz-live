import type { BallRow, MatchRow } from "../db/schema.js";

export type PredictionBucket = "0-5" | "6-10" | "11+";

export interface BatterStats {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  isOut: boolean;
  dismissal?: string | null;
}

export interface BowlerStats {
  name: string;
  legalBalls: number;
  overs: string;
  runs: number;
  wickets: number;
  economy: number;
  wides: number;
  noBalls: number;
}

export interface InningsSummary {
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: {
    total: number;
    wides: number;
    noBalls: number;
    byes: number;
    legByes: number;
  };
  fours: number;
  sixes: number;
  currentOverNumber: number;
  currentOverBalls: BallRow[];
  batters: BatterStats[];
  bowlers: BowlerStats[];
}

export interface Scoreboard {
  matchId: string;
  cycle: number;
  status: string;
  currentInnings: number;
  oversPerInnings: number;
  lastSeq: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  target: number | null;
  runsNeeded: number | null;
  ballsRemaining: number | null;
  requiredRunRate: number | null;
  resultText: string | null;
  innings1: InningsSummary;
  innings2: InningsSummary | null;
  recentBalls: BallRow[];
  currentStriker: string | null;
  currentNonStriker: string | null;
  currentBowler: string | null;
  partnershipRuns: number;
  partnershipBalls: number;
}

export function formatOvers(legalBalls: number): string {
  const completed = Math.floor(legalBalls / 6);
  const rem = legalBalls % 6;
  return `${completed}.${rem}`;
}

export function computeRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

export function computeBucket(overRuns: number): PredictionBucket {
  if (overRuns <= 5) return "0-5";
  if (overRuns <= 10) return "6-10";
  return "11+";
}

const BUCKET_INDEX: Record<PredictionBucket, number> = {
  "0-5": 0,
  "6-10": 1,
  "11+": 2,
};

export function computePredictionPoints(
  predicted: PredictionBucket,
  actual: PredictionBucket
): number {
  const diff = Math.abs(BUCKET_INDEX[predicted] - BUCKET_INDEX[actual]);
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

function summarizeInnings(
  innings: number,
  battingTeam: string,
  bowlingTeam: string,
  inningsBalls: BallRow[]
): InningsSummary {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let wides = 0;
  let noBalls = 0;
  let byes = 0;
  let legByes = 0;
  let fours = 0;
  let sixes = 0;

  const batterMap = new Map<string, BatterStats>();
  const bowlerMap = new Map<string, BowlerStats>();

  const getBatter = (name: string): BatterStats => {
    let entry = batterMap.get(name);
    if (!entry) {
      entry = {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        isOut: false,
        dismissal: null,
      };
      batterMap.set(name, entry);
    }
    return entry;
  };

  const getBowler = (name: string): BowlerStats => {
    let entry = bowlerMap.get(name);
    if (!entry) {
      entry = {
        name,
        legalBalls: 0,
        overs: "0.0",
        runs: 0,
        wickets: 0,
        economy: 0,
        wides: 0,
        noBalls: 0,
      };
      bowlerMap.set(name, entry);
    }
    return entry;
  };

  for (const ball of inningsBalls) {
    runs += ball.totalRuns;
    if (ball.isWicket) wickets += 1;
    if (ball.isLegal) legalBalls += 1;

    if (ball.extraType === "wide") wides += ball.extras;
    else if (ball.extraType === "noball") noBalls += ball.extras;
    else if (ball.extraType === "bye") byes += ball.extras;
    else if (ball.extraType === "legbye") legByes += ball.extras;

    if (ball.runs === 4) fours += 1;
    if (ball.runs === 6) sixes += 1;

    const batter = getBatter(ball.batter);
    batter.runs += ball.runs;
    // Wides do not count as a ball faced by the batter; no-balls do
    if (ball.extraType !== "wide") {
      batter.balls += 1;
    }
    if (ball.runs === 4) batter.fours += 1;
    if (ball.runs === 6) batter.sixes += 1;
    batter.strikeRate =
      batter.balls > 0 ? Number(((batter.runs / batter.balls) * 100).toFixed(1)) : 0;

    if (ball.isWicket) {
      const dismissedName = ball.dismissedBatter ?? ball.batter;
      const outBatter = getBatter(dismissedName);
      outBatter.isOut = true;
      outBatter.dismissal = ball.wicketType ?? "out";
    }

    const bowler = getBowler(ball.bowler);
    if (ball.isLegal) bowler.legalBalls += 1;
    bowler.overs = formatOvers(bowler.legalBalls);
    // Byes and leg-byes are not charged to the bowler
    if (ball.extraType !== "bye" && ball.extraType !== "legbye") {
      bowler.runs += ball.totalRuns;
    }
    if (ball.extraType === "wide") bowler.wides += 1;
    if (ball.extraType === "noball") bowler.noBalls += 1;
    if (ball.isWicket && ball.wicketType !== "run out") {
      bowler.wickets += 1;
    }
    bowler.economy = computeRunRate(bowler.runs, bowler.legalBalls);
  }

  const currentOverNumber = Math.floor(legalBalls / 6) + 1;
  const activeOverForDisplay =
    inningsBalls.length > 0 && legalBalls % 6 === 0 && legalBalls > 0
      ? Math.floor(legalBalls / 6)
      : currentOverNumber;
  const currentOverBalls = inningsBalls.filter(
    (b) => b.over === activeOverForDisplay
  );

  return {
    innings,
    battingTeam,
    bowlingTeam,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: computeRunRate(runs, legalBalls),
    extras: {
      total: wides + noBalls + byes + legByes,
      wides,
      noBalls,
      byes,
      legByes,
    },
    fours,
    sixes,
    currentOverNumber: activeOverForDisplay,
    currentOverBalls,
    batters: Array.from(batterMap.values()),
    bowlers: Array.from(bowlerMap.values()),
  };
}

export interface ChaseStateInput {
  teamA: string;
  teamB: string;
  inn1Runs: number;
  inn2Runs: number;
  inn2Wickets: number;
  inn2LegalBalls: number;
  oversPerInnings: number;
}

export function computeChaseResultText(input: ChaseStateInput): {
  status: "live" | "completed";
  resultText: string;
  target: number;
  runsNeeded: number;
  ballsRemaining: number;
} {
  const {
    teamA,
    teamB,
    inn1Runs,
    inn2Runs,
    inn2Wickets,
    inn2LegalBalls,
    oversPerInnings,
  } = input;

  const target = inn1Runs + 1;
  const maxLegalBalls = oversPerInnings * 6;
  const runsNeeded = Math.max(0, target - inn2Runs);
  const ballsRemaining = Math.max(0, maxLegalBalls - inn2LegalBalls);

  if (inn2Runs >= target) {
    const wicketsLeft = Math.max(0, 10 - inn2Wickets);
    return {
      status: "completed",
      resultText: `${teamB} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? "" : "s"}`,
      target,
      runsNeeded: 0,
      ballsRemaining,
    };
  }

  if (ballsRemaining === 0 || inn2Wickets >= 10) {
    if (inn2Runs === inn1Runs) {
      return {
        status: "completed",
        resultText: `Match tied at ${inn1Runs}`,
        target,
        runsNeeded: 0,
        ballsRemaining,
      };
    }
    const margin = inn1Runs - inn2Runs;
    return {
      status: "completed",
      resultText: `${teamA} won by ${margin} run${margin === 1 ? "" : "s"}`,
      target,
      runsNeeded,
      ballsRemaining,
    };
  }

  return {
    status: "live",
    resultText: `${teamB} need ${runsNeeded} run${runsNeeded === 1 ? "" : "s"} from ${ballsRemaining} ball${ballsRemaining === 1 ? "" : "s"}`,
    target,
    runsNeeded,
    ballsRemaining,
  };
}

export function buildScoreboard(match: MatchRow, cycleBalls: BallRow[]): Scoreboard {
  const ordered = [...cycleBalls].sort((a, b) => a.seq - b.seq);
  const inn1Balls = ordered.filter((b) => b.innings === 1);
  const inn2Balls = ordered.filter((b) => b.innings === 2);

  const innings1 = summarizeInnings(1, match.teamA, match.teamB, inn1Balls);
  const hasInnings2 = inn2Balls.length > 0 || match.currentInnings === 2;
  const innings2 = hasInnings2
    ? summarizeInnings(2, match.teamB, match.teamA, inn2Balls)
    : null;

  const active = match.currentInnings === 2 && innings2 ? innings2 : innings1;
  const activeBalls = match.currentInnings === 2 ? inn2Balls : inn1Balls;

  const chase =
    hasInnings2 && innings2
      ? computeChaseResultText({
          teamA: match.teamA,
          teamB: match.teamB,
          inn1Runs: innings1.runs,
          inn2Runs: innings2.runs,
          inn2Wickets: innings2.wickets,
          inn2LegalBalls: innings2.legalBalls,
          oversPerInnings: match.oversPerInnings,
        })
      : null;

  const target = chase?.target ?? null;
  const ballsRemaining = chase?.ballsRemaining ?? null;
  const runsNeeded = chase?.runsNeeded ?? null;
  const requiredRunRate =
    chase !== null && chase.status === "live" && chase.ballsRemaining > 0
      ? computeRunRate(chase.runsNeeded, chase.ballsRemaining)
      : chase !== null && chase.runsNeeded === 0
      ? 0
      : null;
  const computedStatus = chase ? chase.status : match.status;
  const computedResultText = chase ? chase.resultText : null;

  // Partnership since last wicket in active innings
  let partnershipRuns = 0;
  let partnershipBalls = 0;
  for (let i = activeBalls.length - 1; i >= 0; i--) {
    const b = activeBalls[i];
    if (b.isWicket) break;
    partnershipRuns += b.totalRuns;
    if (b.isLegal) partnershipBalls += 1;
  }

  const latestBall = activeBalls[activeBalls.length - 1] ?? null;

  return {
    matchId: match.id,
    cycle: match.currentCycle,
    status: computedStatus,
    currentInnings: active.innings,
    oversPerInnings: match.oversPerInnings,
    lastSeq: match.lastSeq,
    battingTeam: active.battingTeam,
    bowlingTeam: active.bowlingTeam,
    runs: active.runs,
    wickets: active.wickets,
    legalBalls: active.legalBalls,
    overs: active.overs,
    runRate: active.runRate,
    target,
    runsNeeded,
    ballsRemaining,
    requiredRunRate,
    resultText: computedResultText,
    innings1,
    innings2,
    recentBalls: ordered.slice(-18).reverse(),
    currentStriker: latestBall?.batter ?? null,
    currentNonStriker: latestBall?.nonStriker ?? null,
    currentBowler: latestBall?.bowler ?? null,
    partnershipRuns,
    partnershipBalls,
  };
}
