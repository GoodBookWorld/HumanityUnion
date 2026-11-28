import type { AssistantPageFocus } from "../assistant-page-context.js";
import {
  combineLocalizedKnowledgeText,
  resolveLocalizedKnowledgeText,
  type KnowledgeTranslationSnapshot,
  type KnowledgeTranslationStatus,
  type LocalizedKnowledgeText,
} from "../knowledge-statement-localization.js";
import { englishAnswerForKey } from "./localization-answer-key-manifest.js";
import type { PlatformKnowledgeModule, PlatformKnowledgeWorkflow } from "./types.js";
import { keywordMatchesQuery, retrievePlatformKnowledge } from "./retrieve-platform-knowledge.js";
import { getPlatformKnowledgeModule } from "./catalog.js";
import {
  isKnowledgeModuleVisible,
  publicWorkflowsForActor,
  type KnowledgeActor,
} from "./knowledge-visibility.js";
import { ASSISTANT_UNKNOWN_PLATFORM_KNOWLEDGE_REPLY } from "./version.js";

export type NativeKnowledgeDisposition =
  | "sufficient"
  | "ambiguous"
  | "insufficient"
  | "unsupported"
  | "restricted"
  | "generative";

export interface NativeKnowledgeAnswer {
  readonly kind: NativeKnowledgeDisposition;
  readonly text: string;
  readonly sourceLabels: readonly string[];
  readonly links: readonly { readonly href: string; readonly label: string }[];
  readonly primaryModuleId: string | null;
  readonly direction: "ltr" | "rtl";
  readonly responseLanguage: string;
  readonly translationStatus: KnowledgeTranslationStatus;
}

const CLARIFICATION =
  "That question could describe more than one action. Which one do you mean?";

export function isPedagogicalGuidanceQuestion(question: string): boolean {
  return /\b(evidence from opinion|separate evidence|critical thinking|missing evidence|how should participants vote|public impact summary|assign a commitment)\b/i.test(
    question,
  );
}

function localizeHref(route: string, locale: string): string {
  if (!route.startsWith("/") || locale === "en") return route;
  return `/${locale}${route}`;
}

function linksFrom(module: PlatformKnowledgeModule, locale: string): { href: string; label: string }[] {
  const found = new Set<string>();
  const routes = [
    ...(module.workflows ?? []).map((workflow) => workflow.startRoute),
    ...[module.content, ...(module.workflows ?? []).flatMap((workflow) => workflow.steps)].join(" ").match(/\/[a-z0-9\-/{}\[\]]+/gi) ??
      [],
  ];
  const links: { href: string; label: string }[] = [];
  for (const route of routes) {
    const clean = route.replace(/\{[^}]+\}/g, "").replace(/\/+$/, "") || "/";
    if (found.has(clean) || clean.includes(" ")) continue;
    found.add(clean);
    links.push({ href: localizeHref(clean, locale), label: module.label });
    if (links.length >= 3) break;
  }
  return links;
}

function clause(
  key: string,
  english: string,
  locale: string,
  published: KnowledgeTranslationSnapshot | null,
): LocalizedKnowledgeText {
  return resolveLocalizedKnowledgeText({ locale, key, english, published });
}

function oneWorkflowParts(
  module: PlatformKnowledgeModule,
  workflow: PlatformKnowledgeWorkflow,
  locale: string,
  published: KnowledgeTranslationSnapshot | null,
): LocalizedKnowledgeText[] {
  const start = clause("platformKnowledge.routing.startLabel", englishAnswerForKey("platformKnowledge.routing.startLabel"), locale, published);
  const resultLabel = clause("platformKnowledge.routing.resultLabel", englishAnswerForKey("platformKnowledge.routing.resultLabel"), locale, published);
  const result = clause(
    `platformKnowledge.coverage.${module.moduleId}.${workflow.workflowId}.result`,
    workflow.result,
    locale,
    published,
  );
  const parts: LocalizedKnowledgeText[] = [
    { ...start, text: `${start.text} ${workflow.startRoute}` },
    ...workflow.steps.map((step, index) => {
      const localized = clause(
        `platformKnowledge.coverage.${module.moduleId}.${workflow.workflowId}.step.${index}`,
        step,
        locale,
        published,
      );
      return { ...localized, text: `${index + 1}. ${localized.text}` };
    }),
    { ...result, text: `${resultLabel.text} ${result.text}` },
  ];
  if (workflow.restrictions.length > 0) {
    parts.push(clause(
      "platformKnowledge.routing.restrictionsPrefix",
      englishAnswerForKey("platformKnowledge.routing.restrictionsPrefix"),
      locale,
      published,
    ));
    workflow.restrictions.forEach((restriction, index) => {
      parts.push(clause(
        `platformKnowledge.coverage.${module.moduleId}.${workflow.workflowId}.restriction.${index}`,
        restriction,
        locale,
        published,
      ));
    });
  }
  return parts;
}

