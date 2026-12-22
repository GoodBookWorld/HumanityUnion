import type {
  CivicBreadcrumbItem,
  CivicContext,
  CivicContextSection,
  CivicEntityType,
  CivicIntegrationView,
  CivicPipelineStageId,
  CivicPipelineStageStatus,
  CivicPipelineStatus,
  CivicRelationshipType,
  CivicSearchMetadata,
  RelatedRecord,
} from "@hu/types";
import { formatRegionCode, getCountryByCode, getCountryLabel, getRegionLabel } from "@hu/geography";

import {
  getCommitmentById,
  listCommitmentsByInitiative,
} from "../initiative-implementation-commitment/initiative-implementation-commitment.store.js";
import { getDecisionById } from "../initiative-collective-decision/initiative-collective-decision.store.js";
import { buildPublicPetitionHref } from "../petition/public-petition-href.js";
import { listDecisionsByInitiative } from "../initiative-collective-decision/initiative-collective-decision.store.js";
import { listPublishedAnalysesByInitiative } from "../initiative-collaborative-analysis/initiative-collaborative-analysis.store.js";
import { getAnalysisById } from "../initiative-collaborative-analysis/initiative-collaborative-analysis.store.js";
import { isInitiativeCollaborativeAnalysisPubliclyReadable } from "../initiative-collaborative-analysis/initiative-collaborative-analysis-public-access.js";
import { isDecisionSessionPubliclyReadable } from "../decision-session/decision-session-public-access.js";
import { getSessionById } from "../decision-session/decision-session.store.js";
import { listSessionsByInitiative } from "../decision-session/decision-session.store.js";
import { isPublicImprovementProposalStatus } from "../initiative-improvement-proposal/initiative-improvement-proposal-public-access.js";
import {
  getProposalById,
  listProposalsByInitiative,
} from "../initiative-improvement-proposal/initiative-improvement-proposal.store.js";
import { getTrackingById } from "../initiative-implementation-tracking/initiative-implementation-tracking.store.js";
import { listPublicTrackingsByInitiative } from "../initiative-implementation-tracking/initiative-implementation-tracking.store.js";
import { getImpactById } from "../initiative-public-impact/initiative-public-impact.store.js";
import { listPublicImpactsByInitiative } from "../initiative-public-impact/initiative-public-impact.store.js";
import {
  getLatestRevisionForInitiative,
  listRevisionsByInitiative,
} from "../initiative-version-revision/initiative-version-revision.store.js";
import { getInitiativeById } from "../initiatives/initiative.store.js";
import { isInitiativeEligibleForPublicProjection } from "../initiatives/initiative-public-projection.access.js";
import { resolveInitiativeSearchGeography } from "../initiatives/initiative-geography.js";
import {
  getPublishedPublicArchiveRecordById,
  listPublishedPublicArchiveRecordsByInitiative,
} from "../public-civic-archive/public-civic-archive.store.js";
import {
  getCapByDecisionId,
  getCapById,
  listCapsByInitiative,
} from "../civic-action-package/civic-action-package.store.js";
import {
  getResponseById,
  listResponsesByInitiative,
} from "../official-response/official-response.store.js";
import {
  getAccountabilityById,
  getAccountabilityByCapId,
  listAccountabilitiesByInitiative,
} from "../civic-accountability/civic-accountability.store.js";
import { getPetition } from "../petition/petition.store.js";

const PIPELINE_STAGE_ORDER: readonly { id: CivicPipelineStageId; label: string }[] = [
  { id: "initiative", label: "Initiative" },
  { id: "analysis", label: "Analysis" },
  { id: "proposal", label: "Proposal" },
  { id: "revision", label: "Revision" },
  { id: "decision_session", label: "Decision Session" },
  { id: "collective_decision", label: "Collective Decision" },
  { id: "civic_action_package", label: "Civic Action Package" },
  { id: "official_response", label: "Official Responses" },
  { id: "civic_accountability", label: "Civic Accountability" },
  { id: "commitment", label: "Commitment" },
  { id: "tracking", label: "Tracking" },
  { id: "public_impact", label: "Public Impact" },
  { id: "archive", label: "Archive" },
];

