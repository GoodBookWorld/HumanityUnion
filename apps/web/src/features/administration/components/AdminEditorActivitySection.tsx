"use client";

import { useEffect, useState } from "react";

import type { AdminEditorActivityResponse, AdminEditorDirectoryItem } from "@hu/types";

import { ProfileSection } from "../../../components/member/ProfileSection";
import { formatAuthFormError, isForbiddenError } from "../../../lib/api-client";
import { fetchAdminEditorActivity } from "../editor-activity-api";
import { listAdminEditors } from "../admin-editors-api";

const PAGE_SIZE = 25;

export function AdminEditorActivitySection() {
  const [editors, setEditors] = useState<readonly AdminEditorDirectoryItem[]>([]);
  const [editorParticipantId, setEditorParticipantId] = useState("");
  const [countryCode, setCountryCode] = useState("");
  const [action, setAction] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<AdminEditorActivityResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const collected: AdminEditorDirectoryItem[] = [];
      let offset = 0;
      for (let page = 0; page < 20; page += 1) {
        const result = await listAdminEditors({ limit: 100, offset });
        collected.push(...result.editors);
        if (!result.hasMore) {
          break;
        }
        offset += result.editors.length;
      }
      if (!cancelled) {
        setEditors(collected);
      }
    })().catch(() => {
      if (!cancelled) {
        setEditors([]);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void fetchAdminEditorActivity({
      editorParticipantId: editorParticipantId || undefined,
      countryCode: countryCode.trim() || undefined,
      action: action || undefined,
      from: from ? `${from}T00:00:00.000Z` : undefined,
      to: to ? `${to}T23:59:59.999Z` : undefined,
      limit: PAGE_SIZE,
      offset,
    })
      .then((result) => {
        if (!cancelled) {
          setData(result);
          setDenied(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setData(null);
          setDenied(isForbiddenError(err));
          setError(formatAuthFormError(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [editorParticipantId, countryCode, action, from, to, offset]);

  return (
    <ProfileSection title="Editor Activity">
      <p className="hu-caption">
        Read-only platform overview of recorded Editor actions. Historical territory is shown only
        when it was recorded at action time.
      </p>
      <div className="admin-editors__toolbar">
        <label className="admin-editors__filter">
          <span>Editor</span>
          <select
            value={editorParticipantId}
            onChange={(event) => {
              setOffset(0);
              setEditorParticipantId(event.target.value);
            }}
          >
            <option value="">All Editors</option>
            {editors.map((editor) => (
              <option key={editor.editorGrantId} value={editor.participantId}>
                {editor.displayName} ({editor.status})
              </option>
            ))}
          </select>
        </label>
        <label className="admin-editors__filter">
          <span>Country</span>
          <input
            value={countryCode}
            onChange={(event) => {
              setOffset(0);
              setCountryCode(event.target.value.toUpperCase());
            }}
            placeholder="CA"
          />
        </label>
        <label className="admin-editors__filter">
          <span>Action type</span>
          <select
            value={action}
            onChange={(event) => {
              setOffset(0);
              setAction(event.target.value);
            }}
          >
            <option value="">All actions</option>
            {(data?.availableActions ?? []).map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
        <label className="admin-editors__filter">
          <span>From</span>
          <input
            type="date"
            value={from}
            onChange={(event) => {
              setOffset(0);
              setFrom(event.target.value);
            }}
          />
        </label>
        <label className="admin-editors__filter">
          <span>To</span>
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
      {denied ? <p className="hu-body">Administrator access is required.</p> : null}
      {error && !denied ? <p className="hu-body">{error}</p> : null}
      {loading ? <p className="hu-caption">Loading Editor activity…</p> : null}
      {!loading && data ? (
        <div className="admin-editors-table-wrap">
          <table className="admin-editors-table">
            <thead>
              <tr>
                <th>When</th>
                <th>Editor</th>
                <th>Territory</th>
                <th>Action</th>
                <th>Object</th>
                <th>Reason</th>
                <th>Outcome</th>
              </tr>
            </thead>
            <tbody>
              {data.items.length === 0 ? (
                <tr>
                  <td colSpan={7}>No recorded Editor actions match these filters.</td>
                </tr>
              ) : (
                data.items.map((item) => (
                  <tr key={item.auditId}>
                    <td>{item.createdAt}</td>
                    <td>
                      {item.editorLabel}
                      {item.grantStatusAtRead !== "ACTIVE" ? ` (${item.grantStatusAtRead})` : ""}
                    </td>
                    <td>{item.territoryRecorded ? item.countryCode ?? "Recorded" : "Not recorded"}</td>
                    <td>{item.actionLabel}</td>
                    <td>{item.targetLabel}</td>
                    <td>{item.reason ?? "Not recorded"}</td>
                    <td>{item.outcome ?? "Not recorded"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          <div className="admin-editors__toolbar">
            <button type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
              Previous
            </button>
            <button type="button" disabled={!data.hasMore} onClick={() => setOffset(offset + PAGE_SIZE)}>
              Next
            </button>
          </div>
        </div>
      ) : null}
    </ProfileSection>
  );
}
