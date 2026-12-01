/**
 * HU-LOC-INT-04 — Lifecycle public artifacts use the published identity
 * the public page reads, and unchanged prose keeps its translation.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import type {
  Initiative,
  InitiativeCivicArchiveVersion,
  InitiativeOfficialResponsePackage,
  InitiativeOfficialResponseRecord,
  InitiativePublicImpactReport,
  TranslatedContentRecord,
} from "@hu/types";

import { deleteArchiveVersionsByInitiativeIdForTests, upsertArchiveVersion } from "../../../src/modules/initiative-civic-archive-lifecycle/initiative-civic-archive-version.store.js";
import {
  deletePackagesByInitiativeIdForTests,
  upsertPackage,
  upsertResponse,
} from "../../../src/modules/initiative-official-response-lifecycle/initiative-official-response-package.store.js";
import {
  deleteReportsByInitiativeIdForTests,
  upsertReport,
} from "../../../src/modules/initiative-public-impact-lifecycle/initiative-public-impact-report.store.js";
import {
  createInitiative,
  deleteInitiative,
  updateInitiative,
} from "../../../src/modules/initiatives/initiative.store.js";
import { loadTranslatableSource } from "../../../src/modules/language/content-translation.service.js";
import { buildContentTranslationSourceVersion } from "../../../src/modules/language/content-translation-version.js";
import {
  findContentTranslation,
  upsertContentTranslation,
} from "../../../src/modules/language/persistence/content-translation.repository.js";
import { resetContentTranslationMemoryStoreForTests } from "../../../src/modules/language/persistence/content-translation.memory.store.js";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function readApi(relative: string): string {
  return readFileSync(path.join(apiRoot, relative), "utf8");
}

function publicInitiative(initiativeId: string): Initiative {
  const now = "2026-12-01T00:00:00.000Z";
  return {
    initiativeId,
    stewardId: "member-int04",
    createdAt: now,
    updatedAt: now,
    title: "River restoration",
    description: "Restore the public river path.",
    status: "proposal",
    lifecyclePhase: "projected",
    visibility: { policy: "public" },
    metadata: {
      category: "Community",
      tags: [],
      region: "Test",
      language: "en",
      communitySlug: "test",
      activityArea: "Environment",
    },
    revisions: [],
    contributions: [],
    timeline: [],
  };
}

function translation(input: {
  readonly sourceKind: TranslatedContentRecord["sourceKind"];
  readonly sourceRecordId: string;
  readonly sourceVersion: string;
  readonly title: string;
}): TranslatedContentRecord {
  return {
    translationId: `tr-${input.sourceKind}-${input.sourceVersion}`,
    sourceKind: input.sourceKind,
    sourceRecordId: input.sourceRecordId,
    sourceVersion: input.sourceVersion,
    sourceLanguage: "en",
    targetLanguage: "uk",
    translatedContent: { title: input.title },
    translationProvider: "gemini",
    translationKind: "human",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    stale: false,
    freshness: "current",
  };
}

describe("HU-LOC-INT-04 lifecycle localization", () => {
  const initiativeId = "initiative-int04-lifecycle";

  beforeEach(() => {
    process.env.CONTENT_TRANSLATION_PERSISTENCE = "memory";
    resetContentTranslationMemoryStoreForTests();
    deletePackagesByInitiativeIdForTests(initiativeId);
    deleteReportsByInitiativeIdForTests(initiativeId);
    deleteArchiveVersionsByInitiativeIdForTests(initiativeId);
    deleteInitiative(initiativeId);
    createInitiative(publicInitiative(initiativeId));
  });

  it("loads a published lifecycle official response by its public response id", async () => {
    const response: InitiativeOfficialResponseRecord = {
      responseId: "official-response-int04",
      packageId: "official-response-package-int04",
      initiativeId,
      institution: "City Council",
      organization: "",
      responseType: "official_letter",
      subject: "Council reply",
      receivedAt: "2026-12-01T00:00:00.000Z",
      publishedAt: "2026-12-01T01:00:00.000Z",
      summary: "The council will review the river path.",
      referenceNumber: "CC-14",
      relatedActions: [],
      relatedCommitmentIds: [],
      relatedTrackingIds: [],
      documentIds: [],
      links: [],
      verificationStatus: "verified",
      notes: "private author note",
      references: [],
      traceability: {
        analysisId: null,
        analysisVersion: null,
        proposalIds: [],
        revisionId: null,
        revisionVersion: null,
        petitionId: null,
        petitionVersion: null,
        decisionSessionId: null,
        decisionSessionVersion: null,
        decisionId: null,
        trackingPackageId: null,
        relatedTrackingIds: [],
        relatedCommitmentIds: [],
        relatedActions: [],
      },
      createdAt: "2026-12-01T01:00:00.000Z",
      updatedAt: "2026-12-01T03:00:00.000Z",
    };
    upsertResponse(response);
    const source = await loadTranslatableSource({
      sourceKind: "official_response",
      sourceRecordId: response.responseId,
    });
    assert.ok(source);
    assert.equal(source.sourceRecordId, response.responseId);
    assert.equal(source.fields.subject, "Council reply");
    assert.equal(source.fields.summary, "The council will review the river path.");
    assert.equal(source.fields.notes, undefined);
    assert.equal(source.isPublished, true);
    const stamped = buildContentTranslationSourceVersion({
      fields: source.fields,
      versionStamp: response.updatedAt,
    });
    assert.notEqual(source.sourceVersion, stamped);
  });

  it("loads a no-response package by package id and does not read the draft store", async () => {
    const pkg: InitiativeOfficialResponsePackage = {
      packageId: "official-response-package-int04-empty",
      initiativeId,
      trackingPackageId: null,
      decisionId: null,
      stewardId: "member-int04",
      title: "Official responses",
      summary: "No institution replied.",
      outcomeKind: "no_official_response_received",
      noResponseDetail: {
        contactedOrganizations: ["City Council"],
        contactedDates: ["2026-11-01"],
        note: "No written reply arrived.",
      },
      responseIds: [],
      status: "published",
      publishedAt: "2026-12-01T01:00:00.000Z",
      createdAt: "2026-12-01T01:00:00.000Z",
      updatedAt: "2026-12-01T01:00:00.000Z",
    };
    upsertPackage(pkg);
    const source = await loadTranslatableSource({
      sourceKind: "official_response",
      sourceRecordId: pkg.packageId,
    });
    assert.ok(source);
    assert.equal(source.fields.subject, "Official responses");
    assert.equal(source.fields.summary, "No written reply arrived.");
    const missing = await loadTranslatableSource({
      sourceKind: "official_response",
      sourceRecordId: "official-response-draft-not-public",
    });
    assert.equal(missing, null);
  });

  it("loads a public impact report by report id, including section prose", async () => {
    const report: InitiativePublicImpactReport = {
      reportId: "public-impact-report-int04",
      initiativeId,
      stewardId: "member-int04",
      title: "River impact",
      sections: [
        {
          sectionId: "executive_summary",
          title: "Summary",
          body: "The path is open.",
          evidenceReferences: ["evidence-1"],
        },
        {
          sectionId: "lessons_learned",
          title: "Lessons",
          body: "Keep the crossing marked.",
          evidenceReferences: [],
        },
      ],
      participationStatistics: {
        signatureCount: 4,
        supportCount: 2,
        reactionCount: 1,
        activeAllyCount: 3,
      },
      officialResponsePackageId: null,
      trackingPackageId: null,
      commitmentPackageId: null,
      decisionId: null,
      traceability: {
        analysisId: null,
        analysisVersion: null,
        proposalIds: [],
        revisionId: null,
        revisionVersion: null,
        petitionId: null,
        petitionVersion: null,
        decisionSessionId: null,
        decisionSessionVersion: null,
        decisionId: null,
        commitmentPackageId: null,
        trackingPackageId: null,
        officialResponsePackageId: null,
        relatedTrackingIds: [],
        relatedCommitmentIds: [],
        relatedOfficialResponseIds: [],
        evidenceReferences: [],
      },
      status: "published",
      publishedAt: "2026-12-01T01:00:00.000Z",
      createdAt: "2026-12-01T01:00:00.000Z",
      updatedAt: "2026-12-01T04:00:00.000Z",
    };
    upsertReport(report);
    const source = await loadTranslatableSource({
      sourceKind: "public_impact",
      sourceRecordId: report.reportId,
    });
    assert.ok(source);
    assert.equal(source.fields.title, "River impact");
    assert.equal(source.fields.section_executive_summary_body, "The path is open.");
    assert.equal(source.fields.section_lessons_learned_body, "Keep the crossing marked.");
    assert.equal(source.fields.signatureCount, undefined);
  });

  it("keeps civic archive translations on the published version id", async () => {
    const shared = {
      initiativeId,
      stewardId: "member-int04",
      lessonsLearned: "Mark the crossing.",
      knowledgeContribution: "A maintained path stays used.",
      sections: [
        {
          sectionId: "archive_overview" as const,
          title: "Overview",
          body: "Version body",
          sourceRecordIds: [],
          sourceStageId: null,
        },
      ],
      timeline: [],
      completeness: {
        stagesFound: [],
        stagesPublished: [],
        missingOptionalStages: [],
        unresolvedTrackingCount: 0,
        unfinishedCommitmentCount: 0,
        missingEvidenceCount: 0,
        officialResponseCount: 0,
        publicImpactAvailable: true,
        traceabilityComplete: true,
        summaryDescriptors: [],
        summary: "Complete",
      },
      participationStatistics: {
        signatureCount: 4,
        supportCount: 2,
        reactionCount: 1,
        activeAllyCount: 3,
      },
      publicImpactReportId: null,
      frozenSourceRecordIds: [],
      traceability: {
        analysisId: null,
        analysisVersion: null,
        proposalIds: [],
        revisionId: null,
        revisionVersion: null,
        petitionId: null,
        petitionVersion: null,
        decisionSessionId: null,
        decisionSessionVersion: null,
        decisionId: null,
        commitmentPackageId: null,
        trackingPackageId: null,
        officialResponsePackageId: null,
        publicImpactReportId: null,
        relatedTrackingIds: [],
        relatedCommitmentIds: [],
        relatedOfficialResponseIds: [],
        evidenceReferences: [],
      },
      status: "published" as const,
      publishedAt: "2026-12-01T01:00:00.000Z",
      createdAt: "2026-12-01T01:00:00.000Z",
      updatedAt: "2026-12-01T01:00:00.000Z",
      publicUrlPath: `/initiatives/public/${initiativeId}#archive`,
    };
    const first: InitiativeCivicArchiveVersion = {
      ...shared,
      archiveVersionId: "civic-archive-version-int04-v1",
      archiveVersion: 1,
      finalArchiveTitle: "Archive one",
      finalSummary: "First published archive.",
      sections: [{ ...shared.sections[0], body: "First version body" }],
    };
    const second: InitiativeCivicArchiveVersion = {
      ...shared,
      archiveVersionId: "civic-archive-version-int04-v2",
      archiveVersion: 2,
      finalArchiveTitle: "Archive two",
      finalSummary: "Second published archive.",
      sections: [{ ...shared.sections[0], body: "Second version body" }],
    };
    upsertArchiveVersion(first);
    upsertArchiveVersion(second);
    const firstSource = await loadTranslatableSource({
      sourceKind: "civic_archive",
      sourceRecordId: first.archiveVersionId,
    });
    const secondSource = await loadTranslatableSource({
      sourceKind: "civic_archive",
      sourceRecordId: second.archiveVersionId,
    });
    assert.ok(firstSource);
    assert.ok(secondSource);
    assert.equal(firstSource.fields.finalArchiveTitle, "Archive one");
    assert.equal(secondSource.fields.finalArchiveTitle, "Archive two");
    assert.notEqual(firstSource.sourceVersion, secondSource.sourceVersion);
    await upsertContentTranslation(
      translation({
        sourceKind: "civic_archive",
        sourceRecordId: first.archiveVersionId,
        sourceVersion: firstSource.sourceVersion,
        title: "Архів один",
      }),
    );
    const moved = await findContentTranslation({
      sourceKind: "civic_archive",
      sourceRecordId: second.archiveVersionId,
      sourceVersion: secondSource.sourceVersion,
      targetLanguage: "uk",
    });
    assert.equal(moved, null);
  });

  it("keeps an initiative translation when updatedAt changes without prose", async () => {
    const created = createInitiative(publicInitiative("initiative-int04-continuity"));
    const fields = { title: created.title, description: created.description };
    const previousVersion = buildContentTranslationSourceVersion({
      fields,
      versionStamp: created.updatedAt,
    });
    await upsertContentTranslation(
      translation({
        sourceKind: "initiative",
        sourceRecordId: created.initiativeId,
        sourceVersion: previousVersion,
        title: "Відновлення річки",
      }),
    );
    const updated = updateInitiative(created.initiativeId, {
      timeline: [
        ...created.timeline,
        {
          eventId: "event-int04",
          eventType: "initiative_updated",
          timestamp: "2026-12-01T05:00:00.000Z",
          metadata: {},
        },
      ],
    });
    assert.ok(updated);
    assert.notEqual(updated.updatedAt, created.updatedAt);
    const nextVersion = buildContentTranslationSourceVersion({
      fields,
      versionStamp: updated.updatedAt,
    });
    const kept = await findContentTranslation({
      sourceKind: "initiative",
      sourceRecordId: created.initiativeId,
      sourceVersion: nextVersion,
      targetLanguage: "uk",
    });
    assert.ok(kept);
    assert.equal((kept.translatedContent as { title: string }).title, "Відновлення річки");
    assert.equal(kept.translationKind, "human");
    deleteInitiative(created.initiativeId);
  });

  it("schedules per-record warm on lifecycle publication and leaves the petition stamp unchanged", () => {
    const official = readApi(
      "src/modules/initiative-official-response-lifecycle/initiative-official-response-lifecycle.service.ts",
    );
    const impact = readApi(
      "src/modules/initiative-public-impact-lifecycle/initiative-public-impact-lifecycle.service.ts",
    );
    const archive = readApi(
      "src/modules/initiative-civic-archive-lifecycle/initiative-civic-archive-lifecycle.service.ts",
    );
    for (const source of [official, impact, archive]) {
      assert.match(source, /scheduleContentTranslationWarmAfterMutation/);
      assert.doesNotMatch(source, /scheduleLocalizationReconciliation/);
    }
    assert.match(official, /sourceRecordId: responseId/);
    assert.match(official, /sourceRecordId: packageId/);
    assert.match(impact, /sourceRecordId: report\.reportId/);
    assert.match(archive, /sourceRecordId: version\.archiveVersionId/);
    const petition = readApi("src/modules/language/content-translation.service.ts");
    assert.match(petition, /const PETITION_SOURCE_VERSION_STAMP = "petition-content"/);
  });
});
