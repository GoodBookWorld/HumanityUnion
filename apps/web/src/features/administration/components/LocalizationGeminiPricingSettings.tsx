"use client";

import type { LocalizationGeminiPricingSettings as Settings } from "@hu/types";
import React, { useRef, useState } from "react";

import { formatAuthFormError } from "../../../lib/api-client";
import { fetchAdminGeminiPricing, updateAdminGeminiPricing } from "../admin-languages-api";

const policyStatus = {
  current: "Verified pricing is current.",
  expired: "Pricing verification expired. Gemini preparation is disabled.",
  missing: "No pricing policy is saved. Gemini preparation is disabled. Prior verified values are shown below.",
  invalid: "Stored pricing is invalid. Gemini preparation is disabled. Prior verified values are shown below.",
} satisfies Record<Settings["status"], string>;

function priceMicros(value: FormDataEntryValue | null) {
  const match = typeof value === "string" && /^(\d+)(?:\.(\d{1,6}))?$/.exec(value.trim());
  if (!match) return null;
  const amount = Number(match[1]) * 1_000_000 + Number((match[2] ?? "").padEnd(6, "0"));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

function priceUsd(micros: number): string {
  return `${Math.floor(micros / 1_000_000)}.${String(micros % 1_000_000).padStart(6, "0")}`.replace(/0{0,6}$/, "").replace(/\.$/, "");
}

export function LocalizationGeminiPricingSettings({ busy, onSaved }: {
  readonly busy: boolean;
  readonly onSaved: () => void;
}) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [working, setWorking] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [formVersion, setFormVersion] = useState(0);
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null);
  const inFlight = useRef(false);

  function show(next: Settings) {
    setSettings(next);
    setConfirmed(false);
    setFormVersion((v) => v + 1);
  }

  async function load() {
    if (inFlight.current) return;
    inFlight.current = true;
    setWorking(true);
    setNotice(null);
    try {
      show(await fetchAdminGeminiPricing());
    } catch (error) {
      setNotice({ ok: false, message: formatAuthFormError(error) });
    } finally {
      inFlight.current = false;
      setWorking(false);
    }
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || inFlight.current || !settings || !confirmed) return;
    const form = new FormData(event.currentTarget);
    const inputMicrosPerMillion = priceMicros(form.get("input"));
    const generatedMicrosPerMillion = priceMicros(form.get("generated"));
    if (inputMicrosPerMillion === null || generatedMicrosPerMillion === null) {
      setNotice({ ok: false, message: "Enter positive USD rates with up to six decimal places." });
      return;
    }
    inFlight.current = true;
    setWorking(true);
    setNotice(null);
    try {
      show(await updateAdminGeminiPricing({
        revision: settings.revision,
        inputMicrosPerMillion,
        generatedMicrosPerMillion,
        sourceUrl: String(form.get("source")).trim(),
        verifiedOn: String(form.get("verified")),
        verifyBy: String(form.get("deadline")),
        confirmedVerification: true,
      }));
      setNotice({ ok: true, message: "Pricing saved. Previous Gemini offers are no longer valid." });
      onSaved();
    } catch (error) {
      setConfirmed(false);
      setNotice({ ok: false, message: formatAuthFormError(error) });
    } finally {
      inFlight.current = false;
      setWorking(false);
    }
  }

  const policy = settings?.policy;
  return (
    <details className="localization-center__language" id="gemini-pricing">
      <summary>Gemini pricing verification</summary>
      <h3 className="hu-caption">Gemini pricing</h3>
      <p className="hu-caption">
        These rates are used for estimated allowances, not guaranteed billing limits. Saving does not enable
        Gemini preparation or send a provider request.
      </p>
      <button type="button" className="hu-button hu-button--secondary" disabled={working} onClick={() => void load()}>
        {settings ? "Reload Gemini pricing" : "Load Gemini pricing"}
      </button>
      {settings && policy ? (
        <form key={formVersion} onSubmit={(event) => void save(event)}>
          <p className="hu-caption"><bdi>{policy.model}</bdi> · {policyStatus[settings.status]}</p>
          <fieldset disabled={working || busy}>
            <div className="admin-languages__form-grid">
              <label>Input (USD per million tokens)
                <input className="admin-panel__input" name="input" inputMode="decimal" defaultValue={priceUsd(policy.inputMicrosPerMillion)} required />
              </label>
              <label>Output and thinking (USD per million tokens)
                <input className="admin-panel__input" name="generated" inputMode="decimal" defaultValue={priceUsd(policy.generatedMicrosPerMillion)} required />
              </label>
              <label>Official pricing source
                <input className="admin-panel__input" name="source" type="url" defaultValue={policy.sourceUrl} required />
              </label>
              <label>Pricing verified on (UTC)
                <input className="admin-panel__input" name="verified" type="date" defaultValue={policy.verifiedOn} required />
              </label>
              <label>Next verification deadline (00:00 UTC)
                <input className="admin-panel__input" name="deadline" type="date" defaultValue={policy.verifyBy} required />
              </label>
            </div>
            <p className="hu-caption">
              <label>
                <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.currentTarget.checked)} />{" "}
                I checked the official Gemini source and verified these rates for the listed model.
              </label>
            </p>
            <button type="submit" className="hu-button hu-button--secondary" disabled={!confirmed}>
              Save Gemini pricing
            </button>
          </fieldset>
        </form>
      ) : null}
      {notice ? <p className="hu-caption" role={notice.ok ? "status" : "alert"}>{notice.message}</p> : null}
    </details>
  );
}
