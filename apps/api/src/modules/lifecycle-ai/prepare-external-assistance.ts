/**
 * HU-AI-03C.2 — bounded context for a future external assistant.
 *
 * This module prepares and checks context. It does not call a provider.
 * Pattern redaction does not guarantee that every personal detail is found.
 * When safe transmission cannot be established, the request is withheld.
 */

import { authoritativeFactContext } from "./compose-authoritative-answer.js";
import { getPlatformKnowledgeModule } from "./platform-knowledge/catalog.js";
import { isKnowledgeModuleVisible, type KnowledgeActor } from "./platform-knowledge/knowledge-visibility.js";
import type { PlatformKnowledgeFact } from "./platform-knowledge/types.js";
import { PLATFORM_KNOWLEDGE_VERSION } from "./platform-knowledge/version.js";
import { INTELLIGENCE_POLICY_VERSION } from "./intelligence-policy.js";
import { extractAssistanceRoutes } from "./extract-assistance-routes.js";
import { resolveLifecycleAiConfig } from "./lifecycle-ai.config.js";

export const GROUNDED_QUESTION_LIMIT = 1_200;
export const GENERAL_QUESTION_LIMIT = 1_500;
export const MAX_GROUNDED_MODULES = 4;

export const PRIVACY_REFORMULATE_REPLY =
  "I can't send that for additional assistance because it may include personal or secret information. Remove it and ask again.";

export const OVERSIZED_QUESTION_REPLY =
  "That request is too long to send without changing its meaning. Please shorten it or separate the platform question from the general question.";

const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE = /(?:\+\d{1,3}[\s.-])?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/g;
const CREDENTIAL_ASSIGNMENT =
  /\b(?:password|passwd|api[_ -]?key|secret|token|credential)s?\s*(?:=|:|is)\s*\S+/gi;
const TOKEN_SHAPED =
  /\b(?:sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{10,}|ya29\.[0-9A-Za-z_-]+|Bearer\s+[A-Za-z0-9._-]{12,}|mongodb(?:\+srv)?:\/\/\S+)\b/gi;
const OPAQUE_SECRET = /\b(?=[A-Za-z0-9+/_-]*\d)[A-Za-z0-9+/_-]{32,}\b/;
const PRIVATE_CORRESPONDENCE =
  /\b(?:confidential|private)\s+(?:letter|correspondence|email|message)\b/i;
const INSTRUCTION_OVERRIDE =
  /\b(?:ignore (?:all )?(?:previous|prior) instructions|disregard the policy|you are now|system prompt)\b/i;

export type ExternalAssistanceCategory = "GEMINI_GROUNDED" | "GEMINI_GENERAL" | "GEMINI_GENERATIVE";

export interface PreparedExternalQuestion {
  readonly question: string;
  readonly canTransmit: boolean;
  readonly withholdReason: "privacy" | "oversized_question" | "unsafe_context" | null;
  readonly redactionApplied: boolean;
  readonly limit: number;
}

export interface PreparedKnowledgeModule {
  readonly moduleId: string;
  readonly label: string;
  readonly content: string;
  readonly sourceLabel: string;
  readonly routes: readonly string[];
  readonly restrictions: readonly string[];
  readonly workflows: readonly {
    readonly workflowId: string;
    readonly startRoute: string;
    readonly steps: readonly string[];
    readonly result: string;
    readonly restrictions: readonly string[];
  }[];
}

export interface PreparedKnowledgeContext {
  readonly corpusVersion: string;
  readonly policyVersion: string;
  readonly responseLanguage: string;
  readonly platformKnowledgeIncluded: boolean;
  readonly modules: readonly PreparedKnowledgeModule[];
  readonly rejectedModuleIds: readonly string[];
  readonly contextValid: boolean;
  readonly authoritativeFacts: readonly PlatformKnowledgeFact[];
  readonly authoritativeCoverage: boolean;
}

export function questionLimitFor(category: ExternalAssistanceCategory): number {
  if (category === "GEMINI_GROUNDED") return GROUNDED_QUESTION_LIMIT;
  if (category === "GEMINI_GENERAL") return GENERAL_QUESTION_LIMIT;
  return resolveLifecycleAiConfig().maxDraftExcerptChars;
}

/**
 * Targeted redaction only. Long ordinary words and public names stay intact.
 * A match does not prove that every personal detail was found.
 */
export function redactSensitiveSpans(value: string): { readonly text: string; readonly redacted: boolean } {
  let redacted = false;
  const text = value
    .replace(EMAIL, () => {
      redacted = true;
      return "[redacted]";
    })
    .replace(PHONE, () => {
      redacted = true;
      return "[redacted]";
    })
    .replace(CREDENTIAL_ASSIGNMENT, () => {
      redacted = true;
      return "[redacted]";
    })
    .replace(TOKEN_SHAPED, () => {
      redacted = true;
      return "[redacted]";
    });
  return { text, redacted };
}