export function publicUrlForEntity(
  entityType: CivicEntityType,
  entityId: string,
  extra?: { initiativeId?: string; version?: number },
): string {
  switch (entityType) {
    case "initiative":
      return `/initiatives/public/${encodeURIComponent(entityId)}`;
    case "analysis":
      return `/initiative-analyses/public/${encodeURIComponent(entityId)}`;
    case "improvement_proposal":
      return `/improvement-proposals/public/${encodeURIComponent(entityId)}`;
    case "initiative_revision":
      return `/initiatives/public/${encodeURIComponent(extra?.initiativeId ?? entityId)}/revisions/${extra?.version ?? 1}`;
    case "petition":
      // SEO Pack 10 — Strategy B: Initiative-owned public destination when ancestry is known.
      return extra?.initiativeId
        ? buildPublicPetitionHref(extra.initiativeId, entityId)
        : `/petitions/public/${encodeURIComponent(entityId)}`;
    case "decision_session":
      return `/decision-sessions/public/${encodeURIComponent(entityId)}`;
    case "collective_decision":
      return `/collective-decisions/public/${encodeURIComponent(entityId)}`;
    case "civic_action_package":
      return `/civic-action-packages/public/${encodeURIComponent(entityId)}`;
    case "official_response":
      return `/public-responses/${encodeURIComponent(entityId)}`;
    case "civic_accountability":
      return `/civic-accountability/public/${encodeURIComponent(entityId)}`;
    case "implementation_commitment":
      return `/initiative-implementation-commitments/public/${encodeURIComponent(entityId)}`;
    case "implementation_tracking":
      return `/implementation-tracking/public/${encodeURIComponent(entityId)}`;
    case "public_impact":
      return `/public-impact/${encodeURIComponent(entityId)}`;
    case "civic_archive":
      return `/civic-archive/${encodeURIComponent(extra?.initiativeId ?? entityId)}`;
    case "knowledge_article":
      return `/knowledge/${encodeURIComponent(entityId)}`;
    case "knowledge_media":
      return entityId === "civic-media-center"
        ? "/media"
        : `/media#${encodeURIComponent(entityId)}`;
    case "civic_nomination":
      return `/civic-nominations/public/${encodeURIComponent(entityId)}`;
    case "member_badge_contribution":
      return `/membership/member-badge/requests/${encodeURIComponent(entityId)}`;
    case "direct_conversation":
      // Profile UX Pack 03 — Direct Collaboration conversations are
      // private and never have a public URL; this integration layer is
      // for public civic cross-linking only. The private
      // `/workspace/messages/{conversationId}` route is built directly in
      // `direct-messaging-notifications.ts`, never through this function.
      throw new Error("Direct Collaboration conversations do not have a public URL.");
    case "blog_post":
      // Blog Implementation Pack 02 — public URLs are slug-based; callers that
      // only have postId should prefer `blogPostToSearchMetadata`.
      return `/blog/${encodeURIComponent(entityId)}`;
    case "blog_author_application":
      // Author Access Pack 04 — applications live in Workspace Authoring.
      return "/workspace/authoring";
    case "editor_grant":
      // Pack 12E2 — Editor Panel (ACTIVE Editors only; gate enforces).
      return "/workspace/editor";
  }
}

function relatedRecord(
  entityType: CivicEntityType,
  entityId: string,
  title: string,
  summary: string,
  relationshipType: CivicRelationshipType,
  extra?: { initiativeId?: string; version?: number },
): RelatedRecord {
  return {
    entityType,
    entityId,
    title,
    summary,
    publicUrl: publicUrlForEntity(entityType, entityId, extra),
    relationshipType,
  };
}

