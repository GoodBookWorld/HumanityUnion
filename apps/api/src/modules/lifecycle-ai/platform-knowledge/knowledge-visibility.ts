import { resolveFactAuthorization } from "./bind-module.js";
import type {
  PlatformKnowledgeAudience,
  PlatformKnowledgeFact,
  PlatformKnowledgeModule,
  PlatformKnowledgeWorkflow,
} from "./types.js";

export interface KnowledgeActor {
  readonly authenticated: boolean;
  readonly roles?: readonly string[];
}

const AUTHENTICATED_PARTICIPANT: KnowledgeActor = { authenticated: true, roles: [] };

export function resolveKnowledgeActor(actor?: KnowledgeActor): KnowledgeActor {
  return actor ?? AUTHENTICATED_PARTICIPANT;
}

export function allowedKnowledgeAudiences(actor?: KnowledgeActor): ReadonlySet<PlatformKnowledgeAudience> {
  return allowedAudiences(resolveKnowledgeActor(actor));
}

function allowedAudiences(actor: KnowledgeActor): ReadonlySet<PlatformKnowledgeAudience> {
  const allowed = new Set<PlatformKnowledgeAudience>();
  if (!actor.authenticated) {
    allowed.add("anonymous");
    return allowed;
  }
  allowed.add("anonymous");
  allowed.add("participant");
  for (const role of actor.roles ?? []) {
    if (role === "admin" || role === "administrator") allowed.add("administrator");
    if (role === "author") allowed.add("author");
    if (role === "trusted_author") allowed.add("trusted_author");
    if (role === "editor") allowed.add("editor");
    if (role === "steward") allowed.add("steward");
  }
  return allowed;
}

/**
 * Public modules stay available as explanations, including steps that require sign-in.
 * Participant-only modules require a server-authenticated caller.
 * Administrator-only audiences require a server role, never a client claim.
 */
export function isKnowledgeModuleVisible(
  module: PlatformKnowledgeModule,
  actor?: KnowledgeActor,
): boolean {
  if (module.status === "deprecated") return false;
  const resolved = resolveKnowledgeActor(actor);
  if (module.visibility === "participant" && !resolved.authenticated) {
    const publicWorkflow = module.workflows?.some((workflow) => workflow.audiences.includes("anonymous"));
    if (!publicWorkflow || !module.audiences.includes("anonymous")) return false;
  }
  const allowed = allowedAudiences(resolved);
  const administratorOnly =
    module.audiences.length > 0 && module.audiences.every((audience) => audience === "administrator");
  if (administratorOnly && !allowed.has("administrator")) return false;
  if (module.visibility === "public") return true;
  return module.audiences.some((audience) => allowed.has(audience));
}

/**
 * Editors and administrators keep the existing full module.
 * Other callers see a workflow only when its audience includes them.
 */
export function isWorkflowVisibleToActor(
  workflow: Pick<PlatformKnowledgeWorkflow, "audiences">,
  actor?: KnowledgeActor,
): boolean {
  const allowed = allowedAudiences(resolveKnowledgeActor(actor));
  if (allowed.has("editor") || allowed.has("administrator")) return true;
  return workflow.audiences.some((audience) => allowed.has(audience));
}

/**
 * When a module mixes a public explanation with restricted workflows,
 * callers who cannot see every workflow receive only the public explanation.
 * Modules with no public workflow keep their existing full text.
 */
export function publicWorkflowsForActor(
  workflows: readonly PlatformKnowledgeWorkflow[],
  actor?: KnowledgeActor,
): readonly PlatformKnowledgeWorkflow[] | null {
  const hidden = workflows.filter((workflow) => !isWorkflowVisibleToActor(workflow, actor));
  if (hidden.length === 0) return null;
  const visible = workflows.filter((workflow) => isWorkflowVisibleToActor(workflow, actor));
  if (!visible.some((workflow) => workflow.audiences.includes("anonymous"))) return null;
  return visible;
}

export function isFactVisibleToActor(
  module: Pick<PlatformKnowledgeModule, "visibility" | "audiences" | "workflows">,
  fact: Pick<PlatformKnowledgeFact, "workflowId">,
  actor?: KnowledgeActor,
): boolean {
  const allowed = allowedAudiences(resolveKnowledgeActor(actor));
  if (allowed.has("editor") || allowed.has("administrator")) return true;
  const authorization = resolveFactAuthorization(module, fact);
  if (authorization.authentication === "authenticated" && !resolveKnowledgeActor(actor).authenticated) {
    return false;
  }
  return authorization.audiences.some((audience) => allowed.has(audience));
}
