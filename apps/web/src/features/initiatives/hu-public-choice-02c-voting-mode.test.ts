import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { InitiativeMetadata } from "@hu/types";
import { NextIntlClientProvider } from "next-intl";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ApiRequestError } from "../../lib/api-client";
import ar from "../i18n/messages/ar.json";
import de from "../i18n/messages/de.json";
import en from "../i18n/messages/en.json";
import es from "../i18n/messages/es.json";
import fr from "../i18n/messages/fr.json";
import he from "../i18n/messages/he.json";
import ka from "../i18n/messages/ka.json";
import pt from "../i18n/messages/pt.json";
import uk from "../i18n/messages/uk.json";
import zhHant from "../i18n/messages/zh-Hant.json";
import {
  buildInitiativeFormValuesFromMetadata,
  InitiativeFormFields,
  initiativeFormValuesToSaveInput,
} from "./components/InitiativeFormFields";
import { isInitiativeVotingModeEditable, isInitiativeVotingModeLockedError } from "./initiative-voting-mode";

(globalThis as { React?: typeof React }).React = React;

const single = "SELECT_ONE_CANDIDATE";
const multiple = "SELECT_MULTIPLE_CANDIDATES";
const legacy = "SUPPORT_OPPOSE";
const localizedSettings = [
  ["ar", ar], ["de", de], ["en", en], ["es", es], ["fr", fr],
  ["he", he], ["ka", ka], ["pt", pt], ["uk", uk], ["zh-Hant", zhHant],
] as const;
const metadata: InitiativeMetadata = {
  category: "",
  tags: [],
  region: "",
  language: "en",
  communitySlug: "",
  activityArea: "",
  participationScope: "world",
};

function render(
  locale: string,
  messages: typeof en,
  ballotMode: InitiativeMetadata["ballotMode"],
  canEditVotingMode: boolean,
  lifecycleProfile: "PUBLIC_CHOICE" | "STANDARD" = "PUBLIC_CHOICE",
) {
  return renderToStaticMarkup(React.createElement(NextIntlClientProvider, {
    locale,
    messages,
    timeZone: "UTC",
    children: React.createElement(InitiativeFormFields, {
      lifecycleProfile,
      canEditVotingMode,
      values: buildInitiativeFormValuesFromMetadata({ ...metadata, ballotMode }),
      onChange: () => undefined,
      onImageUpload: async () => "/fixture.webp",
      onVideoLinkSubmit: async () => { throw new Error("not used"); },
    }),
  }));
}

describe("HU-PUBLIC-CHOICE-02C Voting Mode settings", () => {
  it("shows two localized choices in editable Public Choice forms, defaulting to one candidate", () => {
    for (const [locale, messages] of localizedSettings) {
      const copy = messages.initiativeExperience.publicChoice.votingMode;
      const html = render(locale, messages, undefined, true);
      assert.ok(html.includes(copy.label));
      assert.ok(html.includes(`<option value="${single}" selected="">${copy.single}</option>`));
      assert.ok(html.includes(`<option value="${multiple}">${copy.multiple}</option>`));
      assert.ok(html.includes(copy.help));
      assert.doesNotMatch(html, /SUPPORT_OPPOSE|id="initiative-(country|region)"/);
    }
    assert.doesNotMatch(render("en", en, multiple, true, "STANDARD"), /Voting Mode|name="ballotMode"/);
  });

  it("shows a saved mode as read-only, including legacy, without a selectable legacy option", () => {
    for (const [locale, messages] of localizedSettings) {
      const copy = messages.initiativeExperience.publicChoice.votingMode;
      for (const mode of [single, multiple, legacy] as const) {
        const html = render(locale, messages, mode, false);
        assert.ok(html.includes(copy.locked), locale);
        assert.ok(html.includes(mode === single ? copy.single : mode === multiple ? copy.multiple : copy.legacy), locale);
        assert.doesNotMatch(html, /name="ballotMode"/);
      }
    }
    assert.match(render("en", en, legacy, true), /value="SUPPORT_OPPOSE" disabled="" selected=""/);
  });

  it("serializes the chosen mode only in editable Public Choice settings while preserving World and local fields", () => {
    const world = buildInitiativeFormValuesFromMetadata({ ...metadata, ballotMode: multiple });
    const local = { ...world, participationScope: "country" as const, countryCode: "CA" };
    const editable = { isPublicChoice: true, canEditVotingMode: true };
    const worldPayload = initiativeFormValuesToSaveInput(world, editable);
    assert.equal(worldPayload.ballotMode, multiple);
    assert.equal(worldPayload.participationScope, "world");
    assert.equal(worldPayload.countrySlug, undefined);
    assert.equal(initiativeFormValuesToSaveInput(local, editable).countrySlug, "CA");
    assert.equal("ballotMode" in initiativeFormValuesToSaveInput(world, { isPublicChoice: true }), false);
    assert.equal("ballotMode" in initiativeFormValuesToSaveInput(world, { canEditVotingMode: true }), false);
    assert.equal("ballotMode" in initiativeFormValuesToSaveInput({ ...world, ballotMode: legacy }, editable), false);
  });

  it("does not re-enable the selector after publication and identifies a server-side lock conflict", () => {
    const draft = { lifecyclePhase: "draft", lifecycleProfile: "PUBLIC_CHOICE", timeline: [] } as const;
    assert.equal(isInitiativeVotingModeEditable({ ...draft, timeline: [] }), true);
    for (const lifecyclePhase of ["published", "projected", "archived"] as const) {
      assert.equal(isInitiativeVotingModeEditable({ ...draft, lifecyclePhase, timeline: [] }), false);
    }
    assert.equal(isInitiativeVotingModeEditable({ ...draft, timeline: [], firstPublishedAt: "2025-01-01T00:00:00.000Z" }), false);
    assert.equal(isInitiativeVotingModeEditable({
      ...draft,
      timeline: [{ eventId: "historical", eventType: "initiative_projected", timestamp: "2025-01-01T00:00:00.000Z", metadata: {} }],
    }), false);
    assert.equal(isInitiativeVotingModeLockedError(new ApiRequestError("Locked", 409, {
      code: "INITIATIVE_BALLOT_MODE_LOCKED",
    })), true);
    assert.equal(isInitiativeVotingModeLockedError(new ApiRequestError("Archived", 409)), false);
  });
});