async function resolveInitiativeId(
  entityType: CivicEntityType,
  entityId: string,
): Promise<string | null> {
  switch (entityType) {
    case "initiative":
      return entityId;
    case "analysis": {
      const analysis = getAnalysisById(entityId);
      return analysis && isInitiativeCollaborativeAnalysisPubliclyReadable(analysis)
        ? analysis.initiativeId
        : null;
    }
    case "improvement_proposal": {
      const proposal = getProposalById(entityId);
      if (!proposal || !isPublicImprovementProposalStatus(proposal.status)) {
        return null;
      }
      const initiative = getInitiativeById(proposal.initiativeId);
      return initiative && isInitiativeEligibleForPublicProjection(initiative)
        ? initiative.initiativeId
        : null;
    }
    case "decision_session": {
      const session = getSessionById(entityId);
      return session && isDecisionSessionPubliclyReadable(session) ? session.initiativeId : null;
    }
    case "collective_decision": {
      const decision = getDecisionById(entityId);
      return decision?.initiativeId ?? null;
    }
    case "civic_action_package": {
      const capPackage = getCapById(entityId);
      return capPackage?.initiativeId ?? null;
    }
    case "official_response": {
      const response = getResponseById(entityId);
      return response?.initiativeId ?? null;
    }
    case "civic_accountability": {
      const accountability = getAccountabilityById(entityId);
      return accountability?.initiativeId ?? null;
    }
    case "implementation_commitment": {
      const commitment = getCommitmentById(entityId);
      return commitment?.initiativeId ?? null;
    }
    case "implementation_tracking": {
      const tracking = getTrackingById(entityId);
      return tracking?.initiativeId ?? null;
    }
    case "public_impact": {
      const impact = getImpactById(entityId);
      return impact?.initiativeId ?? null;
    }
    case "civic_archive": {
      const archive = getPublishedPublicArchiveRecordById(entityId);
      return archive?.initiativeId ?? null;
    }
    case "initiative_revision":
      return entityId.split("::")[0] ?? null;
    case "petition": {
      const petition = await getPetition(entityId);
      return petition?.subject.initiativeId ?? null;
    }
    default:
      return null;
  }
}

/**
 * Cap02 civic pipeline completion map.
 *
 * AUTHORITY FREEZE — COMPATIBILITY_DISPLAY_ONLY.
 * This function feeds `buildPipelineStatus` widgets / search context only.
 * It MUST NOT be used to compute `PublicInitiativeExperienceProjection.currentStageId`,
 * unlock Lifecycle nav stages, or block Author progression.
 * Canonical progression: Stage Registry + LifecycleProfile + published artifacts
 * → `resolveInitiativeLifecycleState`.
 */
function buildInitiativePipelineCompletion(
  initiativeId: string,
): Record<CivicPipelineStageId, boolean> {
  const initiative = getInitiativeById(initiativeId);
  const analyses = listPublishedAnalysesByInitiative(initiativeId);
  const proposals = listProposalsByInitiative(initiativeId).filter((p) => p.status !== "draft");
  const revisions = listRevisionsByInitiative(initiativeId);
  const sessions = listSessionsByInitiative(initiativeId).filter((s) =>
    ["published", "closed", "archived"].includes(s.status),
  );
  const decisions = listDecisionsByInitiative(initiativeId).filter((d) => d.status === "closed");
  const commitments = listCommitmentsByInitiative(initiativeId).filter(
    (c) => c.status === "published",
  );
  const trackings = listPublicTrackingsByInitiative(initiativeId);
  const impacts = listPublicImpactsByInitiative(initiativeId);
  const archives = listPublishedPublicArchiveRecordsByInitiative(initiativeId);
  const caps = listCapsByInitiative(initiativeId);
  const officialResponses = listResponsesByInitiative(initiativeId).filter(
    (response) => response.publicationStatus !== "draft",
  );
  const civicAccountabilities = listAccountabilitiesByInitiative(initiativeId);

  return {
    initiative: Boolean(initiative && initiative.lifecyclePhase !== "draft"),
    analysis: analyses.length > 0,
    proposal: proposals.length > 0,
    revision: revisions.length > 0,
    decision_session: sessions.length > 0,
    collective_decision: decisions.length > 0,
    civic_action_package: caps.length > 0,
    official_response: officialResponses.length > 0,
    civic_accountability: civicAccountabilities.length > 0,
    commitment: commitments.length > 0,
    tracking: trackings.length > 0,
    public_impact: impacts.some((impact) => ["published", "verified"].includes(impact.status)),
    archive: archives.length > 0,
  };
}

/**
 * Cap02 informational pipeline cursor for civic integration widgets.
 *
 * AUTHORITY FREEZE — COMPATIBILITY_DISPLAY_ONLY.
 * `currentStageId` here is NOT canonical Lifecycle progress. Callers must
 * use `buildLifecycleNavigation` / `resolveInitiativeLifecycleState` for
 * Initiative experience progression.
 */
