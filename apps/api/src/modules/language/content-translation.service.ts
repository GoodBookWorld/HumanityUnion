import { randomUUID } from "node:crypto";

import type {
  ContentTranslationIntent,
  ContentTranslationSourceKind,
  Initiative,
  InitiativeComment,
  LanguageCode,
  Petition,
  ResolvedTranslatedDisplay,
  TranslatedContentRecord,
  TranslationDisplayPreference,
} from "@hu/types";
import {
  DEFAULT_PLATFORM_LANGUAGE,
  normalizeLanguageCode,
  presentLifecycleStageTokenFieldsAsEnglish,
} from "@hu/types";

import { logger } from "../../shared/observability/logger.js";
import { isBlogPostPubliclyDeliverable } from "../blog/blog-publication-delivery.service.js";
import { findBlogPostById } from "../blog/persistence/blog.repository.js";
import { getInitiativeCommentById } from "../initiative-comments/initiative-comment.service.js";
import { getAnalysisById } from "../initiative-collaborative-analysis/initiative-collaborative-analysis.store.js";
import { getInitiativeById } from "../initiatives/initiative.store.js";
import { canExposePublicInitiativeProjection } from "../initiatives/public-initiative.projection.js";
import { isPetitionPubliclyReadable } from "../petition/petition-public-access.js";
import { getPetition } from "../petition/petition.store.js";
import { sanitizeBlogHtml } from "../blog/blog-content-sanitize.js";
import { buildBlogPostTranslatableSource } from "./content-translation-blog-source.js";
import {
  loadCivicArchiveTranslationSource,
  loadCivicMediaTranslationSource,
  loadCollectiveDecisionTranslationSource,
  loadDecisionSessionTranslationSource,
  loadImplementationCommitmentTranslationSource,
  loadImplementationTrackingTranslationSource,
  loadImprovementProposalTranslationSource,
  loadInitiativeRevisionTranslationSource,
  loadOfficialResponseTranslationSource,
  loadPublicImpactTranslationSource,
  loadPublicNewsTranslationSource,
} from "./content-translation-civic-loaders.js";
import {
  assertCanonicalSourceEligibleForTranslation,
  isRedundantTargetLanguage,
  sanitizeFieldsForAutomaticTranslation,
  type CanonicalTranslatableSourceEligibility,
} from "./content-translation-eligibility.js";
import {
  assertCivicTitleFieldsTranslatedFromSource,
  assertEligibleSourceFieldsFullyTranslated,
  assertStructuredJsonIntegrity,
  assertSubstantiveProseTranslated,
  assertTranslatedProseChangedFromSource,
  filterTranslatedFieldsToSourceAllowlist,
} from "./content-translation-output-validation.js";
import { ContentTranslationValidationError } from "./content-translation-failure-metadata.js";
import { malformedStructuredPayloadKind } from "./content-translation-provider-payload.js";
import { translateContentTranslationFieldMap } from "./content-translation-chunk-plan.js";
import {
  formatScopedCtTerminology,
  isScopedCtRecoveryKind,
  loadScopedCtSource,
  planScopedCtRecovery,
  readScopedCtRegistryEligibility,
} from "./content-translation-scoped-recovery.js";
import { contentTranslationStructuredResponseSchema } from "./content-translation-structured-response.js";
import {
  isScopedRecoveryDispatch,
  scopedRecoveryDispatchByMs,
} from "./scoped-localization-recovery-provider-gate.js";
import { contentTranslationCoversRequiredSourceFields } from "./content-translation-coverage.js";
import { classifyContentTranslationForReconciliation } from "./content-translation-validity.js";
import {
  isSearchDiscoveryMappedSourceKind,
  projectFieldsToSearchDiscoveryAllowlist,
} from "./content-translation-search-discovery-fields.js";
import {
  presentCollaborativeAnalysisCanonicalFields,
  translateCollaborativeAnalysisFieldsWithLifecycleSlots,
} from "./content-translation-lifecycle-slots.js";
import { buildContentTranslationSourceVersion } from "./content-translation-version.js";
import { assertSearchDiscoveryTargetLocale } from "./content-translation-search-discovery-targets.js";
import { assertAutomaticContentTranslationTargetLocale } from "./content-translation-warm-targets.js";
import {
  assertEnabledSelectableLocale,
  resolveLocaleWithEnglishFallback,
} from "./language-registry-runtime.js";
import { resolveParticipantLanguageContext } from "./participant-language-context.js";
import {
  findContentTranslation,
  listContentTranslationsForSource,
  markStaleTranslationsForSource,
  upsertContentTranslation,
} from "./persistence/content-translation.repository.js";
import {
  insertContentTranslationMongoIfAbsent,
  replaceScopedMachineContentTranslationMongo,
} from "./persistence/content-translation.mongo.repository.js";
import {
  resolveStructuredTranslatedDisplay,
} from "./resolve-translated-display.js";
import { resolveTranslationProvider } from "./resolve-translation-provider.js";
import { TerminologyGlossaryValidationError } from "./terminology-glossary/terminology-glossary.errors.js";
import { resolveProviderTerminologyContext } from "./terminology-glossary/terminology-glossary.provider-context.js";
import { listPersistedTerminologyConcepts } from "./terminology-glossary/terminology-glossary.repository.js";
import {
  assessRequiredTerminologyProtection,
  terminologyQualityDiagnosticsForPublication,
  loadPublishedTerminologyConcepts,
} from "./terminology-protection-contract.js";
import {
  buildLocalizationInputVersionFromConcepts,
  collectSourceTextLeaves,
} from "./localization-input-contract.js";
import { isContentTranslationFrozen, TranslationProviderError } from "./translation.config.js";
import type { TranslationProviderResult } from "./translation-provider.js";
import { runLocalizationProviderRequest } from "./localization-provider-governor.js";

