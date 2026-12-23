import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateAskPhrasing } from "../services/askValidator.js";

describe("validateAskPhrasing", () => {
  it("accepts reworded answers that preserve all numbers from the fact", () => {
    const fact =
      "Current score (Innings 1): India: 42/2 (3.2 ov, RR 12.6).";
    const phrased =
      "India are currently 42/2 after 3.2 overs in Innings 1, scoring at a run rate of 12.60.";
    const res = validateAskPhrasing(phrased, fact);
    assert.equal(res.valid, true);
    assert.equal(res.text, phrased);
  });

  it("rejects empty phrasing", () => {
    const res = validateAskPhrasing("   ", "India are 42/2.");
    assert.equal(res.valid, false);
    assert.equal(res.reason, "empty phrasing");
  });

  it("rejects altered numbers", () => {
    const fact = "Top scorer in Innings 1 is Virat Kohli with 24 runs off 12 balls.";
    const phrased = "Virat Kohli leads Innings 1 with 28 runs off 12 balls.";
    const res = validateAskPhrasing(phrased, fact);
    assert.equal(res.valid, false);
    assert.match(res.reason ?? "", /28/);
  });

  it("rejects invented numbers", () => {
    const fact = "India need 12 runs from 6 balls.";
    const phrased = "India need 12 runs from 6 balls with an average of 99.";
    const res = validateAskPhrasing(phrased, fact);
    assert.equal(res.valid, false);
    assert.match(res.reason ?? "", /99/);
  });
});
