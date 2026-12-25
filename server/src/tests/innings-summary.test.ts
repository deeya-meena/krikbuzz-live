import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildDeterministicInningsSummary,
  validateInningsSummaryJson,
} from "../services/inningsSummary.js";
import { buildScoreboard } from "../services/scoring.js";
import type { BallRow, MatchRow } from "../db/schema.js";

function makeMatch(): MatchRow {
  return {
    id: "demo",
    title: "India vs Australia",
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
    lastSeq: 6,
    resultText: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function makeBall(seq: number, overrides: Partial<BallRow> = {}): BallRow {
  const runs = overrides.runs ?? 0;
  const extras = overrides.extras ?? 0;
  return {
    id: seq,
    matchId: "demo",
    seq,
    cycle: 1,
    innings: 1,
    over: 1,
    ballInOver: seq,
    overDisplay: `0.${seq}`,
    battingTeam: "India",
    bowlingTeam: "Australia",
    batter: "Rohit Sharma",
    nonStriker: "Yashasvi Jaiswal",
    bowler: "Mitchell Starc",
    runs,
    extras,
    extraType: null,
    totalRuns: runs + extras,
    isLegal: true,
    isWicket: false,
    wicketType: null,
    dismissedBatter: null,
    commentary: "test",
    aiCommentary: false,
    createdAt: new Date(),
    ...overrides,
  };
}

describe("buildDeterministicInningsSummary", () => {
  it("produces a headline and exactly 3 grounded highlights", () => {
    const match = makeMatch();
    const innBalls = [
      makeBall(1, { runs: 4, totalRuns: 4, over: 1 }),
      makeBall(2, { runs: 6, totalRuns: 6, over: 1 }),
      makeBall(3, { isWicket: true, wicketType: "bowled", dismissedBatter: "Rohit Sharma", over: 1 }),
      makeBall(4, { batter: "Virat Kohli", runs: 2, totalRuns: 2, over: 2 }),
      makeBall(5, { batter: "Virat Kohli", runs: 1, totalRuns: 1, over: 2 }),
      makeBall(6, { batter: "Virat Kohli", runs: 0, totalRuns: 0, over: 2 }),
    ];
    const sb = buildScoreboard(match, innBalls);
    const summary = buildDeterministicInningsSummary(match, sb.innings1, innBalls);

    assert.equal(summary.innings, 1);
    assert.equal(summary.runs, 13);
    assert.equal(summary.wickets, 1);
    assert.equal(summary.source, "live-stats");
    assert.equal(summary.highlights.length, 3);
    assert.match(summary.highlights[0], /Rohit Sharma/);
    assert.match(summary.highlights[1], /Mitchell Starc/);
    assert.match(summary.highlights[2], /Over 1/);
  });
});

describe("validateInningsSummaryJson", () => {
  const match = makeMatch();
  const innBalls = [
    makeBall(1, { runs: 6, totalRuns: 6, over: 1 }),
    makeBall(2, { runs: 4, totalRuns: 4, over: 1 }),
    makeBall(3, { isWicket: true, wicketType: "caught", dismissedBatter: "Rohit Sharma", over: 1 }),
  ];
  const fact = buildDeterministicInningsSummary(
    match,
    buildScoreboard(match, innBalls).innings1,
    innBalls
  );

  it("accepts valid JSON with 3 highlights preserving fact numbers", () => {
    const raw = JSON.stringify({
      headline: `India finished at 10/1 in 0.3 overs.`,
      highlights: [
        "Rohit Sharma scored 10 runs off 3 balls.",
        "Mitchell Starc took 1/10 in 0.3 overs.",
        "Over 1 delivered 10 runs with 1 four and 1 six.",
      ],
    });
    const parsed = validateInningsSummaryJson(raw, fact);
    assert.ok(parsed);
    assert.equal(parsed!.highlights.length, 3);
  });

  it("rejects invented numbers", () => {
    const raw = JSON.stringify({
      headline: "India posted 99/1 in 0.3 overs.",
      highlights: ["A 10", "B 1", "C 0"],
    });
    assert.equal(validateInningsSummaryJson(raw, fact), null);
  });

  it("rejects summaries without exactly 3 highlights", () => {
    const raw = JSON.stringify({
      headline: "India posted 10/1.",
      highlights: ["Only one", "Only two"],
    });
    assert.equal(validateInningsSummaryJson(raw, fact), null);
  });

  it("rejects malformed JSON", () => {
    assert.equal(validateInningsSummaryJson("not json", fact), null);
  });
});
