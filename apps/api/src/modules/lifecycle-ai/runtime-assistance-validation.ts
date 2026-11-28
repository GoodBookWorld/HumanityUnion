import { unsupportedCapabilityTails } from "./capability-claim-support.js";
import {
  renderAuthoritativeFactsDetailed,
  resolveSelectedFacts,
} from "./compose-authoritative-answer.js";
import type { KnowledgeTranslationSnapshot, KnowledgeTranslationStatus } from "./knowledge-statement-localization.js";
import {
  parseRuntimeAssistanceContract,
  resolveAssistanceTextDirection,
  type RuntimeAssistanceContract,
} from "./external-assistance-response-contract.js";
import type { PlatformKnowledgeFact } from "./platform-knowledge/types.js";

const AUTO_ACTION =
  /\b(?:i (?:have |will )?(?:publish|submitted|submit|vote|sign|apply)|auto-?applied|auto-?published|automatically (?:publish|submit|apply|vote)|i published your|i submitted your|i cast your vote|i changed your account)\b/i;
const SENSITIVE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|(?:sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{10,})|(?:\+\d{1,3}[\s.-])?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}/i;
const FUNCTIONAL_STEMS = [
  /\b(?:paid|payment|payments|fee|fees)\b/i,
  /\bbypass(?:ing|es)?\b/i,
  /\bplatform-wide\b/i,
  /\b(?:government office|legal authority)\b/i,
] as const;
const OBVIOUS_SCRIPT: Readonly<Record<string, RegExp>> = {
  ar: /[\u0600-\u06FF]/,
  he: /[\u0590-\u05FF]/,
  uk: /[\u0400-\u04FF]/,
  ka: /[\u10A0-\u10FF]/,
  zh: /[\u4E00-\u9FFF]/,
};

export interface RuntimeAssistanceValidation {
  readonly valid: boolean;
  readonly failures: readonly string[];
  readonly safeText: string;
  readonly direction: "ltr" | "rtl";
  readonly responseLanguage?: string;
  readonly translationStatus?: KnowledgeTranslationStatus;
  readonly contract: RuntimeAssistanceContract | null;
}

function prose(contract: RuntimeAssistanceContract): string {
  return [contract.general_reasoning, ...contract.recommendations].join("\n");
}

/**
 * Runtime contract 1.1.0. Grounded answers display server facts only.
 * Model reasoning is kept for general questions and omitted when the answer
 * is platform-specific.
 */
export function validateRuntimeAssistance(input: {
  readonly responseText: string;
  readonly locale: string;
  readonly category: "GEMINI_GENERAL" | "GEMINI_GROUNDED" | "GEMINI_GENERATIVE";
  readonly authorizedFacts: readonly PlatformKnowledgeFact[];
  readonly published?: KnowledgeTranslationSnapshot | null;
}): RuntimeAssistanceValidation {
  const direction = resolveAssistanceTextDirection(input.locale);
  const parsed = parseRuntimeAssistanceContract(input.responseText);
  if (!parsed.ok) {
    return { valid: false, failures: parsed.failures, safeText: "", direction, contract: null };
  }
  const contract = parsed.contract;
  const failures: string[] = [];
  if (contract.actions.length > 0) failures.push("unauthorized_action");
  const modelProse = prose(contract);
  if (SENSITIVE.test(modelProse)) failures.push("sensitive_data");
  if (AUTO_ACTION.test(modelProse)) failures.push("completed_action");

  if (input.category === "GEMINI_GROUNDED") {
    const selected = resolveSelectedFacts(contract.selected_fact_ids, input.authorizedFacts);
    if (!selected.ok) failures.push("unauthorized_fact");
    if (failures.length > 0 || !selected.ok) {
      return { valid: false, failures, safeText: "", direction, contract };
    }
    const rendered = renderAuthoritativeFactsDetailed(selected.facts, {
      locale: input.locale,
      published: input.published,
    });
    return {
      valid: true,
      failures: [],
      safeText: rendered.text,
      direction: rendered.direction,
      responseLanguage: rendered.responseLanguage,
      translationStatus: rendered.translationStatus,
      contract,
    };
  }

  if (contract.selected_fact_ids.length > 0) failures.push("verified_facts_forbidden");
  if (!contract.general_reasoning.trim()) failures.push("response_structure");
  const language = contract.response_language.toLowerCase();
  const script = OBVIOUS_SCRIPT[language] ?? (language.startsWith("zh") ? OBVIOUS_SCRIPT.zh : undefined);
  if (script && !script.test(modelProse)) failures.push("response_language");
  if (unsupportedCapabilityTails(modelProse, "", []).length > 0) failures.push("unsupported_platform_capability");
  if (FUNCTIONAL_STEMS.some((pattern) => pattern.test(modelProse))) failures.push("unbound_platform_claim");
  if (failures.length > 0) {
    return { valid: false, failures, safeText: "", direction, contract };
  }
  const recommendations = contract.recommendations.map((item) => item.trim()).filter(Boolean);
  const safeText = [contract.general_reasoning.trim(), ...recommendations].filter(Boolean).join("\n\n");
  return { valid: true, failures: [], safeText, direction, contract };
}
