/**
 * Catalog keys for public civic field headings.
 * Editor prompts that say "one per line" are not reused.
 * Collective Decision system sentences and structured JSON are not
 * Content Translation fields; their headings live on the document.
 */
export const PUBLIC_FIELD_LABEL_KEYS: Partial<Record<string, Readonly<Record<string, string>>>> = {
  improvement_proposal: {
    title: "author.proposal.fields.title",
    summary: "author.proposal.fields.summary",
    description: "author.proposal.fields.description",
    reason: "author.proposal.fields.reason",
    expectedImprovement: "author.proposal.fields.expectedImprovement",
    supportingSources: "author.proposal.fields.supportingSources",
    relatedDiscussionReferences: "author.proposal.fields.relatedDiscussionReferences",
    targetSection: "publicCivicFields.improvement_proposal.targetSection",
    proposedChange: "publicCivicFields.improvement_proposal.proposedChange",
    rationale: "publicCivicFields.improvement_proposal.rationale",
  },
  initiative_revision: {
    revisionSummary: "author.revision.requiredFieldNames.revisionSummary",
    title: "author.revision.fields.title",
    description: "author.revision.fields.description",
    changes: "publicCivicFields.initiative_revision.changes",
  },
  decision_session: {
    title: "author.decisionSession.fields.title",
    purpose: "publicCivicFields.decision_session.purpose",
    decisionQuestion: "author.decisionSession.fields.question",
    structuredContent: "publicCivicFields.decision_session.structuredContent",
  },
  collective_decision: {
    question: "author.decisionSession.fields.question",
    outcomeSummary: "author.collectiveDecision.public.outcomeSummaryLabel",
    transparencyNote: "author.collectiveDecision.public.transparencyNoteLabel",
  },
  implementation_commitment: {
    title: "author.commitment.fields.title",
    summary: "author.commitment.fields.summary",
    organization: "author.officialResponse.fields.organization",
    commitmentScope: "publicCivicFields.implementation_commitment.commitmentScope",
    approvedAction: "author.commitment.public.approvedAction",
    suggestedResponsibleRole: "author.commitment.fields.suggestedResponsibleRole",
    priority: "author.commitment.fields.priority",
    requiredResources: "author.commitment.sections.requiredResources",
    relatedRisks: "author.commitment.sections.relatedRisks",
    references: "author.commitment.sections.references",
  },
  implementation_tracking: {
    currentStage: "author.tracking.public.currentStage",
    summary: "author.tracking.fields.summary",
    notes: "author.tracking.fields.notes",
    approvedAction: "author.tracking.public.approvedAction",
    dependencies: "author.tracking.sections.dependencies",
    obstacles: "author.tracking.sections.obstacles",
    evidenceReferences: "author.tracking.sections.evidenceReferences",
    executionHistory: "publicCivicFields.implementation_tracking.executionHistory",
  },
  official_response: {
    subject: "author.officialResponse.fields.subject",
    summary: "author.officialResponse.fields.summary",
    responseReference: "publicCivicFields.official_response.responseReference",
    organizationName: "author.officialResponse.fields.organization",
  },
  public_impact: {
    title: "lifecycleRecordFields.title",
    summary: "lifecycleRecordFields.summary",
    observedImpact: "publicCivicFields.public_impact.observedImpact",
    affectedCommunity: "publicCivicFields.public_impact.affectedCommunity",
    evidenceSummary: "publicCivicFields.public_impact.evidenceSummary",
    evidence: "publicCivicFields.public_impact.evidence",
  },
  civic_archive: {
    title: "lifecycleRecordFields.title",
    summary: "lifecycleRecordFields.summary",
    implementationPeriod: "publicCivicFields.civic_archive.implementationPeriod",
    initiativeSummary: "publicCivicFields.civic_archive.initiativeSummary",
    civicChallenge: "publicCivicFields.civic_archive.civicChallenge",
    implementationStory: "publicCivicFields.civic_archive.implementationStory",
    verifiedPublicImpact: "publicCivicFields.civic_archive.verifiedPublicImpact",
    lessonsLearned_whatWorked: "publicCivicFields.civic_archive.whatWorked",
    lessonsLearned_whatDidNotWork: "publicCivicFields.civic_archive.whatDidNotWork",
    lessonsLearned_recommendationsForFuture: "publicCivicFields.civic_archive.recommendationsForFuture",
    lessonsLearned_transferableExperience: "publicCivicFields.civic_archive.transferableExperience",
    knowledgeContribution_socialBenefits: "publicCivicFields.civic_archive.socialBenefits",
    knowledgeContribution_environmentalBenefits:
      "publicCivicFields.civic_archive.environmentalBenefits",
    knowledgeContribution_economicBenefits: "publicCivicFields.civic_archive.economicBenefits",
    knowledgeContribution_governanceBenefits: "publicCivicFields.civic_archive.governanceBenefits",
    knowledgeContribution_educationalBenefits: "publicCivicFields.civic_archive.educationalBenefits",
    knowledgeContribution_additionalObservations:
      "publicCivicFields.civic_archive.additionalObservations",
    timelineLabels: "publicCivicFields.civic_archive.timeline",
  },
};

/**
 * These values are system UI or a duplicate of the structured sections.
 * They must not be painted as Content Translation fields.
 */
export const OMIT_FROM_PUBLIC_TRANSLATED_FIELDS: Partial<Record<string, readonly string[]>> = {
  collective_decision: ["outcomeSummary", "transparencyNote", "structuredContent"],
  decision_session: ["structuredContent"],
  implementation_tracking: ["executionHistory"],
  public_impact: ["evidence"],
};
