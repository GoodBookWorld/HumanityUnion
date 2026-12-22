import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { createTranslator, NextIntlClientProvider, type AbstractIntlMessages } from "next-intl";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { InitiativeLifecycleSearchGroup } from "@hu/types";

import { CommunityExperiencePage } from "./community-experience/components/CommunityExperiencePage";
import { CommunityStatisticsSection } from "./community-experience/components/CommunityStatisticsSection";
import { InitiativeTimelineGroup } from "./global-search/components/InitiativeTimelineGroup";
import { bundledUiMessagePackSource, loadUiMessagesForLocale } from "./i18n/load-ui-messages";
import { resolvePublicLifecycleStatusLabel } from "./language/public-record-code-label";
import { CivicArchiveResultsPanel } from "./public-civic-archive/components/CivicArchiveResultsPanel";
import { PublicNewsPlaceholder } from "./public-news/components/PublicNewsPlaceholder";
import { PublicProjectionEngine } from "./public-projection-engine/public-projection-engine";
import { ApiPublicProjectionProvider, apiPublicProjectionProvider } from "./public-projection-engine/providers/api-public-projection-provider";
import { bootstrapPublicProjectionProvider } from "./public-projection-engine/providers/bootstrap-public-projection-provider";
import { BOOTSTRAP_COMMUNITY_PROJECTIONS_BY_SLUG } from "./public-projection-engine/providers/bootstrap/communities";

(globalThis as { React?: typeof React }).React = React;

const slug = "nelson-community-garden";
const shell = BOOTSTRAP_COMMUNITY_PROJECTIONS_BY_SLUG[slug]!;
const liveTitle = "[QA] A participant's actual garden initiative";
const live = {
  ...shell.latestInitiatives,
  source: "projection" as const,
  initiatives: [{
    ...shell.latestInitiatives.initiatives[0]!,
    initiativeId: "real-garden",
    title: liveTitle,
    publicInitiativeHref: "/initiatives/public/real-garden",
    relatedPublicLinks: [],
  }],
};

async function catalog(locale: string) {
  return (await loadUiMessagesForLocale(locale, [bundledUiMessagePackSource])).messages;
}

async function render(element: React.ReactNode, locale = "en") {
  return renderToStaticMarkup(React.createElement(NextIntlClientProvider, {
    locale,
    timeZone: "UTC",
    messages: await catalog(locale),
    onError: (error) => { throw error; },
  }, React.createElement("div", { dir: locale === "ar" ? "rtl" : "ltr" }, element)));
}

test("community routes keep geography and live cards, never substituting fixtures for empty or failed data", async (t) => {
  let state: "live" | "empty" | "unavailable" = "live";
  t.mock.method(globalThis, "fetch", async () =>
    state === "unavailable"
      ? new Response("", { status: 503 })
      : Response.json({ success: true, data: state === "empty" ? { ...live, initiatives: [] } : live }),
  );
  const tEnglish = createTranslator({ locale: "en", messages: await catalog("en") });

  for (const provider of [apiPublicProjectionProvider, bootstrapPublicProjectionProvider]) {
    const engine = new PublicProjectionEngine(provider);
    for (const expected of ["live", "empty", "unavailable"] as const) {
      state = expected;
      const data = await engine.loadCommunityExperiencePageData(slug);
      assert.ok(data);
      const html = await render(await CommunityExperiencePage({ slug, ...data }));
      assert.match(html, /Nelson Community Garden/);
      assert.match(html, /Central Kootenay/);
      assert.ok(html.includes(tEnglish("membershipPublic.statistics.unavailable")));
      assert.doesNotMatch(html, /bootstrap demonstration|imagery policy|initiative-bootstrap|Public participant indicators/i);
      assert.doesNotMatch(html, /community-impact-overview|community-participation-pipeline/);
      assert.equal(html.includes("/initiatives/public/real-garden"), expected === "live");
      assert.equal(html.includes("[QA]"), expected === "live");
      assert.equal(html.includes(tEnglish("publicGeo.community.initiatives.emptyMessage")), expected === "empty");
      assert.equal(html.includes(tEnglish("initiativeExperience.presentationStatuses.unavailable")), expected === "unavailable");
    }
  }
});

