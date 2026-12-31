"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import type { CivicMetricValue, EditorRrpOverviewResponse } from "@hu/types";

import { ProfileSection } from "../../../components/member/ProfileSection";
import { formatAuthFormError } from "../../../lib/api-client";
import { fetchEditorRrpOverview } from "../editor-analytics-api";

function formatMetric(metric: CivicMetricValue, unavailableLabel: string): string {
  return metric.available ? String(metric.value) : unavailableLabel;
}

export function EditorRegionalDevelopmentSection() {
  const t = useTranslations("editorPanel");
  const [data, setData] = useState<EditorRrpOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchEditorRrpOverview()
      .then((result) => {
        if (!cancelled) setData(result);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(formatAuthFormError(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <ProfileSection title={t("nav.regionalDevelopment")}>
      <p className="hu-caption">{t("rrpPrivacyHint")}</p>
      {loading ? <p className="hu-body">{t("sectionLoading")}</p> : null}
      {error ? <p className="hu-body">{error}</p> : null}
      {!loading && !error && data ? (
        <>
          <ul className="editor-panel__stats">
            <li>
              <span>{t("applicationsReceived")}</span>
              <strong>{formatMetric(data.applicationsReceived, t("unavailable"))}</strong>
            </li>
            <li>
              <span>{t("approvedApplications")}</span>
              <strong>{formatMetric(data.approvedApplications, t("unavailable"))}</strong>
            </li>
            <li>
              <span>{t("appointedRepresentatives")}</span>
              <strong>{formatMetric(data.activeAppointments, t("unavailable"))}</strong>
            </li>
            <li>
              <span>{t("regionalCoverage")}</span>
              <strong>{formatMetric(data.regionalCoverage, t("unavailable"))}</strong>
            </li>
            <li>
              <span>{t("communityCoverage")}</span>
              <strong>{formatMetric(data.communityCoverage, t("unavailable"))}</strong>
            </li>
          </ul>
          <div className="editor-panel__table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t("status")}</th>
                  <th>{t("applicationsReceived")}</th>
                </tr>
              </thead>
              <tbody>
                {data.statusDistribution.map((row) => (
                  <tr key={row.status}>
                    <td>{t(`rrpStatus.${row.status}`)}</td>
                    <td>{formatMetric(row.count, t("unavailable"))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3>{t("publicRepresentatives")}</h3>
          {data.publicRepresentatives.length === 0 ? (
            <p className="hu-caption">{t("publicRepresentativesEmpty")}</p>
          ) : (
            <ul>
              {data.publicRepresentatives.map((entry) => (
                <li key={`${entry.entryType}-${entry.name}`}>
                  {entry.name}
                  {entry.roleOrPosition ? ` — ${entry.roleOrPosition}` : ""}
                </li>
              ))}
            </ul>
          )}
          <p>
            <Link href={data.publicProgramHref}>{t("publicProgramLink")}</Link>
          </p>
        </>
      ) : null}
    </ProfileSection>
  );
}
