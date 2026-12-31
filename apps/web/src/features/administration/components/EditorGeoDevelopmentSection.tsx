"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";

import { getLocalizedAdminRegionDisplayName } from "@hu/geography";
import type { CivicMetricValue, EditorGeoDevelopmentResponse } from "@hu/types";

import { ProfileSection } from "../../../components/member/ProfileSection";
import { formatAuthFormError } from "../../../lib/api-client";
import { useCountryDisplayName } from "../../geography-display/GeographyDisplayProvider";
import { fetchEditorGeoDevelopment } from "../editor-analytics-api";

function formatMetric(metric: CivicMetricValue, unavailableLabel: string): string {
  return metric.available ? String(metric.value) : unavailableLabel;
}

export function EditorGeoDevelopmentSection() {
  const t = useTranslations("editorPanel");
  const locale = useLocale();
  const resolveCountryName = useCountryDisplayName();
  const [search, setSearch] = useState("");
  const [regionCode, setRegionCode] = useState("");
  const [sort, setSort] = useState("name");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<EditorGeoDevelopmentResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const limit = 25;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void fetchEditorGeoDevelopment({
      search: search.trim() || undefined,
      regionCode: regionCode || undefined,
      sort,
      limit,
      offset,
    })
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
  }, [search, regionCode, sort, offset]);

  return (
    <ProfileSection title={t("nav.geoDevelopment")}>
      <p className="hu-caption">{t("geoPrivacyHint")}</p>
      <div className="editor-panel__filters">
        <label>
          {t("searchGeography")}
          <input value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
        <label>
          {t("sort")}
          <select value={sort} onChange={(event) => setSort(event.target.value)}>
            <option value="name">{t("sortName")}</option>
            <option value="initiatives">{t("sortInitiatives")}</option>
          </select>
        </label>
      </div>
      {loading ? <p className="hu-body">{t("sectionLoading")}</p> : null}
      {error ? <p className="hu-body">{error}</p> : null}
      {!loading && !error && data ? (
        <>
          <p className="hu-caption">
            {resolveCountryName(data.countryCode, data.countryCode)}
          </p>
          <ul className="editor-panel__stats">
            <li>
              <span>{t("countryPopulationParticipants")}</span>
              <strong>{formatMetric(data.overview.participants, t("unavailable"))}</strong>
            </li>
            <li>
              <span>{t("countryPopulationMembers")}</span>
              <strong>{formatMetric(data.overview.members, t("unavailable"))}</strong>
            </li>
            <li>
              <span>{t("visibleParticipants")}</span>
              <strong>{formatMetric(data.overview.visibleDirectoryParticipants, t("unavailable"))}</strong>
            </li>
            <li>
              <span>{t("visibleMembers")}</span>
              <strong>{formatMetric(data.overview.visibleDirectoryMembers, t("unavailable"))}</strong>
            </li>
            <li>
              <span>{t("metrics.publishedStandardInitiatives")}</span>
              <strong>{formatMetric(data.overview.standardInitiatives, t("unavailable"))}</strong>
            </li>
            <li>
              <span>{t("metrics.publicChoiceElections")}</span>
              <strong>{formatMetric(data.overview.publicChoiceElections, t("unavailable"))}</strong>
            </li>
          </ul>
          <div className="editor-panel__table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t("regionFilter")}</th>
                  <th>{t("visibleParticipants")}</th>
                  <th>{t("visibleMembers")}</th>
                  <th>{t("metrics.publishedStandardInitiatives")}</th>
                  <th>{t("metrics.publicChoiceElections")}</th>
                </tr>
              </thead>
              <tbody>
                {data.regions.map((row) => (
                  <tr key={row.regionCode}>
                    <td>
                      <button type="button" onClick={() => setRegionCode(row.regionCode)}>
                        {getLocalizedAdminRegionDisplayName(
                          data.countryCode,
                          row.regionCode,
                          locale,
                          row.regionLabel,
                        )}
                      </button>
                    </td>
                    <td>{formatMetric(row.visibleParticipants, t("unavailable"))}</td>
                    <td>{formatMetric(row.visibleMembers, t("unavailable"))}</td>
                    <td>{formatMetric(row.standardInitiatives, t("unavailable"))}</td>
                    <td>{formatMetric(row.publicChoiceElections, t("unavailable"))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="editor-panel__table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t("communityFilter")}</th>
                  <th>{t("visibleParticipants")}</th>
                  <th>{t("visibleMembers")}</th>
                  <th>{t("metrics.publishedStandardInitiatives")}</th>
                  <th>{t("metrics.publicChoiceElections")}</th>
                </tr>
              </thead>
              <tbody>
                {data.communities.map((row) => (
                  <tr key={`${row.regionCode}-${row.communitySlug}`}>
                    <td>{row.communityLabel}</td>
                    <td>{formatMetric(row.visibleParticipants, t("unavailable"))}</td>
                    <td>{formatMetric(row.visibleMembers, t("unavailable"))}</td>
                    <td>{formatMetric(row.standardInitiatives, t("unavailable"))}</td>
                    <td>{formatMetric(row.publicChoiceElections, t("unavailable"))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.regions.length === 0 && data.communities.length === 0 ? (
            <p className="hu-caption">{t("geoEmpty")}</p>
          ) : null}
          <div className="editor-panel__pager">
            <button
              type="button"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - limit))}
            >
              {t("previous")}
            </button>
            <button
              type="button"
              disabled={!data.hasMoreRegions && !data.hasMoreCommunities}
              onClick={() => setOffset(offset + limit)}
            >
              {t("next")}
            </button>
          </div>
        </>
      ) : null}
    </ProfileSection>
  );
}
