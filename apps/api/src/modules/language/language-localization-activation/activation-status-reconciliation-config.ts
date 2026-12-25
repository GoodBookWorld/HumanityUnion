import { getWebUiCatalogWriteMode } from "../../web-ui-message-packs/web-ui-catalog-write-guard.js";

/** Enable only once all activation writers run the generation fence. */
export function isActivationStatusReconciliationEnabled(): boolean {
  return process.env.HU_ACTIVATION_STATUS_RECONCILIATION === "enabled" &&
    getWebUiCatalogWriteMode() === "guarded";
}
