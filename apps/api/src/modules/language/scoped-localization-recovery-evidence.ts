import type { LocalizationRecoveryIdentity } from "@hu/types";
import type { ClientSession } from "mongodb";
import { getWebUiCatalogWriteMode } from "../web-ui-message-packs/web-ui-catalog-write-guard.js";
import { WEB_UI_PREPARATION_GEMINI_MODEL } from "../web-ui-message-packs/web-ui-gemini-pricing.js";
import { isScopedLocalizationRecoveryEnabled } from "./scoped-localization-recovery-contract.js";
import { isContentTranslationFrozen, resolveTranslationConfig } from "./translation.config.js";

export function approvedRecoveryModel() {
  const config = resolveTranslationConfig();
  return isScopedLocalizationRecoveryEnabled() && getWebUiCatalogWriteMode() === "guarded" &&
    !isContentTranslationFrozen() && config.provider === "gemini" &&
    config.geminiModel === WEB_UI_PREPARATION_GEMINI_MODEL && !!config.geminiApiKey &&
    Number.isSafeInteger(config.timeoutMs) && config.timeoutMs > 0 && config.timeoutMs <= 60_000
    ? config : null;
}

export async function inspectScopedRecovery(identity: LocalizationRecoveryIdentity) {
  if (identity.owner === "ct") {
    const { inspectScopedCtRecovery } = await import("./scoped-localization-recovery-ct.js");
    return inspectScopedCtRecovery(identity);
  }
  const { inspectScopedPlpRecovery } = await import("./scoped-localization-recovery-plp.js");
  return inspectScopedPlpRecovery(identity);
}

export async function enqueueScopedRecovery(
  identity: LocalizationRecoveryIdentity, recoveryId: string, session: ClientSession,
) {
  if (identity.owner === "ct") {
    const { enqueueScopedCtRecovery } = await import("./scoped-localization-recovery-ct.js");
    return enqueueScopedCtRecovery(identity, recoveryId, session);
  }
  const { enqueueScopedPlpRecovery } = await import("./scoped-localization-recovery-plp.js");
  return enqueueScopedPlpRecovery(identity, recoveryId, session);
}