export function buildPipelineStatus(initiativeId: string): CivicPipelineStatus {
  const completion = buildInitiativePipelineCompletion(initiativeId);
  const stages: CivicPipelineStageStatus[] = PIPELINE_STAGE_ORDER.map((stage) => ({
    id: stage.id,
    label: stage.label,
    complete: completion[stage.id],
  }));

  const completedIds = stages.filter((stage) => stage.complete).map((stage) => stage.id);
  const currentStageId = completedIds.at(-1) ?? null;
  const currentIndex = currentStageId
    ? PIPELINE_STAGE_ORDER.findIndex((stage) => stage.id === currentStageId)
    : -1;
  const previousStageId =
    currentIndex > 0 ? (PIPELINE_STAGE_ORDER[currentIndex - 1]?.id ?? null) : null;
  const nextStageId =
    currentIndex >= 0 && currentIndex < PIPELINE_STAGE_ORDER.length - 1
      ? (PIPELINE_STAGE_ORDER[currentIndex + 1]?.id ?? null)
      : (PIPELINE_STAGE_ORDER.find((stage) => !completion[stage.id])?.id ?? null);

  const nextStage = nextStageId
    ? PIPELINE_STAGE_ORDER.find((stage) => stage.id === nextStageId)
    : null;

  return {
    stages,
    currentStageId,
    previousStageId,
    nextStageId,
    nextAvailableStep: nextStage && !completion[nextStage.id] ? nextStage.label : null,
    progressionAuthority: "compatibility_display_only",
  };
}

function initiativeRelatedRecords(initiativeId: string): RelatedRecord[] {
  const initiative = getInitiativeById(initiativeId);
  const records: RelatedRecord[] = [];

  if (!initiative) {
    return records;
  }

  records.push(
    relatedRecord(
      "initiative",
      initiativeId,
      initiative.title,
      initiative.description,
      "references",
    ),
  );

  if (isInitiativeEligibleForPublicProjection(initiative)) {
    for (const analysis of listPublishedAnalysesByInitiative(initiativeId)) {
      records.push(
        relatedRecord("analysis", analysis.analysisId, analysis.title, analysis.summary, "produced"),
      );
    }

    for (const proposal of listProposalsByInitiative(initiativeId).filter(
      (record) => isPublicImprovementProposalStatus(record.status),
    )) {
      records.push(
        relatedRecord(
          "improvement_proposal",
          proposal.proposalId,
          proposal.targetSection,
          proposal.proposedChange,
          "produced",
        ),
      );
    }
  }

  for (const revision of listRevisionsByInitiative(initiativeId)) {
    records.push(
      relatedRecord(
        "initiative_revision",
        `${initiativeId}::${revision.version}`,
        `Version ${revision.version}`,
        revision.revisionSummary,
        "produced",
        { initiativeId, version: revision.version },
      ),
    );
  }

  for (const session of listSessionsByInitiative(initiativeId).filter(isDecisionSessionPubliclyReadable)) {
    records.push(
      relatedRecord(
        "decision_session",
        session.sessionId,
        session.title,
        session.purpose,
        "produced",
      ),
    );
  }

  for (const decision of listDecisionsByInitiative(initiativeId)) {
    if (decision.status === "draft") {
      continue;
    }

    records.push(
      relatedRecord(
        "collective_decision",
        decision.decisionId,
        decision.question,
        decision.question,
        "produced",
      ),
    );
  }

  for (const capPackage of listCapsByInitiative(initiativeId)) {
    records.push(
      relatedRecord(
        "civic_action_package",
        capPackage.capId,
        capPackage.title,
        capPackage.summary,
        "documents",
      ),
    );
  }

  for (const response of listResponsesByInitiative(initiativeId).filter(
    (item) => item.publicationStatus !== "draft",
  )) {
    records.push(
      relatedRecord(
        "official_response",
        response.responseId,
        `${response.responseNumber} — ${response.organizationName}`,
        response.summary,
        "produced",
      ),
    );
  }

  for (const accountability of listAccountabilitiesByInitiative(initiativeId)) {
    if (accountability.status === "archived") {
      continue;
    }

    records.push(
      relatedRecord(
        "civic_accountability",
        accountability.accountabilityId,
        `Civic Accountability — CAP ${accountability.capId}`,
        accountability.status,
        "documents",
      ),
    );
  }

  for (const commitment of listCommitmentsByInitiative(initiativeId).filter(
    (c) => c.status !== "draft",
  )) {
    records.push(
      relatedRecord(
        "implementation_commitment",
        commitment.commitmentId,
        commitment.commitmentTitle,
        commitment.commitmentSummary,
        "produced",
      ),
    );
  }

  for (const tracking of listPublicTrackingsByInitiative(initiativeId)) {
    records.push(
      relatedRecord(
        "implementation_tracking",
        tracking.trackingId,
        tracking.summary,
        tracking.currentStage,
        "documents",
      ),
    );
  }

  for (const impact of listPublicImpactsByInitiative(initiativeId)) {
    records.push(
      relatedRecord(
        "public_impact",
        impact.impactId,
        impact.title,
        impact.observedImpact,
        "documents",
      ),
    );
  }

  for (const archive of listPublishedPublicArchiveRecordsByInitiative(initiativeId)) {
    records.push(
      relatedRecord(
        "civic_archive",
        archive.archiveRecordId,
        archive.title,
        archive.summary,
        "archives",
      ),
    );
  }

  return records;
}

