/**
 * HU-AI-02C / HU-AI-07B — English knowledge sentences registered in the
 * English WEB_UI catalog.
 *
 * The canonical corpus stays here. The English catalog receives the same
 * sentences so the existing Add missing translations workflow can see keys
 * that a locale pack does not have yet. Other locale files are not filled
 * in, and nothing is published by this registration.
 *
 * A published translation is current only when its stored English fingerprint
 * matches the source version. Fact source versions are statementDigest.
 * Other sentences use the same SHA-256 English-leaf fingerprint. A key that
 * is merely present is not treated as fresh.
 */

import { PLATFORM_KNOWLEDGE_MODULES } from "./catalog.js";

export type PlatformKnowledgeAnswerRole =
  | "title"
  | "answer"
  | "workflow_step"
  | "precondition"
  | "result"
  | "restriction"
  | "clarification"
  | "unknown"
  | "parameter"
  | "stage_label"
  | "intent_alias";

export interface PlatformKnowledgeAnswerKeyProposal {
  readonly key: string;
  readonly english: string;
  readonly moduleId: string;
  readonly intentId: string;
  readonly role?: PlatformKnowledgeAnswerRole;
  /** Tokens the future renderer substitutes. Translation stays in the locale pack. */
  readonly parameters?: readonly string[];
}

export interface PlatformKnowledgeExistingLocalizationKey {
  readonly key: string;
  readonly moduleId: string;
  readonly role: PlatformKnowledgeAnswerRole;
}

