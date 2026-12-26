import {
  assertProviderPayloadHasNoBrandArtifacts,
  buildProviderOwnedMachinePayload,
  DEFAULT_PLATFORM_LANGUAGE,
  isAuthoritativeMachineLocalizedPlpEntityType,
  normalizeLanguageRegistryLocaleKey,
  plpBuildWorkKey,
  type LanguageCode,
  type LocalizationRecoveryIdentity,
} from "@hu/types";
import type { ClientSession } from "mongodb";

import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { connectMongoClient } from "../../infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import { LanguageRegistryConflictError } from "./language-registry/language-registry.errors.js";
import { inspectScopedPlpSource } from "./localization-content-status-plp.js";
import { resolveMediaPlpOperatorMaxProviderInputBytes } from "./media-plp-materializer/constants.js";
import {
  encodePlpTranslationsContract,
  planPlpProviderBatches,
  PLP_GEMINI_TRANSLATIONS_RESPONSE_SCHEMA,
} from "./media-plp-materializer/provider-response-contract.js";
import { buildThinGeminiMediaPlpSystemInstruction } from "./media-plp-materializer/thin-gemini-prompt.js";
import { getPublishedLocalizationPersistenceMode } from "./published-localized-presentation/persistence/repository.js";
import { runUniversalPlpBuild } from "./published-localized-presentation/universal/build-pipeline.js";
import {
  getPlpAutoBuildWorkByKey,
  insertScopedPlpAutoBuildWork,
  scopedPlpRecoveryWorkKey,
  usePlpAutoBuildWorkMemory,
  type PlpAutoBuildWorkRecord,
} from "./published-localized-presentation/universal/plp-auto-build-work.repository.js";
import { collectMachineAutoValues } from "./published-localized-presentation/universal/process-plp-build-request.js";
import { parsePlpAutoBuildLocaleOpsLimiter } from "./published-localized-presentation/universal/public-source-mutation-bridge.js";
import {
  isScopedLocalizationRecoveryEnabled,
  parseLocalizationRecoveryIdentity,
  RECOVERY_MAX_OUTPUT_TOKENS,
  RECOVERY_MAX_REQUEST_BYTES,
  recoveryTerminologyBasis,
  type ScopedRecoveryInspection,
} from "./scoped-localization-recovery-contract.js";
import { formatProviderTerminologyContext } from "./terminology-glossary/terminology-glossary.provider-context.js";
import { listPersistedTerminologyConcepts } from "./terminology-glossary/terminology-glossary.repository.js";
import { isContentTranslationFrozen, resolveTranslationConfig } from "./translation.config.js";

function excluded(reason: string): ScopedRecoveryInspection & { state: "excluded" } {
  return { state: "excluded", reason, operations: [], maxRequests: 0, estimatedInputTokens: 0, maxOutputTokens: 0 };
}

function exactPlpIdentity(input: LocalizationRecoveryIdentity) {
  if (typeof input?.locale !== "string" ||
      input.locale.length > 64 || !/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(input.locale) ||
      normalizeLanguageRegistryLocaleKey(input.locale) === DEFAULT_PLATFORM_LANGUAGE) return null;
  try {
    const identity = parseLocalizationRecoveryIdentity(input, input.locale);
    if (identity.owner !== "plp" || !identity.schemaVersion ||
        !isAuthoritativeMachineLocalizedPlpEntityType(identity.kind)) return null;
    return { ...identity, owner: "plp" as const, schemaVersion: identity.schemaVersion };
  } catch {
    return null;
  }
}

function workIdentity(identity: NonNullable<ReturnType<typeof exactPlpIdentity>>, recoveryId: string) {
  return {
    recoveryId,
    entityType: identity.kind,
    entityId: identity.sourceId,
    locale: identity.locale,
    canonicalVersion: identity.version,
    schemaVersion: identity.schemaVersion,
  };
}

function durablePlpRecoveryAvailable(): boolean {
  return !usePlpAutoBuildWorkMemory() && getPublishedLocalizationPersistenceMode() === "mongo";
}

