import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildScoreboard,
  computeChaseResultText,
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
    currentInnings: 2,
    lastSeq: 57,
    resultText: "Australia need 74 runs in 6 overs",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeBall(
  seq: number,
  innings: number,
  runs: number,
  isLegal = true,
  isWicket = false
): BallRow {
  return {
    id: seq,
    matchId: "demo",
    seq,
    cycle: 1,
    innings,
    over: 1,
    ballInOver: 1,
    overDisplay: "0.1",
    battingTeam: innings === 1 ? "India" : "Australia",
    bowlingTeam: innings === 1 ? "Australia" : "India",
    batter: "Batter",
    nonStriker: "NonStriker",
    bowler: "Bowler",
    runs,
    extras: 0,
    extraType: null,
    totalRuns: runs,
    isLegal,
    isWicket,
    wicketType: isWicket ? "bowled" : null,
    dismissedBatter: isWicket ? "Batter" : null,
    commentary: "test",
    aiCommentary: false,
    createdAt: new Date(),
  };
}

describe("computeChaseResultText", () => {
  const base = {
    teamA: "India",
    teamB: "Australia",
    oversPerInnings: 6,
  };

  it("formats start of innings 2 chase", () => {
    const res = computeChaseResultText({
      ...base,
      inn1Runs: 73,
      inn2Runs: 0,
      inn2Wickets: 0,
      inn2LegalBalls: 0,
    });
    assert.equal(res.status, "live");
    assert.equal(res.target, 74);
    assert.equal(res.runsNeeded, 74);
    assert.equal(res.ballsRemaining, 36);
    assert.equal(res.resultText, "Australia need 74 runs from 36 balls");
  });

  it("formats mid-chase scenario (38/2 after 3.3 ov chasing 74)", () => {
    const res = computeChaseResultText({
      ...base,
      inn1Runs: 73,
      inn2Runs: 38,
      inn2Wickets: 2,
      inn2LegalBalls: 21,
    });
    assert.equal(res.status, "live");
    assert.equal(res.runsNeeded, 36);
    assert.equal(res.ballsRemaining, 15);
    assert.equal(res.resultText, "Australia need 36 runs from 15 balls");
  });

  it("uses singular 'run' when scores are level mid-chase", () => {
    const res = computeChaseResultText({
      ...base,
      inn1Runs: 73,
      inn2Runs: 73,
      inn2Wickets: 4,
      inn2LegalBalls: 30,
    });
    assert.equal(res.status, "live");
    assert.equal(res.runsNeeded, 1);
    assert.equal(res.ballsRemaining, 6);
    assert.equal(res.resultText, "Australia need 1 run from 6 balls");
  });

  it("uses singular 'run' and 'ball' for 1 off 1", () => {
    const res = computeChaseResultText({
      ...base,
      inn1Runs: 73,
      inn2Runs: 73,
      inn2Wickets: 9,
      inn2LegalBalls: 35,
    });
    assert.equal(res.status, "live");
    assert.equal(res.resultText, "Australia need 1 run from 1 ball");
  });

  it("detects a tie when overs are exhausted", () => {
    const res = computeChaseResultText({
      ...base,
      inn1Runs: 73,
      inn2Runs: 73,
      inn2Wickets: 5,
      inn2LegalBalls: 36,
    });
    assert.equal(res.status, "completed");
    assert.equal(res.runsNeeded, 0);
    assert.equal(res.ballsRemaining, 0);
    assert.equal(res.resultText, "Match tied at 73");
  });

  it("detects a tie when chasing team is all out", () => {
    const res = computeChaseResultText({
      ...base,
      inn1Runs: 73,
      inn2Runs: 73,
      inn2Wickets: 10,
      inn2LegalBalls: 32,
    });
    assert.equal(res.status, "completed");
    assert.equal(res.resultText, "Match tied at 73");
  });

  it("detects chasing win by multiple wickets", () => {
    const res = computeChaseResultText({
      ...base,
      inn1Runs: 73,
      inn2Runs: 76,
      inn2Wickets: 2,
      inn2LegalBalls: 31,
    });
    assert.equal(res.status, "completed");
    assert.equal(res.runsNeeded, 0);
    assert.equal(res.resultText, "Australia won by 8 wickets");
  });

  it("uses singular 'wicket' for a 1-wicket win", () => {
    const res = computeChaseResultText({
      ...base,
      inn1Runs: 73,
      inn2Runs: 74,
      inn2Wickets: 9,
      inn2LegalBalls: 36,
    });
    assert.equal(res.status, "completed");
    assert.equal(res.resultText, "Australia won by 1 wicket");
  });

  it("detects defending win by multiple runs when overs end", () => {
    const res = computeChaseResultText({
      ...base,
      inn1Runs: 73,
      inn2Runs: 61,
      inn2Wickets: 6,
      inn2LegalBalls: 36,
    });
    assert.equal(res.status, "completed");
    assert.equal(res.resultText, "India won by 12 runs");
  });

  it("uses singular 'run' for a 1-run defending win when all out", () => {
    const res = computeChaseResultText({
      ...base,
      inn1Runs: 73,
      inn2Runs: 72,
      inn2Wickets: 10,
      inn2LegalBalls: 33,
    });
    assert.equal(res.status, "completed");
    assert.equal(res.resultText, "India won by 1 run");
  });

  it("overrides stale matches.resultText dynamically in buildScoreboard", () => {
    const balls: BallRow[] = [];
    for (let i = 1; i <= 35; i++) balls.push(makeBall(i, 1, 2));
    balls.push(makeBall(36, 1, 3));
    for (let i = 1; i <= 19; i++) balls.push(makeBall(36 + i, 2, 2));
    balls.push(makeBall(56, 2, 0, true, true));
    balls.push(makeBall(57, 2, 0, true, true));

    const sb = buildScoreboard(makeMatch(), balls);
    assert.equal(sb.runs, 38);
    assert.equal(sb.wickets, 2);
    assert.equal(sb.overs, "3.3");
    assert.equal(sb.runsNeeded, 36);
    assert.equal(sb.ballsRemaining, 15);
    assert.equal(sb.status, "live");
    assert.equal(sb.resultText, "Australia need 36 runs from 15 balls");
  });
});