function workflowKeywordScore(
  module: PlatformKnowledgeModule,
  workflow: PlatformKnowledgeWorkflow,
  question: string,
): number {
  const blob = [workflow.startRoute, workflow.result, ...workflow.steps].join(" ");
  let score = 0;
  for (const keyword of module.keywords) {
    if (!keywordMatchesQuery(keyword, question) || !keywordMatchesQuery(keyword, blob)) continue;
    score += keyword.trim().length;
  }
  return score;
}

function uniqueWorkflow(
  module: PlatformKnowledgeModule,
  workflows: readonly PlatformKnowledgeWorkflow[],
  question: string,
): PlatformKnowledgeWorkflow | null {
  if (workflows.length === 0) return null;
  const scored = workflows.map((workflow) => ({
    workflow,
    score: workflowKeywordScore(module, workflow, question),
  }));
  const top = Math.max(...scored.map((entry) => entry.score));
  if (top <= 0) return null;
  const winners = scored.filter((entry) => entry.score === top);
  return winners.length === 1 ? winners[0]!.workflow : null;
}

function workflowText(
  module: PlatformKnowledgeModule,
  actor: KnowledgeActor | undefined,
  locale: string,
  published: KnowledgeTranslationSnapshot | null,
  question: string,
): ReturnType<typeof combineLocalizedKnowledgeText> {
  const workflows = module.workflows ?? [];
  const publicWorkflows = publicWorkflowsForActor(workflows, actor);
  if (publicWorkflows) {
    if (publicWorkflows.length === 0) {
      return { text: "", responseLanguage: "en", translationStatus: "source_english", direction: "ltr" };
    }
    const selected = uniqueWorkflow(module, publicWorkflows, question);
    const rendered = selected ? [selected] : publicWorkflows;
    return combineLocalizedKnowledgeText(
      rendered.flatMap((workflow) => oneWorkflowParts(module, workflow, locale, published)),
      "\n",
    );
  }
  const workflow = uniqueWorkflow(module, workflows, question) ?? workflows[0];
  const content = clause(`platformKnowledge.coverage.${module.moduleId}.answer`, module.content, locale, published);
  if (!workflow) return combineLocalizedKnowledgeText([content]);
  return combineLocalizedKnowledgeText(
    [content, ...oneWorkflowParts(module, workflow, locale, published)],
    "\n",
  );
}

