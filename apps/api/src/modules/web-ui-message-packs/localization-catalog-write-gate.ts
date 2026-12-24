import type { LanguageActivationJobStatus, LocalizationCatalogWriteAvailability } from "@hu/types";

import {
  getWebUiCatalogWriteMode,
  inspectWebUiCatalogWriteAvailability,
} from "./web-ui-catalog-write-guard.js";

type ParentStatus = LanguageActivationJobStatus | "unavailable" | null;
type WriteMode = ReturnType<typeof getWebUiCatalogWriteMode>;

export type LocalizationCatalogWriteGateDependencies = {
  readonly writeMode?: typeof getWebUiCatalogWriteMode;
  readonly writeAvailability?: typeof inspectWebUiCatalogWriteAvailability;
};

export function readLocalizationCatalogWriteMode(deps: LocalizationCatalogWriteGateDependencies) {
  return (deps.writeMode ?? getWebUiCatalogWriteMode)();
}

export async function inspectLocalizationCatalogWriteGate(
  mode: WriteMode,
  locale: string,
  parentStatus: ParentStatus,
  deps: LocalizationCatalogWriteGateDependencies,
): Promise<{
  status: LocalizationCatalogWriteAvailability;
  plannerActivation: ParentStatus;
  blocker?: string;
  epoch?: number;
}> {
  if (mode === "legacy") {
    const state = parentStatus === "unavailable" ? "unknown"
      : parentStatus === null || parentStatus === "completed" ? "available" : "activation_blocked";
    return { status: { mode, state }, plannerActivation: parentStatus };
  }
  if (mode === "guarded") {
    try {
      const { state, epoch } = await (deps.writeAvailability ?? inspectWebUiCatalogWriteAvailability)(locale);
      if (state === "available" && typeof epoch === "number" && Number.isSafeInteger(epoch) && epoch >= 0) {
        return { status: { mode, state }, plannerActivation: null, epoch };
      }
      if (state === "activation_owned") {
        return {
          status: { mode, state },
          plannerActivation: "unavailable",
          blocker: "Activation owns the UI catalog. Refresh synchronization status after it releases the catalog.",
        };
      }
      if (state === "frozen") return frozen(mode);
    } catch {
      // The write gate fails closed; the parent and catalog remain independently observable.
    }
    return {
      status: { mode, state: "unknown" },
      plannerActivation: "unavailable",
      blocker: "UI catalog write ownership could not be verified. Refresh synchronization status.",
    };
  }
  return frozen(mode);

  function frozen(mode: "guarded" | "frozen") {
    return {
      status: { mode, state: "frozen" },
      plannerActivation: "unavailable",
      blocker: "UI catalog writes are frozen.",
    } as const;
  }
}