test("live statistics preserve zero and local number formatting in LTR and RTL", async () => {
  const statistics = {
    ...shell.statistics,
    source: "projection" as const,
    indicators: [{ id: "observed", label: "Observed statistic", value: 0, derived: false }],
  };
  // An API provider can return an observed zero, distinct from an absent projection.
  const provider = new ApiPublicProjectionProvider();
  provider.getCommunityExperienceProjections = async () => ({
    identity: shell.identity, statistics, latestInitiatives: null, pipeline: null, impactOverview: null,
  });
  const result = await new PublicProjectionEngine(provider).loadCommunityExperiencePageData(slug);
  assert.ok(result?.projections.statistics);
  for (const locale of ["en", "ar"]) {
    const html = await render(React.createElement(CommunityStatisticsSection, {
      projection: result.projections.statistics, communityName: shell.identity.name,
    }), locale);
    assert.ok(html.includes(`dir="${locale === "ar" ? "rtl" : "ltr"}"`));
    assert.ok(html.includes(`>${(0).toLocaleString(locale)}</dd>`));
    assert.doesNotMatch(html, /role="status"|bootstrap/i);
  }
});

test("search timeline localizes known statuses and omits unknown status without changing authored content", async () => {
  const group: InitiativeLifecycleSearchGroup = {
    kind: "initiative_group", initiativeId: "garden", title: liveTitle, summary: "My notes [Draft]",
    status: "projected", latestActivityAt: "2026-03-01T12:00:00Z",
    stages: [], totalChildRecordCount: 0, matchedChildRecordCount: 0,
  };
  for (const locale of ["en", "ar"]) {
    const t = createTranslator({ locale, messages: await catalog(locale), namespace: "initiativeExperience" });
    const html = await render(React.createElement(InitiativeTimelineGroup, { group, locationLabel: "Nelson" }), locale);
    assert.ok(html.includes(`Nelson · ${t("phases.projected")} ·`));
    assert.ok(html.includes("My notes [Draft]"));
    assert.equal(resolvePublicLifecycleStatusLabel(t, "opened"), t("author.collectiveDecision.statuses.opened"));
    assert.equal(resolvePublicLifecycleStatusLabel(t, "OPEN"), t("publicChoice.statuses.OPEN"));
    const unknown = await render(React.createElement(InitiativeTimelineGroup, {
      group: { ...group, status: "internal_status" }, locationLabel: "Nelson",
    }), locale);
    assert.doesNotMatch(unknown, /internal_status| ·  · /);
  }
});

test("notification preference uses the real enabled and disabled labels in every installed catalog", () => {
  const source = readFileSync(new URL("./member-profile/components/MemberSettingsSummaries.tsx", import.meta.url), "utf8");
  assert.match(source, /const tAuth = useTranslations\("auth"\)/);
  assert.match(source, /interestMatchNotificationsEnabled\s*\?\s*tAuth\("enabled"\)\s*:\s*tAuth\("disabled"\)/);

  const directory = new URL("./i18n/messages/", import.meta.url);
  for (const file of readdirSync(directory).filter((name) => name.endsWith(".json"))) {
    const messages = JSON.parse(readFileSync(new URL(file, directory), "utf8")) as AbstractIntlMessages;
    const t = createTranslator({ locale: file.slice(0, -5), messages, namespace: "auth" });
    assert.ok(t.has("enabled") && t.has("disabled"), file);
    assert.notEqual(t("enabled"), t("disabled"), file);
  }
});

test("media and archive render neutral, distinct empty and failure messages in LTR and RTL", async () => {
  for (const locale of ["en", "ar"]) {
    const t = createTranslator({ locale, messages: await catalog(locale) });
    for (const variant of ["empty", "error"] as const) {
      const news = await render(React.createElement(PublicNewsPlaceholder, { variant }), locale);
      assert.ok(news.includes(t(`publicNews.placeholder.${variant}Title`)));
      assert.doesNotMatch(news, /staging|RSS/i);

      const archive = await render(React.createElement(CivicArchiveResultsPanel, {
        records: [], total: 0, appliedFilters: {}, status: variant,
        onClearFilters: () => {}, onAdjustSearch: () => {},
      }), locale);
      assert.ok(archive.includes(t(`initiativeExperience.civicArchivePublic.${variant === "error" ? "unavailableTitle" : "noMatch"}`)));
      assert.doesNotMatch(archive, /\bAPI\b/i);
    }
  }
});
