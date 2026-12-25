import {
  LANGUAGE_ACTIVATION_CT_OWNED_KINDS,
  type ContentTranslationSourceKind,
  type LanguageActivationCtOwnedKind,
  type LanguageCode,
  type LocalizationRecoveryIdentity,
  type TerminologyConcept,
} from "@hu/types";
import type { ClientSession } from "mongodb";

import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { isBlogPostPubliclyDeliverable } from "../blog/blog-publication-delivery.service.js";
import { findBlogPostById } from "../blog/persistence/blog.repository.js";
import { buildBlogPostTranslatableSource } from "./content-translation-blog-source.js";
import {
  planContentTranslationRequests,
  resolveContentTranslationExecutableFields,
} from "./content-translation-chunk-plan-core.js";
import { sanitizeFieldsForAutomaticTranslation } from "./content-translation-eligibility.js";
import type { LoadedTranslatableSource } from "./content-translation.service.js";
import { contentTranslationStructuredResponseSchema } from "./content-translation-structured-response.js";
import { HUMANITY_UNION_TRANSLATION_TERMINOLOGY } from "./hu-terminology-glossary.js";
import { loadNoSeedCivicMediaTranslationSource } from "./language-localization-activation/activation-status-ct-sources.js";
import {
  parseLocalizationRecoveryIdentity,
  RECOVERY_CT_MAX_REQUESTS,
  RECOVERY_MAX_OUTPUT_TOKENS,
  RECOVERY_MAX_REQUEST_BYTES,
} from "./scoped-localization-recovery-contract.js";
import { formatProviderTerminologyContext } from "./terminology-glossary/terminology-glossary.provider-context.js";
import { resolveTranslationConfig } from "./translation.config.js";

export const SCOPED_CT_WARM_REQUESTED = "ScopedContentTranslationWarmRequested" as const;
export const SCOPED_CT_AGGREGATE_TYPE = "ScopedContentTranslationRecovery" as const;

const SCOPED_CT_KINDS = new Set<string>(LANGUAGE_ACTIVATION_CT_OWNED_KINDS);

export type ExactScopedCtIdentity = LocalizationRecoveryIdentity & {
  owner: "ct";
  kind: LanguageActivationCtOwnedKind;
  locale: LanguageCode;
};

export type ScopedCtRecoveryPlan = {
  estimatedInputTokens: number;
  maxOutputTokens: number;
  maxRequests: number;
  estimatedRequests: number;
};

export function scopedCtWarmEventId(recoveryId: string): string {
  return `scoped-ct-warm:${recoveryId}`;
}

export function isScopedCtRecoveryKind(kind: string): kind is LanguageActivationCtOwnedKind {
  return SCOPED_CT_KINDS.has(kind);
}

export function exactScopedCtIdentity(
  input: unknown,
  locale: string,
): ExactScopedCtIdentity | null {
  if (!/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(locale) || locale.length > 64) return null;
  try {
    const identity = parseLocalizationRecoveryIdentity(input, locale);
    if (identity.owner !== "ct" || !isScopedCtRecoveryKind(identity.kind) ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(identity.version) || identity.version === "unloaded") {
      return null;
    }
    return { ...identity, owner: "ct", kind: identity.kind, locale: locale as LanguageCode };
  } catch {
    return null;
  }
}

export function validScopedCtRecoveryId(recoveryId: unknown): recoveryId is string {
  return typeof recoveryId === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(recoveryId);
}

export function parseScopedCtWarmPayload(
  payload: Record<string, unknown>,
  aggregateId: string,
  eventId: string,
) {
  if (payload.commandName !== SCOPED_CT_WARM_REQUESTED ||
      !validScopedCtRecoveryId(payload.recoveryId) ||
      aggregateId !== payload.recoveryId || eventId !== scopedCtWarmEventId(payload.recoveryId)) return null;
  const { identity } = payload;
  if (!identity || typeof identity !== "object" || !("locale" in identity) ||
      typeof identity.locale !== "string") return null;
  const exact = exactScopedCtIdentity(identity, identity.locale);
  return exact ? { recoveryId: payload.recoveryId, identity: exact } : null;
}

export async function readScopedCtRegistryEligibility(locale: string, session?: ClientSession): Promise<boolean> {
  const row = await getMongoCollection(MONGO_COLLECTIONS.languageRegistry).findOne({ locale }, {
    session,
    projection: { _id: 0, enabled: 1, contentTranslationEnabled: 1 },
    maxTimeMS: 1_500,
  });
  return row?.enabled === true && row.contentTranslationEnabled === true;
}

