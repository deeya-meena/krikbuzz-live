export function validateAskPhrasing(
  phrased: string,
  factAnswer: string
): { valid: boolean; text: string; reason?: string } {
  const cleaned = phrased.replace(/\s+/g, " ").trim();
  if (!cleaned) {
    return { valid: false, text: cleaned, reason: "empty phrasing" };
  }

  const extractNumbers = (s: string): number[] =>
    (s.match(/\d+(?:\.\d+)?/g) ?? []).map((tok) => Number(tok));

  const factNums = new Set(extractNumbers(factAnswer));
  const phrasedNums = extractNumbers(cleaned);

  for (const num of phrasedNums) {
    if (!factNums.has(num)) {
      return {
        valid: false,
        text: cleaned,
        reason: `invented or altered number: ${num}`,
      };
    }
  }

  return { valid: true, text: cleaned };
}
