/**
 * Public Lifecycle artifacts that the initiative page actually reads.
 * Cap02 records stay on their own ids. These loaders never read drafts.
 */

import {
  DEFAULT_PLATFORM_LANGUAGE,
  type InitiativeCivicArchiveVersion,
  type InitiativeOfficialResponsePackage,
  type InitiativeOfficialResponseRecord,
  type InitiativePublicImpactReport,
} from "@hu/types";

import {
  getArchiveVersionById,
  listArchiveVersionsByInitiative,
} from "../initiative-civic-archive-lifecycle/initiative-civic-archive-version.store.js";
import {
  getPackageById,
  getPackageByInitiativeId,
  getResponseById,
  listResponsesByInitiativeId,
} from "../initiative-official-response-lifecycle/initiative-official-response-package.store.js";
import {
  getReportById,
  getReportByInitiativeId,
} from "../initiative-public-impact-lifecycle/initiative-public-impact-report.store.js";
import { getInitiativeById } from "../initiatives/initiative.store.js";
import { canExposePublicInitiativeProjection } from "../initiatives/public-initiative.projection.js";
import { buildContentTranslationSourceVersion } from "./content-translation-version.js";

interface LifecycleTranslatableSourceLoad {
  readonly sourceKind: "official_response" | "public_impact" | "civic_archive";
  readonly sourceRecordId: string;
  readonly sourceVersion: string;
  readonly sourceLanguage: typeof DEFAULT_PLATFORM_LANGUAGE;
  readonly fields: Record<string, string>;
  readonly authorParticipantId: null;
  readonly isPublished: boolean;
}

function parentIsPublic(initiativeId: string): boolean {
  const initiative = getInitiativeById(initiativeId);
  return Boolean(initiative && canExposePublicInitiativeProjection(initiative));
}

export function buildLifecycleOfficialResponseFields(
  response: InitiativeOfficialResponseRecord,
): Record<string, string> {
  return {
    subject: response.subject,
    summary: response.summary,
    responseReference: response.referenceNumber ?? "",
    organizationName: response.institution.trim() || response.organization.trim() || "",
  };
}

export function buildLifecycleOfficialResponsePackageFields(
  pkg: InitiativeOfficialResponsePackage,
): Record<string, string> {
  const note = pkg.noResponseDetail?.note?.trim() ?? "";
  return {
    subject: pkg.title,
    summary: note || pkg.summary,
    responseReference: "",
    organizationName: "",
  };
}

export function buildLifecyclePublicImpactFields(
  report: InitiativePublicImpactReport,
): Record<string, string> {
  const fields: Record<string, string> = {
    title: report.title,
    summary: report.sections.find((section) => section.body.trim())?.body ?? "",
  };
  for (const section of report.sections) {
    if (section.title.trim()) {
      fields[`section_${section.sectionId}_title`] = section.title;
    }
    if (section.body.trim()) {
      fields[`section_${section.sectionId}_body`] = section.body;
    }
  }
  return fields;
}

export function buildLifecycleCivicArchiveFields(
  version: InitiativeCivicArchiveVersion,
): Record<string, string> {
  const fields: Record<string, string> = {
    title: version.finalArchiveTitle,
    summary: version.finalSummary,
    finalArchiveTitle: version.finalArchiveTitle,
    finalSummary: version.finalSummary,
    lessonsLearned: version.lessonsLearned,
    knowledgeContribution: version.knowledgeContribution,
  };
  for (const section of version.sections) {
    if (section.body.trim()) {
      fields[`section_${section.sectionId}_body`] = section.body;
    }
  }
  return fields;
}

function officialResponseLoad(
  sourceRecordId: string,
  initiativeId: string,
  fields: Record<string, string>,
  versionStamp: string,
): LifecycleTranslatableSourceLoad {
  return {
    sourceKind: "official_response",
    sourceRecordId,
    sourceVersion: buildContentTranslationSourceVersion({ fields, versionStamp }),
    sourceLanguage: DEFAULT_PLATFORM_LANGUAGE,
    fields,
    authorParticipantId: null,
    isPublished: parentIsPublic(initiativeId),
  };
}

export function loadLifecycleOfficialResponseTranslationSource(
  sourceRecordId: string,
): LifecycleTranslatableSourceLoad | null {
  const response = getResponseById(sourceRecordId);
  if (response) {
    return officialResponseLoad(
      response.responseId,
      response.initiativeId,
      buildLifecycleOfficialResponseFields(response),
      response.publishedAt,
    );
  }
  const pkg = getPackageById(sourceRecordId);
  if (!pkg || pkg.status !== "published") {
    return null;
  }
  return officialResponseLoad(
    pkg.packageId,
    pkg.initiativeId,
    buildLifecycleOfficialResponsePackageFields(pkg),
    pkg.publishedAt,
  );
}

export function loadLifecyclePublicImpactTranslationSource(
  sourceRecordId: string,
): LifecycleTranslatableSourceLoad | null {
  const report = getReportById(sourceRecordId);
  if (!report || report.status !== "published") {
    return null;
  }
  const fields = buildLifecyclePublicImpactFields(report);
  return {
    sourceKind: "public_impact",
    sourceRecordId: report.reportId,
    sourceVersion: buildContentTranslationSourceVersion({
      fields,
      versionStamp: report.publishedAt,
    }),
    sourceLanguage: DEFAULT_PLATFORM_LANGUAGE,
    fields,
    authorParticipantId: null,
    isPublished: parentIsPublic(report.initiativeId),
  };
}

export function loadLifecycleCivicArchiveTranslationSource(
  sourceRecordId: string,
): LifecycleTranslatableSourceLoad | null {
  const version = getArchiveVersionById(sourceRecordId);
  if (!version || version.status !== "published") {
    return null;
  }
  const fields = buildLifecycleCivicArchiveFields(version);
  return {
    sourceKind: "civic_archive",
    sourceRecordId: version.archiveVersionId,
    sourceVersion: buildContentTranslationSourceVersion({
      fields,
      versionStamp: version.publishedAt,
      publishedVersion: version.archiveVersion,
    }),
    sourceLanguage: DEFAULT_PLATFORM_LANGUAGE,
    fields,
    authorParticipantId: null,
    isPublished: parentIsPublic(version.initiativeId),
  };
}

export function listLifecycleOfficialResponseTranslationIds(initiativeId: string): string[] {
  const responses = listResponsesByInitiativeId(initiativeId);
  if (responses.length > 0) {
    return responses.map((response) => response.responseId);
  }
  const pkg = getPackageByInitiativeId(initiativeId);
  if (pkg?.status === "published" && pkg.outcomeKind === "no_official_response_received") {
    return [pkg.packageId];
  }
  return [];
}

export function listLifecyclePublicImpactTranslationIds(initiativeId: string): string[] {
  const report = getReportByInitiativeId(initiativeId);
  return report && report.status === "published" ? [report.reportId] : [];
}

export function listLifecycleCivicArchiveTranslationIds(initiativeId: string): string[] {
  return listArchiveVersionsByInitiative(initiativeId)
    .filter((version) => version.status === "published")
    .map((version) => version.archiveVersionId);
}
