import {
  LANGUAGE_ACTIVATION_CT_OWNED_KINDS,
  type Initiative,
  type LanguageActivationCtOwnedKind,
  type Petition,
} from "@hu/types";
import type { ClientSession, Db, Document, Filter } from "mongodb";

import { isMongoPersistenceMode } from "../../../config/production-persistence-contract.js";
import { MONGO_COLLECTIONS as C } from "../../../infrastructure/mongodb/mongo-collections.js";
import { getMongoDatabase } from "../../../infrastructure/mongodb/mongo-database.js";
import { TRUSTED_MEDIA_RESOURCES } from "../../civic-media-center/content/trusted-media.js";
import { projectTrustedMediaResources } from "../../media-resources/media-resource.projections.js";
import {
  fromMediaResourceMongoDocument,
  type MediaResourceMongoDocument,
} from "../../media-resources/persistence/media-resource.mongo-document.js";
import { mediaResourcePersistenceUsesMemory } from "../../media-resources/persistence/media-resource.repository.js";
import { buildBlogPostTranslatableSource, type BlogPostContentTranslationLoadInput } from "../content-translation-blog-source.js";
import { buildCivicMediaTranslatableSource } from "../content-translation-civic-loaders.js";
import {
  buildAnalysisTranslatableSource,
  buildCommentTranslatableSource,
  buildInitiativeTranslatableSource,
  buildPublishedPetitionTranslatableSource,
  type LoadedTranslatableSource,
} from "../content-translation.service.js";

export const ACTIVATION_CT_QUERY_TIMEOUT_MS = 1_500;
const MAX_SOURCES = 128;
const MAX_TRUSTED_MEDIA = 256;

type Scope = "durable" | "proven_empty" | "parent_scope_empty" | "unmeasured";
type Coverage = readonly [LanguageActivationCtOwnedKind, Scope];

type Probe = readonly [collection: string, persistence: string, match: Document];
// These runtime adapters use snapshots or assembled projections. Mongo can
// establish an empty scope, but a positive hit isn't authoritative CT freshness.
const EMPTY_SCOPE_PROBES: Partial<Record<LanguageActivationCtOwnedKind, readonly Probe[]>> = {
  improvement_proposal: [[C.initiativeImprovementProposalsCollections, "INITIATIVE_IMPROVEMENT_PROPOSALS_STAGE_PERSISTENCE", {
    status: "published",
    proposals: { $elemMatch: { status: { $in: ["published", "included_in_revision", "keep_for_later", "not_applicable"] } } },
  }]],
  initiative_revision: [[C.initiativeVersionRevisions, "INITIATIVE_VERSION_REVISION_PERSISTENCE", {}]],
  decision_session: [[C.decisionSessions, "DECISION_SESSION_PERSISTENCE", { status: { $in: ["published", "closed"] } }]],
  collective_decision: [[C.initiativeCollectiveDecisions, "INITIATIVE_COLLECTIVE_DECISION_PERSISTENCE", { status: { $in: ["opened", "closed", "cancelled"] } }]],
  implementation_commitment: [[C.initiativeImplementationCommitments, "INITIATIVE_IMPLEMENTATION_COMMITMENT_PERSISTENCE", { status: { $in: ["published", "withdrawn", "completed"] } }]],
  implementation_tracking: [[C.initiativeImplementationTrackings, "INITIATIVE_IMPLEMENTATION_TRACKING_PERSISTENCE", { status: { $in: ["active", "completed", "archived"] } }]],
  official_response: [
    [C.officialResponses, "OFFICIAL_RESPONSE_PERSISTENCE", { publicationStatus: { $ne: "draft" } }],
    [C.initiativeOfficialResponsePackageRecords, "INITIATIVE_OFFICIAL_RESPONSE_PACKAGE_PERSISTENCE", {}],
    [C.initiativeOfficialResponsePackages, "INITIATIVE_OFFICIAL_RESPONSE_PACKAGE_PERSISTENCE", {
      status: "published", outcomeKind: "no_official_response_received",
    }],
  ],
  public_impact: [
    [C.initiativePublicImpacts, "INITIATIVE_PUBLIC_IMPACT_PERSISTENCE", { status: { $in: ["published", "verified", "archived"] } }],
    [C.initiativePublicImpactReports, "INITIATIVE_PUBLIC_IMPACT_REPORT_PERSISTENCE", { status: "published" }],
  ],
  civic_archive: [
    [C.publicCivicArchiveRecords, "PUBLIC_CIVIC_ARCHIVE_PERSISTENCE", { status: "published" }],
    [C.initiativeCivicArchiveVersions, "INITIATIVE_CIVIC_ARCHIVE_VERSION_PERSISTENCE", { status: "published" }],
  ],
};

