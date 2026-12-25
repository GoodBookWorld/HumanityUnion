import { createHash } from "node:crypto";
import {
  normalizeLanguageRegistryLocaleKey,
  type LanguageCode,
  type TerminologyConcept,
  type TranslatedContentRecord,
} from "@hu/types";
import type { ClientSession, Db } from "mongodb";

import { MONGO_COLLECTIONS as C } from "../../../infrastructure/mongodb/mongo-collections.js";
import { isMongoConfigured } from "../../../infrastructure/mongodb/mongo-config.js";
import { getMongoDatabase } from "../../../infrastructure/mongodb/mongo-database.js";
import { contentTranslationCoversRequiredSourceFields } from "../content-translation-coverage.js";
import {
  assertCanonicalSourceEligibleForTranslation,
  isRedundantTargetLanguage,
  sanitizeFieldsForAutomaticTranslation,
} from "../content-translation-eligibility.js";
import type { LoadedTranslatableSource } from "../content-translation.service.js";
import {
  classifyContentTranslationValidity,
  isTerminologyOnlyAttemptOfCurrentInput,
} from "../content-translation-validity.js";
import { buildLocalizationInputVersionFromConcepts, collectSourceTextLeaves } from "../localization-input-contract.js";
import { readActivationCtActiveAttempts, readActivationCtInputFailure } from "../localization-content-status-ct.js";
import {
  fromTerminologyGlossaryMongoDocument,
  type TerminologyGlossaryMongoDocument,
} from "../terminology-glossary/terminology-glossary.mongo-document.js";
import {
  TERMINOLOGY_GLOSSARY_SEED_DEFINITIONS,
  reconcileSeededImmutableMetadata,
} from "../terminology-glossary/terminology-glossary.seed.js";
import { ACTIVATION_CT_QUERY_TIMEOUT_MS, readActivationCtSources } from "./activation-status-ct-sources.js";

type ActivationCtEvidence = {
  state: "complete" | "gap" | "active" | "insufficient";
  basis: string;
  reason: string;
};

const READ_BUDGET_MS = 4_000;
const MAX_GLOSSARY_CONCEPTS = 256;
const options = (session?: ClientSession) => ({
  session, maxTimeMS: ACTIVATION_CT_QUERY_TIMEOUT_MS, projection: { _id: 0 },
});

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function readGlossary(db: Db, session?: ClientSession): Promise<readonly TerminologyConcept[]> {
  const rows = await db.collection<TerminologyGlossaryMongoDocument>(C.terminologyGlossary)
    .find({}, options(session)).limit(MAX_GLOSSARY_CONCEPTS + 1).toArray();
  if (rows.length > MAX_GLOSSARY_CONCEPTS) throw new Error("Unmeasured CT terminology inputs");
  const concepts = rows.map(fromTerminologyGlossaryMongoDocument);
  const byId = new Map(concepts.map((concept) => [concept.conceptId, concept]));
  if (byId.size !== concepts.length || TERMINOLOGY_GLOSSARY_SEED_DEFINITIONS.some((definition) => {
    const record = byId.get(definition.conceptId);
    return !record || reconcileSeededImmutableMetadata(record, definition, record.updatedAt) !== record;
  })) throw new Error("Unmeasured CT terminology defaults");
  return concepts;
}

async function inspectTranslation(
  db: Db, source: LoadedTranslatableSource, locale: LanguageCode,
  glossary: () => Promise<readonly TerminologyConcept[]>,
  session?: ClientSession,
): Promise<{ state: "current" | "gap" | "not_applicable" | "unmeasured"; coverage: readonly unknown[] }> {
  const { sourceKind, sourceRecordId, sourceVersion, sourceLanguage } = source;
  if (!sourceVersion || Object.values(source.fields).some((value) => typeof value !== "string")) {
    return { state: "unmeasured", coverage: ["invalid_source"] };
  }
  if (isRedundantTargetLanguage({ sourceLanguage, targetLanguage: locale })) {
    return { state: "not_applicable", coverage: ["source_locale"] };
  }
  assertCanonicalSourceEligibleForTranslation({ source: { ...source, safetyCleared: true }, intent: "automatic_warm" });
  const fields = sanitizeFieldsForAutomaticTranslation(source);
  if (!Object.values(fields).some((value) => value.trim())) {
    return { state: "not_applicable", coverage: ["no_translatable_fields"] };
  }
  const rows = await db.collection<TranslatedContentRecord>(C.contentTranslations).find({
    sourceKind, sourceRecordId, sourceVersion, targetLanguage: locale,
  }, options(session)).limit(2).toArray();
  if (rows.length > 1) return { state: "unmeasured", coverage: ["ambiguous_translation"] };
  const [translation] = rows;
  if (!translation) return { state: "gap", coverage: ["missing_translation"] };
  if (normalizeLanguageRegistryLocaleKey(translation.sourceLanguage) !==
      normalizeLanguageRegistryLocaleKey(sourceLanguage)) {
    return { state: "unmeasured", coverage: ["inconsistent_translation_source_locale"] };
  }
  const full = contentTranslationCoversRequiredSourceFields({
    sourceKind, sourceFields: fields, translatedContent: translation.translatedContent,
  });
  const translationCoverage = [
    translation.translationId ?? null,
    translation.localizationInputVersion ?? null,
    translation.translationKind,
    translation.translationProvider,
    translation.freshness,
    translation.stale,
    digest(translation.translatedContent ?? null),
    full,
  ];
  const base = { translation, liveSourceVersion: sourceVersion, originalFields: source.fields };
  // Coverage/validity is evaluated before historical attempts. A valid exact
  // translation does not need, and cannot be overruled by, old failures.
  const initial = classifyContentTranslationValidity(base);
  if (!initial.localizedCoverage || !full) {
    return { state: "gap", coverage: [...translationCoverage, ...initial.reasons] };
  }
  if (!translation.localizationInputVersion) {
    return { state: "current", coverage: translationCoverage };
  }
  const { localizationInputVersion } = buildLocalizationInputVersionFromConcepts({
    sourceVersion,
    targetLocale: locale,
    concepts: await glossary(),
    sourceText: collectSourceTextLeaves(source.fields),
  });
  const coverage = [...translationCoverage, localizationInputVersion];
  if (classifyContentTranslationValidity({ ...base, liveLocalizationInputVersion: localizationInputVersion }).localizedCoverage) {
    return { state: "current", coverage };
  }
  const { failure, truncated } = await readActivationCtInputFailure(
    db, { kind: sourceKind, sourceId: sourceRecordId }, sourceVersion, locale, session,
  );
  if (truncated) return { state: "unmeasured", coverage: [...coverage, "input_failures_truncated"] };
  const validity = classifyContentTranslationValidity({
    ...base,
    liveLocalizationInputVersion: localizationInputVersion,
    terminologyOnlyCurrentInputAttempted: isTerminologyOnlyAttemptOfCurrentInput({
      liveSourceVersion: sourceVersion, liveLocalizationInputVersion: localizationInputVersion, failure,
    }),
  });
  return { state: validity.localizedCoverage ? "current" : "gap", coverage: [...coverage, failure] };
}

