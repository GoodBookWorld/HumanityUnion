"use client";

import { useEffect, useState } from "react";

import type { AdminRrpOverviewResponse, CivicMetricValue } from "@hu/types";

import { ProfileSection } from "../../../components/member/ProfileSection";
import { fetchAdminRrpOverview } from "../editor-analytics-api";

function formatMetric(metric: CivicMetricValue): string {
  return metric.available ? String(metric.value) : "Unavailable";
}

export function AdminRrpOverviewSection() {
  const [overview, setOverview] = useState<AdminRrpOverviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchAdminRrpOverview()
      .then((data) => {
        if (!cancelled) setOverview(data);
      })
      .catch(() => {
        if (!cancelled) setError("RRP overview unavailable.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <ProfileSection title="Regional Development Program overview">
      {error ? <p className="hu-body">{error}</p> : null}
      {overview ? (
        <>
          <ul className="editor-panel__stats">
            <li>
              <span>Applications received</span>
              <strong>{formatMetric(overview.applicationsReceived)}</strong>
            </li>
            <li>
              <span>Approved applications</span>
              <strong>{formatMetric(overview.approvedApplications)}</strong>
            </li>
            <li>
              <span>Active appointments</span>
              <strong>{formatMetric(overview.activeAppointments)}</strong>
            </li>
            <li>
              <span>Regional coverage</span>
              <strong>{formatMetric(overview.regionalCoverage)}</strong>
            </li>
            <li>
              <span>Community coverage</span>
              <strong>{formatMetric(overview.communityCoverage)}</strong>
            </li>
          </ul>
          <table>
            <thead>
              <tr>
                <th>Status</th>
                <th>Applications</th>
              </tr>
            </thead>
            <tbody>
              {overview.statusDistribution.map((row) => (
                <tr key={row.status}>
                  <td>{row.status}</td>
                  <td>{formatMetric(row.count)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table>
            <thead>
              <tr>
                <th>Country</th>
                <th>Applications</th>
                <th>Active appointments</th>
              </tr>
            </thead>
            <tbody>
              {overview.countryDistribution.map((row) => (
                <tr key={row.countryCode}>
                  <td>{row.countryCode}</td>
                  <td>{formatMetric(row.applications)}</td>
                  <td>{formatMetric(row.activeAppointments)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
    </ProfileSection>
  );
}
