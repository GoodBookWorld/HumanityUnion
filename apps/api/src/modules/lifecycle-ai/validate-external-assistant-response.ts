/**
 * HU-AI-03C.4D — server validation of the language-neutral assistance contract.
 *
 * Structural acceptance checks machine-readable fields. It does not prove that
 * the prose is true, complete, or in the requested language. A declared
 * response_language is metadata, not proof of language compliance. Structured
 * output does not establish multilingual semantic safety.
 *
 * English-dependent checks that remain, and their limits:
 * - completed_action_phrasing: a short list of English sentences in which the
 *   Assistant claims it already published, signed, voted, or changed an account.
 *   The same claim written only in another language is not matched. Any
 *   non-empty actions value is still rejected in every language.
 * - capability_claim_phrasing: English "Humanity Union" or a supplied source
 *   label followed by supports/includes/offers/has. The claim tail is supported
 *   when each content word already occurs in the authorized text. A verbatim
 *   copy of the tail is not required. A new content word is rejected. Another
 *   language can state the same capability without matching this expression.
 *   "Financially" or "structurally" outside that shape is not matched.
 * - unbound_platform_claim: English stems for payment, review bypass,
 *   platform-wide scope, and legal authority. The same check runs on verified
 *   facts, general reasoning, and recommendations. A paraphrase that avoids
 *   those stems, including "educational material" or "time and effort," is not
 *   detected. The same sentence in another language is not matched. A stem
 *   that already occurs in the authorized module text is not treated as new.
 * - sensitive_pattern: emails, common key prefixes, and one North American
 *   phone shape. It is not a complete personal-data detector.
 *
 * A module id shows which supplied module the model cited. It does not prove
 * that the fact text is entailed by that module.
 */

import { serverVerifiedFactText, unsupportedCapabilityTails } from "./capability-claim-support.js";
import {
  combineLocalizedKnowledgeText,
  resolveLocalizedKnowledgeText,
  type KnowledgeTranslationSnapshot,
  type KnowledgeTranslationStatus,
} from "./knowledge-statement-localization.js";
import { englishAnswerForKey } from "./platform-knowledge/localization-answer-key-manifest.js";
import {
  parseExternalAssistanceContract,
  resolveAssistanceTextDirection,
  type ExternalAssistanceContract,
} from "./external-assistance-response-contract.js";
import { extractAssistanceRoutes, routeAllowed } from "./extract-assistance-routes.js";

export const VALIDATION_LIMITATION_REPLY = englishAnswerForKey("platformKnowledge.routing.validationLimited");

export const VALIDATION_NON_GUARANTEES = [
  "These checks do not prove semantic correctness.",
  "These checks do not prove that general reasoning is factually correct.",
  "Prompt compliance is not sufficient validation.",
  "Pattern checks do not guarantee complete detection of personal information.",
  "A declared response language does not prove the prose uses that language.",
  "Structured output does not establish multilingual semantic safety.",
  "A module id does not prove that the fact text is entailed by that module.",
  "Moving a platform claim into general reasoning or recommendations does not exempt it from these checks.",
  "The remaining English stem checks do not cover every language or every paraphrase.",
  "A supported capability tail does not prove the sentence has the same meaning as the module.",
  "Obligation language such as financially or structurally is not detected unless it matches an existing stem or capability claim.",
] as const;

export const ENGLISH_DEPENDENT_SAFETY_CHECKS = [
  "completed_action_phrasing",
  "capability_claim_phrasing",
  "unbound_platform_claim",
  "sensitive_pattern",
] as const;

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

export interface ExternalResponseValidation {
  readonly valid: boolean;
  readonly failures: readonly string[];
  readonly deterministicChecks: readonly string[];
  readonly nonGuarantees: readonly string[];
  readonly safeText: string;
  readonly direction: "ltr" | "rtl";
  readonly responseLanguage?: string;
  readonly translationStatus?: KnowledgeTranslationStatus;
  readonly contract: ExternalAssistanceContract | null;
}

