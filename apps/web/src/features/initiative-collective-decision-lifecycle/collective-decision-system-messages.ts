/**
 * WEB_UI keys for system-generated Collective Decision sentences.
 * The stored English summary remains on the record and is not displayed here.
 */

export type CollectiveDecisionSystemOutcomeCode =
  | "supported"
  | "not_supported"
  | "inconclusive"
  | "cancelled"
  | "unavailable";

export function collectiveDecisionOutcomeMessageKey(
  code: CollectiveDecisionSystemOutcomeCode,
  isFinal: boolean,
): string {
  switch (code) {
    case "cancelled":
      return "author.collectiveDecision.public.outcomeCancelled";
    case "unavailable":
      return "author.collectiveDecision.public.outcomeUnavailable";
    case "supported":
      return isFinal
        ? "author.collectiveDecision.public.outcomeSupportedFinal"
        : "author.collectiveDecision.public.outcomeSupportedCurrent";
    case "not_supported":
      return isFinal
        ? "author.collectiveDecision.public.outcomeNotSupportedFinal"
        : "author.collectiveDecision.public.outcomeNotSupportedCurrent";
    case "inconclusive":
      return isFinal
        ? "author.collectiveDecision.public.outcomeInconclusiveFinal"
        : "author.collectiveDecision.public.outcomeInconclusiveCurrent";
  }
}

export function collectiveDecisionTransparencyMessageKey(
  code: CollectiveDecisionSystemOutcomeCode,
): string {
  return code === "unavailable"
    ? "author.collectiveDecision.public.transparencyRetentionEnded"
    : "author.collectiveDecision.public.transparencyExplanation";
}

export function collectiveDecisionOutcomeNeedsCounts(
  code: CollectiveDecisionSystemOutcomeCode,
): boolean {
  return code === "supported" || code === "not_supported" || code === "inconclusive";
}
