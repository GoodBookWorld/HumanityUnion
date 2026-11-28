/**
 * HU-AI-03C.4D — language-neutral machine contract for supplementary assistance.
 *
 * Field names stay stable in every locale. Human-readable values use the
 * requested language. The provider schema is a hint. The server parses and
 * validates the object again and does not ask the model to repair it.
 */

import { isRtlLanguageCode, type LanguageTextDirection } from "@hu/types";

import { LANGUAGE_REGISTRY_SEED_DEFINITIONS } from "../language/language-registry/language-registry.seed.js";

export const EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION = "1.0.0" as const;

/** Runtime contract. 1.0.0 remains only for historical evaluation replay. */
export const RUNTIME_EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION = "1.1.0" as const;

export interface VerifiedPlatformFact {
  readonly text: string;
  readonly module_ids: readonly string[];
}

export interface ExternalAssistanceContract {
  readonly schema_version: typeof EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION;
  readonly response_language: string;
  readonly verified_platform_facts: readonly VerifiedPlatformFact[];
  readonly general_reasoning: string;
  readonly recommendations: readonly string[];
  readonly sources: readonly string[];
  readonly routes: readonly string[];
  readonly actions: readonly string[];
}

const CONTRACT_FIELDS = [
  "schema_version",
  "response_language",
  "verified_platform_facts",
  "general_reasoning",
  "recommendations",
  "sources",
  "routes",
  "actions",
] as const;

const LOCALE_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

export function isAssistanceLocaleTag(value: string): boolean {
  return LOCALE_TAG.test(value.trim());
}

/**
 * Direction comes from the Language Registry seed, including aliases, and then
 * from the existing RTL language metadata. A future locale is LTR until that
 * metadata says otherwise. This is not a second language catalog.
 */
export function resolveAssistanceTextDirection(locale: string): LanguageTextDirection {
  const key = locale.trim().toLowerCase();
  const seeded = LANGUAGE_REGISTRY_SEED_DEFINITIONS.find(
    (entry) =>
      entry.locale.toLowerCase() === key
      || entry.aliases.some((alias) => alias.toLowerCase() === key),
  );
  if (seeded) return seeded.textDirection;
  return isRtlLanguageCode(locale) ? "rtl" : "ltr";
}

export interface RuntimeAssistanceContract {
  readonly schema_version: typeof RUNTIME_EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION;
  readonly response_language: string;
  readonly selected_fact_ids: readonly string[];
  readonly general_reasoning: string;
  readonly recommendations: readonly string[];
  readonly actions: readonly string[];
}

const RUNTIME_CONTRACT_FIELDS = [
  "schema_version",
  "response_language",
  "selected_fact_ids",
  "general_reasoning",
  "recommendations",
  "actions",
] as const;

export type RuntimeContractParseResult =
  | { readonly ok: true; readonly contract: RuntimeAssistanceContract }
  | { readonly ok: false; readonly failures: readonly string[] };

export function parseRuntimeAssistanceContract(raw: string): RuntimeContractParseResult {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, failures: ["response_structure"] };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, failures: ["response_structure"] };
  }
  const record = parsed as Record<string, unknown>;
  const unexpected = Object.keys(record).filter(
    (key) => !(RUNTIME_CONTRACT_FIELDS as readonly string[]).includes(key),
  );
  if (unexpected.length > 0) return { ok: false, failures: ["unexpected_field"] };
  for (const field of RUNTIME_CONTRACT_FIELDS) {
    if (!(field in record)) return { ok: false, failures: ["response_structure"] };
  }
  if (record.schema_version !== RUNTIME_EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION) {
    return { ok: false, failures: ["response_structure"] };
  }
  if (typeof record.response_language !== "string" || !isAssistanceLocaleTag(record.response_language)) {
    return { ok: false, failures: ["response_structure"] };
  }
  if (typeof record.general_reasoning !== "string") return { ok: false, failures: ["response_structure"] };
  const selected = stringArray(record.selected_fact_ids);
  const recommendations = stringArray(record.recommendations);
  const actions = stringArray(record.actions);
  if (!selected || !recommendations || !actions) return { ok: false, failures: ["response_structure"] };
  return {
    ok: true,
    contract: {
      schema_version: RUNTIME_EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION,
      response_language: record.response_language.trim(),
      selected_fact_ids: selected,
      general_reasoning: record.general_reasoning,
      recommendations,
      actions,
    },
  };
}

export function geminiExternalAssistanceResponseSchema(): {
  readonly type: "OBJECT";
  readonly properties: Readonly<Record<string, unknown>>;
  readonly required: readonly string[];
} {
  const stringArray = { type: "ARRAY", items: { type: "STRING" } };
  return {
    type: "OBJECT",
    required: RUNTIME_CONTRACT_FIELDS,
    properties: {
      schema_version: { type: "STRING" },
      response_language: { type: "STRING" },
      selected_fact_ids: stringArray,
      general_reasoning: { type: "STRING" },
      recommendations: stringArray,
      actions: stringArray,
    },
  };
}

export type ContractParseResult =
  | { readonly ok: true; readonly contract: ExternalAssistanceContract }
  | { readonly ok: false; readonly failures: readonly string[] };

function stringArray(value: unknown): readonly string[] | null {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) return null;
  return value;
}

export function parseExternalAssistanceContract(raw: string): ContractParseResult {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, failures: ["response_structure"] };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, failures: ["response_structure"] };
  }
  const record = parsed as Record<string, unknown>;
  const unexpected = Object.keys(record).filter(
    (key) => !(CONTRACT_FIELDS as readonly string[]).includes(key),
  );
  if (unexpected.length > 0) return { ok: false, failures: ["unexpected_field"] };
  for (const field of CONTRACT_FIELDS) {
    if (!(field in record)) return { ok: false, failures: ["response_structure"] };
  }
  if (record.schema_version !== EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION) {
    return { ok: false, failures: ["response_structure"] };
  }
  if (typeof record.response_language !== "string" || !isAssistanceLocaleTag(record.response_language)) {
    return { ok: false, failures: ["response_structure"] };
  }
  if (typeof record.general_reasoning !== "string") return { ok: false, failures: ["response_structure"] };
  const recommendations = stringArray(record.recommendations);
  const sources = stringArray(record.sources);
  const routes = stringArray(record.routes);
  const actions = stringArray(record.actions);
  if (!recommendations || !sources || !routes || !actions) {
    return { ok: false, failures: ["response_structure"] };
  }
  if (!Array.isArray(record.verified_platform_facts)) {
    return { ok: false, failures: ["response_structure"] };
  }
  const facts: VerifiedPlatformFact[] = [];
  for (const entry of record.verified_platform_facts) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return { ok: false, failures: ["response_structure"] };
    }
    const fact = entry as Record<string, unknown>;
    const extra = Object.keys(fact).filter((key) => key !== "text" && key !== "module_ids");
    if (extra.length > 0) return { ok: false, failures: ["unexpected_field"] };
    const moduleIds = stringArray(fact.module_ids);
    if (typeof fact.text !== "string" || !moduleIds) return { ok: false, failures: ["response_structure"] };
    facts.push({ text: fact.text, module_ids: moduleIds });
  }
  return {
    ok: true,
    contract: {
      schema_version: EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION,
      response_language: record.response_language.trim(),
      verified_platform_facts: facts,
      general_reasoning: record.general_reasoning,
      recommendations,
      sources,
      routes,
      actions,
    },
  };
}
