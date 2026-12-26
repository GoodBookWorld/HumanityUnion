import type {
  LanguageRegistryRecord,
  LocalizationContentStatusEntry,
  LocalizationRecoveryIdentity,
  LocalizationRecoveryPlanExclusion,
  LocalizationRecoveryPlanItem,
} from "@hu/types";

import { AdministrationValidationError } from "../administration/administration.errors.js";
import { listAdminPersistedLanguagesForDiagnostics } from "./language-registry/language-registry.service.js";
import { readAdminLocalizationContentStatus } from "./localization-content-status.service.js";
import {
  groupedRecoveryItemKey,
  groupedRecoveryLimits,
  isCivicMediaCtIdentity,
} from "./grouped-localization-recovery-contract.js";
import { approvedRecoveryModel } from "./scoped-localization-recovery-evidence.js";
import { recoveryIdentityDigest } from "./scoped-localization-recovery-contract.js";
import { qualifyScopedLocalizationRecovery } from "./scoped-localization-recovery.service.js";
import { recoveryReadOptions, recoveryRuns } from "./scoped-localization-recovery-store.js";
import { readWebUiGeminiPricingSettings } from "../web-ui-message-packs/web-ui-gemini-pricing.js";

export type GroupedRecoveryDiscovery = {
  readonly discovery: "complete" | "incomplete";
  readonly incompleteReasons: readonly string[];
  readonly languages: readonly LanguageRegistryRecord[];
  readonly items: readonly LocalizationRecoveryPlanItem[];
  readonly exclusions: readonly LocalizationRecoveryPlanExclusion[];
  readonly pricingRevision: string;
  readonly model: string;
};

const STANDING_UNMEASURED = new Set([
  "petition", "improvement_proposal", "civic_archive_legacy", "PLP_NON_MEDIA_SOURCES", "civic_media",
]);

function eligible(record: LanguageRegistryRecord): boolean {
  return record.enabled && record.contentTranslationEnabled && record.locale.toLowerCase() !== "en";
}

function unexpectedUnmeasured(values: readonly string[]): boolean {
  return values.some((value) => !STANDING_UNMEASURED.has(value));
}

function exclusion(
  entry: Pick<LocalizationContentStatusEntry, "locale" | "owner" | "kind" | "sourceId" | "version">,
  reason: string,
): LocalizationRecoveryPlanExclusion {
  return {
    locale: entry.locale, owner: entry.owner, kind: entry.kind, sourceId: entry.sourceId,
    version: entry.version, reason,
  };
}

function identityFromEntry(entry: LocalizationContentStatusEntry): LocalizationRecoveryIdentity | null {
  if (entry.state !== "gap" || !entry.recoveryCandidate || !entry.version || !entry.sourceId) return null;
  return {
    owner: entry.owner, locale: entry.locale, kind: entry.kind, sourceId: entry.sourceId, version: entry.version,
    ...(entry.schemaVersion !== undefined ? { schemaVersion: entry.schemaVersion } : {}),
  };
}

async function busyOrUncertain(identity: LocalizationRecoveryIdentity): Promise<string | null> {
  const versionDigest = recoveryIdentityDigest(identity);
  const uncertain = await recoveryRuns().findOne({
    documentType: "run", versionDigest, state: "uncertain",
  }, { ...recoveryReadOptions, projection: { _id: 1 } });
  if (uncertain) return "uncertain_prior_request";
  const active = await recoveryRuns().findOne({
    documentType: "run",
    "identity.owner": identity.owner, "identity.kind": identity.kind, "identity.sourceId": identity.sourceId,
    "identity.locale": identity.locale, state: { $in: ["queued", "running"] },
  }, { ...recoveryReadOptions, projection: { _id: 1 } });
  return active ? "recovery_already_active" : null;
}