async function civicMediaSource(db: Db, session?: ClientSession): Promise<LoadedTranslatableSource | null> {
  if (mediaResourcePersistenceUsesMemory()) return null;
  const options = { session, maxTimeMS: ACTIVATION_CT_QUERY_TIMEOUT_MS };
  const media = db.collection<MediaResourceMongoDocument>(C.mediaResources);
  const seedIds = TRUSTED_MEDIA_RESOURCES.map(({ id }) => id);
  const rows = await media.find({ resourceType: "TRUSTED_MEDIA", $or: [
    { active: true }, { id: { $in: seedIds } },
  ] }, {
    ...options,
    projection: { _id: 0, id: 1, resourceType: 1, scopeType: 1, countryCode: 1, name: 1,
      logoLabel: 1, logoUrl: 1, websiteUrl: 1, categoryId: 1, description: 1, secondaryText: 1,
      active: 1, sortOrder: 1 },
  }).sort({ sortOrder: 1, name: 1 }).limit(MAX_TRUSTED_MEDIA + 1).toArray();
  if (rows.length > MAX_TRUSTED_MEDIA) return null;
  const observedIds = new Set(rows.map(({ id }) => id));
  if (observedIds.size !== rows.length) return null;
  const missingSeeds = seedIds.filter((id) => !observedIds.has(id));
  if (missingSeeds.length > 0) {
    const tombstones = await db.collection<{ id: string }>(C.mediaResourceTombstones).find({
      resourceType: "TRUSTED_MEDIA", id: { $in: missingSeeds },
    }, { ...options, projection: { _id: 0, id: 1 } }).limit(missingSeeds.length).toArray();
    const tombstonedIds = new Set(tombstones.map(({ id }) => id));
    // Missing seeds would change the canonical loader's result. The status path
    // must not write them or pretend an unseeded subset is the current bag.
    if (missingSeeds.some((id) => !tombstonedIds.has(id))) return null;
  }
  const active = rows.filter(({ active }) => active === true);
  // The canonical projection uses stable sorting by stored sortOrder/name.
  // Equal persisted keys have no defined order, so no exact version is provable.
  const ordering = new Set(active.map(({ sortOrder, name }) => JSON.stringify([sortOrder, name])));
  if (ordering.size !== active.length) return null;
  return buildCivicMediaTranslatableSource(
    projectTrustedMediaResources(active.map(fromMediaResourceMongoDocument)),
  );
}

/** Read-only Civic Media CT source. Never seeds or rewrites media resources. */
export async function loadNoSeedCivicMediaTranslationSource(
  session?: ClientSession,
): Promise<LoadedTranslatableSource | null> {
  try {
    return await civicMediaSource(getMongoDatabase(), session);
  } catch {
    return null;
  }
}

