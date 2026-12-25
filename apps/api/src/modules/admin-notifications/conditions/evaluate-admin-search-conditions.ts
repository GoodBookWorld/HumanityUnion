/**
 * AUTO-07B.4B — evaluate stored Search synchronization conditions.
 * Reads Mongo/memory sync state only. Does not call Google or Bing.
 */
import {
  resolveSearchPerformanceConfig,
  type SearchPerformanceConfig,
} from "../../seo-search-performance/search-performance.config.js";
import { resolveSearchProviderStatus } from "../../seo-search-performance/search-performance.service.js";
import {
  getSearchPerformanceStore,
  type SearchPerformanceStore,
} from "../../seo-search-performance/search-performance.store.js";
import type {
  GoogleSitemapStatus,
  SearchProvider,
} from "../../seo-search-performance/search-performance.types.js";
import type { SearchProviderStatus } from "../../seo-search-performance/search-performance.service.js";
import type { EvaluateAdminConditionsResult } from "./admin-condition.types.js";
import {
  ADMIN_SEARCH_BING_CONDITION_KEY,
  ADMIN_SEARCH_CONDITION_KEYS,
  ADMIN_SEARCH_GOOGLE_CONDITION_KEY,
  ADMIN_SEARCH_GOOGLE_SITEMAPS_CONDITION_KEY,
  detectAdminGoogleSitemapCondition,
  detectAdminSearchProviderCondition,
} from "./detect-admin-search-conditions.js";
import {
  evaluateAdminConditionIncidents,
  type EvaluateAdminConditionIncidentsDeps,
} from "./evaluate-admin-condition-incidents.js";

export interface EvaluateAdminSearchConditionsDeps extends EvaluateAdminConditionIncidentsDeps {
  config?: SearchPerformanceConfig;
  store?: SearchPerformanceStore;
  nowDate?: Date;
}

interface ProviderRead {
  readonly configured: boolean;
  readonly status: SearchProviderStatus;
  readonly snapshotExpiresAt: string | null;
  readonly sitemaps: readonly GoogleSitemapStatus[] | null;
}

function mergeResults(
  left: EvaluateAdminConditionsResult,
  right: EvaluateAdminConditionsResult,
): EvaluateAdminConditionsResult {
  return {
    opened: [...left.opened, ...right.opened],
    escalated: [...left.escalated, ...right.escalated],
    recovered: [...left.recovered, ...right.recovered],
    unchanged: [...left.unchanged, ...right.unchanged],
    skipped: [...left.skipped, ...right.skipped],
  };
}

function emptySkipped(): EvaluateAdminConditionsResult {
  return {
    opened: [],
    escalated: [],
    recovered: [],
    unchanged: [],
    skipped: [...ADMIN_SEARCH_CONDITION_KEYS],
  };
}

async function readProviderEvidence(
  provider: SearchProvider,
  config: SearchPerformanceConfig,
  store: SearchPerformanceStore,
  now: Date,
): Promise<ProviderRead> {
  const resolution = config[provider];
  const siteUrl = resolution.configured ? resolution.config.siteUrl : null;
  const state = await store.getSyncState(provider);
  const sameSite = Boolean(siteUrl && state?.siteUrl === siteUrl);
  const status = resolveSearchProviderStatus(resolution.configured, sameSite ? state : null, now);
  const snapshot =
    sameSite && state?.snapshot && Date.parse(state.snapshot.expiresAt) > now.getTime()
      ? state.snapshot
      : null;
  return {
    configured: resolution.configured,
    status,
    snapshotExpiresAt: snapshot?.expiresAt ?? null,
    sitemaps: snapshot?.googleSitemaps ?? null,
  };
}

async function recoverDisabledSearch(
  now: Date,
  deps: EvaluateAdminSearchConditionsDeps,
): Promise<EvaluateAdminConditionsResult> {
  let result = await evaluateAdminConditionIncidents(
    [ADMIN_SEARCH_GOOGLE_CONDITION_KEY],
    detectAdminSearchProviderCondition(ADMIN_SEARCH_GOOGLE_CONDITION_KEY, "Google", false, null),
    deps,
  );
  result = mergeResults(
    result,
    await evaluateAdminConditionIncidents(
      [ADMIN_SEARCH_BING_CONDITION_KEY],
      detectAdminSearchProviderCondition(ADMIN_SEARCH_BING_CONDITION_KEY, "Bing", false, null),
      deps,
    ),
  );
  return mergeResults(
    result,
    await evaluateAdminConditionIncidents(
      [ADMIN_SEARCH_GOOGLE_SITEMAPS_CONDITION_KEY],
      detectAdminGoogleSitemapCondition({ syncEnabled: false, now, evidence: null }),
      deps,
    ),
  );
}

export async function evaluateAdminSearchConditions(
  deps: EvaluateAdminSearchConditionsDeps = {},
): Promise<EvaluateAdminConditionsResult> {
  const config = deps.config ?? resolveSearchPerformanceConfig();
  const store = deps.store ?? getSearchPerformanceStore();
  const now = deps.nowDate ?? new Date();

  if (!config.syncEnabled) {
    return recoverDisabledSearch(now, deps);
  }

  try {
    const google = await readProviderEvidence("google", config, store, now);
    const bing = await readProviderEvidence("bing", config, store, now);
    let result = await evaluateAdminConditionIncidents(
      [ADMIN_SEARCH_GOOGLE_CONDITION_KEY],
      detectAdminSearchProviderCondition(ADMIN_SEARCH_GOOGLE_CONDITION_KEY, "Google", true, {
        configured: google.configured,
        status: google.status,
      }),
      deps,
    );
    result = mergeResults(
      result,
      await evaluateAdminConditionIncidents(
        [ADMIN_SEARCH_BING_CONDITION_KEY],
        detectAdminSearchProviderCondition(ADMIN_SEARCH_BING_CONDITION_KEY, "Bing", true, {
          configured: bing.configured,
          status: bing.status,
        }),
        deps,
      ),
    );
    return mergeResults(
      result,
      await evaluateAdminConditionIncidents(
        [ADMIN_SEARCH_GOOGLE_SITEMAPS_CONDITION_KEY],
        detectAdminGoogleSitemapCondition({
          syncEnabled: true,
          now,
          evidence: {
            status: google.status,
            snapshotExpiresAt: google.snapshotExpiresAt,
            sitemaps: google.sitemaps,
          },
        }),
        deps,
      ),
    );
  } catch {
    return emptySkipped();
  }
}
