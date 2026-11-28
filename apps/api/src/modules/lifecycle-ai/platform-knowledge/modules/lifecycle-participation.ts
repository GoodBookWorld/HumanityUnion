import {
  getInitiativeLifecycleStageDefinition,
  getLifecycleStageRouteForProfile,
  type InitiativeLifecycleProfile,
  type InitiativeLifecycleStageId,
} from "@hu/types";

import type { PlatformKnowledgeModuleDraft } from "../types.js";

function routeSentence(profile: InitiativeLifecycleProfile): string {
  return getLifecycleStageRouteForProfile(profile)
    .map((stageId) => getInitiativeLifecycleStageDefinition(stageId)?.label ?? stageId)
    .join(" → ");
}

function standardNextLabel(stageId: InitiativeLifecycleStageId): string {
  const route = getLifecycleStageRouteForProfile("STANDARD");
  const index = route.indexOf(stageId);
  const next = index >= 0 ? route[index + 1] : undefined;
  if (!next) {
    return "no further STANDARD stage";
  }
  return getInitiativeLifecycleStageDefinition(next)?.label ?? next;
}

function stageKnowledge(input: {
  readonly moduleId: string;
  readonly label: string;
  readonly topicLabel: string;
  readonly keywords: readonly string[];
  readonly surfaces: PlatformKnowledgeModuleDraft["surfaces"];
  readonly purpose: string;
  readonly input: string;
  readonly output: string;
  readonly authorRole: string;
  readonly participantRole: string;
  readonly assistantRole: string;
  readonly publicationMeaning: string;
  readonly nextStage: string;
  readonly stageId?: InitiativeLifecycleStageId;
  readonly relatedModuleIds?: readonly string[];
}): PlatformKnowledgeModuleDraft {
  const stage = input.stageId ? getInitiativeLifecycleStageDefinition(input.stageId) : null;
  const nextStage = input.stageId ? standardNextLabel(input.stageId) : input.nextStage;
  return {
    moduleId: input.moduleId,
    category: input.moduleId === "civic_archive" ? "civic_archive" : "lifecycle",
    label: input.label,
    topicLabel: input.topicLabel,
    keywords: input.keywords,
    surfaces: input.surfaces,
    relatedModuleIds: input.relatedModuleIds,
    stageIds: input.stageId ? [input.stageId] : undefined,
    lifecycleProfiles: input.stageId ? ["STANDARD"] : undefined,
    content: [
      `According to the current Initiative Lifecycle — ${input.label}:`,
      `Purpose: ${input.purpose}`,
      `Input: ${input.input}`,
      `Output: ${input.output}`,
      `Author role: ${input.authorRole}`,
      `Participant role: ${input.participantRole}`,
      `AI Assistant role: ${input.assistantRole}`,
      `Publication meaning: ${input.publicationMeaning}`,
      stage
        ? `Author Mode applies: ${stage.authorModeApplies ? "yes" : "no"}. Unpublished draft on this stage: ${stage.supportsDraft ? "yes" : "no"}. Formal publication event: ${stage.supportsPublication ? "yes" : "no"}.`
        : null,
      input.stageId
        ? nextStage === "no further STANDARD stage"
          ? "On the STANDARD profile, this is the last stage."
          : `On the STANDARD profile, the next stage is ${nextStage}.`
        : `Next stage: ${input.nextStage}`,
      "PUBLIC_CHOICE uses a shorter route: Initiative → Discussion → Collective Decision → Civic Archive. Stages that are not on that route are not steps of a Public Choice Initiative.",
      "This knowledge explains the stage. Stage Intelligence instructions (separate) tell the Assistant how to help within Author Workspace drafting.",
    ]
      .filter((line): line is string => line !== null)
      .join("\n"),
  };
}

