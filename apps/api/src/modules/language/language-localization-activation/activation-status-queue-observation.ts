import { normalizeLanguageRegistryLocaleKey } from "@hu/types";
import type { ClientSession } from "mongodb";

import { getMongoDatabase } from "../../../infrastructure/mongodb/mongo-database.js";
import { readActivationCtActiveAttempts } from "../localization-content-status-ct.js";
import { hasActiveWorkForPlpSources } from "../localization-content-status-plp.js";
import type { ContentStatusIdentity } from "../localization-content-status.types.js";

/** Re-read pending ownership at the activation status transaction's snapshot.
 * Historical failures are deliberately not part of this final fence. */
export async function activationStatusQueuesAreQuiet(
  locale: string, requiredPlp: readonly ContentStatusIdentity[], session: ClientSession,
): Promise<boolean> {
  const localeKey = normalizeLanguageRegistryLocaleKey(locale);
  if (await hasActiveWorkForPlpSources(localeKey, requiredPlp, session)) return false;
  const ct = await readActivationCtActiveAttempts(getMongoDatabase(), localeKey, session);
  return !ct.truncated && ct.active.length === 0;
}