export async function loadScopedCtBlogSource(sourceId: string, session?: ClientSession) {
  const post = await findBlogPostById(sourceId, { session });
  return post?.postId === sourceId && isBlogPostPubliclyDeliverable(post)
    ? buildBlogPostTranslatableSource(post)
    : null;
}

/** Authoritative recovery loaders. Civic Media never uses the seed-capable runtime loader. */
export async function loadScopedCtSource(
  kind: ContentTranslationSourceKind,
  sourceId: string,
  session?: ClientSession,
): Promise<LoadedTranslatableSource | null> {
  if (kind === "blog_post") return loadScopedCtBlogSource(sourceId, session);
  if (kind === "civic_media") return loadNoSeedCivicMediaTranslationSource(session);
  const { loadTranslatableSource } = await import("./content-translation.service.js");
  return loadTranslatableSource({ sourceKind: kind, sourceRecordId: sourceId });
}

export function formatScopedCtTerminology(concepts: readonly TerminologyConcept[], locale: string): string {
  return formatProviderTerminologyContext(concepts, locale) || HUMANITY_UNION_TRANSLATION_TERMINOLOGY;
}

function requestEstimate(
  fields: Readonly<Record<string, string>>,
  terminologyContext: string,
): number | null {
  const schema = contentTranslationStructuredResponseSchema(fields);
  if (!schema) return null;
  const estimatedInputTokens = Buffer.byteLength(JSON.stringify({
    text: JSON.stringify(fields), schema, terminologyContext,
  })) + 4_096;
  return estimatedInputTokens > RECOVERY_MAX_REQUEST_BYTES ? null : estimatedInputTokens;
}

function recoveryOutputCeilings(ordinary: number): number[] {
  return [...new Set([ordinary, 8_192, RECOVERY_MAX_OUTPUT_TOKENS]
    .filter((value) => Number.isSafeInteger(value) && value >= ordinary && value <= RECOVERY_MAX_OUTPUT_TOKENS))]
    .sort((left, right) => left - right);
}

/**
 * Adaptive recovery planning reuses the existing CT chunk planner.
 * Ordinary TRANSLATION_MAX_OUTPUT_TOKENS stays the floor; recovery may raise
 * only the per-request recovery ceiling, up to 16,384, to reduce request count.
 */
export function planScopedCtRecovery(
  source: Pick<LoadedTranslatableSource, "sourceKind" | "fields">,
  terminologyContext = HUMANITY_UNION_TRANSLATION_TERMINOLOGY,
): ScopedCtRecoveryPlan | null {
  if (!isScopedCtRecoveryKind(source.sourceKind)) return null;
  const fields = sanitizeFieldsForAutomaticTranslation(source);
  if (!Object.values(fields).some((value) => value.trim())) return null;
  const executable = resolveContentTranslationExecutableFields({
    sourceKind: source.sourceKind,
    intent: "automatic_warm",
    sanitizedFields: fields,
  });
  if (!executable || !Object.values(executable).some((value) => value.trim())) return null;
  const ordinary = resolveTranslationConfig().maxOutputTokens;
  if (!Number.isSafeInteger(ordinary) || ordinary <= 0 || ordinary > RECOVERY_MAX_OUTPUT_TOKENS) return null;

  let best: ScopedCtRecoveryPlan | null = null;
  for (const maxOutputTokens of recoveryOutputCeilings(ordinary)) {
    const plan = planContentTranslationRequests(executable, maxOutputTokens);
    if (!plan.capable || plan.requests.length < 1 || plan.requests.length > RECOVERY_CT_MAX_REQUESTS) continue;
    let estimatedInputTokens = 0;
    let bounded = true;
    for (const request of plan.requests) {
      const estimate = requestEstimate(request, terminologyContext);
      if (estimate === null) {
        bounded = false;
        break;
      }
      estimatedInputTokens += estimate;
    }
    if (!bounded) continue;
    const candidate = {
      estimatedInputTokens,
      maxOutputTokens,
      maxRequests: plan.requests.length,
      estimatedRequests: plan.requests.length,
    };
    if (!best || candidate.maxRequests < best.maxRequests ||
        (candidate.maxRequests === best.maxRequests && candidate.maxOutputTokens < best.maxOutputTokens)) {
      best = candidate;
    }
  }
  return best;
}

/** Compatibility alias used by existing recovery call sites. */
export function planScopedCtRequest(
  source: Pick<LoadedTranslatableSource, "sourceKind" | "fields">,
  terminologyContext = HUMANITY_UNION_TRANSLATION_TERMINOLOGY,
) {
  return planScopedCtRecovery(source, terminologyContext);
}