export const LIFECYCLE_PARTICIPATION_MODULES: readonly PlatformKnowledgeModuleDraft[] = [
  {
    moduleId: "lifecycle_overview",
    category: "lifecycle",
    label: "Initiative Lifecycle overview",
    topicLabel: "Initiative Lifecycle",
    keywords: [
      "lifecycle",
      "stages",
      "initiative lifecycle",
      "author mode",
      "overview",
      "sequence",
      "ordered stages",
    ],
    surfaces: "all",
    relatedModuleIds: ["initiatives", "public_choice", "lifecycle_revision"],
    lifecycleProfiles: ["STANDARD", "PUBLIC_CHOICE"],
    content: [
      "Initiative is both the civic root and the first registry stage.",
      "Two Lifecycle profiles use the same stage registry. A missing profile resolves to STANDARD.",
      `STANDARD route: ${routeSentence("STANDARD")}.`,
      `PUBLIC_CHOICE route: ${routeSentence("PUBLIC_CHOICE")}.`,
      "User-facing Public Choice wording Create, Discussion, Vote, Result, and Archive projects that shorter route. Result is the Collective Decision projection, not a new stage.",
      "Revision is version history. It is not a navigable stage on either route.",
      "Author Mode does not apply to the Initiative or Discussion registry stages. It can apply from Collaborative Analysis onward.",
      "Stages build on earlier work; later stages must not invent earlier evidence that was never published.",
    ].join(" "),
  },
  stageKnowledge({
    moduleId: "lifecycle_initiative",
    label: "Initiative stage",
    topicLabel: "Initiative",
    keywords: ["initiative stage", "create initiative", "start initiative"],
    surfaces: ["initiative", "initiatives"],
    purpose: "Establish the civic root: problem, intent, and public identity of the Initiative.",
    input: "Author intent, title, description, metadata, optional cover media.",
    output: "A published Initiative others can find, discuss, and follow through the Lifecycle.",
    authorRole:
      "The steward owns the Initiative record. Author Mode does not apply to this registry stage.",
    participantRole: "May view public Initiatives, Support/Do Not Support, and join Discussion when available.",
    assistantRole: "Explain Initiative structure, drafting clarity, and Lifecycle navigation — never publish.",
    publicationMeaning:
      "The Initiative record is the civic root. This registry stage does not add a second draft/publish cycle on top of that record.",
    nextStage: "Discussion",
    stageId: "initiative",
    relatedModuleIds: ["initiatives", "lifecycle_overview"],
  }),
  stageKnowledge({
    moduleId: "lifecycle_discussion",
    label: "Discussion stage",
    topicLabel: "Discussion",
    keywords: ["discussion stage"],
    surfaces: ["discussion", "initiative"],
    purpose:
      "Collect constructive civic conversation, evidence signals, and proposal candidates. On PUBLIC_CHOICE, Discussion continues to Collective Decision rather than Collaborative Analysis.",
    input: "Published Initiative context and Participant comments.",
    output: "Discussion record with Helpful/Not Helpful signals and proposal-marked contributions.",
    authorRole: "Hosts and moderates within platform rules; may later synthesize Discussion in Analysis.",
    participantRole: "Contribute comments; mark helpfulness; express Ready to Collaborate when offered.",
    assistantRole: "Help draft constructive comments and clarify Discussion norms — never invent quotes.",
    publicationMeaning: "Comments and signals become part of the Initiative’s public conversation record.",
    nextStage: "Collaborative Analysis on STANDARD; Collective Decision on PUBLIC_CHOICE",
    stageId: "discussion",
    relatedModuleIds: ["discussion", "lifecycle_overview"],
  }),
  stageKnowledge({
    moduleId: "lifecycle_analysis",
    label: "Collaborative Analysis",
    topicLabel: "Collaborative Analysis",
    keywords: [
      "collaborative analysis",
      "analysis",
      "evidence",
      "open questions",
      "supporting evidence",
    ],
    surfaces: ["analysis"],
    purpose: "Synthesize Discussion into evidence-aware analysis: support, risks, open questions, improvements.",
    input: "Discussion themes, proposal candidates, Initiative framing.",
    output: "Published Collaborative Analysis document sections the Author stands behind.",
    authorRole: "Drafts Analysis in Author Workspace; reviews AI suggestions; Saves → Preview → Publish.",
    participantRole: "Read published Analysis; use it to inform later proposals and decisions.",
    assistantRole: "Help separate evidence vs opinion, spot gaps, and improve clarity — never auto-publish.",
    publicationMeaning: "Analysis becomes a public synthesis others can cite in later stages.",
    nextStage: "Improvement Proposals",
    stageId: "analysis",
    relatedModuleIds: ["lifecycle_overview", "discussion"],
  }),
  stageKnowledge({
    moduleId: "lifecycle_proposal",
    label: "Improvement Proposals",
    topicLabel: "Improvement Proposals",
    keywords: ["improvement proposals", "proposal", "proposals"],
    surfaces: ["proposal"],
    purpose: "Capture concrete improvement options grounded in Analysis and Discussion.",
    input: "Analysis, Discussion proposal candidates, and Initiative goals.",
    output: "A submitted Improvement Proposal for the Initiative steward to decide.",
    authorRole:
      "Participants with access draft a proposal and use Submit Proposal. The steward records a decision.",
    participantRole:
      "Submit a proposal and discuss trade-offs. Accepting a proposal records the steward decision only.",
    assistantRole: "Help clarify options and evidence needs without choosing winners or submitting the proposal.",
    publicationMeaning:
      "This stage has no formal publication event. Submit Proposal sends the proposal to the Initiative steward. Accepting it does not edit the Initiative text and does not publish a stage document.",
    nextStage: "Petition",
    stageId: "proposal",
    relatedModuleIds: ["lifecycle_overview", "lifecycle_analysis"],
  }),
  stageKnowledge({
    moduleId: "lifecycle_revision",
    label: "Revision",
    topicLabel: "Revision",
    keywords: ["revision", "revised initiative", "version history", "revision history"],
    surfaces: ["revision"],
    purpose:
      "Preserve version history for Initiative records. Revision is not a navigable STANDARD or PUBLIC_CHOICE stage.",
    input: "Earlier published wording and later records that point at a revision id.",
    output: "A revision reference later records may cite. It is not a route step between Improvement Proposals and Petition.",
    authorRole: "Remains responsible for published wording. Version history does not create a separate Lifecycle page.",
    participantRole: "Read cited revision history when a Petition or later record exposes a revision reference.",
    assistantRole: "Explain version history. Never describe Revision as the next stage after Improvement Proposals.",
    publicationMeaning:
      "A revision reference identifies historical content. It does not publish a Revision stage and it does not change the STANDARD route.",
    nextStage: "Not a route stage. On STANDARD, Improvement Proposals continue to Petition.",
    relatedModuleIds: ["lifecycle_overview", "lifecycle_proposal"],
  }),
  petitionKnowledge(),
  stageKnowledge({
    moduleId: "lifecycle_decision_session",
    label: "Decision Session",
    topicLabel: "Decision Session",
    keywords: ["decision session", "options", "risks", "decision preparation"],
    surfaces: ["decision_session"],
    purpose: "Prepare options, risks, and decision framing before Collective Decision.",
    input: "Revision, Petition context, Analysis themes.",
    output: "Published Decision Session materials for participants to review.",
    authorRole: "Frames options and risks without fabricating certainty.",
    participantRole: "Review options and consequences before voting stages.",
    assistantRole: "Help compare options neutrally; do not tell people how to vote.",
    publicationMeaning: "Decision Session materials become the public preparation record.",
    nextStage: "Collective Decision",
    stageId: "decision_session",
    relatedModuleIds: ["lifecycle_overview", "lifecycle_collective_decision"],
  }),
  stageKnowledge({
    moduleId: "lifecycle_collective_decision",
    label: "Collective Decision",
    topicLabel: "Collective Decision",
    keywords: [
      "collective decision",
      "vote",
      "voting",
      "decision result",
      "what was decided",
    ],
    surfaces: ["collective_decision"],
    purpose: "Record the Collective Decision — what the community decided on the Initiative path.",
    input: "Decision Session materials and eligible Participant votes under platform rules.",
    output: "Transparent Collective Decision results defining WHAT was decided.",
    authorRole: "Hosts the decision process within platform rules; does not rewrite results.",
    participantRole: "Eligible Participants may vote; results are transparent according to stage rules.",
    assistantRole: "Explain process and neutrality; never cast or change votes.",
    publicationMeaning:
      "The Collective Decision defines WHAT should be pursued next — not WHO must implement it. On PUBLIC_CHOICE, this stage is the Vote/Result projection and the next route stage is Civic Archive.",
    nextStage: "Implementation Commitments on STANDARD; Civic Archive on PUBLIC_CHOICE",
    stageId: "collective_decision",
    relatedModuleIds: ["lifecycle_overview", "commitments", "participation_representative"],
  }),
  {
    moduleId: "commitments",
    category: "commitments_tracking",
    label: "Implementation Commitments",
    topicLabel: "Implementation Commitments",
    keywords: [
      "commitment",
      "commitments",
      "implementation commitments",
      "responsibility",
      "accept commitment",
      "decline commitment",
      "who will",
    ],
    surfaces: ["commitment", "collective_decision", "tracking"],
    relatedModuleIds: ["tracking", "lifecycle_collective_decision"],
    content: [
      "According to the current Initiative Lifecycle — Implementation Commitments:",
      "Collective Decision defines WHAT. Implementation Commitments define WHO voluntarily accepts responsibility.",
      "Purpose: translate a decision into concrete, voluntary responsibilities (deliverable, resources, timing).",
      "Author role: may propose responsibility assignments; cannot force acceptance.",
      "Participant role: accept or decline proposed Commitments; no forced responsibility.",
      "AI Assistant role: help clarify deliverables and feasibility without judging personal worth; never accept for someone.",
      "Publication meaning: accepted Commitments become public responsibility records.",
      "Next stage: Implementation Tracking.",
    ].join("\n"),
  },
  {
    moduleId: "tracking",
    category: "commitments_tracking",
    label: "Implementation Tracking",
    topicLabel: "Implementation Tracking",
    keywords: [
      "tracking",
      "implementation tracking",
      "progress",
      "blocker",
      "how implementation",
    ],
    surfaces: ["tracking", "commitment", "public_impact"],
    relatedModuleIds: ["commitments", "lifecycle_public_impact"],
    content: [
      "According to the current Initiative Lifecycle — Implementation Tracking:",
      "Implementation Tracking shows HOW implementation is progressing against accepted Commitments.",
      "Purpose: record progress, evidence, and blockers over time.",
      "Author and committed Participants update Tracking with evidence-aware status — not promotional claims.",
      "AI Assistant role: help describe progress clearly and neutrally; never invent completed work.",
      "Publication meaning: Tracking becomes the evidence base for Public Impact.",
      "On the STANDARD profile, the next stage is Official Responses, then Public Impact.",
      "Implementation Tracking is not a PUBLIC_CHOICE route stage.",
    ].join("\n"),
  },
  stageKnowledge({
    moduleId: "lifecycle_official_response",
    label: "Official Responses",
    topicLabel: "Official Responses",
    keywords: ["official response", "official responses", "institution response"],
    surfaces: ["official_response"],
    purpose: "Record responses from relevant institutions or official bodies when they engage.",
    input: "Published Initiative path, decision, and delivery context.",
    output: "Published Official Response records linked to the Initiative.",
    authorRole: "May facilitate accurate presentation; must not fabricate institutional replies.",
    participantRole: "Read official responses as part of the public record.",
    assistantRole: "Help clarify what an Official Response is; must not invent institutional statements.",
    publicationMeaning: "Official Responses become part of the public accountability record.",
    nextStage: "Public Impact",
    stageId: "official_response",
    relatedModuleIds: ["lifecycle_overview", "tracking"],
  }),
  stageKnowledge({
    moduleId: "lifecycle_public_impact",
    label: "Public Impact",
    topicLabel: "Public Impact",
    keywords: ["public impact", "outcomes", "impact summary"],
    surfaces: ["public_impact"],
    purpose: "Summarize delivered outcomes and remaining work using Tracking evidence.",
    input: "Implementation Tracking evidence and related public records.",
    output: "Neutral Public Impact summary — outcomes with evidence vs remaining work.",
    authorRole: "Publishes a non-promotional impact summary grounded in evidence.",
    participantRole: "Assess claims against cited Tracking evidence.",
    assistantRole: "Help strengthen evidence links; popularity is not proof of impact.",
    publicationMeaning: "Public Impact becomes the public outcomes record before Archive.",
    nextStage: "Civic Archive",
    stageId: "public_impact",
    relatedModuleIds: ["tracking", "civic_archive"],
  }),
  stageKnowledge({
    moduleId: "civic_archive",
    label: "Civic Archive",
    topicLabel: "Civic Archive",
    keywords: ["civic archive", "archive", "lessons", "historical summary"],
    surfaces: ["archive"],
    purpose: "Preserve lessons, knowledge contribution, and historical summary of completed Initiative work.",
    input: "Prior published Lifecycle records and impact evidence.",
    output: "Archived knowledge contribution others can discover and learn from.",
    authorRole: "Contributes an accurate Archive summary without rewriting earlier published facts.",
    participantRole: "Consult Archive as learning material for future Initiatives.",
    assistantRole: "Help summarize lessons without inventing Archive contents that were never published.",
    publicationMeaning: "Archive preserves public learning; it is not a place to hide failures or invent success.",
    nextStage: "Lifecycle complete for this Initiative path (knowledge remains discoverable).",
    stageId: "archive",
    relatedModuleIds: ["lifecycle_overview", "lifecycle_public_impact"],
  }),
  {
    moduleId: "participation_representative",
    category: "participation",
    label: "Representative participation",
    topicLabel: "Representative participation",
    keywords: [
      "support",
      "do not support",
      "signature",
      "signatures",
      "visitors",
      "representative statistics",
      "formal participation",
      "non-binding",
      "binding vote",
    ],
    surfaces: ["petition", "initiative", "collective_decision", "initiatives"],
    relatedModuleIds: ["lifecycle_petition", "participant_member"],
    factCoverage: "authoritative",
    facts: [
      {
        factId: "participation_representative.forms",
        kind: "definition",
        statement: "Representative participation on Humanity Union includes Support / Do Not Support signals, Petition signatures, and related public statistics involving Participants, Members, and Visitors where allowed.",
      },
      {
        factId: "participation_representative.civic_indicators",
        kind: "definition",
        statement: "These are indicators of civic interest and platform participation.",
        requiresFactIds: ["participation_representative.not_binding_vote"],
      },
      {
        factId: "participation_representative.not_collective_decision",
        kind: "restriction",
        statement: "Formal Collective Decision voting is a distinct Lifecycle action with its own eligibility rules — do not conflate Petition signatures or Support signals with Collective Decision votes.",
      },
      {
        factId: "participation_representative.not_binding_vote",
        kind: "restriction",
        statement: "Canonical Petition principle: Petition statistics represent public participation on the Humanity Union platform. They are indicators of civic interest and support, not an official governmental or legally binding vote.",
      },
    ],
  },
];