export async function resolveRelatedRecords(
  entityType: CivicEntityType,
  entityId: string,
): Promise<RelatedRecord[]> {
  const initiativeId = await resolveInitiativeId(entityType, entityId);

  if (!initiativeId) {
    return [];
  }

  const all = initiativeRelatedRecords(initiativeId);

  switch (entityType) {
    case "initiative":
      return all.filter(
        (record) => record.entityId !== entityId || record.entityType !== "initiative",
      );
    case "analysis":
      return all.filter(
        (record) =>
          record.entityType === "improvement_proposal" ||
          record.entityType === "initiative" ||
          (record.entityType === "analysis" && record.entityId !== entityId),
      );
    case "improvement_proposal":
      return all.filter(
        (record) =>
          record.entityType === "analysis" ||
          record.entityType === "initiative" ||
          record.entityType === "initiative_revision" ||
          record.entityType === "collective_decision",
      );
    case "collective_decision": {
      const decision = getDecisionById(entityId);
      const sessionRecords = decision
        ? all.filter((record) => record.entityType === "decision_session")
        : [];
      const capPackage = getCapByDecisionId(entityId);
      const capRecords = capPackage
        ? [
            relatedRecord(
              "civic_action_package",
              capPackage.capId,
              capPackage.title,
              capPackage.summary,
              "documents",
            ),
          ]
        : [];
      const responseRecords = capPackage
        ? all.filter(
            (record) =>
              record.entityType === "official_response" &&
              listResponsesByInitiative(capPackage.initiativeId).some(
                (response) =>
                  response.capId === capPackage.capId && response.responseId === record.entityId,
              ),
          )
        : [];
      return [
        ...all.filter(
          (record) =>
            record.entityType === "initiative" ||
            record.entityType === "official_response" ||
            record.entityType === "implementation_commitment" ||
            (record.entityType === "collective_decision" && record.entityId !== entityId),
        ),
        ...sessionRecords,
        ...capRecords,
        ...responseRecords,
        ...(capPackage
          ? (() => {
              const accountability = getAccountabilityByCapId(capPackage.capId);
              return accountability && accountability.status !== "archived"
                ? [
                    relatedRecord(
                      "civic_accountability",
                      accountability.accountabilityId,
                      "Civic Accountability",
                      accountability.status,
                      "documents",
                    ),
                  ]
                : [];
            })()
          : []),
      ];
    }
    case "civic_action_package": {
      const capPackage = getCapById(entityId);
      const responseRecords = all.filter(
        (record) =>
          record.entityType === "official_response" &&
          listResponsesByInitiative(capPackage?.initiativeId ?? "").some(
            (response) => response.capId === entityId && response.responseId === record.entityId,
          ),
      );
      return [
        ...all.filter(
          (record) =>
            record.entityType === "initiative" ||
            record.entityType === "official_response" ||
            record.entityType === "implementation_commitment" ||
            (record.entityType === "civic_action_package" && record.entityId !== entityId),
        ),
        ...(capPackage
          ? [
              relatedRecord(
                "collective_decision",
                capPackage.decisionId,
                capPackage.content.decisionQuestion,
                capPackage.content.decisionResultSummary,
                "created_from",
              ),
            ]
          : []),
        ...responseRecords,
        ...(capPackage
          ? (() => {
              const accountability = getAccountabilityByCapId(capPackage.capId);
              return accountability && accountability.status !== "archived"
                ? [
                    relatedRecord(
                      "civic_accountability",
                      accountability.accountabilityId,
                      "Civic Accountability",
                      accountability.status,
                      "documents",
                    ),
                  ]
                : [];
            })()
          : []),
      ];
    }
    case "official_response": {
      const response = getResponseById(entityId);
      return [
        ...all.filter(
          (record) =>
            record.entityType === "initiative" ||
            record.entityType === "civic_action_package" ||
            (record.entityType === "official_response" && record.entityId !== entityId),
        ),
        ...(response
          ? [
              relatedRecord(
                "civic_action_package",
                response.capId,
                "Civic Action Package",
                "Parent CAP for this official response",
                "created_from",
              ),
              ...(() => {
                const accountability = getAccountabilityByCapId(response.capId);
                return accountability && accountability.status !== "archived"
                  ? [
                      relatedRecord(
                        "civic_accountability",
                        accountability.accountabilityId,
                        "Civic Accountability",
                        accountability.status,
                        "documents",
                      ),
                    ]
                  : [];
              })(),
            ]
          : []),
      ];
    }
    case "civic_accountability": {
      const accountability = getAccountabilityById(entityId);
      return [
        ...all.filter(
          (record) =>
            record.entityType === "initiative" ||
            record.entityType === "civic_action_package" ||
            record.entityType === "official_response" ||
            (record.entityType === "civic_accountability" && record.entityId !== entityId),
        ),
        ...(accountability
          ? [
              relatedRecord(
                "civic_action_package",
                accountability.capId,
                "Civic Action Package",
                "Parent CAP for civic accountability",
                "created_from",
              ),
            ]
          : []),
      ];
    }
    case "implementation_tracking": {
      const tracking = getTrackingById(entityId);
      return [
        ...all.filter(
          (record) =>
            record.entityType === "implementation_commitment" ||
            record.entityType === "official_response" ||
            record.entityType === "civic_accountability" ||
            record.entityType === "public_impact" ||
            record.entityType === "civic_archive" ||
            record.entityType === "initiative",
        ),
        ...(tracking
          ? [
              relatedRecord(
                "implementation_commitment",
                tracking.commitmentId,
                "Implementation commitment",
                "Parent commitment",
                "created_from",
              ),
            ]
          : []),
      ];
    }
    case "public_impact": {
      const impact = getImpactById(entityId);
      return [
        ...all.filter(
          (record) =>
            record.entityType === "implementation_tracking" ||
            record.entityType === "civic_archive" ||
            record.entityType === "initiative",
        ),
        ...(impact
          ? [
              relatedRecord(
                "implementation_tracking",
                impact.trackingId,
                "Implementation tracking",
                "Parent tracking record",
                "created_from",
              ),
            ]
          : []),
      ];
    }
    case "civic_archive":
      return all;
    default:
      return all.filter(
        (record) => !(record.entityType === entityType && record.entityId === entityId),
      );
  }
}

