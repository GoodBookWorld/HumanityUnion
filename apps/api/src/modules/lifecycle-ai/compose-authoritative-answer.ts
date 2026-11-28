import {
  combineLocalizedKnowledgeText,
  resolveLocalizedKnowledgeText,
  type KnowledgeTranslationSnapshot,
  type KnowledgeTranslationStatus,
  type LocalizedKnowledgeText,
} from "./knowledge-statement-localization.js";
import { getPlatformKnowledgeModule } from "./platform-knowledge/catalog.js";
import { isFactVisibleToActor, isKnowledgeModuleVisible, type KnowledgeActor } from "./platform-knowledge/knowledge-visibility.js";
import type { PlatformKnowledgeFact } from "./platform-knowledge/types.js";

export interface AuthoritativeFactContext {
  readonly complete: boolean;
  readonly facts: readonly PlatformKnowledgeFact[];
}

/**
 * Grounded external assistance receives facts only from authoritative modules.
 * A visible legacy module is left out of the provider prompt. The model never
 * writes its verified facts. A request with no authoritative module stays on
 * the Native answer. An unknown or hidden module fails closed.
 */
export function authoritativeFactContext(input: {
  readonly moduleIds: readonly string[];
  readonly actor?: KnowledgeActor;
}): AuthoritativeFactContext {
  if (input.moduleIds.length === 0) return { complete: false, facts: [] };
  const facts: PlatformKnowledgeFact[] = [];
  const seen = new Set<string>();
  for (const moduleId of input.moduleIds) {
    if (seen.has(moduleId)) continue;
    seen.add(moduleId);
    const module = getPlatformKnowledgeModule(moduleId);
    if (!module || !isKnowledgeModuleVisible(module, input.actor)) {
      return { complete: false, facts: [] };
    }
    if (module.factCoverage === "authoritative" && module.facts.length > 0) {
      facts.push(...module.facts.filter((fact) => isFactVisibleToActor(module, fact, input.actor)));
    }
  }
  return { complete: facts.length > 0, facts };
}

export function resolveSelectedFacts(
  selectedIds: readonly string[],
  authorized: readonly PlatformKnowledgeFact[],
): { readonly ok: true; readonly facts: readonly PlatformKnowledgeFact[] } | { readonly ok: false } {
  const byId = new Map(authorized.map((fact) => [fact.factId, fact]));
  const chosen: PlatformKnowledgeFact[] = [];
  const seen = new Set<string>();
  for (const raw of selectedIds) {
    const factId = raw.trim();
    if (!factId || seen.has(factId)) continue;
    const fact = byId.get(factId);
    if (!fact) return { ok: false };
    seen.add(factId);
    chosen.push(fact);
  }
  if (chosen.length === 0) return { ok: false };
  const ordered = [...chosen];
  for (let index = 0; index < ordered.length; index += 1) {
    for (const requiredId of ordered[index]?.requiresFactIds ?? []) {
      if (seen.has(requiredId)) continue;
      const required = byId.get(requiredId);
      if (!required) return { ok: false };
      seen.add(requiredId);
      ordered.push(required);
    }
  }
  return { ok: true, facts: ordered };
}

/**
 * Authoritative statement plus its authorized route.
 * A published translation is used only when its fingerprint matches statementDigest.
 * A missing, unpublished, or stale translation stays the canonical English statement.
 */
export function renderAuthoritativeFacts(
  facts: readonly PlatformKnowledgeFact[],
  options?: {
    readonly locale?: string;
    readonly published?: KnowledgeTranslationSnapshot | null;
  },
): string {
  return renderAuthoritativeFactsDetailed(facts, options).text;
}

export function renderAuthoritativeFactsDetailed(
  facts: readonly PlatformKnowledgeFact[],
  options?: {
    readonly locale?: string;
    readonly published?: KnowledgeTranslationSnapshot | null;
  },
): {
  readonly text: string;
  readonly responseLanguage: string;
  readonly translationStatus: KnowledgeTranslationStatus;
  readonly direction: "ltr" | "rtl";
} {
  const locale = options?.locale?.trim() || "en";
  const published = options?.published ?? null;
  const seen = new Set<string>();
  const lines: LocalizedKnowledgeText[] = [];
  for (const fact of facts) {
    if (seen.has(fact.factId)) continue;
    seen.add(fact.factId);
    const statement = fact.statement.trim();
    const localized = resolveLocalizedKnowledgeText({
      locale,
      key: fact.labelKey,
      english: statement,
      published,
      sourceVersion: fact.statementDigest,
    });
    const route = fact.route && !statement.includes(fact.route) && !localized.text.includes(fact.route)
      ? ` ${fact.route}`
      : "";
    lines.push({ ...localized, text: `${localized.text}${route}` });
  }
  return combineLocalizedKnowledgeText(lines, "\n\n");
}