export async function discoverGroupedLocalizationRecovery(input: {
  actorUserId: string;
  languageIds?: unknown;
}): Promise<GroupedRecoveryDiscovery> {
  const languages = await listAdminPersistedLanguagesForDiagnostics(input.actorUserId);
  const requested = input.languageIds == null || input.languageIds === "all"
    ? languages.filter(eligible)
    : Array.isArray(input.languageIds)
      ? input.languageIds.map((id) => {
        if (typeof id !== "string" || !id.trim()) {
          throw new AdministrationValidationError("Select eligible languages or all languages.");
        }
        const record = languages.find((row) => row.languageId === id);
        if (!record || !eligible(record)) {
          throw new AdministrationValidationError("Select eligible languages or all languages.");
        }
        return record;
      })
      : null;
  if (!requested) throw new AdministrationValidationError("Select eligible languages or all languages.");
  const unique = [...new Map(requested.map((row) => [row.languageId, row])).values()];
  const limits = groupedRecoveryLimits();
  if (unique.length === 0) throw new AdministrationValidationError("No eligible languages are available for recovery planning.");
  if (unique.length > limits.maxLocales) {
    throw new AdministrationValidationError("The selected language scope exceeds the recovery planning limit.");
  }

  const config = approvedRecoveryModel();
  const pricing = await readWebUiGeminiPricingSettings();
  if (!config || pricing.status !== "current" || !pricing.revision || pricing.policy.model !== config.geminiModel) {
    throw new AdministrationValidationError("Scoped recovery planning requires enabled recovery and current Gemini pricing.");
  }

  const incompleteReasons: string[] = [];
  const exclusions: LocalizationRecoveryPlanExclusion[] = [];
  const items: LocalizationRecoveryPlanItem[] = [];
  const seen = new Set<string>();
  let inspected = 0;

  const pushExclusion = (row: LocalizationRecoveryPlanExclusion) => {
    if (exclusions.length < limits.maxExclusions) exclusions.push(row);
  };

  for (const language of unique) {
    let cursor: string | undefined;
    let pages = 0;
    const candidates: LocalizationContentStatusEntry[] = [];
    try {
      for (;;) {
        if (pages >= limits.maxPagesPerLocale) {
          incompleteReasons.push(`coverage_page_limit:${language.locale}`);
          break;
        }
        const page = await readAdminLocalizationContentStatus({
          actorUserId: input.actorUserId,
          languageId: language.languageId,
          cursor,
          refresh: pages === 0 ? "1" : undefined,
        });
        pages += 1;
        if (page.owners.some((owner) => owner.measurement === "unavailable" || unexpectedUnmeasured(owner.unmeasured))) {
          incompleteReasons.push(`coverage_unmeasured:${language.locale}`);
        }
        if (pages === 1 && page.owners.some((owner) => owner.unmeasured.includes("civic_media"))) {
          pushExclusion({
            locale: language.locale, owner: "ct", kind: "civic_media", sourceId: "civic-media-center",
            version: null, reason: "civic_media_ct_excluded",
          });
        }
        for (const entry of page.entries) {
          if (entry.state === "historical_failure") {
            pushExclusion(exclusion(entry, "historical_failure"));
            continue;
          }
          if (entry.state === "potential") {
            pushExclusion(exclusion(entry, "potential_gap"));
            continue;
          }
          if (entry.state === "unknown" || !entry.version) {
            pushExclusion(exclusion(entry, entry.reason || "unresolved_source"));
            continue;
          }
          if (entry.state === "pending" || entry.state === "running") {
            pushExclusion(exclusion(entry, "busy_identity"));
            continue;
          }
          if (entry.state !== "gap") continue;
          if (!entry.recoveryCandidate) {
            pushExclusion(exclusion(entry, "busy_or_unmeasured_work"));
            continue;
          }
          candidates.push(entry);
        }
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
    } catch {
      incompleteReasons.push(`coverage_unavailable:${language.locale}`);
      continue;
    }

    for (const entry of candidates) {
      const identity = identityFromEntry(entry);
      if (!identity) {
        pushExclusion(exclusion(entry, "unresolved_source"));
        continue;
      }
      const key = groupedRecoveryItemKey(identity);
      if (seen.has(key)) continue;
      seen.add(key);
      if (isCivicMediaCtIdentity(identity)) {
        pushExclusion(exclusion(entry, "civic_media_ct_excluded"));
        continue;
      }
      if (inspected >= limits.maxInspectedCandidates || items.length >= limits.maxItems) {
        incompleteReasons.push("planning_limit");
        break;
      }
      inspected += 1;
      const busy = await busyOrUncertain(identity);
      if (busy) {
        pushExclusion(exclusion(entry, busy));
        continue;
      }
      let qualified;
      try {
        qualified = await qualifyScopedLocalizationRecovery({
          actorUserId: input.actorUserId, languageId: language.languageId, identity,
        });
      } catch {
        incompleteReasons.push(`inspection_unavailable:${language.locale}:${identity.sourceId}`);
        continue;
      }
      if (qualified.state !== "ready" || qualified.maxRequests == null || qualified.estimatedUsdMicros == null) {
        const reason = qualified.reason.includes("human") || qualified.reason.includes("protected")
          ? "protected_manual_translation"
          : qualified.state === "unavailable" ? "recovery_unavailable" : qualified.reason;
        pushExclusion(exclusion(entry, reason));
        if (qualified.state === "unavailable") incompleteReasons.push(`recovery_unavailable:${language.locale}`);
        continue;
      }
      if (identity.owner === "plp" && identity.kind === "civic_media_trusted" && qualified.identity.version !== identity.version) {
        pushExclusion(exclusion(entry, "trusted_media_source_version_changed"));
        continue;
      }
      items.push({
        key, languageId: language.languageId, identity: qualified.identity,
        classification: qualified.classification ?? qualified.reason, reason: qualified.reason,
        maxRequests: qualified.maxRequests, estimatedUsdMicros: qualified.estimatedUsdMicros,
        state: "pending", requests: 0, observedUsdMicros: null,
      });
    }
    if (incompleteReasons.includes("planning_limit")) break;
  }

  return {
    discovery: incompleteReasons.length ? "incomplete" : "complete",
    incompleteReasons,
    languages: unique,
    items,
    exclusions,
    pricingRevision: pricing.revision,
    model: config.geminiModel,
  };
}
