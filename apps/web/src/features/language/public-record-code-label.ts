/**
 * Display labels for known public record codes.
 * Unknown codes stay as stored values so the page does not invent a meaning.
 */
const PUBLIC_RECORD_CODE_LABELS: Readonly<Record<string, string>> = {
  draft: "phases.draft",
  Draft: "phases.draft",
  published: "phases.published",
  opened: "author.collectiveDecision.statuses.opened",
  closed: "author.collectiveDecision.statuses.closed",
  Closed: "author.collectiveDecision.statuses.closed",
  cancelled: "author.collectiveDecision.statuses.cancelled",
  Cancelled: "author.collectiveDecision.statuses.cancelled",
  supported: "publicChrome.outcomeSupported",
  not_supported: "publicChrome.outcomeNotSupported",
  inconclusive: "publicChrome.outcomeInconclusive",
  Approved: "publicChrome.outcomeApproved",
  Rejected: "publicChrome.outcomeRejected",
  Selected: "publicChrome.outcomeSelected",
  Prioritized: "publicChrome.outcomePrioritized",
  Initiative: "stages.initiative",
  Candidate: "publicChrome.subjectCandidate",
  Policy: "publicChrome.subjectPolicy",
  Project: "publicChrome.subjectProject",
  Organization: "author.officialResponse.fields.organization",
  Institution: "author.officialResponse.fields.institution",
  Program: "publicChrome.subjectProgram",
  CommunityPoll: "publicChrome.communityPoll",
  CandidateSelection: "publicChrome.mechanismCandidateSelection",
  OptionSelection: "publicChrome.mechanismOptionSelection",
  PrioritySelection: "publicChrome.mechanismPrioritySelection",
  TrustEvaluation: "publicChrome.mechanismTrustEvaluation",
  GovernanceDecision: "publicChrome.mechanismGovernanceDecision",
  archived: "phases.archived",
  Archived: "phases.archived",
  verified: "author.officialResponse.verificationStatuses.verified",
  active: "publicChrome.statusActive",
  Active: "publicChrome.statusActive",
  completed: "states.completed",
  Completed: "states.completed",
  Scheduled: "publicChrome.statusScheduled",
  withdrawn: "author.commitment.viewStates.withdrawn",
  world: "geography.world",
  country: "geography.country",
  region: "geography.region",
  community: "geography.community",
  high: "publicChrome.confidenceHigh",
  medium: "publicChrome.confidenceMedium",
  low: "publicChrome.confidenceLow",
  insufficient: "publicChrome.confidenceInsufficient",
};

export function publicRecordCodeLabel(
  translate: (key: string) => string,
  code: string,
): string {
  const key = PUBLIC_RECORD_CODE_LABELS[code];
  return key ? translate(key) : code;
}

/** Strict status display for search and activity cards. Unknown codes stay in the data only. */
export function resolvePublicLifecycleStatusLabel(
  t: { (key: string): string; has(key: string): boolean },
  status: string,
): string | undefined {
  const code = status.trim();
  if (!code) return undefined;

  const normalized = code.toLowerCase();
  const sharedStatusKey = ["opened", "closed", "cancelled", "verified", "active", "withdrawn", "scheduled"]
    .includes(normalized)
    ? PUBLIC_RECORD_CODE_LABELS[normalized === "scheduled" ? "Scheduled" : normalized]
    : undefined;
  const keys = [
    code === code.toUpperCase() ? `publicChoice.statuses.${code}` : undefined,
    sharedStatusKey,
    `phases.${normalized}`,
    `statuses.${normalized}`,
    `states.${normalized}`,
    `presentationStatuses.${normalized}`,
  ];
  const key = keys.find((candidate) => candidate !== undefined && t.has(candidate));
  if (!key) return undefined;

  const label = t(key).trim();
  return label && label !== key && label !== `initiativeExperience.${key}` ? label : undefined;
}
