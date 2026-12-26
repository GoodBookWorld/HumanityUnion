import type { LocalizationLanguagePlan, LocalizationRecoveryPlan } from "@hu/types";
import React, { useEffect, useMemo, useState } from "react";

import {
  approveAdminGroupedLocalizationRecoveryPlan,
  buildAdminGroupedLocalizationRecoveryPlan,
  fetchAdminGroupedLocalizationRecoveryPlan,
  fetchCurrentAdminGroupedLocalizationRecoveryPlan,
  stopAdminGroupedLocalizationRecoveryPlan,
} from "../admin-languages-api";
import { canCheckContent } from "../localization-content-check";

function usd(micros: number | null) {
  return micros == null
    ? "unknown"
    : `${(micros / 1_000_000).toLocaleString("en-US", {
      style: "currency", currency: "USD", maximumFractionDigits: 6,
    })} USD`;
}

function countByState(plan: LocalizationRecoveryPlan, state: LocalizationRecoveryPlan["items"][number]["state"]) {
  return plan.items.filter((item) => item.state === state).length;
}

export function LocalizationGroupedRecovery({
  languages,
  busy,
  onInvalidateLanguages,
}: {
  readonly languages: readonly LocalizationLanguagePlan[];
  readonly busy: boolean;
  readonly onInvalidateLanguages: (languageIds: readonly string[]) => void;
}) {
  const eligible = useMemo(
    () => languages.filter((language) => canCheckContent(language) && language.locale.toLowerCase() !== "en"),
    [languages],
  );
  const [scope, setScope] = useState<"all" | "selected">("all");
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [plan, setPlan] = useState<LocalizationRecoveryPlan | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState<"build" | "approve" | "stop" | "refresh" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [approvalUnknown, setApprovalUnknown] = useState(false);

  useEffect(() => {
    void fetchCurrentAdminGroupedLocalizationRecoveryPlan(AbortSignal.timeout(15_000))
      .then((current) => {
        if (current) setPlan(current);
      })
      .catch(() => undefined);
  }, []);

  const planId = plan?.id;
  const planState = plan?.state;
  useEffect(() => {
    if (!planId || (planState !== "approved" && planState !== "running")) return;
    const timer = setInterval(() => {
      void fetchAdminGroupedLocalizationRecoveryPlan(planId, AbortSignal.timeout(15_000))
        .then((next) => {
          setPlan(next);
          if (next.state === "completed" || next.state === "stopped") {
            onInvalidateLanguages(next.languageIds);
          }
        })
        .catch(() => undefined);
    }, 2_000);
    return () => clearInterval(timer);
  }, [planId, planState, onInvalidateLanguages]);

  const languageIds = scope === "all" ? "all" : selected;
  const canBuild = !busy && pending == null && (scope === "all" ? eligible.length > 0 : selected.length > 0);
  const offered = plan?.state === "offered" && Date.parse(plan.expiresAt) > Date.now();
  const executing = plan?.state === "approved" || plan?.state === "running";

  async function run(action: "build" | "approve" | "stop" | "refresh") {
    setPending(action);
    setError(null);
    try {
      if (action === "build") {
        const next = await buildAdminGroupedLocalizationRecoveryPlan(
          languageIds, AbortSignal.timeout(120_000),
        );
        setPlan(next);
        setConfirmed(false);
        setApprovalUnknown(false);
      } else if (action === "approve" && plan) {
        setApprovalUnknown(false);
        try {
          const next = await approveAdminGroupedLocalizationRecoveryPlan(plan.id, AbortSignal.timeout(30_000));
          setPlan(next);
          setConfirmed(false);
        } catch {
          setApprovalUnknown(true);
          const current = await fetchCurrentAdminGroupedLocalizationRecoveryPlan(AbortSignal.timeout(15_000));
          if (current) setPlan(current);
        }
      } else if (action === "stop" && plan) {
        setPlan(await stopAdminGroupedLocalizationRecoveryPlan(plan.id, AbortSignal.timeout(15_000)));
      } else if (plan) {
        setPlan(await fetchAdminGroupedLocalizationRecoveryPlan(plan.id, AbortSignal.timeout(15_000)));
      }
    } catch {
      setError(action === "build"
        ? "Could not build a complete recovery plan. Partial inventory is not offered for approval."
        : "Could not update grouped recovery. Check the current plan before trying again.");
    } finally {
      setPending(null);
    }
  }

  return (
    <section>
      <h3 className="hu-caption">Civic Content Recovery</h3>
      <p className="hu-caption">
        Build one bounded CT/PLP recovery plan for selected languages or all eligible languages.
        This is separate from provider-free UI synchronization. Civic Media content recovery stays excluded.
        Estimated cost is a modeled allowance, not a billing total.
      </p>
      <p className="hu-caption">
        <label>
          <input
            type="radio"
            name="grouped-recovery-scope"
            checked={scope === "all"}
            disabled={busy || pending != null || executing}
            onChange={() => setScope("all")}
          />{" "}
          All eligible languages
        </label>
        {" "}
        <label>
          <input
            type="radio"
            name="grouped-recovery-scope"
            checked={scope === "selected"}
            disabled={busy || pending != null || executing}
            onChange={() => setScope("selected")}
          />{" "}
          Selected languages
        </label>
      </p>
      {scope === "selected" ? (
        <ul className="localization-center__list">
          {eligible.map((language) => (
            <li className="hu-caption" key={language.languageId}>
              <label>
                <input
                  type="checkbox"
                  checked={selected.includes(language.languageId)}
                  disabled={busy || pending != null || executing}
                  onChange={(event) => setSelected((current) => event.target.checked
                    ? [...current, language.languageId]
                    : current.filter((id) => id !== language.languageId))}
                />{" "}
                {language.englishName} ({language.locale})
              </label>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="localization-center__actions">
        <button
          type="button"
          className="hu-button hu-button--secondary"
          disabled={!canBuild || executing}
          onClick={() => void run("build")}
        >
          {pending === "build" ? "Building recovery plan…" : "Build recovery plan"}
        </button>
        {plan ? (
          <button
            type="button"
            className="hu-button hu-button--secondary"
            disabled={busy || pending != null}
            onClick={() => void run("refresh")}
          >
            {pending === "refresh" ? "Refreshing recovery plan…" : "Refresh recovery plan"}
          </button>
        ) : null}
        {executing ? (
          <button
            type="button"
            className="hu-button hu-button--secondary"
            disabled={busy || pending != null}
            onClick={() => void run("stop")}
          >
            {pending === "stop" ? "Stopping remaining work…" : "Stop remaining work"}
          </button>
        ) : null}
      </div>
      {error ? <p className="hu-caption" role="alert">{error}</p> : null}
      {approvalUnknown ? (
        <p className="hu-caption" role="alert">
          Could not confirm whether the recovery plan was approved. Refresh the current plan before trying again.
        </p>
      ) : null}
      {plan ? (
        <>
          <p className="hu-caption" role="status">
            Plan {plan.state} · Discovery {plan.discovery} · Languages {plan.locales.join(", ")} ·
            CT {plan.ctCount} · PLP {plan.plpCount} ·
            Planned requests {plan.maxRequests} · Consumed requests {plan.consumedRequests} ·
            Estimated cost {usd(plan.estimatedUsdMicros)} · Observed usage {usd(plan.observedUsdMicros)}.
            Pricing revision {plan.pricingRevision}. These estimates are not billing totals.
          </p>
          {executing ? (
            <p className="hu-caption">
              Execution continues on the server if you close this tab. Stop remaining work halts unstarted items and
              does not cancel an already dispatched provider request.
            </p>
          ) : null}
          {plan.stopReason ? <p className="hu-caption">Stop reason: {plan.stopReason}</p> : null}
          <p className="hu-caption">
            Succeeded {countByState(plan, "succeeded")} · Skipped {countByState(plan, "skipped")} ·
            Failed {countByState(plan, "failed")} · Uncertain {countByState(plan, "uncertain")} ·
            Remaining {countByState(plan, "pending") + countByState(plan, "running")}.
          </p>
          {offered ? (
            <>
              <p className="hu-caption">
                Approve before {new Date(plan.expiresAt).toLocaleString()}. Approval covers only the listed identities
                and cannot add work or raise the request or cost limits.
              </p>
              <p className="hu-caption">
                <label>
                  <input
                    type="checkbox"
                    checked={confirmed}
                    disabled={busy || pending != null}
                    onChange={(event) => setConfirmed(event.target.checked)}
                  />{" "}
                  I approve this exact recovery plan and authorize provider use within the listed limits.
                </label>
              </p>
              <button
                type="button"
                className="hu-button hu-button--secondary"
                disabled={busy || pending != null || !confirmed || plan.items.length === 0}
                onClick={() => void run("approve")}
              >
                {pending === "approve" ? "Approving recovery plan…" : "Approve recovery plan"}
              </button>
            </>
          ) : null}
          {plan.state === "offered" && !offered ? (
            <p className="hu-caption" role="status">Plan confirmation expired. Build a fresh plan.</p>
          ) : null}
          {plan.state === "completed" ? (
            <p className="hu-caption" role="status">
              Recovery finished. Recheck civic content coverage for the affected languages if you need a full inventory.
            </p>
          ) : null}
          {plan.state === "stopped" ? (
            <p className="hu-caption" role="status">
              Remaining work is stopped. Build a new plan for identities that were not dispatched.
            </p>
          ) : null}
          {plan.items.some((item) => item.state !== "pending") ? (
            <p className="hu-caption">
              Plan-scoped recovery history · Plan {plan.id} · Updated {new Date(plan.updatedAt).toLocaleString()}
              {plan.approvedAt ? ` · Approved ${new Date(plan.approvedAt).toLocaleString()}` : ""}
              {" "}· Processed {plan.items.filter((item) => item.state !== "pending").length} of {plan.items.length} identities.
            </p>
          ) : null}
          <details className="localization-center__language">
            <summary>Plan-scoped recovery history, identities, and exclusions</summary>
            <ul className="localization-center__list">
              {plan.items.map((item) => (
                <li className="hu-caption" key={item.key}>
                  {item.state} · {item.identity.owner} · {item.identity.kind} · {item.identity.sourceId} ·
                  {item.identity.locale} · {item.identity.version} · {item.classification} ·
                  requests {item.requests} of {item.maxRequests} · estimated {usd(item.estimatedUsdMicros)} ·
                  observed {usd(item.observedUsdMicros)}
                  {item.skipReason ? ` · ${item.skipReason}` : ""}
                  {item.reassessedState ? ` · reassessed ${item.reassessedState}` : ""}
                  {item.runId ? ` · run ${item.runId}` : ""}
                </li>
              ))}
              {plan.exclusions.map((entry, index) => (
                <li className="hu-caption" key={`${entry.locale}-${entry.sourceId}-${index}`}>
                  Excluded · {entry.owner} · {entry.kind} · {entry.sourceId} · {entry.locale} · {entry.reason}
                </li>
              ))}
            </ul>
          </details>
        </>
      ) : null}
    </section>
  );
}
