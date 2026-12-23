import type { BallRow } from "../db/schema.js";
import type { Scoreboard } from "./scoring.js";
import { getSquadForTeam } from "./squads.js";

// Common English words that also appear as player names (checked case-sensitively when standalone)
const AMBIGUOUS_NAME_TOKENS = new Set([
  "head",
  "mark",
  "wood",
  "salt",
  "will",
  "david",
  "tim",
  "pat",
  "adam",
  "ben",
  "sam",
  "joe",
  "jack",
]);

function getAllowedCommentaryPlayers(ball: BallRow): string[] {
  const allowed = [ball.batter, ball.bowler];
  if (ball.dismissedBatter) allowed.push(ball.dismissedBatter);
  return allowed;
}

export function validateBallCommentary(
  rawText: string,
  ball: BallRow,
  scoreboard?: Scoreboard
): { valid: boolean; text: string; reason?: string } {
  const cleaned = rawText
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) {
    return { valid: false, text: cleaned, reason: "empty output" };
  }

  const words = cleaned.split(" ").filter(Boolean);
  if (words.length > 20) {
    return {
      valid: false,
      text: cleaned,
      reason: `exceeded 20 words (${words.length})`,
    };
  }

  // Enforce single sentence (ignore decimal point in over.ball like 1.4 or initials)
  const sentenceCheck = cleaned.replace(/\d+\.\d+/g, "NUM");
  const sentenceParts = sentenceCheck
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentenceParts.length > 1) {
    return {
      valid: false,
      text: cleaned,
      reason: `multiple sentences (${sentenceParts.length})`,
    };
  }

  // Build allowed name tokens from input players only
  const allowedNames = getAllowedCommentaryPlayers(ball);
  const allowedLowerFull = new Set(allowedNames.map((n) => n.toLowerCase()));
  const allowedTokens = new Set<string>();
  for (const name of allowedNames) {
    for (const part of name.toLowerCase().split(/\s+/)) {
      if (part.length >= 2) allowedTokens.add(part);
    }
  }

  // Collect all known match players (both squads + live scoreboard)
  const knownPlayers = new Set<string>();
  const sqA = getSquadForTeam(ball.matchId, ball.battingTeam);
  const sqB = getSquadForTeam(ball.matchId, ball.bowlingTeam);
  for (const n of [...sqA.batters, ...sqA.bowlers, ...sqB.batters, ...sqB.bowlers]) {
    knownPlayers.add(n);
  }
  if (scoreboard) {
    for (const b of scoreboard.innings1.batters) knownPlayers.add(b.name);
    for (const bw of scoreboard.innings1.bowlers) knownPlayers.add(bw.name);
    if (scoreboard.innings2) {
      for (const b of scoreboard.innings2.batters) knownPlayers.add(b.name);
      for (const bw of scoreboard.innings2.bowlers) knownPlayers.add(bw.name);
    }
  }

  const lowerCleaned = cleaned.toLowerCase();
  for (const player of knownPlayers) {
    const pLower = player.toLowerCase();
    if (allowedLowerFull.has(pLower)) continue;

    // 1. Full name match (case-insensitive)
    if (lowerCleaned.includes(pLower)) {
      return {
        valid: false,
        text: cleaned,
        reason: `named player not in input: ${player}`,
      };
    }

    // 2. Distinctive part match (surname or first name >= 4 chars not shared with allowed players)
    for (const part of player.split(/\s+/)) {
      const partLower = part.toLowerCase();
      if (partLower.length < 4 || allowedTokens.has(partLower)) continue;
      const flags = AMBIGUOUS_NAME_TOKENS.has(partLower) ? "" : "i";
      const escaped = part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const tokenRegex = new RegExp(`\\b${escaped}\\b`, flags);
      if (tokenRegex.test(cleaned)) {
        return {
          valid: false,
          text: cleaned,
          reason: `named player not in input: ${player} (matched '${part}')`,
        };
      }
    }
  }

  return { valid: true, text: cleaned };
}