export function composeNativeKnowledgeAnswer(input: {
  readonly instructions?: string;
  readonly surfaceId?: string;
  readonly stageId?: string | null;
  readonly operation?: string;
  readonly actor?: KnowledgeActor;
  readonly locale?: string;
  readonly pageModuleIds?: readonly string[];
  readonly pageFocus?: AssistantPageFocus;
  readonly knowledgeTranslations?: KnowledgeTranslationSnapshot | null;
}): NativeKnowledgeAnswer {
  const locale = input.locale?.trim() || "en";
  const published = input.knowledgeTranslations ?? null;
  const retrieved = retrievePlatformKnowledge({
    instructions: input.instructions,
    surfaceId: input.surfaceId,
    stageId: input.stageId,
    operation: input.operation,
    actor: input.actor,
    pageModuleIds: input.pageModuleIds,
  });
  const links = [] as { href: string; label: string }[];

  if (retrieved.disposition === "ambiguous") {
    const labels = retrieved.matchScores.slice(0, 2).map((entry) => {
      const module = retrieved.modules.find((item) => item.moduleId === entry.moduleId);
      return module?.label ?? entry.moduleId;
    });
    const prompt = clause("platformKnowledge.routing.clarification", CLARIFICATION, locale, published);
    const closest = clause(
      "platformKnowledge.routing.closestTopics",
      englishAnswerForKey("platformKnowledge.routing.closestTopics"),
      locale,
      published,
    );
    const rendered = combineLocalizedKnowledgeText([
      prompt,
      { ...closest, text: closest.text.replaceAll("{topics}", labels.join(", ")) },
    ], " ");
    return {
      kind: "ambiguous",
      text: rendered.text,
      sourceLabels: labels,
      links,
      primaryModuleId: retrieved.primaryModuleId,
      direction: rendered.direction,
      responseLanguage: rendered.responseLanguage,
      translationStatus: rendered.translationStatus,
    };
  }

  if (retrieved.disposition !== "sufficient" || !retrieved.primaryModuleId) {
    const unknown = clause(
      "platformKnowledge.routing.knowledgeGap",
      ASSISTANT_UNKNOWN_PLATFORM_KNOWLEDGE_REPLY,
      locale,
      published,
    );
    return {
      kind: retrieved.disposition === "insufficient" ? "insufficient" : "unsupported",
      text: unknown.text,
      sourceLabels: [],
      links,
      primaryModuleId: null,
      direction: unknown.direction,
      responseLanguage: unknown.language,
      translationStatus: unknown.status,
    };
  }

  const primary = retrieved.modules.find((module) => module.moduleId === retrieved.primaryModuleId);
  const renderedWorkflow = primary
    ? workflowText(primary, input.actor, locale, published, input.instructions ?? "")
    : null;
  if (!primary || !renderedWorkflow?.text.trim()) {
    const unknown = clause(
      "platformKnowledge.routing.knowledgeGap",
      ASSISTANT_UNKNOWN_PLATFORM_KNOWLEDGE_REPLY,
      locale,
      published,
    );
    return {
      kind: "restricted",
      text: unknown.text,
      sourceLabels: [],
      links,
      primaryModuleId: null,
      direction: unknown.direction,
      responseLanguage: unknown.language,
      translationStatus: unknown.status,
    };
  }

  const focused =
    retrieved.pageHintApplied && primary.moduleId === "initiatives"
      ? initiativeFocusText(primary, input.pageFocus, input.actor, locale, published)
      : null;
  const rendered = focused ?? renderedWorkflow;

  return {
    kind: "sufficient",
    text: rendered.text,
    sourceLabels: [primary.label],
    links: linksFrom(primary, locale),
    primaryModuleId: primary.moduleId,
    direction: rendered.direction,
    responseLanguage: rendered.responseLanguage,
    translationStatus: rendered.translationStatus,
  };
}

function localizedFact(
  module: PlatformKnowledgeModule,
  factId: string,
  locale: string,
  published: KnowledgeTranslationSnapshot | null,
): LocalizedKnowledgeText | null {
  const fact = module.facts?.find((item) => item.factId === factId);
  if (!fact?.statement.trim()) return null;
  return resolveLocalizedKnowledgeText({
    locale,
    key: fact.labelKey,
    english: fact.statement,
    published,
    sourceVersion: fact.statementDigest,
  });
}

function initiativeFocusText(
  module: PlatformKnowledgeModule,
  focus: AssistantPageFocus | undefined,
  actor: KnowledgeActor | undefined,
  locale: string,
  published: KnowledgeTranslationSnapshot | null,
): ReturnType<typeof combineLocalizedKnowledgeText> | null {
  if (focus === "initiative_directory") {
    const lines = [
      localizedFact(module, "initiatives.civic_root", locale, published),
      localizedFact(module, "initiatives.public_presentation", locale, published),
      localizedFact(module, "initiatives.presentation_boundaries", locale, published),
    ].filter((line): line is LocalizedKnowledgeText => line !== null);
    return lines.length > 0 ? combineLocalizedKnowledgeText(lines, "\n\n") : null;
  }
  if (focus !== "initiative_create") return null;
  const workflow = module.workflows?.find((item) => item.workflowId === "create_initiative");
  if (!workflow) return null;
  const lifecycle = getPlatformKnowledgeModule("lifecycle_initiative");
  const purposeLine =
    lifecycle && isKnowledgeModuleVisible(lifecycle, actor)
      ? lifecycle.content.split("\n").find((line) => line.startsWith("Purpose:")) ?? ""
      : "";
  const parts = [
    localizedFact(module, "initiatives.civic_root", locale, published),
    purposeLine
      ? clause("platformKnowledge.coverage.lifecycle_initiative.purposeLine", purposeLine, locale, published)
      : null,
    ...oneWorkflowParts(module, workflow, locale, published),
  ].filter((part): part is LocalizedKnowledgeText => part !== null && part.text.length > 0);
  return parts.length > 0 ? combineLocalizedKnowledgeText(parts, "\n") : null;
}
