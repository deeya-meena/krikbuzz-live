import assert from "node:assert/strict";
import {
  buildScoreboard,
  computeChaseResultText,
} from "../services/scoring.js";
import type { BallRow, MatchRow } from "../db/schema.js";

function testChaseStates(): void {
  const base = {
    teamA: "India",
    teamB: "Australia",
    oversPerInnings: 6,
  };

  // 1. Start of innings 2 (0 balls bowled, target 74)
  const start = computeChaseResultText({
    ...base,
    inn1Runs: 73,
    inn2Runs: 0,
    inn2Wickets: 0,
    inn2LegalBalls: 0,
  });
  assert.equal(start.status, "live");
  assert.equal(start.target, 74);
  assert.equal(start.runsNeeded, 74);
  assert.equal(start.ballsRemaining, 36);
  assert.equal(start.resultText, "Australia need 74 runs from 36 balls");

  // 2. Exact prompt scenario: 38/2 after 3.3 overs (21 legal balls) chasing 74
  const mid = computeChaseResultText({
    ...base,
    inn1Runs: 73,
    inn2Runs: 38,
    inn2Wickets: 2,
    inn2LegalBalls: 21,
  });
  assert.equal(mid.status, "live");
  assert.equal(mid.runsNeeded, 36);
  assert.equal(mid.ballsRemaining, 15);
  assert.equal(mid.resultText, "Australia need 36 runs from 15 balls");

  // 3. Exactly level scores mid-chase (73 vs 73 with 6 balls left -> need 1 run)
  const levelLive = computeChaseResultText({
    ...base,
    inn1Runs: 73,
    inn2Runs: 73,
    inn2Wickets: 4,
    inn2LegalBalls: 30,
  });
  assert.equal(levelLive.status, "live");
  assert.equal(levelLive.runsNeeded, 1);
  assert.equal(levelLive.ballsRemaining, 6);
  assert.equal(levelLive.resultText, "Australia need 1 run from 6 balls");

  // 4. Singular ball & run: 1 run from 1 ball
  const lastBall = computeChaseResultText({
    ...base,
    inn1Runs: 73,
    inn2Runs: 73,
    inn2Wickets: 9,
    inn2LegalBalls: 35,
  });
  assert.equal(lastBall.status, "live");
  assert.equal(lastBall.resultText, "Australia need 1 run from 1 ball");

  // 5. Exactly level scores after last ball (tie!)
  const tieOvers = computeChaseResultText({
    ...base,
    inn1Runs: 73,
    inn2Runs: 73,
    inn2Wickets: 5,
    inn2LegalBalls: 36,
  });
  assert.equal(tieOvers.status, "completed");
  assert.equal(tieOvers.runsNeeded, 0);
  assert.equal(tieOvers.ballsRemaining, 0);
  assert.equal(tieOvers.resultText, "Match tied at 73");

  // 6. Exactly level scores all out (tie!)
  const tieAllOut = computeChaseResultText({
    ...base,
    inn1Runs: 73,
    inn2Runs: 73,
    inn2Wickets: 10,
    inn2LegalBalls: 32,
  });
  assert.equal(tieAllOut.status, "completed");
  assert.equal(tieAllOut.resultText, "Match tied at 73");

  // 7. Chasing team wins by N wickets
  const chaseWin = computeChaseResultText({
    ...base,
    inn1Runs: 73,
    inn2Runs: 76,
    inn2Wickets: 2,
    inn2LegalBalls: 31,
  });
  assert.equal(chaseWin.status, "completed");
  assert.equal(chaseWin.runsNeeded, 0);
  assert.equal(chaseWin.resultText, "Australia won by 8 wickets");

  // 8. Chasing team wins by 1 wicket (singular)
  const chaseWin1 = computeChaseResultText({
    ...base,
    inn1Runs: 73,
    inn2Runs: 74,
    inn2Wickets: 9,
    inn2LegalBalls: 36,
  });
  assert.equal(chaseWin1.status, "completed");
  assert.equal(chaseWin1.resultText, "Australia won by 1 wicket");

  // 9. Defending team wins by N runs (overs exhausted)
  const defendWin = computeChaseResultText({
    ...base,
    inn1Runs: 73,
    inn2Runs: 61,
    inn2Wickets: 6,
    inn2LegalBalls: 36,
  });
  assert.equal(defendWin.status, "completed");
  assert.equal(defendWin.resultText, "India won by 12 runs");

  // 10. Defending team wins by 1 run (all out)
  const defendWin1 = computeChaseResultText({
    ...base,
    inn1Runs: 73,
    inn2Runs: 72,
    inn2Wickets: 10,
    inn2LegalBalls: 33,
  });
  assert.equal(defendWin1.status, "completed");
  assert.equal(defendWin1.resultText, "India won by 1 run");

  // 11. buildScoreboard overrides stale matches.resultText dynamically
  const staleMatch: MatchRow = {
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
    resultText: "Australia need 74 runs in 6 overs", // STALE DB value!
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const makeBall = (seq: number, innings: number, runs: number, isLegal = true, isWicket = false): BallRow => ({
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
  });

  // Innings 1: 36 legal balls, total 73 runs
  const balls: BallRow[] = [];
  for (let i = 1; i <= 35; i++) balls.push(makeBall(i, 1, 2));
  balls.push(makeBall(36, 1, 3));
  // Innings 2: 21 legal balls (3.3 ov), 38 runs, 2 wickets
  for (let i = 1; i <= 19; i++) balls.push(makeBall(36 + i, 2, 2));
  balls.push(makeBall(56, 2, 0, true, true));
  balls.push(makeBall(57, 2, 0, true, true));

  const sb = buildScoreboard(staleMatch, balls);
  assert.equal(sb.runs, 38);
  assert.equal(sb.wickets, 2);
  assert.equal(sb.overs, "3.3");
  assert.equal(sb.runsNeeded, 36);
  assert.equal(sb.ballsRemaining, 15);
  assert.equal(sb.status, "live");
  assert.equal(sb.resultText, "Australia need 36 runs from 15 balls");

  console.log("[PASS] start of chase:      ", start.resultText);
  console.log("[PASS] 38/2 after 3.3 ov:   ", mid.resultText);
  console.log("[PASS] level mid-chase:     ", levelLive.resultText);
  console.log("[PASS] 1 run from 1 ball:   ", lastBall.resultText);
  console.log("[PASS] tie (overs up):      ", tieOvers.resultText);
  console.log("[PASS] tie (all out):       ", tieAllOut.resultText);
  console.log("[PASS] chase won (8 wkts):  ", chaseWin.resultText);
  console.log("[PASS] chase won (1 wkt):   ", chaseWin1.resultText);
  console.log("[PASS] defend won (12 runs):", defendWin.resultText);
  console.log("[PASS] defend won (1 run):  ", defendWin1.resultText);
  console.log("[PASS] stale DB override:   ", sb.resultText);
  console.log("\nALL 11 CHASE STATE UNIT TESTS PASSED!");
}

testChaseStates();
