export interface ModerationResult {
  flagged: boolean;
  reason?: string;
  source: "local" | "gemini" | "clean" | "gemini-fallback";
}

// Normalize leetspeak and common symbol substitutions so obfuscated abuse like
// "st*pid", "id1ot", "k!ll y0urself", "g0 d1e", "a$$hole" is caught locally.
export function normalizeForModeration(input: string): string[] {
  const lower = input.toLowerCase().trim();

  // Map common leetspeak & symbols to letters
  const leetMap: Record<string, string> = {
    "0": "o",
    "1": "i",
    "!": "i",
    "|": "i",
    "3": "e",
    "4": "a",
    "@": "a",
    "5": "s",
    "$": "s",
    "7": "t",
    "+": "t",
    "8": "b",
    "6": "g",
    "9": "g",
  };

  const leetDecoded = lower
    .split("")
    .map((ch) => leetMap[ch] ?? ch)
    .join("");

  // Collapse repeated characters (e.g. "idiiiioooot" -> "idiot")
  const collapsed = leetDecoded.replace(/([a-z])\1{2,}/g, "$1");

  // Join dotted/hyphenated/spaced single letters (e.g. "k.y.s" -> "kys", "f-u-c-k" -> "fuck")
  const unseparated = leetDecoded.replace(/\b([a-z])(?:[.\-_]+(?=[a-z]\b))+/g, (m) =>
    m.replace(/[.\-_]/g, "")
  );

  // Strip stray punctuation while keeping '*' intact for wildcard regexes
  const cleanPunct = leetDecoded.replace(/[^a-z0-9*\s]/g, " ").replace(/\s+/g, " ").trim();
  const fullyStripped = unseparated
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  return Array.from(new Set([lower, leetDecoded, cleanPunct, collapsed, fullyStripped]));
}

// Patterns match explicit abuse, slurs, threats, and self-harm baiting, including
// asterisk/symbol masking (e.g. st*pid, id*ot, f*ck, b*tch).
// Mild cricket banter like "Kohli is killing it" or "what a bowler" MUST NOT match.
const LOCAL_BLOCK_PATTERNS: Array<{ reason: string; regex: RegExp }> = [
  {
    reason: "Self-harm baiting or encouragement is not allowed",
    regex:
      /\b(kys|k[*i]ll\s+(your\s*self|ur\s*self|yours[e*]lf)|g[o*]\s+d[i*]e|d[i*]e\s+(already|b[i*]tch|id[i*]ot|trash|loser)|hope\s+you\s+d[i*]e|you\s+should\s+d[i*]e|go\s+end\s+(your|ur)\s+life|end\s+(your|ur)\s+life|hang\s+(your\s*self|ur\s*self)|shoot\s+(your\s*self|ur\s*self)|slit\s+(your|ur)\s+wrists|jump\s+off\s+a\s+bridge|drink\s+bleach|better\s+off\s+dead)\b/i,
  },
  {
    reason: "Violent threats are not allowed",
    regex:
      /\b(i\s+(will|am\s+going\s+to|gonna|'ll)\s+(k[*i]ll|murder|shoot|stab|hurt)\s+(you|u|him|her|them)|gonna\s+(k[*i]ll|murder|shoot|stab)\s+(you|u)|k[*i]ll\s+(you|u)\b(?!\s*(ing|s))|burn\s+in\s+hell|i\s+want\s+you\s+dead)\b/i,
  },
  {
    reason: "Message contains abusive or offensive language",
    regex:
      /\b(id[i*1][o*]t|st[u*v]p[i*1]d|mor[o*]n|dumb\s*a[s*][s*]|worthless|piece\s+of\s+sh[i*]t|you(?:'re|\s+are)\s+sh[i*]t|scumbag|loser\s+trash|b[a*]st[a*]rd|a[s*][s*]h[o*]le|d[i*]ckh[e*]ad|mother\s*f[u*]cker|m[o*]th[e*]rf[u*]ck[e*]r|f[u*]cker|f[u*]cking|f[u*]ck|stfu|sh[u*]t\s+the\s+f[u*]ck\s+up|suck\s+my|b[i*]tch|sl[u*]t|wh[o*]re|c[u*]nt|n[i*]gg[e*]r|f[a*]gg[o*]t|r[e*]t[a*]rd|sh[i*]t\s*head)\b/i,
  },
  {
    reason: "Message contains abusive or offensive language",
    regex: /\b(madarchod|behenchod|bhosdike|chutiya|gaandu|harami|randi)\b/i,
  },
  {
    reason: "Message contains hate speech or harassment",
    regex: /\b(hate\s+all\s+\w+|go\s+back\s+to\s+where\s+you\s+came|subhuman|disgusting\s+vermin)\b/i,
  },
];

export function checkLocalModeration(text: string): ModerationResult {
  const variants = normalizeForModeration(text);
  for (const variant of variants) {
    for (const entry of LOCAL_BLOCK_PATTERNS) {
      if (entry.regex.test(variant)) {
        return {
          flagged: true,
          reason: entry.reason,
          source: "local",
        };
      }
    }
  }
  return { flagged: false, source: "clean" };
}
