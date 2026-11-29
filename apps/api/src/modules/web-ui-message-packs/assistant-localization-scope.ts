/**
 * Approved Assistant catalog scope for one existing WEB_UI translation run.
 * The key list is the 933 leaves introduced for the Assistant release.
 * It does not add the absent membership alias proposal, and it does not
 * include older Assistant chrome that is already translated.
 */

import { createHash } from "node:crypto";

import type { WebUiDraftTextDirection } from "./web-ui-draft-builder.js";
import {
  buildWebUiDraftTerminologyContext,
  fingerprintWebUiEnglishLeaf,
} from "./web-ui-draft-builder.js";
import { HUMANITY_UNION_TRANSLATION_TERMINOLOGY } from "../language/hu-terminology-glossary.js";
import { knowledgeStatementSourceVersion } from "../lifecycle-ai/knowledge-statement-localization.js";
import { describeStructureMismatch } from "./web-ui-message-pack.validate.js";
import {
  webUiProviderCardinalityLines,
  webUiProviderPayloadValue,
  webUiProviderSpanInstructions,
} from "./web-ui-message-structure-protect.js";

/** Public controls added with the Assistant release. Older surface chrome stays out. */
export const ASSISTANT_RELEASE_PUBLIC_UI_KEYS = [
  "initiativeExperience.assistant.modal.appliedLocally",
  "initiativeExperience.assistant.modal.apply",
  "initiativeExperience.assistant.modal.authoringActions",
  "initiativeExperience.assistant.modal.authoringGuidance",
  "initiativeExperience.assistant.modal.cancel",
  "initiativeExperience.assistant.modal.chooseSection",
  "initiativeExperience.assistant.modal.confirmLarge",
  "initiativeExperience.assistant.modal.confirmReplace",
  "initiativeExperience.assistant.modal.dismiss",
  "initiativeExperience.assistant.modal.editorialNotInserted",
  "initiativeExperience.assistant.modal.guestPublicGuidance",
  "initiativeExperience.assistant.modal.pageAccount",
  "initiativeExperience.assistant.modal.pageAuthoring",
  "initiativeExperience.assistant.modal.pageBlog",
  "initiativeExperience.assistant.modal.pageBlogAuthor",
  "initiativeExperience.assistant.modal.pageHome",
  "initiativeExperience.assistant.modal.pageInitiative",
  "initiativeExperience.assistant.modal.pageInitiativeCreate",
  "initiativeExperience.assistant.modal.pageInitiatives",
  "initiativeExperience.assistant.modal.pageInstitutions",
  "initiativeExperience.assistant.modal.pageKnowledge",
  "initiativeExperience.assistant.modal.pageMembership",
  "initiativeExperience.assistant.modal.pageMessages",
  "initiativeExperience.assistant.modal.pageNotifications",
  "initiativeExperience.assistant.modal.pagePreferences",
  "initiativeExperience.assistant.modal.pageProfile",
  "initiativeExperience.assistant.modal.pageRegionalProgram",
  "initiativeExperience.assistant.modal.pageVolunteer",
  "initiativeExperience.assistant.modal.pageWorkspace",
  "initiativeExperience.assistant.modal.publicGuidance",
  "initiativeExperience.assistant.modal.replace",
  "initiativeExperience.assistant.modal.replacedLocally",
  "initiativeExperience.assistant.modal.sectionLabel",
  "initiativeExperience.assistant.modal.visitorName",
  "initiativeExperience.assistant.operations.answer_question",
  "initiativeExperience.assistant.operations.explain",
  "initiativeExperience.assistant.operations.generate_draft",
  "initiativeExperience.assistant.operations.identify_contradictions",
  "initiativeExperience.assistant.operations.identify_missing_information",
  "initiativeExperience.assistant.operations.improve_wording",
  "initiativeExperience.assistant.operations.regenerate_section",
  "initiativeExperience.assistant.operations.summarize_source_themes",
] as const;

/** Already translated in every non-English packaged catalog. Do not regenerate it. */
export const ASSISTANT_PRESERVED_TRANSLATION_KEY =
  "workspace.publishingPage.editor.helpers.editorialNotInserted";

const EXPLICIT_ASSISTANT_KEYS = new Set<string>([
  ...ASSISTANT_RELEASE_PUBLIC_UI_KEYS,
  ASSISTANT_PRESERVED_TRANSLATION_KEY,
]);

export type AssistantLocalizationClass =
  | "missing"
  | "english_source_copy"
  | "existing_valid"
  | "stale"
  | "fingerprint_gap";