const CURATED_ANSWER_KEYS: readonly PlatformKnowledgeAnswerKeyProposal[] = [
  {
    key: "platformKnowledge.society.identity",
    moduleId: "society_identity",
    intentId: "explain_society",
    english:
      "Humanity Union Society is the Canadian nonprofit established in 2025 and the legal foundation of the Humanity Union platform. The Society and the web platform are related and distinct.",
  },
  {
    key: "platformKnowledge.institutions.proposed",
    moduleId: "institutions",
    intentId: "explain_institutions",
    english:
      "The Institutions page presents proposed institutions and a long-term governance vision. It does not mean those bodies are operating tools today.",
  },
  {
    key: "platformKnowledge.lifecycle.standardRoute",
    moduleId: "lifecycle_overview",
    intentId: "explain_lifecycle",
    english:
      "The STANDARD Lifecycle route is Initiative, Discussion, Collaborative Analysis, Improvement Proposals, Petition, Decision Session, Collective Decision, Implementation Commitments, Implementation Tracking, Official Responses, Public Impact, and Civic Archive.",
  },
  {
    key: "platformKnowledge.lifecycle.publicChoiceRoute",
    moduleId: "public_choice",
    intentId: "explain_public_choice",
    english:
      "Public Choice uses Initiative, Discussion, Collective Decision, and Civic Archive. Result is the Collective Decision projection.",
  },
  {
    key: "platformKnowledge.lifecycle.revisionHistory",
    moduleId: "lifecycle_revision",
    intentId: "explain_revision_history",
    english: "Revision is version history. It is not a navigable stage between Improvement Proposals and Petition.",
  },
  {
    key: "platformKnowledge.proposal.submit",
    moduleId: "lifecycle_proposal",
    intentId: "submit_improvement_proposal",
    english:
      "Submit Proposal sends an Improvement Proposal to the Initiative steward. Accepting it records that decision and does not edit the Initiative text.",
  },
  {
    key: "platformKnowledge.petition.slots",
    moduleId: "lifecycle_petition",
    intentId: "explain_petition",
    english:
      "An Initiative can hold at most three Petition slots across working drafts and published Petitions. A published Petition keeps its slot and its identity.",
  },
  {
    key: "platformKnowledge.author.apply",
    moduleId: "blog_author_access",
    intentId: "become_author",
    english:
      "A signed-in participant opens Workspace, chooses Become an Author, and submits the application. Editorial Review is available to editors now.",
  },
  {
    key: "platformKnowledge.publication.discardDraft",
    moduleId: "blog_publishing",
    intentId: "discard_publication_draft",
    english: "The owner of a never-published draft can discard it. That deletes the unpublished draft.",
  },
  {
    key: "platformKnowledge.account.register",
    moduleId: "account_access",
    intentId: "register_account",
    english: "Create an account at Register, then confirm the email with the code sent to that address.",
  },
  {
    key: "platformKnowledge.account.passwordReset",
    moduleId: "account_security",
    intentId: "recover_password",
    english:
      "Someone who cannot sign in requests a reset link from Reset password. A signed-in participant updates the password from Account.",
  },
  {
    key: "platformKnowledge.account.deletion",
    moduleId: "account_security",
    intentId: "delete_account",
    english:
      "Delete account is confirmed with an email code. Restore account can cancel a scheduled deletion before the deadline and does not sign the person in.",
  },
  {
    key: "platformKnowledge.membership.apply",
    moduleId: "membership",
    intentId: "explain_membership",
    english:
      "Membership is a voluntary application and contribution. It does not change voting power and it is not Blog Author access.",
  },
  {
    key: "platformKnowledge.publicChoice.recall",
    moduleId: "public_choice",
    intentId: "recall_public_choice",
    english: "On an open Public Choice vote, Recall clears the current selection. Change vote replaces it.",
  },
  {
    key: "platformKnowledge.regional.apply",
    moduleId: "regional_program",
    intentId: "apply_regional_program",
    english:
      "A Regional Representative application can be drafted, submitted, and withdrawn. Submission is not an appointment, and a requested funding amount is not an approved commitment.",
  },
  {
    key: "platformKnowledge.integrityMedia.connect",
    moduleId: "integrity_media",
    intentId: "connect_integrity_media",
    english:
      "Open the Integrity Media connection link, sign in if asked, and confirm the connection. The Assistant cannot complete it.",
  },
  {
    key: "platformKnowledge.knowledgeCenter.distinct",
    moduleId: "knowledge_center",
    intentId: "explain_knowledge_center",
    english: "The Knowledge Center is the educational library. The Blog is the authored publishing surface.",
  },
  {
    key: "platformKnowledge.publicChoice.purpose",
    moduleId: "public_choice",
    intentId: "explain_public_choice",
    english:
      "Public Choice can show changing public trust because people may express, change, or withdraw support under the voting rules. It is not a governmental election or a representative poll of the whole population.",
  },
  {
    key: "platformKnowledge.publicChoice.window",
    moduleId: "public_choice",
    intentId: "vote_public_choice",
    english:
      "The author establishes a short-term or long-term voting period. During it, eligible people can express, change, or withdraw support. There is no separate author-configured display timer. Candidates remain visible after voting closes, subject to the 72-hour results retention.",
  },
  {
    key: "platformKnowledge.media.limits",
    moduleId: "media",
    intentId: "explain_media",
    english:
      "Profile images and Initiative covers accept JPEG, PNG, and WEBP, up to 2 MB and 5 MB. Blog images also accept GIF and are limited to 5 MB. An Initiative cover may use a YouTube or Vimeo link instead of an uploaded video file.",
  },
  {
    key: "platformKnowledge.petition.identity",
    moduleId: "lifecycle_petition",
    intentId: "explain_petition",
    english:
      "A published Petition keeps its identity. Only a Draft or Ready Petition can be edited. Withdrawing a signature marks that record withdrawn and does not delete it.",
  },
  {
    key: "platformKnowledge.regional.messages",
    moduleId: "regional_program",
    intentId: "apply_regional_program",
    english:
      "Open Messages opens the existing administrator conversation for that participant. It does not start a new conversation for each application.",
  },
  {
    key: "platformKnowledge.account.signIn",
    moduleId: "account_access",
    intentId: "sign_in",
    english: "Sign in at Log in. Two-Step Login, when enabled, asks for an email code after the password.",
  },
  {
    key: "platformKnowledge.account.changeEmail",
    moduleId: "account_security",
    intentId: "change_email",
    english: "A signed-in participant requests an email change from Account and confirms it from the message sent to the new address.",
  },
  {
    key: "platformKnowledge.routing.clarification",
    moduleId: "assistant_capabilities",
    intentId: "clarify_request",
    role: "clarification",
    english: "That question could describe more than one action. Which one do you mean?",
  },
  {
    key: "platformKnowledge.routing.knowledgeGap",
    moduleId: "assistant_capabilities",
    intentId: "unknown_platform_feature",
    role: "unknown",
    english: "I don't have enough confirmed platform information to answer that accurately.",
  },
  {
    key: "platformKnowledge.routing.assistanceUnavailable",
    moduleId: "assistant_capabilities",
    intentId: "additional_assistance",
    role: "clarification",
    english:
      "Additional assistance is not currently available. I will not guess, and I will not treat outside knowledge as a Humanity Union rule.",
  },
  {
    key: "platformKnowledge.routing.restricted",
    moduleId: "assistant_capabilities",
    intentId: "restricted_request",
    role: "restriction",
    english: "I can't help with credentials, private records, or unauthorized access.",
  },
  {
    key: "platformKnowledge.routing.providerUnavailable",
    moduleId: "assistant_capabilities",
    intentId: "provider_unavailable",
    role: "unknown",
    english: "The configured assistance provider is unavailable. Verified platform answers are still available.",
  },
  {
    key: "platformKnowledge.routing.privacyReformulate",
    moduleId: "assistant_capabilities",
    intentId: "restricted_request",
    role: "restriction",
    english:
      "I can't send that for additional assistance because it may include personal or secret information. Remove it and ask again.",
  },
  {
    key: "platformKnowledge.routing.oversizedQuestion",
    moduleId: "assistant_capabilities",
    intentId: "clarify_request",
    role: "clarification",
    english:
      "That request is too long to send without changing its meaning. Please shorten it or separate the platform question from the general question.",
  },
  {
    key: "platformKnowledge.routing.validationLimited",
    moduleId: "assistant_capabilities",
    intentId: "provider_unavailable",
    role: "unknown",
    english:
      "I can't use that assistance response because it didn't pass validation. I will not treat it as a Humanity Union rule.",
  },
  {
    key: "platformKnowledge.routing.workflowContinuation",
    moduleId: "assistant_capabilities",
    intentId: "clarify_request",
    role: "clarification",
    english: "I can't confirm that you completed a previous step.",
  },
  {
    key: "platformKnowledge.routing.assistanceLimit",
    moduleId: "assistant_capabilities",
    intentId: "provider_unavailable",
    role: "unknown",
    english:
      "Additional assistance is temporarily unavailable because the assistance limit has been reached. Verified platform answers are still available.",
  },
  {
    key: "platformKnowledge.assistance.verifiedFacts",
    moduleId: "assistant_capabilities",
    intentId: "additional_assistance",
    role: "title",
    english: "Verified platform facts",
  },
  {
    key: "platformKnowledge.assistance.generalReasoning",
    moduleId: "assistant_capabilities",
    intentId: "additional_assistance",
    role: "title",
    english: "General reasoning",
  },
  {
    key: "platformKnowledge.assistance.recommendations",
    moduleId: "assistant_capabilities",
    intentId: "additional_assistance",
    role: "title",
    english: "Recommendations",
  },
  {
    key: "platformKnowledge.assistance.sources",
    moduleId: "assistant_capabilities",
    intentId: "additional_assistance",
    role: "title",
    english: "Sources",
  },
  {
    key: "platformKnowledge.routing.closestTopics",
    moduleId: "assistant_capabilities",
    intentId: "clarify_request",
    role: "clarification",
    parameters: ["topics"],
    english: "The closest topics are {topics}.",
  },
  {
    key: "platformKnowledge.routing.pagePart",
    moduleId: "assistant_capabilities",
    intentId: "clarify_request",
    role: "clarification",
    english: "Which part of this page should I explain?",
  },
  {
    key: "platformKnowledge.routing.restrictionsPrefix",
    moduleId: "assistant_capabilities",
    intentId: "explain_assistant",
    role: "restriction",
    english: "Restrictions:",
  },
  {
    key: "platformKnowledge.routing.startLabel",
    moduleId: "assistant_capabilities",
    intentId: "explain_assistant",
    role: "workflow_step",
    english: "Start:",
  },
  {
    key: "platformKnowledge.routing.resultLabel",
    moduleId: "assistant_capabilities",
    intentId: "explain_assistant",
    role: "result",
    english: "Result:",
  },
  {
    key: "platformKnowledge.routing.sourcesLine",
    moduleId: "assistant_capabilities",
    intentId: "explain_assistant",
    role: "title",
    parameters: ["sources"],
    english: "Sources: {sources}.",
  },
];