async function localeEligible(locale: string, session?: ClientSession): Promise<boolean> {
  if (isContentTranslationFrozen() || process.env.HU_PLP_AUTO_BUILD_PROCESSOR === "0") return false;
  const limiter = parsePlpAutoBuildLocaleOpsLimiter();
  if (limiter && !limiter.some((allowed) => allowed.toLowerCase() === locale.toLowerCase())) return false;
  await connectMongoClient();
  // Exact persisted Registry row only: no aliases, fallback, or lazy seed writes.
  const row = await getMongoCollection(MONGO_COLLECTIONS.languageRegistry).findOne({ locale }, {
    session,
    projection: { _id: 0, enabled: 1, contentTranslationEnabled: 1 },
    maxTimeMS: 1_500,
  });
  return row?.enabled === true && row.contentTranslationEnabled === true;
}

async function qualifyExactSource(identity: NonNullable<ReturnType<typeof exactPlpIdentity>>, session?: ClientSession) {
  if (!await localeEligible(identity.locale, session)) {
    return { ok: false as const, reason: "PLP_RECOVERY_LOCALE_INELIGIBLE" };
  }
  const live = await inspectScopedPlpSource(identity.locale, identity, session);
  if (live.state !== "gap" && live.state !== "current") return { ok: false as const, reason: live.reason };
  if (live.version !== identity.version || live.schemaVersion !== identity.schemaVersion || !live.contract) {
    return { ok: false as const, reason: "PLP_RECOVERY_SOURCE_OR_SCHEMA_CHANGED" };
  }
  return { ok: true as const, live, contract: live.contract };
}

const TARGET_LOCALE_DISTINCTIVE_SCRIPT: Readonly<Record<string, RegExp>> = {
  ar: /\p{Script=Arabic}/gu,
  he: /\p{Script=Hebrew}/gu,
  ka: /\p{Script=Georgian}/gu,
  uk: /\p{Script=Cyrillic}/gu,
  zh: /\p{Script=Han}/gu,
};

/**
 * Reuses existing PLP auto-value classification to recognize canonical prose
 * already written in the target locale's distinctive script (for example,
 * Ukrainian-authored Trusted Media descriptions when targeting `uk`).
 */
export function isPlpProseAlreadyInTargetLanguage(
  locale: string,
  autoValues: Readonly<Record<string, string>>,
): boolean {
  const baseLocale = normalizeLanguageRegistryLocaleKey(locale).split("-")[0] ?? "";
  const targetScript = TARGET_LOCALE_DISTINCTIVE_SCRIPT[baseLocale];
  if (!targetScript) return false;

  let checkedProse = 0;
  for (const [key, raw] of Object.entries(autoValues)) {
    if (key === "id" || key.endsWith(".id")) continue;
    const text = raw.replace(/\{siteName\}/g, " ").trim();
    if (!text) continue;
    const totalLetters = text.match(/\p{L}/gu)?.length ?? 0;
    if (totalLetters === 0) continue;
    checkedProse += 1;
    const targetLetters = text.match(targetScript)?.length ?? 0;
    if (targetLetters / totalLetters <= 0.5) {
      return false;
    }
  }
  return checkedProse > 0;
}

/** Match the normal Brand-stripped batch planner. The HTTP guard meters the actual body. */
export function planScopedPlpRequest(
  autoValues: Readonly<Record<string, string>>,
  locale: string,
  terminologyContext: string,
  maxOutputTokens: number,
): Pick<ScopedRecoveryInspection, "estimatedInputTokens" | "maxOutputTokens"> | null {
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0 ||
      maxOutputTokens > RECOVERY_MAX_OUTPUT_TOKENS || !terminologyContext.trim()) return null;
  const { payload } = buildProviderOwnedMachinePayload(autoValues);
  if (assertProviderPayloadHasNoBrandArtifacts(payload).length > 0) return null;
  const batches = planPlpProviderBatches(payload);
  if (batches.length !== 1) return null;
  const text = JSON.stringify(encodePlpTranslationsContract(batches[0]!));
  if (Buffer.byteLength(text, "utf8") > resolveMediaPlpOperatorMaxProviderInputBytes()) return null;
  const system = buildThinGeminiMediaPlpSystemInstruction({
    sourceLanguage: DEFAULT_PLATFORM_LANGUAGE,
    targetLanguage: locale,
    terminologyContext,
    contentType: "structured_json",
  });
  // UTF-8 bytes (not chars/4) plus envelope headroom, including JSON escaping.
  const estimatedInputTokens = Buffer.byteLength(JSON.stringify({
    system, text, responseSchema: PLP_GEMINI_TRANSLATIONS_RESPONSE_SCHEMA,
  }), "utf8") + 512;
  return estimatedInputTokens <= RECOVERY_MAX_REQUEST_BYTES ? { estimatedInputTokens, maxOutputTokens } : null;
}

