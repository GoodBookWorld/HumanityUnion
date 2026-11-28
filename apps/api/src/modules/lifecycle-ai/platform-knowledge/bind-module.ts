import { createHash } from "node:crypto";

import { PLATFORM_KNOWLEDGE_MODULE_METADATA } from "./module-metadata.js";
import {
  PLATFORM_KNOWLEDGE_FACT_KINDS,
  PLATFORM_KNOWLEDGE_INTENT_IDS,
  type PlatformKnowledgeAudience,
  type PlatformKnowledgeAuthentication,
  type PlatformKnowledgeClause,
  type PlatformKnowledgeFact,
  type PlatformKnowledgeFactDraft,
  type PlatformKnowledgeFactKind,
  type PlatformKnowledgeIntentId,
  type PlatformKnowledgeModule,
  type PlatformKnowledgeModuleDraft,
  type PlatformKnowledgeWorkflow,
  type PlatformKnowledgeWorkflowDraft,
  type PlatformKnowledgeWorkflowText,
} from "./types.js";

const INTENT_SET = new Set<string>(PLATFORM_KNOWLEDGE_INTENT_IDS);
const FACT_KIND_SET = new Set<string>(PLATFORM_KNOWLEDGE_FACT_KINDS);
const FACT_ID = /^[a-z0-9_]+(?:\.[a-z0-9_]+)+$/;
const ROUTE = /^\/[A-Za-z0-9._~/-]*(?:\{[A-Za-z0-9]+\})?(?:\/[A-Za-z0-9._~/-]*)*(?:#[A-Za-z0-9._~/-]+)?$/;

export interface ResolvedFactAuthorization {
  readonly visibility: PlatformKnowledgeModule["visibility"];
  readonly audiences: readonly PlatformKnowledgeAudience[];
  readonly authentication: PlatformKnowledgeAuthentication;
}

function assertIntent(intentId: string, moduleId: string): asserts intentId is PlatformKnowledgeIntentId {
  if (!INTENT_SET.has(intentId)) {
    throw new Error(`Unknown knowledge intent "${intentId}" on ${moduleId}`);
  }
}

function workflowText(value: PlatformKnowledgeWorkflowText): string {
  return typeof value === "string" ? value : value.text;
}

function isClause(value: PlatformKnowledgeWorkflowText): value is PlatformKnowledgeClause {
  return typeof value !== "string";
}

function normalizeWorkflow(workflow: PlatformKnowledgeWorkflowDraft): PlatformKnowledgeWorkflow {
  return {
    ...workflow,
    steps: workflow.steps.map(workflowText),
    result: workflowText(workflow.result),
    restrictions: workflow.restrictions.map(workflowText),
  };
}

function clausesOf(workflow: PlatformKnowledgeWorkflowDraft): Map<string, string> {
  const found = new Map<string, string>();
  const items = [...workflow.steps, workflow.result, ...workflow.restrictions];
  for (const item of items) {
    if (!isClause(item)) continue;
    if (found.has(item.clauseId)) {
      throw new Error(`Duplicate workflow clause "${item.clauseId}" on ${workflow.workflowId}`);
    }
    if (!item.text.trim()) {
      throw new Error(`Empty workflow clause "${item.clauseId}" on ${workflow.workflowId}`);
    }
    found.set(item.clauseId, item.text.trim());
  }
  return found;
}

export function platformKnowledgeStatementDigest(statement: string): string {
  return createHash("sha256").update(statement).digest("hex");
}

export function resolveFactAuthorization(
  module: Pick<PlatformKnowledgeModule, "visibility" | "audiences" | "workflows">,
  fact: Pick<PlatformKnowledgeFact, "workflowId">,
): ResolvedFactAuthorization {
  const workflow = fact.workflowId
    ? module.workflows?.find((item) => item.workflowId === fact.workflowId)
    : undefined;
  const moduleAudiences = new Set(module.audiences);
  const audiences = workflow
    ? workflow.audiences.filter((audience) => moduleAudiences.has(audience))
    : module.audiences;
  const authentication = workflow?.authentication
    ?? (module.visibility === "participant" ? "authenticated" : "either");
  return {
    visibility: module.visibility,
    audiences,
    authentication,
  };
}

function authorizationCovers(
  broader: ResolvedFactAuthorization,
  narrower: ResolvedFactAuthorization,
): boolean {
  if (narrower.visibility === "public" && broader.visibility === "participant") return false;
  if (narrower.authentication !== "authenticated" && broader.authentication === "authenticated") return false;
  return narrower.audiences.every((audience) => broader.audiences.includes(audience));
}

export function assertFactRelationships(
  moduleId: string,
  facts: readonly PlatformKnowledgeFact[],
  module: Pick<PlatformKnowledgeModule, "visibility" | "audiences" | "workflows">,
): void {
  const byId = new Map(facts.map((fact) => [fact.factId, fact]));
  const state = new Map<string, 0 | 1 | 2>();
  const visit = (factId: string, stack: readonly string[]): void => {
    const mark = state.get(factId) ?? 0;
    if (mark === 1) {
      throw new Error(`Circular fact dependency in ${moduleId}: ${[...stack, factId].join(" -> ")}`);
    }
    if (mark === 2) return;
    const fact = byId.get(factId);
    if (!fact) {
      throw new Error(`Unknown fact dependency "${factId}" in ${moduleId}`);
    }
    state.set(factId, 1);
    const parentAuth = resolveFactAuthorization(module, fact);
    for (const requiredId of fact.requiresFactIds) {
      const required = byId.get(requiredId);
      if (!required || !requiredId.startsWith(`${moduleId}.`)) {
        throw new Error(`Fact ${factId} requires ${requiredId} outside ${moduleId}`);
      }
      const requiredAuth = resolveFactAuthorization(module, required);
      if (!authorizationCovers(requiredAuth, parentAuth)) {
        throw new Error(`Fact ${factId} would widen access to ${requiredId}`);
      }
      visit(requiredId, [...stack, factId]);
    }
    state.set(factId, 2);
  };
  for (const fact of facts) visit(fact.factId, []);
}

function resolveFacts(
  draft: PlatformKnowledgeModuleDraft,
  workflows: readonly PlatformKnowledgeWorkflowDraft[],
): PlatformKnowledgeFact[] {
  const coverage = draft.factCoverage ?? "legacy";
  const drafts = draft.facts ?? [];
  if (coverage === "legacy") {
    if (drafts.length > 0) {
      throw new Error(`${draft.moduleId} has facts without authoritative fact coverage`);
    }
    if (!draft.content?.trim()) {
      throw new Error(`${draft.moduleId} is missing legacy content`);
    }
    return [];
  }
  if (draft.content !== undefined) {
    throw new Error(`${draft.moduleId} keeps legacy content beside authoritative facts`);
  }
  if (drafts.length === 0) {
    throw new Error(`${draft.moduleId} is marked authoritative without facts`);
  }

  const clauseMaps = new Map(workflows.map((workflow) => [workflow.workflowId, clausesOf(workflow)]));
  const referencedClauses = new Set<string>();
  const facts: PlatformKnowledgeFact[] = drafts.map((fact) => resolveOne(draft.moduleId, fact, clauseMaps, referencedClauses));

  for (const workflow of workflows) {
    const clauses = clauseMaps.get(workflow.workflowId) ?? new Map();
    for (const clauseId of clauses.keys()) {
      if (!referencedClauses.has(`${workflow.workflowId}:${clauseId}`)) {
        throw new Error(`${draft.moduleId} workflow ${workflow.workflowId} clause ${clauseId} has no fact`);
      }
    }
    const raw = [...workflow.steps, workflow.result, ...workflow.restrictions].filter((item) => typeof item === "string");
    if (raw.length > 0) {
      throw new Error(`${draft.moduleId} workflow ${workflow.workflowId} has text that is not a fact clause`);
    }
  }

  const statements = new Set<string>();
  for (const fact of facts) {
    const key = fact.statement.replace(/\s+/g, " ").trim().toLowerCase();
    if (statements.has(key)) {
      throw new Error(`${draft.moduleId} repeats the statement for ${fact.factId}`);
    }
    statements.add(key);
  }
  return facts;
}

function resolveOne(
  moduleId: string,
  fact: PlatformKnowledgeFactDraft,
  clauseMaps: ReadonlyMap<string, ReadonlyMap<string, string>>,
  referencedClauses: Set<string>,
): PlatformKnowledgeFact {
  if (!FACT_ID.test(fact.factId) || !fact.factId.startsWith(`${moduleId}.`)) {
    throw new Error(`Fact id "${fact.factId}" must start with ${moduleId}.`);
  }
  if (!FACT_KIND_SET.has(fact.kind)) {
    throw new Error(`Fact ${fact.factId} has an unknown category`);
  }
  const kind = fact.kind as PlatformKnowledgeFactKind;
  const hasStatement = typeof fact.statement === "string";
  const hasClause = typeof fact.clauseId === "string";
  if (hasStatement === hasClause) {
    throw new Error(`Fact ${fact.factId} must set either a statement or a workflow clause`);
  }
  let statement = fact.statement?.trim() ?? "";
  let source: PlatformKnowledgeFact["source"] = "module_statement";
  if (hasClause) {
    if (!fact.workflowId) {
      throw new Error(`Fact ${fact.factId} references a clause without a workflow`);
    }
    const text = clauseMaps.get(fact.workflowId)?.get(fact.clauseId ?? "");
    if (!text) {
      throw new Error(`Fact ${fact.factId} references missing clause ${fact.workflowId}:${fact.clauseId}`);
    }
    const marker = `${fact.workflowId}:${fact.clauseId}`;
    if (referencedClauses.has(marker)) {
      throw new Error(`Fact ${fact.factId} reuses clause ${marker}`);
    }
    referencedClauses.add(marker);
    statement = text;
    source = "workflow_clause";
  }
  if (!statement) {
    throw new Error(`Fact ${fact.factId} has an empty statement`);
  }
  if (fact.route && !ROUTE.test(fact.route)) {
    throw new Error(`Fact ${fact.factId} has an invalid route`);
  }
  return {
    factId: fact.factId,
    kind,
    statement,
    moduleId,
    workflowId: fact.workflowId,
    clauseId: fact.clauseId,
    route: fact.route,
    labelKey: fact.labelKey ?? `platformKnowledge.fact.${fact.factId}`,
    requiresFactIds: fact.requiresFactIds ?? [],
    source,
    statementDigest: platformKnowledgeStatementDigest(statement),
  };
}

function derivedContent(draft: PlatformKnowledgeModuleDraft, facts: readonly PlatformKnowledgeFact[]): string {
  if ((draft.factCoverage ?? "legacy") === "legacy") return draft.content?.trim() ?? "";
  return facts
    .filter((fact) => fact.source === "module_statement")
    .map((fact) => fact.statement)
    .join("\n");
}

export function bindPlatformKnowledgeModules(
  drafts: readonly PlatformKnowledgeModuleDraft[],
): readonly PlatformKnowledgeModule[] {
  const seen = new Set<string>();
  const factIds = new Set<string>();
  const bound = drafts.map((draft) => {
    if (seen.has(draft.moduleId)) {
      throw new Error(`Duplicate knowledge module id "${draft.moduleId}"`);
    }
    seen.add(draft.moduleId);
    const metadata = PLATFORM_KNOWLEDGE_MODULE_METADATA[draft.moduleId];
    if (!metadata) {
      throw new Error(`Missing knowledge metadata for "${draft.moduleId}"`);
    }
    for (const intentId of metadata.intentIds) {
      assertIntent(intentId, draft.moduleId);
    }
    for (const workflow of draft.workflows ?? []) {
      assertIntent(workflow.intentId, draft.moduleId);
      if (!metadata.intentIds.includes(workflow.intentId)) {
        throw new Error(
          `Workflow ${workflow.workflowId} on ${draft.moduleId} uses intent ${workflow.intentId} outside module intentIds`,
        );
      }
      if (draft.factCoverage === "authoritative") {
        const allowed = new Set(metadata.audiences);
        for (const audience of workflow.audiences) {
          if (!allowed.has(audience)) {
            throw new Error(`Workflow ${workflow.workflowId} widens the audience of ${draft.moduleId}`);
          }
        }
      }
    }
    const facts = resolveFacts(draft, draft.workflows ?? []);
    for (const fact of facts) {
      if (factIds.has(fact.factId)) throw new Error(`Duplicate fact id "${fact.factId}"`);
      factIds.add(fact.factId);
    }
    const workflows = (draft.workflows ?? []).map(normalizeWorkflow);
    const moduleShell = {
      visibility: metadata.visibility,
      audiences: metadata.audiences,
      workflows,
    };
    assertFactRelationships(draft.moduleId, facts, moduleShell);
    const { content: _content, facts: _facts, factCoverage: _coverage, workflows: _workflows, ...rest } = draft;
    return {
      ...rest,
      ...metadata,
      workflows,
      facts,
      factCoverage: draft.factCoverage ?? "legacy",
      content: derivedContent(draft, facts),
    } satisfies PlatformKnowledgeModule;
  });

  for (const moduleId of Object.keys(PLATFORM_KNOWLEDGE_MODULE_METADATA)) {
    if (!seen.has(moduleId)) {
      throw new Error(`Knowledge metadata has no module "${moduleId}"`);
    }
  }

  return bound;
}