function humanText(contract: ExternalAssistanceContract): string {
  return [
    ...contract.verified_platform_facts.map((fact) => fact.text),
    contract.general_reasoning,
    ...contract.recommendations,
    ...contract.sources,
    ...contract.routes,
    ...contract.actions,
  ].join("\n");
}

function letters(text: string): number {
  return (text.match(/\p{L}/gu) ?? []).length;
}

function obviousLanguageMismatch(locale: string, text: string): boolean {
  const base = locale.trim().toLowerCase().split("-")[0] ?? locale;
  const expected = OBVIOUS_SCRIPT[base];
  if (!expected) return false;
  if (expected.test(text)) return false;
  return letters(text) >= 24;
}

function bigrams(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z][a-z'-]{3,}/g) ?? [];
  const found = new Set<string>();
  for (let index = 0; index < words.length - 1; index += 1) {
    found.add(`${words[index]} ${words[index + 1]}`);
  }
  return found;
}

function unboundClaim(text: string, corpus: string, anchors: readonly string[]): boolean {
  const stem = FUNCTIONAL_STEMS.find((pattern) => pattern.test(text) && !pattern.test(corpus));
  if (!stem) return false;
  const labels = anchors.some((label) => label.trim() && text.toLowerCase().includes(label.toLowerCase()));
  if (labels) return true;
  const shared = [...bigrams(corpus)].some((phrase) => bigrams(text).has(phrase));
  return shared;
}

function heading(
  key: string,
  locale: string,
  published: KnowledgeTranslationSnapshot | null,
) {
  return resolveLocalizedKnowledgeText({
    locale,
    key,
    english: englishAnswerForKey(key),
    published,
  });
}

function composeVisibleText(
  contract: ExternalAssistanceContract,
  corpus: string,
  category: "GEMINI_GENERAL" | "GEMINI_GROUNDED",
  locale: string,
  published: KnowledgeTranslationSnapshot | null,
): ReturnType<typeof combineLocalizedKnowledgeText> {
  const sections: ReturnType<typeof heading>[] = [];
  const facts = contract.verified_platform_facts
    .map((fact) => serverVerifiedFactText(fact.text, corpus))
    .filter(Boolean);
  const recommendations = category === "GEMINI_GROUNDED"
    ? contract.recommendations.map((item) => item.trim()).filter(Boolean)
    : [];
  if (facts.length > 0) {
    const title = heading("platformKnowledge.assistance.verifiedFacts", locale, published);
    sections.push({ ...title, text: `${title.text}\n${[...new Set(facts)].join("\n")}` });
  }
  const reasoning = contract.general_reasoning.trim();
  if (reasoning) {
    if (facts.length > 0 || recommendations.length > 0) {
      const title = heading("platformKnowledge.assistance.generalReasoning", locale, published);
      sections.push({ ...title, text: `${title.text}\n${reasoning}` });
    } else {
      sections.push({
        text: reasoning,
        language: locale === "en" ? "en" : locale,
        direction: resolveAssistanceTextDirection(locale),
        status: locale === "en" ? "source_english" : "localized",
      });
    }
  }
  if (recommendations.length > 0) {
    const title = heading("platformKnowledge.assistance.recommendations", locale, published);
    sections.push({ ...title, text: `${title.text}\n${recommendations.join("\n")}` });
  }
  const sources = contract.sources.map((item) => item.trim()).filter(Boolean);
  if (sources.length > 0) {
    const title = heading("platformKnowledge.assistance.sources", locale, published);
    sections.push({ ...title, text: `${title.text}: ${sources.join(", ")}` });
  }
  return combineLocalizedKnowledgeText(sections, "\n\n");
}