async function qualifyRequest(input: LocalizationRecoveryIdentity, session?: ClientSession) {
  const identity = exactPlpIdentity(input);
  if (!identity) return { ok: false as const, inspection: excluded("PLP_RECOVERY_IDENTITY_UNSUPPORTED") };
  if (!durablePlpRecoveryAvailable()) {
    return { ok: false as const, inspection: excluded("PLP_RECOVERY_DURABLE_STORAGE_REQUIRED") };
  }
  try {
    const qualification = await qualifyExactSource(identity, session);
    if (!qualification.ok || qualification.live.state === "current") {
      return { ok: false as const, inspection: excluded(qualification.ok ? "PLP_ALREADY_CURRENT" : qualification.reason) };
    }
    // Ordinary pending/running work may already heal this identity. The scoped
    // row is separately keyed and must not exclude itself on the dispatch recheck.
    const ordinary = await getPlpAutoBuildWorkByKey(plpBuildWorkKey({
      entityType: identity.kind, entityId: identity.sourceId, locale: identity.locale,
    }), session);
    if (ordinary?.status === "pending" || ordinary?.status === "running") {
      return { ok: false as const, inspection: excluded("PLP_RECOVERY_WORK_ALREADY_ACTIVE") };
    }
    const config = resolveTranslationConfig();
    if (config.provider !== "gemini" || !config.geminiApiKey) {
      return { ok: false as const, inspection: excluded("PLP_RECOVERY_FENCED_PROVIDER_UNAVAILABLE") };
    }
    const terminologyConcepts = await listPersistedTerminologyConcepts();
    const terminologyContext = formatProviderTerminologyContext(terminologyConcepts, identity.locale);
    const { autoValues } = collectMachineAutoValues({
      presentation: qualification.contract.canonicalPresentation,
      fieldPolicy: qualification.contract.fieldPolicy,
    });
    if (isPlpProseAlreadyInTargetLanguage(identity.locale, autoValues)) {
      return { ok: false as const, inspection: excluded("PLP_SOURCE_ALREADY_IN_TARGET_LANGUAGE") };
    }
    const plan = planScopedPlpRequest(autoValues, identity.locale, terminologyContext, config.maxOutputTokens);
    if (!plan) return { ok: false as const, inspection: excluded("PLP_RECOVERY_SINGLE_REQUEST_UNPROVEN") };
    return {
      ok: true as const, identity, autoValues, terminologyContext, terminologyConcepts,
      contract: qualification.contract,
      inspection: {
        state: "gap",
        reason: qualification.live.reason,
        operations: ["generateContent"],
        maxRequests: 1,
        ...plan,
        terminologyBasis: recoveryTerminologyBasis(terminologyContext),
      } satisfies ScopedRecoveryInspection,
    };
  } catch {
    return { ok: false as const, inspection: excluded("PLP_RECOVERY_QUALIFICATION_UNAVAILABLE") };
  }
}

export async function inspectScopedPlpRecovery(identity: LocalizationRecoveryIdentity): Promise<ScopedRecoveryInspection> {
  return (await qualifyRequest(identity)).inspection;
}

