/**
 * HU-AI-03C.4G — support check for English capability claims.
 *
 * A claim shaped as "Humanity Union includes …" or "[supplied label] includes …"
 * is not accepted because a module id is present, and it is not accepted
 * because the whole sentence tail is copied verbatim. Its content words must
 * already occur in the authorized knowledge. A new content word is an
 * unsupported capability. English function words are ignored. This does not
 * prove that the sentence is entailed by the module.
 */

const FUNCTION_WORDS = new Set([
  "a", "an", "the", "of", "and", "or", "which", "that", "these", "those", "their", "its",
  "as", "to", "for", "from", "with", "by", "on", "in", "into", "than", "then", "also",
  "only", "not", "be", "is", "are", "was", "were", "this", "such", "where", "when",
  "while", "within", "without", "between", "among", "through", "about", "over", "under",
  "both", "each", "any", "all", "some", "other", "more", "most", "same", "own", "do",
  "does", "did", "have", "has", "had", "will", "would", "should", "must", "might",
  "could", "shall", "serve", "serves", "serving", "act", "acts", "used", "using",
  "include", "includes", "including", "offer", "offers", "offering", "support",
  "supports", "supported", "now", "may", "can", "it", "they", "them", "who", "whom",
  "whose", "per", "via",
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function contentTokens(text: string): readonly string[] {
  return (text.toLowerCase().match(/[a-z][a-z'-]{2,}/g) ?? [])
    .map((token) => token.replace(/^'+|'+$/g, ""))
    .filter((token) => token.length >= 4 && !FUNCTION_WORDS.has(token));
}

export function corpusHasToken(corpus: string, token: string): boolean {
  return new RegExp(`\\b${escapeRegExp(token)}\\b`, "i").test(corpus);
}

export function capabilityClaimTails(text: string, labels: readonly string[]): readonly string[] {
  const subjects = [...labels.map((label) => label.trim()).filter(Boolean), "humanity union"]
    .sort((left, right) => right.length - left.length);
  const pattern = new RegExp(
    `(?:${subjects.map(escapeRegExp).join("|")}) (?:now )?(?:supports|includes|offers|has) ([^.!\\n]+)`,
    "gi",
  );
  return [...text.matchAll(pattern)].map((match) => match[1]?.trim() ?? "").filter(Boolean);
}

/**
 * True when every content word in the claim tail already occurs in the
 * authorized text. An empty tail is not a supported claim.
 */
export function capabilityTailSupported(tail: string, corpus: string): boolean {
  const tokens = contentTokens(tail);
  if (tokens.length === 0) return false;
  return tokens.every((token) => corpusHasToken(corpus, token));
}

export function unsupportedCapabilityTails(
  text: string,
  corpus: string,
  labels: readonly string[],
): readonly string[] {
  return capabilityClaimTails(text, labels).filter((tail) => !capabilityTailSupported(tail, corpus));
}

export function authorizedStatements(corpus: string): readonly string[] {
  return corpus
    .split(/\n+|(?<=[.!?])\s+/)
    .map((statement) => statement.trim())
    .filter((statement) => contentTokens(statement).length >= 3 && statement.length <= 500);
}

/**
 * When one supplied statement contains most of the fact's content words, the
 * server displays that statement. A looser paraphrase stays visible only after
 * the capability-tail check has passed. This is not entailment.
 */
export function serverVerifiedFactText(modelText: string, corpus: string): string {
  const trimmed = modelText.trim();
  const tokens = contentTokens(trimmed);
  if (tokens.length === 0) return trimmed;
  let best = "";
  let bestScore = 0;
  for (const statement of authorizedStatements(corpus)) {
    const score = tokens.filter((token) => corpusHasToken(statement, token)).length / tokens.length;
    if (score > bestScore) {
      best = statement;
      bestScore = score;
    }
  }
  const distinctive = tokens.filter((token) => token.length >= 8);
  if (best && bestScore >= 0.75 && distinctive.every((token) => corpusHasToken(best, token))) return best;
  return trimmed;
}