export interface LoadedTranslatableSource {
  readonly sourceKind: ContentTranslationSourceKind;
  readonly sourceRecordId: string;
  readonly sourceVersion: string;
  readonly sourceLanguage: LanguageCode;
  readonly fields: Record<string, string>;
  readonly authorParticipantId: string | null;
  readonly isPublished: boolean;
}

function toEligibilitySource(
  source: LoadedTranslatableSource,
): CanonicalTranslatableSourceEligibility {
  return {
    sourceKind: source.sourceKind,
    sourceRecordId: source.sourceRecordId,
    sourceLanguage: source.sourceLanguage,
    fields: source.fields,
    sourceVersion: source.sourceVersion,
    isPublished: source.isPublished,
    safetyCleared: true,
  };
}

/** Dynamic import keeps warm/operator graphs free of static global-search. */
async function invalidateGlobalSearchIndexLazy(): Promise<void> {
  const { invalidateGlobalSearchIndex } = await import(
    "../global-search/global-search.index.js"
  );
  invalidateGlobalSearchIndex();
}

const PETITION_SOURCE_VERSION_STAMP = "petition-content";

function isPublicInitiativeId(initiativeId: string): boolean {
  const initiative = getInitiativeById(initiativeId);
  return Boolean(initiative && canExposePublicInitiativeProjection(initiative));
}

/**
 * Kinds whose loader reports canonical public readability in `isPublished`.
 * Public resolve treats their non-public records exactly like unknown ids.
 */
const PUBLIC_RESOLVE_GATED_SOURCE_KINDS: ReadonlySet<ContentTranslationSourceKind> = new Set([
  "initiative",
  "collaborative_analysis",
  "blog_post",
  "discussion_comment",
  "initiative_revision",
  "improvement_proposal",
  "decision_session",
  "collective_decision",
  "implementation_commitment",
  "implementation_tracking",
  "official_response",
  "public_impact",
  "civic_archive",
]);

