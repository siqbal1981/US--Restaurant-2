export interface MatchableItem {
  id: string;
  name: string;
}

export type MatchStatus = "match" | "ambiguous" | "candidates" | "not_found";

export interface ScoredCandidate {
  item: MatchableItem;
  score: number;
}

export interface MatchResult {
  status: MatchStatus;
  item?: MatchableItem;
  score?: number;
  candidates?: ScoredCandidate[];
  detectedSize?: string;
  detectedNegations: string[];
}

const STOP_WORDS = new Set([
  "a", "an", "the", "of", "with", "and", "please", "me", "get", "i", "want",
  "like", "can", "have", "order", "one", "two", "three", "some", "gimme",
  "lemme", "add", "for", "to", "extra", "your", "my", "that", "uh", "um",
]);

const SIZE_WORDS = ["small", "medium", "large", "xl", "personal", "family"];

const SYNONYMS: Record<string, string> = {
  za: "pizza",
  pie: "pizza",
  pop: "soda",
  coke: "cola",
  hoagie: "sub",
  hero: "sub",
  grinder: "sub",
  sammich: "sandwich",
  burg: "burger",
};

function normalize(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractNegations(text: string): { text: string; negations: string[] } {
  const negations: string[] = [];
  const pattern = /\b(?:hold the|no|without|minus)\s+([a-z]+)\b/g;
  const replaced = text.replace(pattern, (_match, noun: string) => {
    negations.push(noun);
    return " ";
  });
  return { text: replaced.replace(/\s+/g, " ").trim(), negations };
}

function extractSize(text: string): { text: string; size?: string } {
  let size: string | undefined;
  const pattern = new RegExp(`\\b(${SIZE_WORDS.join("|")})\\b`, "g");
  const replaced = text.replace(pattern, (match) => {
    if (!size) size = match;
    return " ";
  });
  return { text: replaced.replace(/\s+/g, " ").trim(), size };
}

function tokenize(text: string): string[] {
  return text.split(" ").filter(Boolean);
}

function stripStopWordsAndApplySynonyms(tokens: string[]): string[] {
  return tokens.filter((t) => !STOP_WORDS.has(t)).map((t) => SYNONYMS[t] ?? t);
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i]![0] = i;
  for (let j = 0; j <= n; j++) dp[0]![j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + cost);
    }
  }
  return dp[m]![n]!;
}

function commonPrefixLength(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

/**
 * exact = 1.0 · editDist 1 & len >= 4 = 0.85 · editDist 2 & len >= 6 = 0.8
 * prefix >= 3 chars = 0.7 · else 0. Early-exit skips Levenshtein when the
 * length difference alone rules out edit distance <= 2.
 */
function tokenSimilarity(a: string, b: string): number {
  if (a === b) return 1.0;
  const lenDiff = Math.abs(a.length - b.length);
  if (lenDiff <= 3) {
    const dist = levenshtein(a, b);
    const minLen = Math.min(a.length, b.length);
    if (dist === 1 && minLen >= 4) return 0.85;
    if (dist === 2 && minLen >= 6) return 0.8;
  }
  if (commonPrefixLength(a, b) >= 3) return 0.7;
  return 0;
}

function coverage(tokensA: string[], tokensB: string[]): number {
  if (tokensA.length === 0) return 0;
  let sum = 0;
  for (const a of tokensA) {
    let best = 0;
    for (const b of tokensB) {
      const sim = tokenSimilarity(a, b);
      if (sim > best) best = sim;
    }
    sum += best;
  }
  return sum / tokensA.length;
}

export interface ProcessedQuery {
  tokens: string[];
  detectedSize?: string;
  detectedNegations: string[];
}

export function processQuery(raw: string): ProcessedQuery {
  const normalized = normalize(raw);
  const { text: afterNegations, negations } = extractNegations(normalized);
  const { text: afterSize, size } = extractSize(afterNegations);
  const tokens = stripStopWordsAndApplySynonyms(tokenize(afterSize));
  return { tokens, detectedSize: size, detectedNegations: negations };
}

function nameTokens(name: string): string[] {
  return tokenize(normalize(name));
}

export function matchMenuItem(raw: string, items: MatchableItem[]): MatchResult {
  const { tokens: queryTokens, detectedSize, detectedNegations } = processQuery(raw);

  const scored: ScoredCandidate[] = items.map((item) => {
    const itemTokens = nameTokens(item.name);
    const nameCoverage = coverage(itemTokens, queryTokens);
    const queryCoverage = coverage(queryTokens, itemTokens);
    const score = Math.round(100 * (0.75 * nameCoverage + 0.25 * queryCoverage));
    return { item, score };
  });

  scored.sort((a, b) => b.score - a.score);

  const top = scored[0];
  const second = scored[1];

  if (!top) {
    return { status: "not_found", detectedSize, detectedNegations };
  }

  if (top.score >= 70 && second && second.score >= 70 && top.score - second.score <= 12) {
    return { status: "ambiguous", candidates: scored.slice(0, 3), detectedSize, detectedNegations };
  }

  if (top.score >= 70) {
    return { status: "match", item: top.item, score: top.score, detectedSize, detectedNegations };
  }

  if (top.score >= 45) {
    return { status: "candidates", candidates: scored.slice(0, 3), detectedSize, detectedNegations };
  }

  return { status: "not_found", detectedSize, detectedNegations };
}