function petitionKnowledge(): PlatformKnowledgeModuleDraft {
  const stage = getInitiativeLifecycleStageDefinition("petition");
  const authorMode = stage
    ? `Author Mode applies: ${stage.authorModeApplies ? "yes" : "no"}. Unpublished draft on this stage: ${stage.supportsDraft ? "yes" : "no"}. Formal publication event: ${stage.supportsPublication ? "yes" : "no"}.`
    : "Author Mode metadata for Petition is unavailable.";
  const nextStage = standardNextLabel("petition");
  return {
    moduleId: "lifecycle_petition",
    category: "lifecycle",
    label: "Petition",
    topicLabel: "Petition",
    keywords: ["petition", "signature", "endorsement", "petition statistics", "petition slots"],
    surfaces: ["petition"],
    relatedModuleIds: ["participation_representative", "lifecycle_overview"],
    stageIds: ["petition"],
    lifecycleProfiles: ["STANDARD"],
    factCoverage: "authoritative",
    facts: [
      {
        factId: "lifecycle_petition.purpose",
        kind: "definition",
        statement: "According to the current Initiative Lifecycle — Petition: Purpose: Gather public expressions of support. An Initiative may hold more than one Petition, within the slot limit.",
      },
      {
        factId: "lifecycle_petition.input",
        kind: "definition",
        statement: "Input: A working draft, then a published Petition with a stable Petition identity.",
      },
      {
        factId: "lifecycle_petition.output",
        kind: "definition",
        statement: "Output: A published Petition with signatures. Withdrawn signatures are not counted as active signatures.",
      },
      {
        factId: "lifecycle_petition.author_role",
        kind: "permission",
        statement: "Author role: Creates a working draft and publishes it through the Petition slot. Publication keeps that slot permanently. Deleting a draft releases its slot.",
        requiresFactIds: ["lifecycle_petition.slot_limit"],
      },
      {
        factId: "lifecycle_petition.one_signature",
        kind: "permission",
        statement: "Participant role: A participant may sign an open Petition once. Withdraw Signature is available while the Petition stays open and its withdrawal policy permits withdrawal.",
        requiresFactIds: ["lifecycle_petition.slot_limit", "lifecycle_petition.not_binding_vote"],
      },
      {
        factId: "lifecycle_petition.assistant_role",
        kind: "restriction",
        statement: "AI Assistant role: Help clarify the request and unsupported claims; never forge or withdraw signatures.",
      },
      {
        factId: "lifecycle_petition.slot_limit",
        kind: "restriction",
        statement: "Publication meaning: An Initiative can hold at most 3 Petition slots, shared by working drafts, publications in progress, and published Petitions. A published Petition keeps its petition id and its slot. Only Draft or Ready Petitions can be edited. Initiative and decision identity are fixed once the Petition exists. Traceability is stored once and is not recomputed. Signatures are separate records: while the Petition is Open, a participant has one signature, and Withdraw Signature marks it Withdrawn instead of deleting the record. Active signature counts omit withdrawn signatures.",
      },
      {
        factId: "lifecycle_petition.not_binding_vote",
        kind: "restriction",
        statement: "Petition statistics represent public participation on the Humanity Union platform. They are indicators of civic interest and support, not an official governmental or legally binding vote. A revision reference on a Petition is version history, not a Lifecycle route stage.",
      },
      {
        factId: "lifecycle_petition.author_mode",
        kind: "definition",
        statement: authorMode,
      },
      {
        factId: "lifecycle_petition.next_stage",
        kind: "definition",
        statement: nextStage === "no further STANDARD stage"
          ? "On the STANDARD profile, this is the last stage."
          : `On the STANDARD profile, the next stage is ${nextStage}.`,
      },
      {
        factId: "lifecycle_petition.public_choice_boundary",
        kind: "restriction",
        statement: "PUBLIC_CHOICE uses a shorter route: Initiative → Discussion → Collective Decision → Civic Archive. Stages that are not on that route are not steps of a Public Choice Initiative.",
      },
      {
        factId: "lifecycle_petition.explanation_boundary",
        kind: "definition",
        statement: "This knowledge explains the stage. Stage Intelligence instructions (separate) tell the Assistant how to help within Author Workspace drafting.",
      },
    ],
  };
}