export async function loadTranslatableSource(input: {
  sourceKind: ContentTranslationSourceKind;
  sourceRecordId: string;
}): Promise<LoadedTranslatableSource | null> {
  if (input.sourceKind === "initiative") {
    const initiative = getInitiativeById(input.sourceRecordId);
    return initiative ? buildInitiativeTranslatableSource(initiative) : null;
  }

  if (input.sourceKind === "collaborative_analysis") {
    const analysis = getAnalysisById(input.sourceRecordId);
    return analysis
      ? buildAnalysisTranslatableSource(analysis, isPublicInitiativeId(analysis.initiativeId))
      : null;
  }

  if (input.sourceKind === "petition") {
    const petition = await getPetition(input.sourceRecordId);
    // Unpublished or hidden Petitions load exactly like unknown ones, so no
    // translation path (resolve, warm, backfill, search) can read their text.
    if (!petition || !isPetitionPubliclyReadable(petition)) {
      return null;
    }
    return buildPublishedPetitionTranslatableSource(petition);
  }

  if (input.sourceKind === "blog_post") {
    const post = await findBlogPostById(input.sourceRecordId);
    if (!post) {
      return null;
    }
    // Pack 08I.5 — content remains sanitized HTML for translation + presentation.
    // Canonical blog_posts.content is never overwritten by translation persistence.
    // Production helper is equivalent to the inlined 9e42be09 form — keep Production.
    return buildBlogPostTranslatableSource(post);
  }

  if (input.sourceKind === "discussion_comment") {
    // Pack 08I.13 — public/approved Discussion comments only; body field only.
    // Private messages, moderation-only content, and removed/hidden comments never load.
    const comment = await getInitiativeCommentById(input.sourceRecordId);
    if (!comment || comment.status !== "approved" || comment.deletedAt) {
      return null;
    }
    return buildCommentTranslatableSource(comment, isPublicInitiativeId(comment.initiativeId));
  }

  if (input.sourceKind === "improvement_proposal") {
    return loadImprovementProposalTranslationSource(input.sourceRecordId);
  }
  if (input.sourceKind === "initiative_revision") {
    return loadInitiativeRevisionTranslationSource(input.sourceRecordId);
  }
  if (input.sourceKind === "decision_session") {
    return loadDecisionSessionTranslationSource(input.sourceRecordId);
  }
  if (input.sourceKind === "collective_decision") {
    return loadCollectiveDecisionTranslationSource(input.sourceRecordId);
  }
  if (input.sourceKind === "implementation_commitment") {
    return loadImplementationCommitmentTranslationSource(input.sourceRecordId);
  }
  if (input.sourceKind === "implementation_tracking") {
    return loadImplementationTrackingTranslationSource(input.sourceRecordId);
  }
  if (input.sourceKind === "official_response") {
    return loadOfficialResponseTranslationSource(input.sourceRecordId);
  }
  if (input.sourceKind === "public_impact") {
    return loadPublicImpactTranslationSource(input.sourceRecordId);
  }
  if (input.sourceKind === "civic_archive") {
    return loadCivicArchiveTranslationSource(input.sourceRecordId);
  }
  if (input.sourceKind === "civic_media") {
    return loadCivicMediaTranslationSource(input.sourceRecordId);
  }
  if (input.sourceKind === "public_news") {
    return loadPublicNewsTranslationSource(input.sourceRecordId);
  }

  return null;
}

// Shared by the runtime adapters and bounded status reads of the durable records.
export function buildInitiativeTranslatableSource(initiative: Initiative): LoadedTranslatableSource {
  const fields = { title: initiative.title, description: initiative.description };
  return {
    sourceKind: "initiative",
    sourceRecordId: initiative.initiativeId,
    sourceVersion: buildContentTranslationSourceVersion({ fields, versionStamp: initiative.updatedAt }),
    sourceLanguage: normalizeLanguageCode(initiative.metadata?.language, DEFAULT_PLATFORM_LANGUAGE),
    fields,
    authorParticipantId: initiative.stewardId,
    isPublished: canExposePublicInitiativeProjection(initiative),
  };
}

export function buildAnalysisTranslatableSource(
  analysis: NonNullable<ReturnType<typeof getAnalysisById>>,
  publicParent: boolean,
): LoadedTranslatableSource {
  const fields = {
    title: analysis.title,
    summary: analysis.summary,
    supportingEvidence: analysis.supportingEvidence,
    risks: analysis.risks,
    openQuestions: analysis.openQuestions ?? "",
    suggestedImprovements: analysis.suggestedImprovements,
    references: analysis.references,
  };
  return {
    sourceKind: "collaborative_analysis",
    sourceRecordId: analysis.analysisId,
    sourceVersion: buildContentTranslationSourceVersion({ fields, versionStamp: analysis.updatedAt }),
    sourceLanguage: DEFAULT_PLATFORM_LANGUAGE,
    fields,
    authorParticipantId: analysis.authorId,
    isPublished: analysis.status === "published" && publicParent,
  };
}

export function buildPublishedPetitionTranslatableSource(
  petition: Pick<Petition, "petitionId" | "subject">,
): LoadedTranslatableSource {
  const fields = {
    title: petition.subject.title,
    summary: petition.subject.summary,
    requestStatement: petition.subject.requestStatement ?? "",
    expectedOutcome: petition.subject.expectedOutcome ?? "",
    supportingContext: petition.subject.supportingContext ?? "",
    keyArguments: (petition.subject.keyArguments ?? []).join("\n"),
  };
  return {
    sourceKind: "petition",
    sourceRecordId: petition.petitionId,
    // Published text is immutable; status transitions only touch updatedAt.
    sourceVersion: buildContentTranslationSourceVersion({ fields, versionStamp: PETITION_SOURCE_VERSION_STAMP }),
    sourceLanguage: DEFAULT_PLATFORM_LANGUAGE,
    fields,
    authorParticipantId: null,
    isPublished: true,
  };
}