export async function buildCivicContext(
  entityType: CivicEntityType,
  entityId: string,
): Promise<CivicContext | null> {
  const initiativeId = await resolveInitiativeId(entityType, entityId);

  if (!initiativeId) {
    return null;
  }

  const initiative = getInitiativeById(initiativeId);
  const pipelineStatus = buildPipelineStatus(initiativeId);
  const relatedRecords = await resolveRelatedRecords(entityType, entityId);

  const sections: CivicContextSection[] = [
    {
      id: "related-analyses",
      title: "Related Analyses",
      records: relatedRecords.filter((record) => record.entityType === "analysis"),
    },
    {
      id: "related-proposals",
      title: "Related Improvement Proposals",
      records: relatedRecords.filter((record) => record.entityType === "improvement_proposal"),
    },
    {
      id: "current-version",
      title: "Current Version",
      records: (() => {
        const revision = getLatestRevisionForInitiative(initiativeId);
        return revision
          ? [
              relatedRecord(
                "initiative_revision",
                `${initiativeId}::${revision.version}`,
                `Version ${revision.version}`,
                revision.revisionSummary,
                "references",
                { initiativeId, version: revision.version },
              ),
            ]
          : [];
      })(),
    },
    {
      id: "decision-sessions",
      title: "Decision Sessions",
      records: relatedRecords.filter((record) => record.entityType === "decision_session"),
    },
    {
      id: "collective-decisions",
      title: "Collective Decisions",
      records: relatedRecords.filter((record) => record.entityType === "collective_decision"),
    },
    {
      id: "civic-action-packages",
      title: "Civic Action Packages",
      records: relatedRecords.filter((record) => record.entityType === "civic_action_package"),
    },
    {
      id: "official-responses",
      title: "Official Responses",
      records: relatedRecords.filter((record) => record.entityType === "official_response"),
    },
    {
      id: "civic-accountability",
      title: "Civic Accountability",
      records: relatedRecords.filter((record) => record.entityType === "civic_accountability"),
    },
    {
      id: "implementation-commitments",
      title: "Implementation Commitments",
      records: relatedRecords.filter((record) => record.entityType === "implementation_commitment"),
    },
    {
      id: "implementation-tracking",
      title: "Implementation Tracking",
      records: relatedRecords.filter((record) => record.entityType === "implementation_tracking"),
    },
    {
      id: "public-impact",
      title: "Public Impact",
      records: relatedRecords.filter((record) => record.entityType === "public_impact"),
    },
    {
      id: "archive-record",
      title: "Archive Record",
      records: relatedRecords.filter((record) => record.entityType === "civic_archive"),
    },
  ].filter((section) => section.records.length > 0);

  let title = initiative?.title ?? "Civic record";
  let summary = initiative?.description ?? "";

  switch (entityType) {
    case "analysis": {
      const analysis = getAnalysisById(entityId);
      title = analysis?.title ?? title;
      summary = analysis?.summary ?? summary;
      break;
    }
    case "improvement_proposal": {
      const proposal = getProposalById(entityId);
      title = proposal?.targetSection ?? title;
      summary = proposal?.proposedChange ?? summary;
      break;
    }
    case "collective_decision": {
      const decision = getDecisionById(entityId);
      title = decision?.question ?? title;
      summary = decision?.question ?? summary;
      break;
    }
    case "civic_action_package": {
      const capPackage = getCapById(entityId);
      title = capPackage?.title ?? title;
      summary = capPackage?.summary ?? summary;
      break;
    }
    case "official_response": {
      const response = getResponseById(entityId);
      title = response ? `${response.responseNumber} — ${response.organizationName}` : title;
      summary = response?.summary ?? summary;
      break;
    }
    case "civic_accountability": {
      const accountability = getAccountabilityById(entityId);
      title = accountability ? `Civic Accountability — ${accountability.capId}` : title;
      summary = accountability?.status ?? summary;
      break;
    }
    case "implementation_tracking": {
      const tracking = getTrackingById(entityId);
      title = tracking?.summary ?? title;
      summary = tracking?.currentStage ?? summary;
      break;
    }
    case "public_impact": {
      const impact = getImpactById(entityId);
      title = impact?.title ?? title;
      summary = impact?.observedImpact ?? summary;
      break;
    }
    case "petition": {
      const petition = await getPetition(entityId);
      title = petition?.subject.title ?? title;
      summary = petition?.subject.summary ?? summary;
      break;
    }
    case "civic_archive": {
      const archive = getPublishedPublicArchiveRecordById(entityId);
      title = archive?.title ?? title;
      summary = archive?.summary ?? summary;
      break;
    }
    default:
      break;
  }

  return {
    entityType,
    entityId,
    title,
    summary,
    initiativeId,
    currentStageId: pipelineStatus.currentStageId,
    relatedSections: sections,
  };
}

