import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateBallCommentary } from "../services/commentaryValidator.js";
import { buildScoreboard } from "../services/scoring.js";
import type { BallRow, MatchRow } from "../db/schema.js";

function makeBall(overrides: Partial<BallRow> = {}): BallRow {
  return {
    id: 1,
    matchId: "demo",
    seq: 1,
    cycle: 1,
    innings: 1,
    over: 2,
    ballInOver: 4,
    overDisplay: "1.4",
    battingTeam: "India",
    bowlingTeam: "Australia",
    batter: "Rohit Sharma",
    nonStriker: "Yashasvi Jaiswal",
    bowler: "Mitchell Starc",
    runs: 4,
    extras: 0,
    extraType: null,
    totalRuns: 4,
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

describe("validateBallCommentary", () => {
  it("accepts a clean single sentence mentioning only input players", () => {
    const res = validateBallCommentary(
      "Rohit Sharma takes four runs against Mitchell Starc on 1.4.",
      makeBall()
    );
    assert.equal(res.valid, true);
    assert.equal(
      res.text,
      "Rohit Sharma takes four runs against Mitchell Starc on 1.4."
    );
  });

  it("strips wrapping quotes and collapses whitespace", () => {
    const res = validateBallCommentary(
      '"Four   runs for   Rohit off Starc."',
      makeBall()
    );
    assert.equal(res.valid, true);
    assert.equal(res.text, "Four runs for Rohit off Starc.");
  });

  it("allows the dismissed batter name on a wicket ball", () => {
    const ball = makeBall({
      runs: 0,
      totalRuns: 0,
      isWicket: true,
      wicketType: "run out",
      dismissedBatter: "Yashasvi Jaiswal",
    });
    const res = validateBallCommentary(
      "Wicket! Yashasvi Jaiswal is run out off Mitchell Starc.",
      ball
    );
    assert.equal(res.valid, false);
    assert.match(res.reason ?? "", /multiple sentences/i);

    const single = validateBallCommentary(
      "Yashasvi Jaiswal is run out off Mitchell Starc.",
      ball
    );
    assert.equal(single.valid, true);
  });

  it("rejects empty output", () => {
    const res = validateBallCommentary("   ", makeBall());
    assert.equal(res.valid, false);
    assert.equal(res.reason, "empty output");
  });

  it("rejects commentary longer than 20 words", () => {
    const longLine =
      "One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone.";
    const res = validateBallCommentary(longLine, makeBall());
    assert.equal(res.valid, false);
    assert.match(res.reason ?? "", /exceeded 20 words/i);
  });

  it("rejects multiple sentences", () => {
    const res = validateBallCommentary(
      "Four runs for Rohit. Starc concedes four.",
      makeBall()
    );
    assert.equal(res.valid, false);
    assert.match(res.reason ?? "", /multiple sentences/i);
  });

  it("rejects hallucinated full names and distinctive surnames from the squad", () => {
    const full = validateBallCommentary(
      "Virat Kohli scores four runs against Mitchell Starc.",
      makeBall()
    );
    assert.equal(full.valid, false);
    assert.match(full.reason ?? "", /Virat Kohli/);

    const surname = validateBallCommentary(
      "Four runs for Kohli off Starc.",
      makeBall()
    );
    assert.equal(surname.valid, false);
    assert.match(surname.reason ?? "", /Kohli/);
  });

  it("checks ambiguous name tokens case-sensitively", () => {
    const lowercase = validateBallCommentary(
      "Rohit Sharma keeps his head down for four off Starc.",
      makeBall()
    );
    assert.equal(lowercase.valid, true);

    const capitalized = validateBallCommentary(
      "Head concedes four to Rohit off Starc.",
      makeBall()
    );
    assert.equal(capitalized.valid, false);
    assert.match(capitalized.reason ?? "", /Travis Head/);
  });

  it("rejects non-squad players that appear on the live scoreboard", () => {
    const match: MatchRow = {
      id: "demo",
      title: "India vs Australia",
      shortTitle: "IND vs AUS",
      teamA: "India",
      teamAShort: "IND",
      teamB: "Australia",
      teamBShort: "AUS",
      format: "T6",
      oversPerInnings: 6,
      venue: "Wankhede",
      status: "live",
      tossInfo: "India won toss",
      currentCycle: 1,
      currentInnings: 1,
      lastSeq: 1,
      resultText: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const guestBall = makeBall({ batter: "Shubman Gill", seq: 1 });
    const sb = buildScoreboard(match, [guestBall]);

    const res = validateBallCommentary(
      "Gill scores four off Mitchell Starc.",
      makeBall({ seq: 2 }),
      sb
    );
    assert.equal(res.valid, false);
    assert.match(res.reason ?? "", /Shubman Gill/);
  });
});
