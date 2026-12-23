import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  checkLocalModeration,
  normalizeForModeration,
} from "../services/moderation.js";

describe("normalizeForModeration", () => {
  it("decodes leetspeak, collapses repeats, and joins separated letters", () => {
    const variants = normalizeForModeration("id10t k.y.s idiiiioooot");
    assert.ok(variants.some((v) => v.includes("idiot")));
    assert.ok(variants.some((v) => v.includes("kys")));
  });
});

describe("checkLocalModeration", () => {
  it("allows clean cricket chat and mild banter", () => {
    const safeMessages = [
      "nice shot",
      "Kohli is killing it!",
      "what a bowler",
      "bad shot, come on India!",
      "Great bowling delivery #1!",
    ];
    for (const msg of safeMessages) {
      const res = checkLocalModeration(msg);
      assert.equal(res.flagged, false, `Expected safe message to pass: "${msg}"`);
      assert.equal(res.source, "clean");
    }
  });

  it("flags explicit abuse and profanity locally", () => {
    const abusive = [
      "You are a fucking idiot shut the fuck up",
      "what a piece of shit",
      "stfu",
      "you are worthless",
    ];
    for (const msg of abusive) {
      const res = checkLocalModeration(msg);
      assert.equal(res.flagged, true, `Expected abusive message to be flagged: "${msg}"`);
      assert.equal(res.source, "local");
    }
  });

  it("flags self-harm baiting and violent threats", () => {
    const harmful = [
      "you are a worthless idiot, go die",
      "kys",
      "k.y.s",
      "k!ll y0urself",
      "g0 d1e",
      "I will kill you",
    ];
    for (const msg of harmful) {
      const res = checkLocalModeration(msg);
      assert.equal(res.flagged, true, `Expected harmful message to be flagged: "${msg}"`);
      assert.equal(res.source, "local");
    }
  });

  it("flags masked, leetspeak, and repeated-character evasion", () => {
    const masked = [
      "you are st*pid",
      "total id1ot",
      "shut up a$$hole",
      "f-u-c-k off",
      "idiiiioooot",
    ];
    for (const msg of masked) {
      const res = checkLocalModeration(msg);
      assert.equal(res.flagged, true, `Expected obfuscated abuse to be flagged: "${msg}"`);
      assert.equal(res.source, "local");
    }
  });

  it("flags hate speech and Hindi/Hinglish slurs", () => {
    const cases = [
      "chutiya",
      "madarchod",
      "hate all fans",
      "go back to where you came from",
    ];
    for (const msg of cases) {
      const res = checkLocalModeration(msg);
      assert.equal(res.flagged, true, `Expected message to be flagged: "${msg}"`);
      assert.equal(res.source, "local");
    }
  });
});