export function isApprovedAssistantLocalizationKey(pathKey: string): boolean {
  return (
    pathKey.startsWith("platformKnowledge.") ||
    pathKey.startsWith("assistantAdmin.") ||
    EXPLICIT_ASSISTANT_KEYS.has(pathKey)
  );
}

/** Sorted approved keys that exist in the authoritative English catalog. */
export function listApprovedAssistantLocalizationKeys(
  englishPaths: readonly string[],
): readonly string[] {
  return englishPaths.filter(isApprovedAssistantLocalizationKey).sort();
}

/** English source fingerprint a published Assistant leaf must store. */
export function assistantLocalizationSourceFingerprint(key: string, english: string): string {
  if (key.startsWith("platformKnowledge.")) {
    return knowledgeStatementSourceVersion(key, english);
  }
  return fingerprintWebUiEnglishLeaf(english);
}

export function classifyAssistantLocalizationLeaf(input: {
  readonly key: string;
  readonly english: string;
  readonly value: string | undefined;
  readonly fingerprint: string | undefined;
}): AssistantLocalizationClass {
  if (input.value === undefined) {
    return "missing";
  }
  const expected = assistantLocalizationSourceFingerprint(input.key, input.english);
  const fingerprintCurrent = input.fingerprint != null && input.fingerprint === expected;
  if (describeStructureMismatch(input.english, input.value) != null) {
    return "stale";
  }
  if (input.value === input.english) {
    return fingerprintCurrent ? "existing_valid" : "english_source_copy";
  }
  if (input.fingerprint == null) {
    // A gap is not current. Publication must not stamp it without review evidence.
    return "fingerprint_gap";
  }
  if (!fingerprintCurrent) {
    return "stale";
  }
  return "existing_valid";
}

export function assistantLocalizationKeysToTranslate(input: {
  readonly keys: readonly string[];
  readonly englishFlat: Readonly<Record<string, string>>;
  readonly existing: ReadonlyMap<string, string>;
  readonly fingerprints?: Readonly<Record<string, string>> | null;
}): {
  readonly translate: readonly string[];
  readonly replaceExisting: readonly string[];
  readonly counts: Readonly<Record<AssistantLocalizationClass, number>>;
} {
  const counts: Record<AssistantLocalizationClass, number> = {
    missing: 0,
    english_source_copy: 0,
    existing_valid: 0,
    stale: 0,
    fingerprint_gap: 0,
  };
  const translate: string[] = [];
  const replaceExisting: string[] = [];
  const fingerprints = input.fingerprints ?? {};
  for (const key of input.keys) {
    const english = input.englishFlat[key];
    if (typeof english !== "string") {
      continue;
    }
    const value = input.existing.get(key);
    const classification = classifyAssistantLocalizationLeaf({
      key,
      english,
      value,
      fingerprint: fingerprints[key],
    });
    counts[classification] += 1;
    if (
      classification === "missing" ||
      classification === "english_source_copy" ||
      classification === "stale"
    ) {
      translate.push(key);
      if (value !== undefined) {
        replaceExisting.push(key);
      }
    }
  }
  return { translate, replaceExisting, counts };
}

export function hashAssistantLocalizationPaths(paths: readonly string[]): string {
  return createHash("sha256").update([...paths].sort().join("\n"), "utf8").digest("hex");
}

/**
 * Characters the existing WEB_UI provider request would send.
 * Uses the English terminology seed. No provider call and no live glossary read.
 */
export function measureWebUiTranslationPromptCharacters(input: {
  readonly locale: string;
  readonly englishName: string;
  readonly nativeName: string;
  readonly textDirection: WebUiDraftTextDirection;
  readonly batches: readonly { readonly keys: readonly string[] }[];
  readonly englishFlat: Readonly<Record<string, string>>;
}): { readonly promptCharacters: number; readonly sourceCharacters: number } {
  const glossaryContext = buildWebUiDraftTerminologyContext({
    locale: input.locale,
    englishName: input.englishName,
    nativeName: input.nativeName,
    textDirection: input.textDirection,
    glossary: HUMANITY_UNION_TRANSLATION_TERMINOLOGY,
  });
  let promptCharacters = 0;
  let sourceCharacters = 0;
  for (const batch of input.batches) {
    const payload: Record<string, readonly string[]> = {};
    for (const key of batch.keys) {
      const english = input.englishFlat[key] ?? "";
      sourceCharacters += english.length;
      payload[key] = webUiProviderPayloadValue(english);
    }
    const terminologyContext = [
      glossaryContext,
      webUiProviderSpanInstructions(),
      webUiProviderCardinalityLines({ keys: batch.keys, payload }),
    ].join("\n");
    promptCharacters += terminologyContext.length + JSON.stringify(payload).length;
  }
  return { promptCharacters, sourceCharacters };
}
