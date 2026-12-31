"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";

import type { EditorModerationHistoryResponse } from "@hu/types";

import { ProfileSection } from "../../../components/member/ProfileSection";
import { formatAuthFormError } from "../../../lib/api-client";
import { useCountryDisplayName } from "../../geography-display/GeographyDisplayProvider";
import { fetchEditorModerationHistory } from "../editor-activity-api";

const PAGE_SIZE = 25;

function formatWhen(value: string, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(value));
  } catch {
    return value;
  }
}

export function EditorModerationHistorySection() {
  const t = useTranslations("editorPanel");
  const locale = useLocale();
  const resolveCountryName = useCountryDisplayName();
  const [action, setAction] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<EditorModerationHistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void fetchEditorModerationHistory({
      action: action || undefined,
      from: from ? `${from}T00:00:00.000Z` : undefined,
      to: to ? `${to}T23:59:59.999Z` : undefined,
      limit: PAGE_SIZE,
      offset,
    })
      .then((result) => {
        if (!cancelled) setData(result);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setData(null);
          setError(formatAuthFormError(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [action, from, to, offset]);

  return (
    <ProfileSection title={t("nav.moderationHistory")}>
      <p className="hu-caption">{t("history.hint")}</p>
      <div className="editor-panel__filters">
        <label>
          {t("history.actionType")}
          <select
            value={action}
            onChange={(event) => {
              setOffset(0);
              setAction(event.target.value);
            }}
          >
            <option value="">{t("history.allActions")}</option>
            {(data?.availableActions ?? []).map((item) => (
              <option key={item} value={item}>
                {t(`history.actions.${item.replaceAll(".", "_")}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("history.from")}
          <input
            type="date"
            value={from}
            onChange={(event) => {
              setOffset(0);
              setFrom(event.target.value);
            }}
          />
        </label>
        <label>
          {t("history.to")}
          <input
            type="date"
            value={to}
            onChange={(event) => {
              setOffset(0);
              setTo(event.target.value);
            }}
          />
        </label>
      </div>
      {loading ? <p className="hu-body">{t("sectionLoading")}</p> : null}
      {error ? <p className="hu-body">{error}</p> : null}
      {!loading && !error && data ? (
        <>
          <div className="editor-panel__table-wrap">
            <table className="editor-panel__table">
              <thead>
                <tr>
                  <th>{t("history.when")}</th>
                  <th>{t("history.actionType")}</th>
                  <th>{t("history.object")}</th>
                  <th>{t("history.reason")}</th>
                  <th>{t("history.outcome")}</th>
                  <th>{t("history.territory")}</th>
                </tr>
              </thead>
              <tbody>
                {data.items.length === 0 ? (
                  <tr>
                    <td colSpan={6}>{t("history.empty")}</td>
                  </tr>
                ) : (
                  data.items.map((item) => (
                    <tr key={item.auditId}>
                      <td>{formatWhen(item.createdAt, locale)}</td>
                      <td>{t(`history.actions.${item.action.replaceAll(".", "_")}`)}</td>
                      <td>
                        {item.targetHref ? (
                          <Link href={item.targetHref}>{item.targetLabel}</Link>
                        ) : (
                          item.targetLabel
                        )}
                      </td>
                      <td>{item.reason ?? t("history.notRecorded")}</td>
                      <td>{item.outcome ?? t("history.notRecorded")}</td>
                      <td>
                        {item.territoryRecorded && item.countryCode
                          ? resolveCountryName(item.countryCode, item.countryCode)
                          : t("history.territoryNotRecorded")}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <div className="editor-panel__actions">
            <button
              type="button"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
            >
              {t("previous")}
            </button>
            <button
              type="button"
              disabled={!data.hasMore}
              onClick={() => setOffset(offset + PAGE_SIZE)}
            >
              {t("next")}
            </button>
          </div>
        </>
      ) : null}
    </ProfileSection>
  );
}