export function buildCommentTranslatableSource(
  comment: Pick<InitiativeComment, "commentId" | "body" | "updatedAt" | "authorUserId" | "status"> &
    { readonly deletedAt?: string | null },
  publicParent: boolean,
): LoadedTranslatableSource {
  const fields = { body: comment.body };
  return {
    sourceKind: "discussion_comment",
    sourceRecordId: comment.commentId,
    sourceVersion: buildContentTranslationSourceVersion({ fields, versionStamp: comment.updatedAt }),
    sourceLanguage: DEFAULT_PLATFORM_LANGUAGE,
    fields,
    authorParticipantId: comment.authorUserId,
    isPublished: publicParent && comment.status === "approved" && !comment.deletedAt,
  };
}

function parseStructuredTranslation(text: string): Record<string, string> {
  const parsed = JSON.parse(text) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === "string") {
      fields[key] = value;
    }
  }
  return fields;
}

function throwMalformedStructuredProviderPayload(result: TranslationProviderResult): never {
  throw new ContentTranslationValidationError(
    "INVALID_PROVIDER_PAYLOAD",
    "Translation provider returned malformed structured content.",
    "malformed_response",
    null,
    null,
    malformedStructuredPayloadKind({
      finishReason: result.envelope?.finishReason,
      failureSubtype: result.envelope?.failureSubtype,
    }),
  );
}

/**
 * Idempotent: same sourceKind + sourceRecordId + sourceVersion + targetLanguage
 * returns the existing record without a second provider call when coverage is met.
 *
 * `intent` defaults to `on_demand` (enabled locale gate — preserves Pack 02 UX).
 * `automatic_warm` additionally requires contentTranslationEnabled.
 * `search_discovery` requires enabled + searchEnabled (Step 06C.1 / 06C.2A).
 *
 * Step 06C.2A — coverage-aware skip:
 * - search_discovery skips when discovery fields are already covered (never downgrade full CT)
 * - automatic_warm skips only when full eligible coverage is complete (compact → full upgrade)
 */
