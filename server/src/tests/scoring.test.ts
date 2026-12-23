import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildScoreboard,
  computeBucket,
  computePredictionPoints,
  computeRunRate,
  formatOvers,
} from "../services/scoring.js";
import type { BallRow, MatchRow } from "../db/schema.js";

function makeMatch(overrides: Partial<MatchRow> = {}): MatchRow {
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
    lastSeq: 0,
    resultText: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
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
    ballInOver: 1,
    overDisplay: "0.1",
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

describe("formatOvers", () => {
  it("converts legal ball counts to cricket overs notation", () => {
    assert.equal(formatOvers(0), "0.0");
    assert.equal(formatOvers(1), "0.1");
    assert.equal(formatOvers(5), "0.5");
    assert.equal(formatOvers(6), "1.0");
    assert.equal(formatOvers(7), "1.1");
    assert.equal(formatOvers(21), "3.3");
    assert.equal(formatOvers(36), "6.0");
  });
});

describe("computeRunRate", () => {
  it("returns 0 when no legal balls have been bowled", () => {
    assert.equal(computeRunRate(0, 0), 0);
    assert.equal(computeRunRate(5, 0), 0);
  });

  it("computes runs per over rounded to two decimals", () => {
    assert.equal(computeRunRate(12, 6), 12);
    assert.equal(computeRunRate(10, 6), 10);
    assert.equal(computeRunRate(38, 21), 10.86);
    assert.equal(computeRunRate(1, 3), 2);
  });
});

describe("prediction scoring", () => {
  it("maps run totals into the exact buckets", () => {
    assert.equal(computeBucket(0), "0-5");
    assert.equal(computeBucket(5), "0-5");
    assert.equal(computeBucket(6), "6-10");
    assert.equal(computeBucket(10), "6-10");
    assert.equal(computeBucket(11), "11+");
    assert.equal(computeBucket(24), "11+");
  });

  it("awards 10 for exact, 3 for adjacent, and 0 for opposite buckets", () => {
    assert.equal(computePredictionPoints("0-5", "0-5"), 10);
    assert.equal(computePredictionPoints("6-10", "6-10"), 10);
    assert.equal(computePredictionPoints("11+", "11+"), 10);

    assert.equal(computePredictionPoints("0-5", "6-10"), 3);
    assert.equal(computePredictionPoints("6-10", "0-5"), 3);
    assert.equal(computePredictionPoints("6-10", "11+"), 3);
    assert.equal(computePredictionPoints("11+", "6-10"), 3);

    assert.equal(computePredictionPoints("0-5", "11+"), 0);
    assert.equal(computePredictionPoints("11+", "0-5"), 0);
  });
});

describe("buildScoreboard", () => {
  it("excludes wides and no-balls from legalBalls while charging runs and extras accurately", () => {
    const balls: BallRow[] = [
      // Wide (1 extra, illegal, not a ball faced)
      makeBall(1, { extras: 1, extraType: "wide", totalRuns: 1, isLegal: false }),
      // No-ball + 4 bat runs (illegal, DOES count as ball faced)
      makeBall(2, {
        runs: 4,
        extras: 1,
        extraType: "noball",
        totalRuns: 5,
        isLegal: false,
      }),
      // Legal 2 runs
      makeBall(3, { runs: 2, totalRuns: 2, isLegal: true }),
      // Bye (1 extra, legal, not charged to bowler)
      makeBall(4, { extras: 1, extraType: "bye", totalRuns: 1, isLegal: true }),
      // Leg-bye (2 extras, legal, not charged to bowler)
      makeBall(5, {
        extras: 2,
        extraType: "legbye",
        totalRuns: 2,
        isLegal: true,
      }),
      // Run out wicket (does not credit bowler wicket)
      makeBall(6, {
        isWicket: true,
        wicketType: "run out",
        dismissedBatter: "Yashasvi Jaiswal",
        isLegal: true,
      }),
    ];

    const sb = buildScoreboard(makeMatch({ lastSeq: 6 }), balls);

    assert.equal(sb.runs, 11);
    assert.equal(sb.wickets, 1);
    assert.equal(sb.legalBalls, 4);
    assert.equal(sb.overs, "0.4");
    assert.equal(sb.runRate, 16.5);
    assert.deepEqual(sb.innings1.extras, {
      total: 5,
      wides: 1,
      noBalls: 1,
      byes: 1,
      legByes: 2,
    });
    assert.equal(sb.innings1.fours, 1);
    assert.equal(sb.innings1.sixes, 0);

    const rohit = sb.innings1.batters.find((b) => b.name === "Rohit Sharma")!;
    assert.equal(rohit.runs, 6);
    assert.equal(rohit.balls, 5); // wide excluded, no-ball included
    assert.equal(rohit.fours, 1);
    assert.equal(rohit.strikeRate, 120);
    assert.equal(rohit.isOut, false);

    const jaiswal = sb.innings1.batters.find((b) => b.name === "Yashasvi Jaiswal")!;
    assert.equal(jaiswal.isOut, true);
    assert.equal(jaiswal.dismissal, "run out");

    const starc = sb.innings1.bowlers.find((b) => b.name === "Mitchell Starc")!;
    assert.equal(starc.legalBalls, 4);
    assert.equal(starc.overs, "0.4");
    assert.equal(starc.runs, 8); // wide(1) + nb+4(5) + 2 = 8; bye(1) + legbye(2) excluded
    assert.equal(starc.wickets, 0); // run out excluded
    assert.equal(starc.wides, 1);
    assert.equal(starc.noBalls, 1);
    assert.equal(starc.economy, 12);

    // Partnership resets on the latest ball (run out wicket)
    assert.equal(sb.partnershipRuns, 0);
    assert.equal(sb.partnershipBalls, 0);
  });

  it("tracks partnership runs and legal balls since last wicket", () => {
    const balls: BallRow[] = [
      makeBall(1, { runs: 4, totalRuns: 4 }),
      makeBall(2, { isWicket: true, wicketType: "bowled", dismissedBatter: "Rohit Sharma" }),
      makeBall(3, { batter: "Virat Kohli", runs: 1, totalRuns: 1 }),
      makeBall(4, { batter: "Virat Kohli", extras: 1, extraType: "wide", totalRuns: 1, isLegal: false }),
      makeBall(5, { batter: "Virat Kohli", runs: 6, totalRuns: 6 }),
    ];

    const sb = buildScoreboard(makeMatch({ lastSeq: 5 }), balls);
    assert.equal(sb.partnershipRuns, 8);
    assert.equal(sb.partnershipBalls, 2);
    assert.equal(sb.currentStriker, "Virat Kohli");
    assert.equal(sb.recentBalls[0].seq, 5);
  });

  it("sorts out-of-order balls by seq and computes requiredRunRate in innings 2", () => {
    const balls: BallRow[] = [
      makeBall(3, { innings: 2, battingTeam: "Australia", bowlingTeam: "India", runs: 2 }),
      makeBall(1, { innings: 1, runs: 6 }),
      makeBall(2, { innings: 1, runs: 4 }),
    ];
    const sb = buildScoreboard(makeMatch({ currentInnings: 2, lastSeq: 3 }), balls);
    assert.equal(sb.innings1.runs, 10);
    assert.equal(sb.target, 11);
    assert.equal(sb.runs, 2);
    assert.equal(sb.runsNeeded, 9);
    assert.equal(sb.ballsRemaining, 35);
    assert.equal(sb.requiredRunRate, computeRunRate(9, 35));
    assert.equal(sb.recentBalls[0].seq, 3);
  });
});
