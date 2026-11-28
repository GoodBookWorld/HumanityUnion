import {
  PUBLIC_SEO_LOCALE_RESERVED_TOP_SEGMENTS,
  parsePublicSeoLocalePrefixedPath,
} from "@hu/types";

import type { KnowledgeActor } from "./platform-knowledge/knowledge-visibility.js";
import { platformKnowledgeModuleIdForStage } from "./platform-knowledge/retrieve-platform-knowledge.js";

export type AssistantPageFocus = "default" | "initiative_create" | "initiative_directory";

export interface AssistantPageContext {
  readonly moduleIds: readonly string[];
  readonly publicAccess: boolean;
  readonly focus: AssistantPageFocus;
  /** Key under the initiativeExperience catalog. Null keeps the surface label. */
  readonly labelKey: string | null;
}

const PUBLIC_EDUCATIONAL_OPERATIONS = new Set(["explain", "answer_question"]);

const CONTEXTUAL_PAGE_QUESTION =
  /^(what is this page|what'?s this page|how does this work|what can i do here|how do i get started|how do i start|explain this page|what about this page)\b/i;

const PROTECTED_PREFIXES = [
  "/workspace",
  "/profile",
  "/member",
  "/participation",
  "/preferences",
  "/notifications",
  "/messages",
  "/admin",
];

/**
 * Strip a locale prefix with the public SEO parser.
 * Creation, account, and workspace routes sit outside that perimeter, so the
 * same non-reserved prefix rule applies when the remainder is one of those routes.
 */
export function normalizeAssistantPagePath(pagePath: string | undefined): string {
  const withoutQuery = (pagePath ?? "").split("?")[0]?.split("#")[0] ?? "";
  const raw = withoutQuery.startsWith("/") ? withoutQuery : `/${withoutQuery}`;
  const trimmed = raw.replace(/\/+$/, "") || "/";
  const parsed = parsePublicSeoLocalePrefixedPath(trimmed);
  if (parsed?.localeFreePath) {
    return parsed.localeFreePath.replace(/\/+$/, "") || "/";
  }
  const prefixed = trimmed.match(/^\/([^/]+)(\/.+)$/);
  if (!prefixed) return trimmed;
  const segment = prefixed[1]!.toLowerCase();
  if (PUBLIC_SEO_LOCALE_RESERVED_TOP_SEGMENTS.has(segment)) return trimmed;
  const rest = prefixed[2]!.replace(/\/+$/, "") || "/";
  return isRecognizedAssistantPath(rest) ? rest : trimmed;
}

export function isContextualPageQuestion(question: string | undefined): boolean {
  const trimmed = question?.trim() ?? "";
  if (trimmed.length < 8 || trimmed.length > 64) return false;
  if (CONTEXTUAL_PAGE_QUESTION.test(trimmed)) return true;
  return true;
}

export function resolveAssistantPageContext(pagePath: string | undefined): AssistantPageContext {
  if (pagePath === undefined || pagePath.trim() === "") {
    return page([], "default", null, true);
  }
  const path = normalizeAssistantPagePath(pagePath);
  const classified = classifyAssistantPath(path);
  return {
    ...classified,
    publicAccess: classified.publicAccess && !isProtectedAssistantPath(path),
  };
}

export function anonymousAssistantSessionAllowed(pagePath: string | undefined): boolean {
  return resolveAssistantPageContext(pagePath).publicAccess;
}

export function anonymousAssistantAssistAllowed(input: {
  readonly pagePath?: string;
  readonly operation?: string;
  readonly draftId?: unknown;
  readonly currentDraftExcerpt?: unknown;
}): boolean {
  if (!PUBLIC_EDUCATIONAL_OPERATIONS.has(input.operation ?? "")) return false;
  if (input.draftId !== undefined && input.draftId !== null && String(input.draftId).trim() !== "") {
    return false;
  }
  if (typeof input.currentDraftExcerpt === "string" && input.currentDraftExcerpt.trim() !== "") {
    return false;
  }
  return anonymousAssistantSessionAllowed(input.pagePath);
}

export function assistantRetrievalHint(input: {
  readonly instructions?: string;
  readonly pagePath?: string;
  readonly stageId?: string | null;
}): {
  readonly pageModuleIds?: readonly string[];
  readonly pageFocus: AssistantPageFocus;
} {
  if (!isContextualPageQuestion(input.instructions)) {
    return { pageFocus: "default" };
  }
  const page = resolveAssistantPageContext(input.pagePath);
  const stageModuleId = platformKnowledgeModuleIdForStage(input.stageId);
  const moduleIds = [
    ...(stageModuleId && page.labelKey === "assistant.modal.pageInitiative" ? [stageModuleId] : []),
    ...page.moduleIds,
  ];
  const unique = [...new Set(moduleIds)];
  if (unique.length === 0) return { pageFocus: "default" };
  return { pageModuleIds: unique, pageFocus: page.focus };
}

export function assistantKnowledgeActor(input: {
  readonly participantId?: string;
  readonly role?: string;
}): KnowledgeActor {
  return {
    authenticated: Boolean(input.participantId),
    roles: input.role ? [input.role] : [],
  };
}

function isProtectedAssistantPath(path: string): boolean {
  return PROTECTED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

function isRecognizedAssistantPath(path: string): boolean {
  return classifyAssistantPath(path).labelKey !== null || isProtectedAssistantPath(path);
}

function classifyAssistantPath(path: string): Omit<AssistantPageContext, "publicAccess"> & {
  readonly publicAccess: boolean;
} {
  if (path === "/" || path === "") {
    return page(["platform_identity"], "default", "assistant.modal.pageHome", true);
  }
  if (path === "/institutions" || path.startsWith("/institutions/")) {
    return page(["institutions"], "default", "assistant.modal.pageInstitutions", true);
  }
  if (path === "/knowledge" || path.startsWith("/knowledge/")) {
    return page(["knowledge_center"], "default", "assistant.modal.pageKnowledge", true);
  }
  if (path === "/membership" || path.startsWith("/membership/")) {
    return page(["participant_member", "membership"], "default", "assistant.modal.pageMembership", true);
  }
  if (
    path === "/register" ||
    path === "/login" ||
    path === "/verify-email" ||
    path.startsWith("/confirm-email")
  ) {
    return page(["account_access"], "default", "assistant.modal.pageAccount", true);
  }
  if (path === "/password-reset" || path === "/account" || path.startsWith("/account/")) {
    return page(["account_security"], "default", "assistant.modal.pageAccount", true);
  }
  if (path === "/volunteer" || path.startsWith("/volunteer/")) {
    return page(["volunteer"], "default", "assistant.modal.pageVolunteer", true);
  }
  if (path === "/regional-program" || path.startsWith("/regional-program/")) {
    return page(["regional_program"], "default", "assistant.modal.pageRegionalProgram", true);
  }
  if (path === "/blog" || path.startsWith("/blog/")) {
    return page(["blog_publishing"], "default", "assistant.modal.pageBlog", true);
  }
  if (path === "/initiatives/create" || path.startsWith("/initiatives/create/")) {
    return page(
      ["initiatives", "lifecycle_initiative"],
      "initiative_create",
      "assistant.modal.pageInitiativeCreate",
      true,
    );
  }
  if (/\/initiatives\/(?:public\/)?initiative-[^/]+/i.test(path)) {
    return page(["initiatives", "lifecycle_overview"], "default", "assistant.modal.pageInitiative", true);
  }
  if (path === "/initiatives" || path === "/workspace/initiatives") {
    return page(["initiatives"], "initiative_directory", "assistant.modal.pageInitiatives", path === "/initiatives");
  }
  if (path.startsWith("/workspace/messages") || path.startsWith("/messages")) {
    return page(["messages"], "default", "assistant.modal.pageMessages", false);
  }
  if (path.startsWith("/workspace/authoring")) {
    return page(["blog_author_access"], "default", "assistant.modal.pageBlogAuthor", false);
  }
  if (path.startsWith("/workspace/publishing") || path.startsWith("/workspace/editorial")) {
    return page(["blog_publishing"], "default", "assistant.modal.pageAuthoring", false);
  }
  if (path === "/workspace" || path === "/workspace/home" || path.startsWith("/workspace/")) {
    return page(["workspace"], "default", "assistant.modal.pageWorkspace", false);
  }
  if (path === "/profile" || path.startsWith("/member/") || path.startsWith("/participation/")) {
    return page(["profile"], "default", "assistant.modal.pageProfile", false);
  }
  if (path.startsWith("/preferences")) {
    return page(["preferences"], "default", "assistant.modal.pagePreferences", false);
  }
  if (path.startsWith("/notifications")) {
    return page(["notifications"], "default", "assistant.modal.pageNotifications", false);
  }
  if (path === "/support" || path === "/contact") {
    return page(["support"], "default", null, true);
  }
  if (path === "/search") {
    return page(["search"], "default", null, true);
  }
  return page([], "default", null, true);
}

function page(
  moduleIds: readonly string[],
  focus: AssistantPageFocus,
  labelKey: string | null,
  publicAccess: boolean,
): AssistantPageContext {
  return { moduleIds, focus, labelKey, publicAccess };
}
