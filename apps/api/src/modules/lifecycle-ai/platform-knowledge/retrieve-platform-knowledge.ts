import { PLATFORM_KNOWLEDGE_MODULES, getPlatformKnowledgeModule } from "./catalog.js";
import { isKnowledgeModuleVisible, publicWorkflowsForActor, resolveKnowledgeActor } from "./knowledge-visibility.js";
import type {
  PlatformKnowledgeModule,
  RetrievePlatformKnowledgeInput,
  RetrievedPlatformKnowledge,
} from "./types.js";
import {
  PLATFORM_KNOWLEDGE_RETRIEVAL_PREAMBLE,
  PLATFORM_KNOWLEDGE_VERSION,
} from "./version.js";

const DEFAULT_MAX_MODULES = 6;

const STAGE_MODULE_IDS: Record<string, string> = {
  initiative: "lifecycle_initiative",
  analysis: "lifecycle_analysis",
  proposal: "lifecycle_proposal",
  revision: "lifecycle_revision",
  petition: "lifecycle_petition",
  decision_session: "lifecycle_decision_session",
  collective_decision: "lifecycle_collective_decision",
  commitment: "commitments",
  tracking: "tracking",
  official_response: "lifecycle_official_response",
  public_impact: "lifecycle_public_impact",
  archive: "civic_archive",
};

const SURFACE_SEED_MODULES: Record<string, readonly string[]> = {
  workspace: ["workspace", "participant_member"],
  profile: ["profile", "privacy", "participant_member"],
  preferences: ["preferences", "privacy"],
  initiatives: ["initiatives", "lifecycle_overview"],
  initiative: ["initiatives", "lifecycle_overview"],
  discussion: ["discussion", "collaboration"],
  analysis: ["lifecycle_analysis", "lifecycle_overview"],
  proposal: ["lifecycle_proposal", "lifecycle_overview"],
  revision: ["lifecycle_revision", "lifecycle_overview"],
  petition: ["lifecycle_petition", "participation_representative"],
  decision_session: ["lifecycle_decision_session", "lifecycle_overview"],
  collective_decision: ["lifecycle_collective_decision", "participation_representative"],
  commitment: ["commitments", "tracking"],
  tracking: ["tracking", "commitments"],
  official_response: ["lifecycle_official_response"],
  public_impact: ["lifecycle_public_impact", "tracking"],
  archive: ["civic_archive", "lifecycle_overview"],
  notifications: ["notifications", "reminders"],
  messages: ["messages", "privacy"],
  blog: ["blog_publishing", "blog_author_access"],
};

export function platformKnowledgeModuleIdForStage(stageId: string | null | undefined): string | null {
  if (!stageId) return null;
  return STAGE_MODULE_IDS[stageId] ?? null;
}