export function englishAnswerForKey(key: string): string {
  const found = CURATED_ANSWER_KEYS.find((entry) => entry.key === key);
  if (!found) {
    throw new Error(`Missing unpublished answer key: ${key}`);
  }
  return found.english;
}

const LIFECYCLE_STAGE_LABEL_KEYS = [
  ["lifecycle_initiative", "initiativeExperience.stages.initiative"],
  ["lifecycle_discussion", "initiativeExperience.stages.discussion"],
  ["lifecycle_analysis", "initiativeExperience.stages.analysis"],
  ["lifecycle_proposal", "initiativeExperience.stages.proposal"],
  ["lifecycle_petition", "initiativeExperience.stages.petition"],
  ["lifecycle_decision_session", "initiativeExperience.stages.decision_session"],
  ["lifecycle_collective_decision", "initiativeExperience.stages.collective_decision"],
  ["commitments", "initiativeExperience.stages.commitment"],
  ["tracking", "initiativeExperience.stages.tracking"],
  ["lifecycle_official_response", "initiativeExperience.stages.official_response"],
  ["lifecycle_public_impact", "initiativeExperience.stages.public_impact"],
  ["civic_archive", "initiativeExperience.stages.archive"],
] as const;

function parametersIn(english: string): readonly string[] | undefined {
  const found = english.match(/\{[a-zA-Z]+\}/g);
  return found ? [...new Set(found)] : undefined;
}