export async function buildBreadcrumb(
  entityType: CivicEntityType,
  entityId: string,
): Promise<CivicBreadcrumbItem[]> {
  const initiativeId = await resolveInitiativeId(entityType, entityId);
  const items: CivicBreadcrumbItem[] = [{ label: "Home", href: "/" }];

  if (!initiativeId) {
    items.push({ label: "Civic record", href: null });
    return items;
  }

  const initiative = getInitiativeById(initiativeId);

  if (initiative) {
    items.push({
      label: initiative.metadata.communitySlug.replace(/-/g, " "),
      href: `/community/${encodeURIComponent(initiative.metadata.communitySlug)}`,
    });
    items.push({
      label: initiative.title,
      href: publicUrlForEntity("initiative", initiativeId),
    });
  }

  const stageLabels: Partial<Record<CivicEntityType, string>> = {
    analysis: "Analysis",
    improvement_proposal: "Proposal",
    initiative_revision: "Revision",
    petition: "Petition",
    decision_session: "Decision Session",
    collective_decision: "Decision",
    civic_action_package: "Civic Action Package",
    official_response: "Official Response",
    civic_accountability: "Civic Accountability",
    implementation_commitment: "Commitment",
    implementation_tracking: "Tracking",
    public_impact: "Impact",
    civic_archive: "Archive",
  };

  if (entityType !== "initiative" && stageLabels[entityType]) {
    items.push({
      label: stageLabels[entityType] ?? "Record",
      href: publicUrlForEntity(entityType, entityId),
    });
  }

  return items;
}