export async function getOrCreateContentTranslation(input: {
  sourceKind: ContentTranslationSourceKind;
  sourceRecordId: string;
  targetLanguage: LanguageCode;
  generateIfMissing?: boolean;
  /**
   * Pack 02G / Step 06C.1 / 06C.2A: on_demand | automatic_warm | search_discovery.
   * Locale gates differ; provider/persistence identity unchanged.
   */
  intent?: ContentTranslationIntent;
  /**
   * Exact-record force rematerialization: rebuild a usable machine CURRENT
   * translation. Never overrides human / author-approved translations.
   */
  forceRegenerate?: boolean;
  /** Internal one-shot warm option, supplied only inside the scoped recovery fence. */
  scopedRecoveryVersion?: string;
}): Promise<{
  readonly source: LoadedTranslatableSource;
  readonly translation: TranslatedContentRecord | null;
  readonly generated: boolean;
}> {
  const intent: ContentTranslationIntent = input.intent ?? "on_demand";
  const scopedVersion = input.scopedRecoveryVersion;
  const scoped = scopedVersion !== undefined;
  if (scoped && (!isScopedRecoveryDispatch() || !isScopedCtRecoveryKind(input.sourceKind) || intent !== "automatic_warm" ||
      input.forceRegenerate || !input.generateIfMissing ||
      process.env.CONTENT_TRANSLATION_PERSISTENCE?.trim().toLowerCase() === "memory")) {
    throw new TranslationProviderError("bad_request", "Invalid scoped content translation request.");
  }

  // Unsupported Search discovery kinds: never silently full-translate (check before load).
  if (intent === "search_discovery" && !isSearchDiscoveryMappedSourceKind(input.sourceKind)) {
    throw new TranslationProviderError(
      "bad_request",
      `Search discovery content translation is not supported for sourceKind: ${input.sourceKind}.`,
    );
  }

  const loadSource = () => scoped
    ? loadScopedCtSource(input.sourceKind, input.sourceRecordId)
    : loadTranslatableSource(input);
  const source = await loadSource();
  if (!source) {
    throw new TranslationProviderError("bad_request", "Source content was not found.");
  }

  const scopedPlan = scoped ? planScopedCtRecovery(source) : null;
  if (scoped) {
    if (source.sourceVersion !== scopedVersion || isContentTranslationFrozen() ||
        !scopedPlan || !await readScopedCtRegistryEligibility(input.targetLanguage)) {
      return { source, translation: null, generated: false };
    }
  } else {
    await markStaleTranslationsForSource({
      sourceKind: source.sourceKind,
      sourceRecordId: source.sourceRecordId,
      liveSourceVersion: source.sourceVersion,
    });
    // Pack 02H — stale rows must stop contributing as current searchable text on next rebuild.
    await invalidateGlobalSearchIndexLazy();
  }

  const targetLanguage =
    scoped ? input.targetLanguage
      : intent === "automatic_warm"
      ? await assertAutomaticContentTranslationTargetLocale(input.targetLanguage)
      : intent === "search_discovery"
        ? await assertSearchDiscoveryTargetLocale(input.targetLanguage)
        : await assertEnabledSelectableLocale(input.targetLanguage);

  if (
    isRedundantTargetLanguage({
      sourceLanguage: source.sourceLanguage,
      targetLanguage,
    })
  ) {
    return { source, translation: null, generated: false };
  }

  const fullProviderFields = sanitizeFieldsForAutomaticTranslation({
    sourceKind: source.sourceKind,
    fields: source.fields,
  });

  let providerFields = fullProviderFields;
  if (intent === "search_discovery") {
    const projected = projectFieldsToSearchDiscoveryAllowlist({
      sourceKind: source.sourceKind,
      fields: fullProviderFields,
    });
    if (!projected || Object.keys(projected).length === 0) {
      return { source, translation: null, generated: false };
    }
    // Re-sanitize projected bag so NON_TRANSLATABLE / allowlist rules still apply.
    providerFields = sanitizeFieldsForAutomaticTranslation({
      sourceKind: source.sourceKind,
      fields: projected,
    });
    if (Object.keys(providerFields).length === 0) {
      return { source, translation: null, generated: false };
    }
  }

  const existing = await findContentTranslation({
    sourceKind: source.sourceKind,
    sourceRecordId: source.sourceRecordId,
    sourceVersion: source.sourceVersion,
    targetLanguage,
  });
  if (scoped && existing) {
    if (existing.translationKind === "human" || existing.translationKind === "author-approved") {
      return { source, translation: existing, generated: false };
    }
    const concepts = await listPersistedTerminologyConcepts();
    const validity = classifyContentTranslationForReconciliation({
      translation: existing,
      liveSourceVersion: source.sourceVersion,
      originalFields: fullProviderFields,
      concepts,
    });
    if (validity.reconciliationState === "READY" && validity.presentationEligible) {
      return { source, translation: existing, generated: false };
    }
  }
  if (!scoped && existing && !existing.stale) {
    const protectedAuthority =
      existing.translationKind === "human" ||
      existing.translationKind === "author-approved";
    if (protectedAuthority) {
      return { source, translation: existing, generated: false };
    }
    if (!input.forceRegenerate) {
      if (intent === "search_discovery") {
        if (
          contentTranslationCoversRequiredSourceFields({
            sourceKind: source.sourceKind,
            sourceFields: providerFields,
            translatedContent: existing.translatedContent,
          })
        ) {
          return { source, translation: existing, generated: false };
        }
        // Discovery incomplete — regenerate compact (must not run when full already covers).
      } else if (intent === "automatic_warm") {
        if (
          contentTranslationCoversRequiredSourceFields({
            sourceKind: source.sourceKind,
            sourceFields: fullProviderFields,
            translatedContent: existing.translatedContent,
          })
        ) {
          // Gate C — coverage alone is not READY. INVALID / input-STALE must regenerate.
          let concepts: Awaited<ReturnType<typeof loadPublishedTerminologyConcepts>> =
            [];
          try {
            concepts = await loadPublishedTerminologyConcepts();
          } catch {
            concepts = [];
          }
          const validity = classifyContentTranslationForReconciliation({
            translation: existing,
            liveSourceVersion: source.sourceVersion,
            originalFields: fullProviderFields,
            concepts,
          });
          if (validity.reconciliationState === "READY") {
            return { source, translation: existing, generated: false };
          }
        }
        // Compact, incomplete, INVALID, or STALE — fall through to regenerate/replace.
      } else {
        // on_demand: preserve prior "any current row skips" contract.
        return { source, translation: existing, generated: false };
      }
    }
  }

  if (!input.generateIfMissing) {
    return { source, translation: existing, generated: false };
  }

  assertCanonicalSourceEligibleForTranslation({
    source: toEligibilitySource(source),
    intent,
  });

  if (isContentTranslationFrozen()) {
    return { source, translation: existing, generated: false };
  }

  const provider = resolveTranslationProvider();
  if (scoped && provider.providerId !== "gemini") {
    return { source, translation: null, generated: false };
  }
  const scopedConcepts = scoped ? await listPersistedTerminologyConcepts() : null;
  let terminologyContext: string;
  try {
    terminologyContext = scopedConcepts ? formatScopedCtTerminology(scopedConcepts, targetLanguage)
      : await resolveProviderTerminologyContext(targetLanguage);
  } catch (error) {
    if (error instanceof TerminologyGlossaryValidationError) {
      throw new TranslationProviderError("unsupported_language", error.message);
    }
    throw error;
  }
  const liveScopedPlan = scoped ? planScopedCtRecovery(source, terminologyContext) : null;
  if (scoped && !liveScopedPlan) {
    return { source, translation: null, generated: false };
  }

  let translatedFields: Record<string, string>;
  let translationProviderId = provider.providerId;

  // Discovery uses the generic structured path even for CA — Search fields are
  // title/summary only and must not pull the full lifecycle-slot hop.
  const useCaLifecycleHop =
    source.sourceKind === "collaborative_analysis" && intent !== "search_discovery";

  const translateStructuredPayload = async (
    payload: Readonly<Record<string, string>>,
  ): Promise<Record<string, string>> => {
    const responseSchema = contentTranslationStructuredResponseSchema(payload);
    const result = await runLocalizationProviderRequest(async () => {
      if (scoped && (isContentTranslationFrozen() ||
          (await loadSource())?.sourceVersion !== scopedVersion ||
          !await readScopedCtRegistryEligibility(targetLanguage))) {
        throw new TranslationProviderError("bad_request", "Scoped translation identity changed before dispatch.");
      }
      return provider.translate({
        sourceLanguage: source.sourceLanguage,
        targetLanguage,
        text: JSON.stringify(payload),
        contentType: "structured_json",
        sourceRecordId: source.sourceRecordId,
        sourceVersion: source.sourceVersion,
        terminologyContext,
        safetyCleared: true,
        ...(responseSchema ? { responseSchema } : {}),
      });
    });
    translationProviderId = result.providerId;
    try {
      const parsed = parseStructuredTranslation(result.translatedText);
      if (scoped) {
        for (const key of Object.keys(payload)) {
          if (typeof parsed[key] !== "string" || !parsed[key]!.trim()) {
            throwMalformedStructuredProviderPayload(result);
          }
        }
      }
      return parsed;
    } catch (error) {
      if (error instanceof ContentTranslationValidationError) throw error;
      throwMalformedStructuredProviderPayload(result);
    }
  };

  if (useCaLifecycleHop) {
    // 03C.5 / 03C.5C — extract lifecycle slots; validate machine prose before
    // glossary reassembly so preferredTerm cannot fake translation quality.
    translationProviderId = provider.providerId;
    translatedFields = await translateCollaborativeAnalysisFieldsWithLifecycleSlots({
      sanitizedFields: providerFields,
      sourceLanguage: source.sourceLanguage,
      targetLanguage,
      translatePayload: (payload) =>
        translateContentTranslationFieldMap({
          fields: payload,
          translate: translateStructuredPayload,
          ...(scoped && liveScopedPlan
            ? { maxOutputTokens: liveScopedPlan.maxOutputTokens, pacingDeadlineMs: scopedRecoveryDispatchByMs() }
            : {}),
        }),
    });

    // Final bag: allowlist / key shape only. Machine prose + civic title already
    // validated against the provider machine payload inside the CA lifecycle hop.
    // Pack 1.2 — require all eligible non-empty source fields before CURRENT upsert.
    translatedFields = filterTranslatedFieldsToSourceAllowlist({
      sourceKind: source.sourceKind,
      sourceFields: providerFields,
      translatedFields,
    });
    assertEligibleSourceFieldsFullyTranslated({
      sourceKind: source.sourceKind,
      sourceFields: providerFields,
      translatedFields,
    });
    assertSubstantiveProseTranslated({
      sourceKind: source.sourceKind,
      sourceLanguage: source.sourceLanguage,
      targetLanguage,
      sourceFields: providerFields,
      translatedFields,
    });
    assertStructuredJsonIntegrity({
      sourceFields: providerFields,
      translatedFields,
    });
  } else {
    // Scoped recovery reuses the existing chunk planner and spends only the
    // approved request count. Pacing waits happen strictly before provider admission
    // and request reservation, bounded by the authorization window.
    translatedFields = await translateContentTranslationFieldMap({
      fields: providerFields,
      translate: translateStructuredPayload,
      ...(scoped && liveScopedPlan
        ? { maxOutputTokens: liveScopedPlan.maxOutputTokens, pacingDeadlineMs: scopedRecoveryDispatchByMs() }
        : {}),
    });

    // Pack 02G Task 07C / 07E.1 / 08J / Pack 1.2 — keep AUTO_TRANSLATABLE projection
    // keys; require full eligible coverage; reject all-unchanged prose; require civic titles.
    translatedFields = filterTranslatedFieldsToSourceAllowlist({
      sourceKind: source.sourceKind,
      sourceFields: providerFields,
      translatedFields,
    });
    assertEligibleSourceFieldsFullyTranslated({
      sourceKind: source.sourceKind,
      sourceFields: providerFields,
      translatedFields,
    });
    assertTranslatedProseChangedFromSource({
      sourceKind: source.sourceKind,
      sourceLanguage: source.sourceLanguage,
      targetLanguage,
      sourceFields: providerFields,
      translatedFields,
    });
    assertCivicTitleFieldsTranslatedFromSource({
      sourceKind: source.sourceKind,
      sourceLanguage: source.sourceLanguage,
      targetLanguage,
      sourceFields: providerFields,
      translatedFields,
    });
    assertSubstantiveProseTranslated({
      sourceKind: source.sourceKind,
      sourceLanguage: source.sourceLanguage,
      targetLanguage,
      sourceFields: providerFields,
      translatedFields,
    });
    assertStructuredJsonIntegrity({
      sourceFields: providerFields,
      translatedFields,
    });
  }
  // Pack 08I.5 — Blog HTML body: re-sanitize after provider so markup stays structurally safe.
  if (source.sourceKind === "blog_post" && typeof translatedFields.content === "string") {
    translatedFields = {
      ...translatedFields,
      content: sanitizeBlogHtml(translatedFields.content),
    };
  }
  if (scoped) {
    assertEligibleSourceFieldsFullyTranslated({
      sourceKind: source.sourceKind,
      sourceFields: providerFields,
      translatedFields,
    });
    assertStructuredJsonIntegrity({
      sourceFields: providerFields,
      translatedFields,
    });
  }

  const liveSource = await loadSource();
  if (!liveSource || liveSource.sourceVersion !== source.sourceVersion) {
    throw new TranslationProviderError(
      "unavailable",
      "Content translation source version changed during generation.",
    );
  }

  const concepts = scopedConcepts ?? await loadPublishedTerminologyConcepts();
  const sourceText = collectSourceTextLeaves(providerFields);
  const translatedText = collectSourceTextLeaves(translatedFields);
  const inputVersion = buildLocalizationInputVersionFromConcepts({
    sourceVersion: source.sourceVersion,
    targetLocale: targetLanguage,
    concepts,
    sourceText,
  });
  const terminologyAssessment = assessRequiredTerminologyProtection({
    concepts,
    targetLocale: targetLanguage,
    sourceText,
    translatedText,
  });
  const terminologyDiagnostics = terminologyQualityDiagnosticsForPublication(
    terminologyAssessment,
  );
  if (terminologyDiagnostics.length > 0) {
    logger.info("content_translation.terminology_quality_diagnostic", {
      component: "content-translation",
      sourceKind: source.sourceKind,
      sourceRecordId: source.sourceRecordId,
      targetLanguage,
      diagnostics: terminologyDiagnostics.map(
        (violation) => `${violation.conceptId}:${violation.reason}`,
      ),
    });
  }

  const record: TranslatedContentRecord = {
    translationId: existing?.translationId ?? `translation-${randomUUID()}`,
    sourceKind: source.sourceKind,
    sourceRecordId: source.sourceRecordId,
    sourceVersion: source.sourceVersion,
    sourceLanguage: source.sourceLanguage,
    targetLanguage,
    translatedContent: translatedFields,
    translationProvider: translationProviderId,
    translationKind: "machine",
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    stale: false,
    freshness: "current",
    localizationInputVersion: inputVersion.localizationInputVersion,
  };

  if (scoped) {
    const liveConcepts = await listPersistedTerminologyConcepts();
    const liveInput = buildLocalizationInputVersionFromConcepts({
      sourceVersion: source.sourceVersion,
      targetLocale: targetLanguage,
      concepts: liveConcepts,
      sourceText: collectSourceTextLeaves(providerFields),
    }).localizationInputVersion;
    const liveRow = await findContentTranslation({
      sourceKind: source.sourceKind,
      sourceRecordId: source.sourceRecordId,
      sourceVersion: source.sourceVersion,
      targetLanguage,
    });
    if (isContentTranslationFrozen() || !await readScopedCtRegistryEligibility(targetLanguage) ||
        (await loadSource())?.sourceVersion !== scopedVersion ||
        liveInput !== record.localizationInputVersion) {
      return { source, translation: existing, generated: false };
    }
    if (!existing) {
      if (liveRow || !await insertContentTranslationMongoIfAbsent(record)) {
        return { source, translation: liveRow, generated: false };
      }
    } else if (
      !liveRow ||
      typeof existing.updatedAt !== "string" ||
      liveRow.translationId !== existing.translationId ||
      liveRow.updatedAt !== existing.updatedAt ||
      liveRow.translationKind !== "machine" ||
      !await replaceScopedMachineContentTranslationMongo(record, {
        translationId: existing.translationId,
        updatedAt: existing.updatedAt,
        ...(typeof existing.localizationInputVersion === "string"
          ? { localizationInputVersion: existing.localizationInputVersion }
          : {}),
      })
    ) {
      return { source, translation: liveRow ?? existing, generated: false };
    }
  } else {
    await upsertContentTranslation(record);
  }
  // Pack 02H — translation upsert invalidates search index; rebuild on next query.
  await invalidateGlobalSearchIndexLazy();
  return { source, translation: record, generated: true };
}

