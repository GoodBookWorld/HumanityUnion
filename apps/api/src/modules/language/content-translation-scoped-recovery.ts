import type { LanguageCode, LocalizationRecoveryIdentity, TerminologyConcept } from "@hu/types";
import type { ClientSession } from "mongodb";

import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { isBlogPostPubliclyDeliverable } from "../blog/blog-publication-delivery.service.js";
import { findBlogPostById } from "../blog/persistence/blog.repository.js";
import { buildBlogPostTranslatableSource } from "./content-translation-blog-source.js";
import { planContentTranslationRequests } from "./content-translation-chunk-plan-core.js";
import { sanitizeFieldsForAutomaticTranslation } from "./content-translation-eligibility.js";
import type { LoadedTranslatableSource } from "./content-translation.service.js";
import { contentTranslationStructuredResponseSchema } from "./content-translation-structured-response.js";
import { HUMANITY_UNION_TRANSLATION_TERMINOLOGY } from "./hu-terminology-glossary.js";
import { parseLocalizationRecoveryIdentity, RECOVERY_MAX_OUTPUT_TOKENS, RECOVERY_MAX_REQUEST_BYTES } from "./scoped-localization-recovery-contract.js";
import { formatProviderTerminologyContext } from "./terminology-glossary/terminology-glossary.provider-context.js";
import { resolveTranslationConfig } from "./translation.config.js";

export const SCOPED_CT_WARM_REQUESTED = "ScopedContentTranslationWarmRequested" as const;
export const SCOPED_CT_AGGREGATE_TYPE = "ScopedContentTranslationRecovery" as const;

export function scopedCtWarmEventId(recoveryId: string): string {
  return `scoped-ct-warm:${recoveryId}`;
}

export function exactScopedCtIdentity(
  input: unknown,
  locale: string,
): (LocalizationRecoveryIdentity & { owner: "ct"; kind: "blog_post"; locale: LanguageCode }) | null {
  if (!/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(locale) || locale.length > 64) return null;
  try {
    const identity = parseLocalizationRecoveryIdentity(input, locale);
    if (identity.owner !== "ct" || identity.kind !== "blog_post" ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(identity.version) || identity.version === "unloaded") {
      return null;
    }
    return { ...identity, owner: "ct", kind: "blog_post", locale: locale as LanguageCode };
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

export function formatScopedCtTerminology(concepts: readonly TerminologyConcept[], locale: string): string {
  return formatProviderTerminologyContext(concepts, locale) || HUMANITY_UNION_TRANSLATION_TERMINOLOGY;
}

/**
 * V1 proves one structured request, never a partial multi-segment translation.
 * The estimate includes double-escaped content, schema, glossary and headroom
 * for fixed prompt and framing. The HTTP boundary separately bounds the real body.
 */
export function planScopedCtRequest(
  source: Pick<LoadedTranslatableSource, "sourceKind" | "fields">,
  terminologyContext = HUMANITY_UNION_TRANSLATION_TERMINOLOGY,
) {
  if (source.sourceKind !== "blog_post") return null;
  const fields = sanitizeFieldsForAutomaticTranslation(source);
  if (!Object.values(fields).some((value) => value.trim())) return null;
  const maxOutputTokens = resolveTranslationConfig().maxOutputTokens;
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0 ||
      maxOutputTokens > RECOVERY_MAX_OUTPUT_TOKENS) return null;
  const schema = contentTranslationStructuredResponseSchema(fields);
  if (!schema) return null;
  const estimatedInputTokens = Buffer.byteLength(JSON.stringify({
    text: JSON.stringify(fields), schema, terminologyContext,
  })) + 4_096;
  if (estimatedInputTokens > RECOVERY_MAX_REQUEST_BYTES) return null;
  const plan = planContentTranslationRequests(fields, maxOutputTokens);
  if (!plan.capable || plan.mode !== "single" || plan.requests.length !== 1) return null;
  return { estimatedInputTokens, maxOutputTokens };
}