export async function readActivationCtSources(
  db: Db, withinBudget: () => boolean,
  usesMongo: (key: string) => boolean = isMongoPersistenceMode,
  session?: ClientSession,
): Promise<{ sources: readonly LoadedTranslatableSource[]; coverage: readonly Coverage[] }> {
  const sources: LoadedTranslatableSource[] = [];
  const coverage: Coverage[] = [];
  let publicParents: readonly string[] | null = null;
  const now = new Date().toISOString();
  const read = <T extends Document>(collection: string, match: Filter<T>, projection: Document) =>
    db.collection<T>(collection).find(match, {
      session, projection: { ...projection, _id: 0 }, maxTimeMS: ACTIVATION_CT_QUERY_TIMEOUT_MS,
    }).limit(MAX_SOURCES - sources.length + 1).toArray();
  const accept = (kind: LanguageActivationCtOwnedKind, batch: readonly LoadedTranslatableSource[]) => {
    const ids = new Set(batch.map(({ sourceRecordId }) => sourceRecordId));
    if (sources.length + batch.length > MAX_SOURCES || ids.size !== batch.length || batch.some(
      (source) => source.sourceKind !== kind || !source.isPublished || !source.sourceRecordId ||
        source.sourceRecordId.trim() !== source.sourceRecordId,
    )) return false;
    sources.push(...batch);
    return true;
  };

  for (const kind of LANGUAGE_ACTIVATION_CT_OWNED_KINDS) {
    let scope: Scope = "unmeasured";
    try {
      if (!withinBudget()) continue;
      if (kind === "initiative") {
        if (!usesMongo("INITIATIVE_PERSISTENCE")) continue;
        const rows = await read<Initiative>(C.initiatives, {
          lifecyclePhase: "projected", "visibility.policy": "public", administrativelyBlocked: { $ne: true },
        }, { initiativeId: 1, title: 1, description: 1, updatedAt: 1, "metadata.language": 1,
          lifecyclePhase: 1, visibility: 1, stewardId: 1 });
        if (accept(kind, rows.map(buildInitiativeTranslatableSource))) {
          publicParents = rows.map(({ initiativeId }) => initiativeId);
          scope = "durable";
        }
      } else if (kind === "blog_post") {
        // Blog has no runtime file/snapshot adapter. Ignore future-dated posts.
        const rows = await read<BlogPostContentTranslationLoadInput>(C.blogPosts, {
          status: "published", administrativelyBlocked: { $ne: true }, publishedAt: { $gt: "", $lte: now },
        }, { postId: 1, status: 1, title: 1, excerpt: 1, content: 1, updatedAt: 1,
          publishedVersion: 1, originalLanguage: 1, authorParticipantId: 1 });
        if (accept(kind, rows.map(buildBlogPostTranslatableSource))) scope = "durable";
      } else if (kind === "civic_media") {
        const source = await civicMediaSource(db, session);
        if (source && accept(kind, [source])) scope = "durable";
      } else if (!publicParents) {
        continue;
      } else if (publicParents.length === 0) {
        scope = "parent_scope_empty";
      } else if (kind === "discussion_comment") {
        const rows = await read<Parameters<typeof buildCommentTranslatableSource>[0]>(C.initiativeComments, {
          initiativeId: { $in: publicParents }, status: "approved", deletedAt: { $in: [null, ""] },
        }, { commentId: 1, body: 1, status: 1, updatedAt: 1, authorUserId: 1 });
        if (accept(kind, rows.map((row) => buildCommentTranslatableSource(row, true)))) scope = "durable";
      } else if (kind === "collaborative_analysis") {
        if (!usesMongo("INITIATIVE_ANALYSIS_PERSISTENCE")) continue;
        const rows = await read<Parameters<typeof buildAnalysisTranslatableSource>[0]>(C.initiativeAnalyses, {
          initiativeId: { $in: publicParents }, status: "published",
        }, { analysisId: 1, title: 1, summary: 1, supportingEvidence: 1, risks: 1,
          openQuestions: 1, suggestedImprovements: 1, references: 1, updatedAt: 1, authorId: 1, status: 1 });
        if (accept(kind, rows.map((row) => buildAnalysisTranslatableSource(row, true)))) scope = "durable";
      } else if (kind === "petition") {
        const rows = await read<Pick<Petition, "petitionId" | "subject">>(C.petitions, {
          "subject.initiativeId": { $in: publicParents }, status: { $nin: ["Draft", "Ready"] },
        }, { petitionId: 1, "subject.title": 1, "subject.summary": 1, "subject.requestStatement": 1,
          "subject.expectedOutcome": 1, "subject.supportingContext": 1, "subject.keyArguments": 1 });
        if (accept(kind, rows.map(buildPublishedPetitionTranslatableSource))) scope = "durable";
      } else {
        const probes = EMPTY_SCOPE_PROBES[kind];
        if (!probes || probes.some(([, persistence]) => !usesMongo(persistence))) continue;
        let empty = true;
        for (const [collection, , match] of probes) {
          if (!withinBudget() || await db.collection(collection).findOne({
            ...match, initiativeId: { $in: publicParents },
          }, { session, projection: { _id: 1 }, maxTimeMS: ACTIVATION_CT_QUERY_TIMEOUT_MS })) {
            empty = false;
            break;
          }
        }
        if (empty) scope = "proven_empty";
      }
    } catch {
      // Unavailable/invalid source evidence must never look like an empty scope.
    } finally {
      coverage.push([kind, scope]);
    }
  }
  return { sources, coverage };
}