function proposal(
  key: string,
  moduleId: string,
  intentId: string,
  role: PlatformKnowledgeAnswerRole,
  english: string,
): PlatformKnowledgeAnswerKeyProposal {
  return {
    key,
    moduleId,
    intentId,
    role,
    english,
    ...(parametersIn(english) ? { parameters: parametersIn(english) } : {}),
  };
}

function precondition(authentication: string): string {
  if (authentication === "authenticated") {
    return "Sign in before taking this action. The explanation itself does not perform it.";
  }
  if (authentication === "anonymous") {
    return "Use this path when a signed-in session is not required.";
  }
  return "The explanation is available to visitors and signed-in participants. The screen still applies its own sign-in rule.";
}

function coverageKeys(): readonly PlatformKnowledgeAnswerKeyProposal[] {
  const keys: PlatformKnowledgeAnswerKeyProposal[] = [
    proposal(
      "platformKnowledge.assistant.clarify",
      "assistant_capabilities",
      "explain_assistant",
      "clarification",
      "If a question could describe more than one action, ask which one is meant. Withdrawing a vote and withdrawing a Petition signature are different actions.",
    ),
    proposal(
      "platformKnowledge.assistant.unknown",
      "assistant_capabilities",
      "explain_assistant",
      "unknown",
      "If this catalog does not contain the fact, say so. Do not invent a Humanity Union feature, route, or permission.",
    ),
    proposal(
      "platformKnowledge.lifecycle.revisionLabel",
      "lifecycle_revision",
      "explain_revision_history",
      "stage_label",
      "Revision is a version-history label. It is not one of the navigable Lifecycle stage labels.",
    ),
  ];

  for (const module of PLATFORM_KNOWLEDGE_MODULES) {
    const intentId = module.intentIds[0] ?? "explain_assistant";
    keys.push(proposal(`platformKnowledge.coverage.${module.moduleId}.title`, module.moduleId, intentId, "title", module.label));
    keys.push(proposal(`platformKnowledge.coverage.${module.moduleId}.answer`, module.moduleId, intentId, "answer", module.content));
    for (const fact of module.facts) {
      if (!fact.labelKey.startsWith("platformKnowledge.fact.")) continue;
      const role = fact.kind === "restriction"
        ? "restriction"
        : fact.kind === "procedure"
          ? "workflow_step"
          : "answer";
      keys.push(proposal(fact.labelKey, module.moduleId, intentId, role, fact.statement));
    }
    module.keywords.forEach((keyword, index) => {
      keys.push(
        proposal(
          `platformKnowledge.coverage.${module.moduleId}.alias.${index}`,
          module.moduleId,
          intentId,
          "intent_alias",
          keyword,
        ),
      );
    });
    for (const workflow of module.workflows ?? []) {
      keys.push(
        proposal(
          `platformKnowledge.coverage.${module.moduleId}.${workflow.workflowId}.precondition`,
          module.moduleId,
          workflow.intentId,
          "precondition",
          precondition(workflow.authentication),
        ),
      );
      workflow.steps.forEach((step, index) => {
        keys.push(
          proposal(
            `platformKnowledge.coverage.${module.moduleId}.${workflow.workflowId}.step.${index}`,
            module.moduleId,
            workflow.intentId,
            "workflow_step",
            step,
          ),
        );
      });
      keys.push(
        proposal(
          `platformKnowledge.coverage.${module.moduleId}.${workflow.workflowId}.result`,
          module.moduleId,
          workflow.intentId,
          "result",
          workflow.result,
        ),
      );
      workflow.restrictions.forEach((restriction, index) => {
        keys.push(
          proposal(
            `platformKnowledge.coverage.${module.moduleId}.${workflow.workflowId}.restriction.${index}`,
            module.moduleId,
            workflow.intentId,
            "restriction",
            restriction,
          ),
        );
      });
    }
  }

  return keys;
}

