"use client";

import { useEffect, useState } from "react";

import type {
  AuthUserPublic,
  CivicActivityAnalyticsResponse,
  CivicMetricValue,
  EditorAnalyticsPeriod,
} from "@hu/types";

import { ProfileSection } from "../../../components/member/ProfileSection";
import { fetchAdminCivicActivity } from "../editor-analytics-api";
import { AdminPanelNavigation } from "./AdminPanelNavigation";
import { AdminViewsNavigation } from "./AdminViewsNavigation";

import "./admin-panel.css";
import "./admin-traffic.css";

function formatMetric(metric: CivicMetricValue): string {
  return metric.available ? String(metric.value) : "Unavailable";
}

export function AdminViewsCivicActivitySection({ user: _user }: { user: AuthUserPublic }) {
  const [period, setPeriod] = useState<EditorAnalyticsPeriod>("30d");
  const [report, setReport] = useState<CivicActivityAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setUnavailable(false);
    void fetchAdminCivicActivity(period)
      .then((data) => {
        if (!cancelled) {
          setReport(data);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setReport(null);
          setUnavailable(true);
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [period]);

  return (
    <div className="admin-panel">
      <AdminPanelNavigation />
      <AdminViewsNavigation />
      <ProfileSection title="Civic Activity">
        <label>
          Period
          <select
            value={period}
            onChange={(event) => setPeriod(event.target.value as EditorAnalyticsPeriod)}
          >
            <option value="30d">30 days</option>
            <option value="90d">90 days</option>
            <option value="12m">12 months</option>
            <option value="all">All time</option>
          </select>
        </label>
        {loading ? <p className="hu-body">Loading civic activity…</p> : null}
        {unavailable ? <p className="hu-body">Analytics unavailable</p> : null}
        {report ? (
          <>
            <p className="hu-caption">
              Current inventory is separate from events in the selected period. Historical snapshots
              are not reconstructed from current records. World-scoped initiatives are included in
              platform-wide totals.
            </p>
            <ul className="editor-panel__stats">
              <li>
                <span>Participants</span>
                <strong>{formatMetric(report.inventory.participants)}</strong>
              </li>
              <li>
                <span>Members</span>
                <strong>{formatMetric(report.inventory.members)}</strong>
              </li>
              <li>
                <span>Published Standard Initiatives</span>
                <strong>{formatMetric(report.inventory.publishedStandardInitiatives)}</strong>
              </li>
              <li>
                <span>Public Choice elections</span>
                <strong>{formatMetric(report.inventory.publicChoiceElections)}</strong>
              </li>
              <li>
                <span>Initiative support signals</span>
                <strong>{formatMetric(report.inventory.initiativeSupportSignals)}</strong>
              </li>
              <li>
                <span>Discussion comments</span>
                <strong>{formatMetric(report.inventory.discussionComments)}</strong>
              </li>
              <li>
                <span>Public Choice votes</span>
                <strong>{formatMetric(report.inventory.publicChoiceVotes)}</strong>
              </li>
              <li>
                <span>Candidate selections</span>
                <strong>{formatMetric(report.inventory.publicChoiceCandidateSelections)}</strong>
              </li>
              <li>
                <span>Unique participating users</span>
                <strong>{formatMetric(report.inventory.publicChoiceUniqueParticipants)}</strong>
              </li>
              <li>
                <span>Collective Decisions</span>
                <strong>{formatMetric(report.inventory.collectiveDecisions)}</strong>
              </li>
              <li>
                <span>Implementation Commitments</span>
                <strong>{formatMetric(report.inventory.implementationCommitments)}</strong>
              </li>
              <li>
                <span>Implementation Tracking</span>
                <strong>{formatMetric(report.inventory.implementationTracking)}</strong>
              </li>
              <li>
                <span>Official Responses</span>
                <strong>{formatMetric(report.inventory.officialResponses)}</strong>
              </li>
              <li>
                <span>Public Impact</span>
                <strong>{formatMetric(report.inventory.publicImpacts)}</strong>
              </li>
              <li>
                <span>Civic Archive records</span>
                <strong>{formatMetric(report.inventory.civicArchiveRecords)}</strong>
              </li>
            </ul>
            <h3>Period events</h3>
            <ul className="editor-panel__stats">
              <li>
                <span>Support signals in period</span>
                <strong>{formatMetric(report.periodEvents.initiativeSupportSignals)}</strong>
              </li>
              <li>
                <span>Comments in period</span>
                <strong>{formatMetric(report.periodEvents.discussionComments)}</strong>
              </li>
              <li>
                <span>Votes in period</span>
                <strong>{formatMetric(report.periodEvents.publicChoiceVotes)}</strong>
              </li>
              <li>
                <span>Candidate selections in period</span>
                <strong>{formatMetric(report.periodEvents.publicChoiceCandidateSelections)}</strong>
              </li>
              <li>
                <span>Unique participants in period</span>
                <strong>{formatMetric(report.periodEvents.publicChoiceUniqueParticipants)}</strong>
              </li>
            </ul>
          </>
        ) : null}
      </ProfileSection>
    </div>
  );
}