export async function buildSearchMetadata(
  entityType: CivicEntityType,
  entityId: string,
): Promise<CivicSearchMetadata | null> {
  const initiativeId = await resolveInitiativeId(entityType, entityId);
  const initiative = initiativeId ? getInitiativeById(initiativeId) : null;
  const context = await buildCivicContext(entityType, entityId);

  if (!context) {
    return null;
  }

  let status = "published";
  let updatedAt = initiative?.updatedAt ?? new Date().toISOString();

  switch (entityType) {
    case "analysis": {
      const analysis = getAnalysisById(entityId);
      status = analysis?.status ?? status;
      updatedAt = analysis?.updatedAt ?? updatedAt;
      break;
    }
    case "improvement_proposal": {
      const proposal = getProposalById(entityId);
      status = proposal?.status ?? status;
      updatedAt = proposal?.updatedAt ?? updatedAt;
      break;
    }
    case "collective_decision": {
      const decision = getDecisionById(entityId);
      status = decision?.status ?? status;
      updatedAt = decision?.updatedAt ?? updatedAt;
      break;
    }
    case "petition": {
      const petition = await getPetition(entityId);
      status = petition?.status ?? status;
      updatedAt = petition?.updatedAt ?? updatedAt;
      break;
    }
    case "civic_action_package": {
      const capPackage = getCapById(entityId);
      status = capPackage?.status ?? status;
      updatedAt = capPackage?.updatedAt ?? updatedAt;
      break;
    }
    case "official_response": {
      const response = getResponseById(entityId);
      status = response?.publicationStatus ?? status;
      updatedAt = response?.updatedAt ?? updatedAt;
      break;
    }
    case "civic_accountability": {
      const accountability = getAccountabilityById(entityId);
      status = accountability?.status ?? status;
      updatedAt = accountability?.updatedAt ?? updatedAt;
      break;
    }
    case "implementation_tracking": {
      const tracking = getTrackingById(entityId);
      status = tracking?.status ?? status;
      updatedAt = tracking?.updatedAt ?? updatedAt;
      break;
    }
    case "public_impact": {
      const impact = getImpactById(entityId);
      status = impact?.status ?? status;
      updatedAt = impact?.updatedAt ?? updatedAt;
      break;
    }
    case "civic_archive": {
      const archive = getPublishedPublicArchiveRecordById(entityId);
      status = archive?.status ?? status;
      updatedAt = archive?.updatedAt ?? updatedAt;
      break;
    }
    default:
      status = initiative?.lifecyclePhase ?? status;
      break;
  }

  const geography = resolveInitiativeSearchGeography(initiative);
  const countryLabel = geography.country ? (getCountryLabel(geography.country) ?? "") : "";
  const regionLabel =
    geography.country && geography.region
      ? (getRegionLabel(geography.country, geography.region) ?? geography.region)
      : geography.region;
  const country = getCountryByCode(geography.country);

  return {
    entityType,
    entityId,
    title: context.title,
    summary: context.summary,
    country: geography.country,
    region: geography.region,
    community: geography.community,
    activityArea: initiative?.metadata.activityArea ?? "",
    status,
    publicUrl: publicUrlForEntity(entityType, entityId, {
      initiativeId: initiativeId ?? undefined,
    }),
    updatedAt,
    countryLabel,
    regionLabel,
    countryCode: country?.code,
    regionCode:
      geography.country && geography.region
        ? formatRegionCode(geography.country, geography.region)
        : undefined,
    imageUrl: initiative?.metadata.imageUrl,
    initiativeId: initiativeId ?? undefined,
  };
}

export async function buildIntegrationView(
  entityType: CivicEntityType,
  entityId: string,
): Promise<CivicIntegrationView | null> {
  const context = await buildCivicContext(entityType, entityId);

  if (!context || !context.initiativeId) {
    return null;
  }

  return {
    context,
    relatedRecords: await resolveRelatedRecords(entityType, entityId),
    pipelineStatus: buildPipelineStatus(context.initiativeId),
    breadcrumb: await buildBreadcrumb(entityType, entityId),
    searchMetadata: await buildSearchMetadata(entityType, entityId),
  };
}