export async function enqueueScopedPlpRecovery(
  input: LocalizationRecoveryIdentity,
  recoveryId: string,
  session: ClientSession,
): Promise<void> {
  if (!isScopedLocalizationRecoveryEnabled() || !session.inTransaction() ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(recoveryId)) {
    throw new LanguageRegistryConflictError("PLP recovery is not available for this approval.");
  }
  const qualified = await qualifyRequest(input, session);
  if (!qualified.ok) {
    throw new LanguageRegistryConflictError("The exact PLP gap or execution plan changed. Check recovery again.");
  }
  await insertScopedPlpAutoBuildWork({
    ...workIdentity(qualified.identity, recoveryId),
    contentRevision: qualified.contract.contentRevision,
  }, session);
  // The existing safety sweep or the caller's post-commit wake claims it.
}

type ScopedOutcome = "succeeded" | "skipped" | "failed";

export async function processScopedPlpAutoBuildWork(work: PlpAutoBuildWorkRecord): Promise<ScopedOutcome> {
  const marker = work.scopedRecovery;
  if (!marker || !isScopedLocalizationRecoveryEnabled()) return "skipped";
  const identity = exactPlpIdentity({
    owner: "plp",
    kind: work.entityType,
    sourceId: work.entityId,
    locale: marker.locale,
    version: work.canonicalVersion,
    schemaVersion: marker.schemaVersion,
  });
  if (!identity || work.locale !== identity.locale.toLowerCase() ||
      work.workKey !== scopedPlpRecoveryWorkKey(workIdentity(identity, marker.recoveryId))) return "failed";

  const { runScopedLocalizationRecovery } = await import("./scoped-localization-recovery-dispatch.js");
  let outcome: ScopedOutcome = "skipped";
  await runScopedLocalizationRecovery(marker.recoveryId, identity, async () => {
    outcome = "failed";
    outcome = await executeScopedPlpBuild(identity);
    return outcome;
  });
  return outcome;
}

async function executeScopedPlpBuild(identity: NonNullable<ReturnType<typeof exactPlpIdentity>>): Promise<ScopedOutcome> {
  const qualified = await qualifyRequest(identity);
  if (!qualified.ok) return "skipped";
  const { resetMediaPlpMaterializerProviderCallBudget } = await import("./media-plp-materializer/counters.js");
  const { callMediaPlpMaterializerProviderOnce, importMediaPlpMaterializerProvider } =
    await import("./media-plp-materializer/provider-boundary.js");
  const { MEDIA_PLP_THIN_GEMINI_TRANSPORT_ID, ThinGeminiMediaPlpTransport } =
    await import("./media-plp-materializer/thin-gemini-transport.js");
  const imported = await importMediaPlpMaterializerProvider();
  if (imported.PROVIDER_TRANSPORT !== MEDIA_PLP_THIN_GEMINI_TRANSPORT_ID ||
      !(imported.provider instanceof ThinGeminiMediaPlpTransport)) return "failed";
  resetMediaPlpMaterializerProviderCallBudget();
  const result = await callMediaPlpMaterializerProviderOnce({
    ...imported,
    locale: identity.locale as LanguageCode,
    autoValues: qualified.autoValues,
    sourceRecordId: `${identity.kind}:${identity.sourceId}`,
    sourceVersion: identity.version,
    terminologyContext: qualified.terminologyContext,
    terminologyConcepts: qualified.terminologyConcepts,
    singleRequest: true,
  });
  if (!result.ok) return "failed";

  // A concurrent edit/publication must not be overwritten by this older response.
  if (!isScopedLocalizationRecoveryEnabled()) return "skipped";
  const fresh = await qualifyExactSource(identity);
  if (!fresh.ok || fresh.live.state === "current") return "skipped";
  const publication = await runUniversalPlpBuild({
    contract: {
      ...fresh.contract,
      contentRevision: fresh.live.published ? fresh.live.published[1] + 1 : fresh.contract.contentRevision,
    },
    liveCanonicalVersion: identity.version,
    expectedCurrentSnapshotId: fresh.live.published?.[0] ?? null,
    layers: [{ source: "MACHINE", values: result.values, provider: "plp_auto_build" }],
  });
  if (publication.status !== "COMPLETED") return "failed";
  const durable = await qualifyExactSource(identity);
  return durable.ok && durable.live.state === "current" &&
    durable.live.published?.[0] === publication.snapshotId ? "succeeded" : "failed";
}