export const PLATFORM_KNOWLEDGE_EXISTING_LOCALIZATION_KEYS: readonly PlatformKnowledgeExistingLocalizationKey[] =
  [
    ...LIFECYCLE_STAGE_LABEL_KEYS.map(([moduleId, key]) => ({
      key,
      moduleId,
      role: "stage_label" as const,
    })),
    ...PLATFORM_KNOWLEDGE_MODULES.flatMap((module) => {
      const keys = new Set<string>(module.labelKeys ?? []);
      for (const workflow of module.workflows ?? []) {
        for (const key of workflow.labelKeys) keys.add(key);
      }
      return [...keys].map((key) => ({
        key,
        moduleId: module.moduleId,
        role: "workflow_step" as const,
      }));
    }),
  ];

export const PLATFORM_KNOWLEDGE_ANSWER_KEY_MANIFEST: readonly PlatformKnowledgeAnswerKeyProposal[] = [
  ...CURATED_ANSWER_KEYS,
  ...coverageKeys(),
];

/** Flat English leaves for the existing WEB_UI catalog. One key, one corpus sentence. */
export function knowledgeLocalizationEnglishLeaves(): Readonly<Record<string, string>> {
  const leaves: Record<string, string> = {};
  for (const entry of PLATFORM_KNOWLEDGE_ANSWER_KEY_MANIFEST) {
    if (!entry.key.startsWith("platformKnowledge.")) continue;
    if (leaves[entry.key] === undefined) leaves[entry.key] = entry.english;
  }
  return leaves;
}