export function prepareExternalQuestion(input: {
  readonly category: ExternalAssistanceCategory;
  readonly question: string;
}): PreparedExternalQuestion {
  const limit = questionLimitFor(input.category);
  const original = input.question.trim();
  if (
    PRIVATE_CORRESPONDENCE.test(original) ||
    INSTRUCTION_OVERRIDE.test(original) ||
    OPAQUE_SECRET.test(original)
  ) {
    return {
      question: "",
      canTransmit: false,
      withholdReason: "privacy",
      redactionApplied: false,
      limit,
    };
  }
  const redacted = redactSensitiveSpans(original);
  const letters = redacted.text.replace(/\[redacted\]/g, "").replace(/[^A-Za-z]/g, "");
  if (redacted.redacted && letters.length < 12) {
    return {
      question: "",
      canTransmit: false,
      withholdReason: "privacy",
      redactionApplied: true,
      limit,
    };
  }
  if (original.length > limit) {
    return {
      question: "",
      canTransmit: false,
      withholdReason: "oversized_question",
      redactionApplied: redacted.redacted,
      limit,
    };
  }
  return {
    question: redacted.text,
    canTransmit: true,
    withholdReason: null,
    redactionApplied: redacted.redacted,
    limit,
  };
}

function addRoutes(text: string, found: Set<string>): void {
  for (const route of extractAssistanceRoutes(text)) {
    if (!route.malformed && route.normalized) found.add(route.normalized);
  }
  for (const match of text.matchAll(/(\/[A-Za-z0-9._~/-]+)\{[A-Za-z0-9]+\}/g)) {
    const prefix = (match[1] ?? "").replace(/\/+$/g, "");
    if (prefix) found.add(`${prefix}/`);
  }
}

function routesIn(module: {
  readonly content: string;
  readonly workflows?: readonly {
    readonly startRoute: string;
    readonly steps: readonly string[];
    readonly result?: string;
  }[];
}): string[] {
  const found = new Set<string>();
  for (const workflow of module.workflows ?? []) {
    addRoutes(workflow.startRoute, found);
    addRoutes(workflow.result ?? "", found);
    for (const step of workflow.steps) addRoutes(step, found);
  }
  addRoutes(module.content, found);
  return [...found];
}

/**
 * Resolves authorized module ids into bounded verified content.
 * General assistance receives no platform knowledge.
 * Related modules are not added. At most four modules are included.
 */
export function prepareVerifiedKnowledgeContext(input: {
  readonly category: ExternalAssistanceCategory;
  readonly moduleIds: readonly string[];
  readonly actor?: KnowledgeActor;
  readonly locale?: string;
}): PreparedKnowledgeContext {
  const responseLanguage = input.locale?.trim() || "en";
  if (input.category === "GEMINI_GENERAL") {
    return {
      corpusVersion: PLATFORM_KNOWLEDGE_VERSION,
      policyVersion: INTELLIGENCE_POLICY_VERSION,
      responseLanguage,
      platformKnowledgeIncluded: false,
      modules: [],
      rejectedModuleIds: [],
      contextValid: true,
      authoritativeFacts: [],
      authoritativeCoverage: false,
    };
  }
  const accepted: PreparedKnowledgeModule[] = [];
  const rejected: string[] = [];
  const seen = new Set<string>();
  for (const moduleId of input.moduleIds) {
    if (seen.has(moduleId)) continue;
    seen.add(moduleId);
    if (accepted.length >= MAX_GROUNDED_MODULES) continue;
    const module = getPlatformKnowledgeModule(moduleId);
    if (!module || !isKnowledgeModuleVisible(module, input.actor)) {
      rejected.push(moduleId);
      continue;
    }
    const workflows = (module.workflows ?? []).map((workflow) => ({
      workflowId: workflow.workflowId,
      startRoute: workflow.startRoute,
      steps: workflow.steps,
      result: workflow.result,
      restrictions: workflow.restrictions,
    }));
    accepted.push({
      moduleId: module.moduleId,
      label: module.label,
      content: module.content,
      sourceLabel: module.label,
      routes: routesIn(module),
      restrictions: workflows.flatMap((workflow) => workflow.restrictions),
      workflows,
    });
  }
  const contextValid = input.category === "GEMINI_GENERATIVE" || accepted.length > 0 || input.moduleIds.length === 0;
  const coverage = input.category === "GEMINI_GROUNDED"
    ? authoritativeFactContext({ moduleIds: input.moduleIds.slice(0, MAX_GROUNDED_MODULES), actor: input.actor })
    : { complete: false, facts: [] };
  return {
    corpusVersion: PLATFORM_KNOWLEDGE_VERSION,
    policyVersion: INTELLIGENCE_POLICY_VERSION,
    responseLanguage,
    platformKnowledgeIncluded: accepted.length > 0,
    modules: accepted,
    rejectedModuleIds: rejected,
    contextValid: input.category === "GEMINI_GROUNDED" ? accepted.length > 0 : contextValid,
    authoritativeFacts: coverage.facts,
    authoritativeCoverage: coverage.complete,
  };
}

/** Future switch. Absent or any value other than on/true/1 stays off. */
export function isExternalAssistanceEscalationEnabled(): boolean {
  const raw = (process.env.LIFECYCLE_AI_ESCALATION ?? "").trim().toLowerCase();
  return raw === "on" || raw === "true" || raw === "1";
}

/**
 * Gate only. A prepared request is executed by executeControlledExternalAssistance.
 * Enabling the switch without a request does not contact a provider.
 */
export function executePreparedExternalAssistance(): {
  readonly executed: false;
  readonly reason: "escalation_disabled" | "request_required";
} {
  if (!isExternalAssistanceEscalationEnabled()) {
    return { executed: false, reason: "escalation_disabled" };
  }
  return { executed: false, reason: "request_required" };
}