function normalizeText(value: string | undefined): string {
  return (value ?? "")
    .toLowerCase()
    .replace(/[-_]+/g, " ")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Match a knowledge keyword without requiring the query to repeat it verbatim.
 * Single tokens stay at the existing length floor. Multi-word keywords also
 * match a hyphenated or joined form, and one intervening token, so
 * "create account" matches "create an account" in any language's word gap.
 */
export function keywordMatchesQuery(keyword: string, query: string): boolean {
  const needle = normalizeText(keyword);
  const haystack = normalizeText(query);
  if (!needle || !haystack) return false;
  const parts = needle.split(" ");
  const multiWord = parts.length > 1;
  if (!multiWord && needle.length < 8) return false;
  if (haystack.includes(needle)) return true;
  if (!multiWord) return false;
  const compact = parts.join("");
  if (compact.length >= 5 && haystack.includes(compact)) return true;
  const gap = parts.map((part) => escapeRegExp(part)).join("\\s+(?:\\S+\\s+)?");
  return new RegExp(`(?:^|\\s)${gap}(?:\\s|$)`).test(haystack);
}

function scoreModule(
  module: PlatformKnowledgeModule,
  query: string,
  surfaceId: string | undefined,
): { score: number; best: number } {
  let score = 0;
  let best = 0;

  if (surfaceId && module.surfaces !== "all" && module.surfaces.includes(surfaceId as never)) {
    score += 1;
  }

  for (const keyword of module.keywords) {
    if (!keywordMatchesQuery(keyword, query)) continue;
    const weight = normalizeText(keyword).length;
    score += Math.min(6, 2 + Math.floor(weight / 6));
    best = Math.max(best, weight);
  }

  const label = module.label.toLowerCase();
  const topic = module.topicLabel.toLowerCase();
  if ((label.length >= 8 && query.includes(label)) || (topic.length >= 8 && query.includes(topic))) {
    score += 2;
    best = Math.max(best, query.includes(label) ? label.length : topic.length);
  }

  return { score, best };
}

function addModule(
  selected: Map<string, PlatformKnowledgeModule>,
  moduleId: string,
  maxModules: number,
): void {
  if (selected.size >= maxModules || selected.has(moduleId)) {
    return;
  }
  const module = getPlatformKnowledgeModule(moduleId);
  if (module) {
    selected.set(moduleId, module);
  }
}

function promptTextForActor(module: PlatformKnowledgeModule, actor: ReturnType<typeof resolveKnowledgeActor>): string {
  const visible = publicWorkflowsForActor(module.workflows ?? [], actor);
  if (!visible) return module.content;
  return visible
    .flatMap((workflow) => [...workflow.steps, workflow.result, ...workflow.restrictions])
    .join("\n");
}

/**
 * Bounded contextual retrieval for platform questions.
 * Query matches take priority over surface seeds so unrelated categories stay out.
 */
export function retrievePlatformKnowledge(
  input: RetrievePlatformKnowledgeInput,
): RetrievedPlatformKnowledge {
  const maxModules = Math.max(2, Math.min(input.maxModules ?? DEFAULT_MAX_MODULES, 8));
  const actor = resolveKnowledgeActor(input.actor);
  const instructionQuery = normalizeText(input.instructions);
  const surfaceId = input.surfaceId?.trim();
  const selected = new Map<string, PlatformKnowledgeModule>();
  const hasSpecificQuestion = instructionQuery.length >= 8;
  const visible = (moduleId: string): boolean => {
    const module = getPlatformKnowledgeModule(moduleId);
    return Boolean(module && isKnowledgeModuleVisible(module, actor));
  };

  const scored = PLATFORM_KNOWLEDGE_MODULES.filter((module) => isKnowledgeModuleVisible(module, actor))
    .map((module) => {
      const scoredModule = scoreModule(module, instructionQuery, hasSpecificQuestion ? undefined : surfaceId);
      return { module, score: scoredModule.score, best: scoredModule.best };
    })
    .sort(
      (a, b) => b.score - a.score || b.best - a.best || a.module.moduleId.localeCompare(b.module.moduleId),
    );

  const strong = scored.filter((entry) => entry.score >= 3);
  for (const entry of strong) {
    if (visible(entry.module.moduleId)) addModule(selected, entry.module.moduleId, maxModules);
  }
  for (const entry of strong) {
    for (const relatedId of entry.module.relatedModuleIds ?? []) {
      if (visible(relatedId)) addModule(selected, relatedId, maxModules);
    }
  }

  let pagePrimary: string | null = null;
  let pageHintApplied = false;
  const pageModuleIds = (input.pageModuleIds ?? []).filter((moduleId) => moduleId.trim().length > 0);
  if (strong.length === 0 && pageModuleIds.length > 0) {
    const lexical = scored.filter((entry) => entry.score >= 2);
    if (lexical.length > 0) {
      addModule(selected, lexical[0]!.module.moduleId, maxModules);
      pagePrimary = lexical[0]!.module.moduleId;
    } else {
      for (const moduleId of pageModuleIds) {
        if (!visible(moduleId)) continue;
        addModule(selected, moduleId, maxModules);
        if (!pagePrimary) pagePrimary = moduleId;
        pageHintApplied = true;
      }
    }
  }
  const pageHintMissed = pageModuleIds.length > 0 && strong.length === 0 && pagePrimary === null;

  if (!pagePrimary && !pageHintMissed && input.stageId && STAGE_MODULE_IDS[input.stageId] && strong.length === 0) {
    const stageModuleId = STAGE_MODULE_IDS[input.stageId]!;
    if (visible(stageModuleId)) addModule(selected, stageModuleId, maxModules);
  }

  if (!pagePrimary && !pageHintMissed && strong.length === 0 && (!hasSpecificQuestion || selected.size < 2)) {
    if (surfaceId && SURFACE_SEED_MODULES[surfaceId]) {
      for (const moduleId of SURFACE_SEED_MODULES[surfaceId]!) {
        if (visible(moduleId)) addModule(selected, moduleId, maxModules);
      }
    }
  }

  if (/\blifecycle\b/i.test(instructionQuery) && !selected.has("lifecycle_overview") && visible("lifecycle_overview")) {
    addModule(selected, "lifecycle_overview", maxModules);
  }

  if (!pageHintMissed && selected.size < maxModules && visible("assistant_capabilities")) {
    addModule(selected, "assistant_capabilities", maxModules);
  }
  if (!pageHintMissed && selected.size === 0) {
    if (visible("platform_identity")) addModule(selected, "platform_identity", maxModules);
    if (visible("assistant_capabilities")) addModule(selected, "assistant_capabilities", maxModules);
  }

  const modules = [...selected.values()];
  const promptBlock = [
    PLATFORM_KNOWLEDGE_RETRIEVAL_PREAMBLE,
    "",
    `platformKnowledgeVersion: ${PLATFORM_KNOWLEDGE_VERSION}`,
    "",
    ...modules.map((module) => `### ${module.label}\n${promptTextForActor(module, actor)}`),
  ].join("\n");
  const top = strong[0];
  const second = strong[1];
  const ambiguous =
    Boolean(top && second) &&
    top!.score === second!.score &&
    top!.best === second!.best &&
    top!.module.intentIds[0] !== second!.module.intentIds[0];
  const disposition = !hasSpecificQuestion
    ? "insufficient"
    : strong.length === 0 && !pagePrimary
      ? "unsupported"
      : ambiguous
        ? "ambiguous"
        : "sufficient";

  return {
    platformKnowledgeVersion: PLATFORM_KNOWLEDGE_VERSION,
    modules,
    moduleIds: modules.map((module) => module.moduleId),
    promptBlock,
    disposition,
    primaryModuleId: top?.module.moduleId ?? pagePrimary,
    pageHintApplied,
    matchScores: scored
      .filter((entry) => entry.score > 0)
      .slice(0, 8)
      .map((entry) => ({ moduleId: entry.module.moduleId, score: entry.score })),
  };
}


/** Test helper: assert unrelated modules were not retrieved. */
export function retrievedModuleIdSet(
  knowledge: RetrievedPlatformKnowledge,
): ReadonlySet<string> {
  return new Set(knowledge.moduleIds);
}
