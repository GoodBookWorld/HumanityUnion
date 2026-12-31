/**
 * HU-EDITOR-PANEL-03 — Regional Development Program analytical overview.
 * Editors receive aggregates and existing public representative information only.
 */
import type {
  AdminRrpOverviewResponse,
  CivicMetricValue,
  EditorRrpOverviewResponse,
  RrpOverviewCountryCount,
  RrpOverviewStatusCount,
  RrpOverviewTrendPoint,
} from "@hu/types";
import { EDITOR_SMALL_GROUP_THRESHOLD, RRP_APPLICATION_STATUSES } from "@hu/types";
import { normalizeCountryInput } from "@hu/geography";

import { AdministrationForbiddenError } from "../administration/administration.errors.js";
import { findAuthUserById } from "../auth/auth-user.repository.js";
import { listPublicByCountry } from "../country-affiliation/country-affiliation.service.js";
import { assertActiveCountryEditorCapability } from "../editor-grants/editor-grant.authorization.js";
import { rejectForgedEditorCountryParameter } from "../editor-grants/editor-country-scope.js";
import { EDITOR_RRP_ACCESS_KIND } from "../editor-grants/editor-territorial-read.contracts.js";
import { listRrpApplicationOverviewRows } from "./rrp-application.repository.js";
import { listRrpAppointmentsForOverview } from "./rrp-appointment.repository.js";

function available(value: number): CivicMetricValue {
  return { available: true, value, kind: "inventory" };
}

function unavailable(reason: string): CivicMetricValue {
  return { available: false, reason, kind: "inventory" };
}

function suppressEditorCount(value: number): CivicMetricValue {
  if (value > 0 && value < EDITOR_SMALL_GROUP_THRESHOLD) {
    return unavailable("Small groups are suppressed to protect privacy.");
  }
  return available(value);
}

function monthKey(iso: string): string {
  return iso.slice(0, 7);
}

function buildTrend(rows: Array<{ createdAt: string }>): RrpOverviewTrendPoint[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = monthKey(row.createdAt);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([bucket, applications]) => ({ bucket, label: bucket, applications }));
}

export async function getAdminRrpOverview(input: {
  actorUserId: string;
}): Promise<AdminRrpOverviewResponse> {
  const user = await findAuthUserById(input.actorUserId);
  if (!user || user.role !== "admin") {
    throw new AdministrationForbiddenError("Administrator access required.");
  }

  const [applications, appointments] = await Promise.all([
    listRrpApplicationOverviewRows(),
    listRrpAppointmentsForOverview(),
  ]);

  const statusDistribution: RrpOverviewStatusCount[] = RRP_APPLICATION_STATUSES.map((status) => ({
    status,
    count: available(applications.filter((row) => row.status === status).length),
  }));

  const countries = new Map<string, { applications: number; activeAppointments: number }>();
  for (const row of applications) {
    const code = normalizeCountryInput(row.representCountryCode) ?? row.representCountryCode;
    const bucket = countries.get(code) ?? { applications: 0, activeAppointments: 0 };
    bucket.applications += 1;
    countries.set(code, bucket);
  }
  const activeAppointments = appointments.filter((row) => row.status === "active");
  for (const row of activeAppointments) {
    const code = normalizeCountryInput(row.representCountryCode) ?? row.representCountryCode;
    const bucket = countries.get(code) ?? { applications: 0, activeAppointments: 0 };
    bucket.activeAppointments += 1;
    countries.set(code, bucket);
  }

  const countryDistribution: RrpOverviewCountryCount[] = [...countries.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([countryCode, counts]) => ({
      countryCode,
      applications: available(counts.applications),
      activeAppointments: available(counts.activeAppointments),
    }));

  return {
    applicationsReceived: available(applications.length),
    statusDistribution,
    approvedApplications: available(applications.filter((row) => row.status === "approved").length),
    activeAppointments: available(activeAppointments.length),
    countryDistribution,
    regionalCoverage: unavailable("RRP applications store representation country only."),
    communityCoverage: unavailable("RRP applications store representation country only."),
    trend: buildTrend(applications),
    includesHiddenTestApplications: true,
  };
}

export async function getEditorRrpOverview(input: {
  actorUserId: string;
  clientCountryCode?: string | null;
}): Promise<EditorRrpOverviewResponse> {
  const { countryCode } = await assertActiveCountryEditorCapability({
    actorUserId: input.actorUserId,
    capability: "RRP_OVERVIEW_READ",
  });
  rejectForgedEditorCountryParameter({
    grantCountryCode: countryCode,
    clientCountryCode: input.clientCountryCode,
  });

  const [applications, appointments, publicEntries] = await Promise.all([
    listRrpApplicationOverviewRows({ countryCode, excludeHidden: true }),
    listRrpAppointmentsForOverview({ countryCode }),
    listPublicByCountry(countryCode),
  ]);

  const activeAppointments = appointments.filter((row) => row.status === "active").length;
  const statusDistribution: RrpOverviewStatusCount[] = RRP_APPLICATION_STATUSES.map((status) => ({
    status,
    count: suppressEditorCount(applications.filter((row) => row.status === status).length),
  }));

  return {
    accessKind: EDITOR_RRP_ACCESS_KIND,
    countryCode,
    applicationsReceived: suppressEditorCount(applications.length),
    statusDistribution,
    approvedApplications: suppressEditorCount(
      applications.filter((row) => row.status === "approved").length,
    ),
    activeAppointments: suppressEditorCount(activeAppointments),
    regionalCoverage: unavailable("RRP applications store representation country only."),
    communityCoverage: unavailable("RRP applications store representation country only."),
    publicRepresentatives: publicEntries.map((entry) => ({
      name: entry.name,
      roleOrPosition: entry.roleOrPosition ?? null,
      entryType: entry.entryType,
      websiteUrl: entry.websiteUrl ?? null,
    })),
    publicProgramHref: "/regional-program",
    hiddenTestApplicationsExcluded: true,
  };
}
