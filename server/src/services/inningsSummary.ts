import type { BallRow, MatchRow } from "../db/schema.js";
import { validateAskPhrasing } from "./askValidator.js";
import { formatOvers, type InningsSummary } from "./scoring.js";

export interface InningsHighlightSummary {
  matchId: string;
  cycle: number;
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
  headline: string;
  highlights: [string, string, string];
  source: "gemini" | "live-stats";
  createdAt: string;
}

export function buildDeterministicInningsSummary(
  match: MatchRow,
  inn: InningsSummary,
  inningsBalls: BallRow[]
): InningsHighlightSummary {
  const headline = `${inn.battingTeam} posted ${inn.runs}/${inn.wickets} in ${inn.overs} overs (RR ${inn.runRate.toFixed(2)}) against ${inn.bowlingTeam}.`;

  // Highlight 1: top batter
  const sortedBatters = [...inn.batters].sort(
    (a, b) => b.runs - a.runs || a.balls - b.balls
  );
  const topBatter = sortedBatters[0];
  const h1 = topBatter
    ? `${topBatter.name} led the batting with ${topBatter.runs} runs off ${topBatter.balls} ball${topBatter.balls === 1 ? "" : "s"} (${topBatter.fours}x4, ${topBatter.sixes}x6, SR ${topBatter.strikeRate}).`
    : `${inn.battingTeam} finished at ${inn.runs}/${inn.wickets} in ${formatOvers(inn.legalBalls)} overs.`;

  // Highlight 2: top bowler or extras summary
  const sortedBowlers = [...inn.bowlers].sort(
    (a, b) => b.wickets - a.wickets || a.economy - b.economy || a.runs - b.runs
  );
  const topBowler = sortedBowlers[0];
  const h2 =
    topBowler && topBowler.wickets > 0
      ? `${topBowler.name} topped the bowling for ${inn.bowlingTeam} with ${topBowler.wickets}/${topBowler.runs} in ${topBowler.overs} overs (Econ ${topBowler.economy}).`
      : `${inn.battingTeam} conceded ${inn.wickets} wicket${inn.wickets === 1 ? "" : "s"} with ${inn.extras.total} extra${inn.extras.total === 1 ? "" : "s"} in the innings.`;

  // Highlight 3: biggest over by total runs
  const runsByOver = new Map<number, number>();
  for (const b of inningsBalls) {
    runsByOver.set(b.over, (runsByOver.get(b.over) ?? 0) + b.totalRuns);
  }
  let bestOver: number | null = null;
  let bestOverRuns = -1;
  for (const [over, overRuns] of runsByOver.entries()) {
    if (overRuns > bestOverRuns) {
      bestOver = over;
      bestOverRuns = overRuns;
    }
  }
  const h3 =
    bestOver !== null
      ? `Highest-scoring over was Over ${bestOver} with ${bestOverRuns} run${bestOverRuns === 1 ? "" : "s"}; total boundaries: ${inn.fours} four${inn.fours === 1 ? "" : "s"} and ${inn.sixes} six${inn.sixes === 1 ? "" : "es"}.`
      : `Innings boundary tally: ${inn.fours} four${inn.fours === 1 ? "" : "s"} and ${inn.sixes} six${inn.sixes === 1 ? "" : "es"}.`;

  return {
    matchId: match.id,
    cycle: match.currentCycle,
    innings: inn.innings,
    battingTeam: inn.battingTeam,
    bowlingTeam: inn.bowlingTeam,
    runs: inn.runs,
    wickets: inn.wickets,
    overs: inn.overs,
    runRate: inn.runRate,
    headline,
    highlights: [h1, h2, h3],
    source: "live-stats",
    createdAt: new Date().toISOString(),
  };
}

export function validateInningsSummaryJson(
  rawText: string,
  factSummary: InningsHighlightSummary
): { headline: string; highlights: [string, string, string] } | null {
  const cleaned = rawText
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```$/i, "")
    .trim();

  let parsed: { headline?: unknown; highlights?: unknown };
  try {
    parsed = JSON.parse(cleaned) as { headline?: unknown; highlights?: unknown };
  } catch {
    return null;
  }

  if (typeof parsed.headline !== "string" || !parsed.headline.trim()) {
    return null;
  }
  if (!Array.isArray(parsed.highlights) || parsed.highlights.length !== 3) {
    return null;
  }

  const hList = parsed.highlights.map((h) =>
    typeof h === "string" ? h.replace(/\s+/g, " ").trim() : ""
  );
  if (hList.some((h) => !h)) {
    return null;
  }

  const headline = parsed.headline.replace(/\s+/g, " ").trim();
  const factCorpus = [factSummary.headline, ...factSummary.highlights].join(" ");
  const allCheck = validateAskPhrasing([headline, ...hList].join(" "), factCorpus);
  if (!allCheck.valid) {
    return null;
  }

  return {
    headline,
    highlights: [hList[0], hList[1], hList[2]],
  };
}