/** Evidence over the persisted activation corpus; performs no preparation or retry decisions. */
export async function readActivationCtEvidenceFromMongo(
  db: Db, locale: string, usesMongo?: Parameters<typeof readActivationCtSources>[2],
  session?: ClientSession,
): Promise<ActivationCtEvidence> {
  const target = locale.trim() as LanguageCode;
  const finish = (state: ActivationCtEvidence["state"], reason: string, observed: unknown): ActivationCtEvidence =>
    ({ state, reason, basis: digest(["activation-ct-evidence-v1", target, state, reason, observed]) });
  const deadline = performance.now() + READ_BUDGET_MS;
  const withinBudget = () => performance.now() < deadline;
  let work;
  try {
    work = await readActivationCtActiveAttempts(db, normalizeLanguageRegistryLocaleKey(target), session);
  } catch {
    return finish("insufficient", "Active content translation work could not be verified.", []);
  }
  if (work.active.length > 0) {
    return finish("active", "Queued or processing content translation could still affect this locale.", work);
  }
  if (work.truncated) return finish("insufficient", "Content translation work exceeds the verification limit.", work);
  if (!target || process.env.CONTENT_TRANSLATION_PERSISTENCE?.trim().toLowerCase() === "memory") {
    return finish("insufficient", "Persisted content translations could not be verified.", work);
  }
  const { coverage, sources } = await readActivationCtSources(db, withinBudget, usesMongo, session);
  let glossaryRead: Promise<readonly TerminologyConcept[]> | undefined;
  const glossary = () => glossaryRead ??= readGlossary(db, session);
  const observed = [];
  let gap = false;
  let insufficient = coverage.some(([, scope]) => scope === "unmeasured");
  for (const source of [...sources].sort((a, b) =>
    a.sourceKind.localeCompare(b.sourceKind, "en") ||
    (a.sourceRecordId < b.sourceRecordId ? -1 : a.sourceRecordId > b.sourceRecordId ? 1 : 0))) {
    let result: Awaited<ReturnType<typeof inspectTranslation>> = { state: "unmeasured", coverage: ["read_unavailable"] };
    if (withinBudget()) {
      try {
        result = await inspectTranslation(db, source, target, glossary, session);
      } catch {
        // Never allow an unreadable identity to become complete.
      }
    }
    if (result.state === "gap") gap = true;
    if (result.state === "unmeasured") insufficient = true;
    observed.push([source.sourceKind, source.sourceRecordId, source.sourceVersion, source.sourceLanguage, result]);
  }
  const evidence = [coverage, observed];
  if (!withinBudget()) return finish("insufficient", "Content translation evidence exceeded the read budget.", evidence);
  if (insufficient) {
    const kinds = coverage.filter(([, scope]) => scope === "unmeasured").map(([kind]) => kind);
    const reason = kinds.length
      ? `Current content translation scope could not be verified: ${kinds.join(", ")}.`
      : "Some required content translations could not be verified.";
    return finish("insufficient", reason, evidence);
  }
  if (gap) return finish("gap", "Some current sources still lack usable content translations.", evidence);
  return finish("complete", "All applicable content translations are current.", evidence);
}

export async function readActivationCtEvidence(locale: string, session?: ClientSession): Promise<ActivationCtEvidence> {
  try {
    if (isMongoConfigured()) return await readActivationCtEvidenceFromMongo(getMongoDatabase(), locale, undefined, session);
  } catch {
    // No bootstrap/hydration on status reads. An unavailable DB proves nothing.
  }
  return {
    state: "insufficient",
    basis: digest(["activation-ct-evidence-v1", locale.trim(), "ct_persistence_unavailable"]),
    reason: "Persisted content translation evidence is unavailable.",
  };
}