/**
 * Participant-facing original fields never show raw `{lifecycleStage:...}`
 * tokens; the stored source (and its sourceVersion) keeps them.
 */
function presentOriginalFieldsForDisplay(source: {
  readonly sourceKind: ContentTranslationSourceKind;
  readonly fields: Record<string, string>;
}): Record<string, string> {
  if (source.sourceKind === "collaborative_analysis") {
    return presentCollaborativeAnalysisCanonicalFields(source.fields);
  }
  if (source.sourceKind === "petition") {
    return presentLifecycleStageTokenFieldsAsEnglish(source.fields);
  }
  return source.fields;
}

export async function resolvePublicTranslatedContent(input: {
  sourceKind: ContentTranslationSourceKind;
  sourceRecordId: string;
  participantId?: string;
  preferredReadingLanguage?: LanguageCode;
  translationPreference?: TranslationDisplayPreference;
  generateIfMissing?: boolean;
}): Promise<ResolvedTranslatedDisplay<Record<string, string>>> {
  if (PUBLIC_RESOLVE_GATED_SOURCE_KINDS.has(input.sourceKind)) {
    const gated = await loadTranslatableSource(input);
    if (!gated?.isPublished) {
      throw new TranslationProviderError("bad_request", "Source content was not found.");
    }
  }

  const language = await resolveParticipantLanguageContext(input.participantId);
  const preferredReadingLanguage = await resolveLocaleWithEnglishFallback(
    input.preferredReadingLanguage ?? language.preferredReadingLanguage,
  );
  const translationPreference =
    input.translationPreference ?? language.translationDisplayPreference;

  let translations = await listContentTranslationsForSource({
    sourceKind: input.sourceKind,
    sourceRecordId: input.sourceRecordId,
  });

  if (input.generateIfMissing) {
    try {
      // Public Web generate remains on_demand — enabled locale is sufficient.
      const created = await getOrCreateContentTranslation({
        sourceKind: input.sourceKind,
        sourceRecordId: input.sourceRecordId,
        targetLanguage: preferredReadingLanguage,
        generateIfMissing: true,
        intent: "on_demand",
      });
      if (created.translation) {
        translations = await listContentTranslationsForSource({
          sourceKind: input.sourceKind,
          sourceRecordId: input.sourceRecordId,
        });
      }
      return resolveStructuredTranslatedDisplay({
        originalFields: presentOriginalFieldsForDisplay(created.source),
        originalLanguage: created.source.sourceLanguage,
        preferredReadingLanguage,
        translationPreference,
        translations: translations.map((item) =>
          item.sourceVersion === created.source.sourceVersion
            ? item
            : { ...item, stale: true, freshness: "stale" as const },
        ),
      });
    } catch (error) {
      // Provider failure → original, never empty / never mutate source.
      if (error instanceof TranslationProviderError) {
        const source = await loadTranslatableSource(input);
        if (!source) {
          throw error;
        }
        return resolveStructuredTranslatedDisplay({
          originalFields: presentOriginalFieldsForDisplay(source),
          originalLanguage: source.sourceLanguage,
          preferredReadingLanguage,
          translationPreference,
          translations,
        });
      }
      throw error;
    }
  }

  const source = await loadTranslatableSource(input);
  if (!source) {
    throw new TranslationProviderError("bad_request", "Source content was not found.");
  }

  translations = translations.map((item) =>
    item.sourceVersion === source.sourceVersion
      ? item
      : { ...item, stale: true, freshness: "stale" as const },
  );

  return resolveStructuredTranslatedDisplay({
    originalFields: presentOriginalFieldsForDisplay(source),
    originalLanguage: source.sourceLanguage,
    preferredReadingLanguage,
    translationPreference,
    translations,
  });
}