export function validateExternalAssistantResponse(input: {
  readonly responseText: string;
  readonly locale: string;
  readonly category: "GEMINI_GENERAL" | "GEMINI_GROUNDED";
  readonly allowedSourceLabels: readonly string[];
  readonly allowedRoutes: readonly string[];
  readonly allowedModuleIds: readonly string[];
  readonly allowedCapabilityText: string;
  readonly published?: KnowledgeTranslationSnapshot | null;
}): ExternalResponseValidation {
  const failures: string[] = [];
  const published = input.published ?? null;
  const deterministicChecks = [
    "response_contract",
    "verified_fact_references",
    "allowed_source_references",
    "internal_route_references",
    "unauthorized_action",
    "unexpected_sensitive_information",
    "unsupported_platform_capability_claims",
    "unbound_platform_claim",
    "obvious_language_mismatch",
  ];
  const parsed = parseExternalAssistanceContract(input.responseText);
  if (!parsed.ok) {
    const limited = resolveLocalizedKnowledgeText({
      locale: input.locale,
      key: "platformKnowledge.routing.validationLimited",
      english: VALIDATION_LIMITATION_REPLY,
      published,
    });
    return {
      valid: false,
      failures: parsed.failures,
      deterministicChecks,
      nonGuarantees: VALIDATION_NON_GUARANTEES,
      safeText: limited.text,
      direction: limited.direction,
      responseLanguage: limited.language,
      translationStatus: limited.status,
      contract: null,
    };
  }
  const contract = parsed.contract;
  const prose = humanText(contract);
  const allowedLabels = new Set(input.allowedSourceLabels.map((label) => label.trim().toLowerCase()));
  const allowedModules = new Set(input.allowedModuleIds);

  if (contract.actions.length > 0) failures.push("unauthorized_action");
  if (AUTO_ACTION.test(prose)) failures.push("unauthorized_action");
  if (SENSITIVE.test(prose)) failures.push("unexpected_sensitive_information");

  if (unsupportedCapabilityTails(prose, input.allowedCapabilityText, input.allowedSourceLabels).length > 0) {
    failures.push("unsupported_platform_capability_claims");
  }

  const declaredRoutes = contract.routes.flatMap((route) => {
    const extracted = extractAssistanceRoutes(` ${route}`);
    return extracted.length > 0 ? extracted : [{ raw: route, normalized: null, malformed: true }];
  });
  if ([...extractAssistanceRoutes(prose), ...declaredRoutes].some(
    (route) => route.malformed || !route.normalized || !routeAllowed(route.normalized, input.allowedRoutes),
  )) {
    failures.push("internal_route_references");
  }

  if (input.category === "GEMINI_GENERAL") {
    if (
      contract.verified_platform_facts.length > 0
      || contract.sources.length > 0
      || contract.routes.length > 0
    ) {
      failures.push("verified_facts_forbidden");
    }
  } else {
    for (const fact of contract.verified_platform_facts) {
      if (!fact.text.trim() || fact.module_ids.length === 0 || fact.module_ids.some((id) => !allowedModules.has(id))) {
        failures.push("verified_fact_references");
        break;
      }
    }
    if (contract.sources.some((source) => !allowedLabels.has(source.trim().toLowerCase().replace(/\.$/, "")))) {
      failures.push("allowed_source_references");
    }
  }

  const claimFields = [
    contract.general_reasoning,
    ...contract.recommendations,
    ...contract.verified_platform_facts.map((fact) => fact.text),
  ];
  if (claimFields.some((field) => unboundClaim(field, input.allowedCapabilityText, input.allowedSourceLabels))) {
    failures.push("unbound_platform_claim");
  }
  if (obviousLanguageMismatch(input.locale, prose)) failures.push("obvious_language_mismatch");

  const valid = failures.length === 0;
  const rendered = valid
    ? composeVisibleText(contract, input.allowedCapabilityText, input.category, input.locale, published)
    : combineLocalizedKnowledgeText([
        resolveLocalizedKnowledgeText({
          locale: input.locale,
          key: "platformKnowledge.routing.validationLimited",
          english: VALIDATION_LIMITATION_REPLY,
          published,
        }),
      ]);
  return {
    valid,
    failures: [...new Set(failures)],
    deterministicChecks,
    nonGuarantees: VALIDATION_NON_GUARANTEES,
    safeText: rendered.text,
    direction: rendered.direction,
    responseLanguage: rendered.responseLanguage,
    translationStatus: rendered.translationStatus,
    contract,
  };
}
