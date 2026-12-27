/**
 * HU-UI-INITIATIVE-CARDS-01 / HU-ELECTION-UI-01 — Unified Public Initiative Mini Cards
 * across Country Initiatives (Standard) and Country Elections (Public Choice).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";

import type { WorldInitiativeCardProjection } from "@hu/types";

import { loadUiMessagesForLocale } from "../i18n/load-ui-messages.js";
import { CountryElectionRailCard } from "./components/CountryElectionRailCard.js";
import { CountryInitiativeRailCard } from "./components/CountryInitiativeRailCard.js";

(globalThis as { React?: typeof React }).React = React;

const here = path.dirname(fileURLToPath(import.meta.url));
const webSrc = path.resolve(here, "../..");
const LONG_TITLE =
  "Elección pública para la protección de los recursos de agua potable en la región metropolitana y las comunidades vecinas";
const PHOTO = "https://cdn.example.test/elections/watershed-photo.jpg";

function readWeb(relative: string): string {
  return readFileSync(path.join(webSrc, relative), "utf8");
}

function electionCard(
  overrides: Partial<WorldInitiativeCardProjection> = {},
): WorldInitiativeCardProjection {
  return {
    initiativeId: "watershed-election",
    title: "Watershed election",
    summary: "Summary that must not become the card body",
    activityArea: "Environment",
    geographyLabel: "Canada · Ontario",
    publicInitiativeHref: "/initiatives/public/watershed-election",
    publishedAt: "2026-01-01T00:00:00.000Z",
    publicStatus: "Active",
    lifecycleProfile: "PUBLIC_CHOICE",
    electionVotingStatus: "OPEN",
    candidateCount: 4,
    ...overrides,
  };
}

function standardInitiativeCard(
  overrides: Partial<WorldInitiativeCardProjection> = {},
): WorldInitiativeCardProjection {
  return {
    initiativeId: "clean-transit-init",
    title: "Clean Public Transit Corridor",
    summary: "Summary that must not appear on the compact card",
    activityArea: "Infrastructure",
    geographyLabel: "Canada",
    countryCode: "CA",
    publicInitiativeHref: "/initiatives/public/clean-transit-init",
    publishedAt: "2026-03-15T00:00:00.000Z",
    publicStatus: "discussion",
    lifecycleProfile: "STANDARD",
    ...overrides,
  };
}

async function renderNode(
  node: React.ReactElement,
  locale = "en",
): Promise<string> {
  const loaded = await loadUiMessagesForLocale(locale);
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      {
        locale,
        messages: loaded.messages,
        timeZone: "UTC",
      } as React.ComponentProps<typeof NextIntlClientProvider>,
      node,
    ),
  );
}

function renderElectionCard(
  initiative: WorldInitiativeCardProjection,
  locale = "en",
): Promise<string> {
  return renderNode(createElement(CountryElectionRailCard, { initiative }), locale);
}

function renderInitiativeCard(
  initiative: WorldInitiativeCardProjection,
  locale = "en",
): Promise<string> {
  return renderNode(createElement(CountryInitiativeRailCard, { initiative }), locale);
}

function miniCardCss(): string {
  return readWeb("features/public-initiative-mini-card/public-initiative-mini-card.css");
}

describe("HU-UI-INITIATIVE-CARDS-01 unified country initiative and election mini cards", () => {
  it("renders a real image inside the unified public-initiative-mini-card frame with share outside the link", async () => {
    const html = await renderElectionCard(electionCard({ imageUrl: PHOTO }));

    assert.match(html, /class="public-initiative-mini-card"/);
    assert.match(html, /class="public-initiative-mini-card__share"/);
    assert.match(html, /class="public-initiative-mini-card__link"/);
    assert.ok(
      html.indexOf('class="public-initiative-mini-card__share"') <
        html.indexOf('class="public-initiative-mini-card__link"'),
    );
    assert.match(html, /class="public-initiative-mini-card__media"/);
    assert.match(html, /class="initiative-image public-initiative-mini-card__image"/);
    assert.match(html, new RegExp(PHOTO.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(html, /href="\/initiatives\/public\/watershed-election"/);
    assert.match(html, /data-hu-lifecycle-profile="public_choice"/);
    assert.match(html, /aria-label="Open election: Watershed election"/);
  });

  it("renders the shared fallback illustration when no cover image is stored", async () => {
    const html = await renderElectionCard(electionCard());

    assert.match(html, /class="public-initiative-mini-card__image"/);
    assert.match(html, /src="\/images\/initiatives\/initiative-default\.webp"/);
    assert.match(html, /aria-hidden="true"/);
    assert.doesNotMatch(html, /class="initiative-image/);
  });

  it("reuses the authoritative Home mini-card CSS for 16:9 ratio, cover image, overlay, and RTL", () => {
    const css = miniCardCss();
    const countryCss = readWeb("features/country-experience/country-experience-dynamic.css");

    assert.match(css, /\.public-initiative-mini-card\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/);
    assert.match(css, /\.public-initiative-mini-card\s*\{[^}]*overflow:\s*hidden/);
    assert.match(css, /\.public-initiative-mini-card__media img\s*\{[^}]*object-fit:\s*cover/);
    assert.match(
      css,
      /\.horizontal-rail__slide > \.public-initiative-mini-card,[\s\S]*height:\s*auto/,
    );
    assert.match(
      css,
      /\.media-horizontal-rail__slide > \.public-initiative-mini-card[\s\S]*height:\s*auto/,
    );
    assert.match(css, /inset-block-start:/);
    assert.match(css, /inset-inline-end:/);
    assert.match(css, /\[dir="rtl"\] \.public-initiative-mini-card__arrow/);
    assert.doesNotMatch(countryCss, /\.country-election-rail-card/);
  });

  it("preserves Public Choice semantic metadata (candidates + voting status + arrow) with long localized titles", async () => {
    const html = await renderElectionCard(electionCard({ title: LONG_TITLE }));
    const css = miniCardCss();

    assert.match(html, /public-initiative-mini-card__title/);
    assert.match(html, new RegExp(LONG_TITLE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(html, /public-initiative-mini-card__divider/);
    assert.match(html, /public-initiative-mini-card__row/);
    assert.match(html, /\/icons\/workspace\/people\.svg/);
    assert.match(html, /4 candidates/);
    assert.match(html, /Open/);
    assert.match(html, /public-initiative-mini-card__arrow/);
    assert.match(html, /\/icons\/workspace\/arrow\.svg/);
    assert.match(css, /-webkit-line-clamp:\s*2/);
    assert.doesNotMatch(html, /Summary that must not become the card body/);
  });

  it("unifies Country Initiative rail cards while preserving Standard Initiative metadata and share controls", async () => {
    const html = await renderInitiativeCard(
      standardInitiativeCard({
        imageUrl: PHOTO,
        supportSummary: { likes: 19, dislikes: 0 },
      }),
    );

    assert.match(html, /class="public-initiative-mini-card"/);
    assert.match(html, /class="public-initiative-mini-card__share"/);
    assert.match(html, /href="\/initiatives\/public\/clean-transit-init"/);
    assert.match(html, /aria-label="Open initiative: Clean Public Transit Corridor"/);
    assert.match(html, /\/icons\/workspace\/people\.svg/);
    assert.match(html, /19 supporters/);
    assert.match(html, /\/icons\/workspace\/date\.svg/);
    assert.match(html, /dateTime="2026-03-15T00:00:00\.000Z"/);
    assert.match(html, /\/icons\/workspace\/arrow\.svg/);
    assert.doesNotMatch(html, /Summary that must not appear on the compact card/);

    const withoutSupportHtml = await renderInitiativeCard(standardInitiativeCard());
    assert.match(withoutSupportHtml, /Discussion/);
    assert.match(withoutSupportHtml, /\/icons\/workspace\/date\.svg/);
  });

  it("renders localized RTL labels cleanly for Arabic on both Standard and Public Choice cards", async () => {
    const electionAr = await renderElectionCard(electionCard({ candidateCount: 3 }), "ar");
    const initAr = await renderInitiativeCard(standardInitiativeCard(), "ar");

    assert.match(electionAr, /class="public-initiative-mini-card"/);
    assert.match(electionAr, /مفتوحة/);
    assert.match(electionAr, /\/icons\/workspace\/people\.svg/);
    assert.match(electionAr, /public-initiative-mini-card__arrow/);

    assert.match(initAr, /class="public-initiative-mini-card"/);
    assert.match(initAr, /\/icons\/workspace\/date\.svg/);
    assert.match(initAr, /public-initiative-mini-card__share/);
  });

  it("renders no public card or link for an administratively blocked election", async () => {
    const html = await renderElectionCard(
      electionCard({
        initiativeId: "blocked-election",
        title: "Blocked Election",
        publicInitiativeHref: "/initiatives/public/blocked-election",
        administrativelyBlocked: true,
        imageUrl: PHOTO,
      }),
    );

    assert.equal(html, "");
    assert.doesNotMatch(html, /blocked-election/);
    assert.doesNotMatch(html, /Blocked Election/);
  });

  it("leaves carousel navigation and geographic filtering on the Country Civic Action rails", () => {
    const section = readWeb(
      "features/country-experience/components/CountryCivicActionSection.tsx",
    );
    const rail = readWeb("features/civic-media-center/media-rail/media-rail.css");

    assert.match(section, /HuxDiscoverySection/);
    assert.match(
      section,
      /renderItem=\{\(initiative\) => <CountryInitiativeRailCard initiative=\{initiative\} \/>\}/,
    );
    assert.match(
      section,
      /renderItem=\{\(initiative\) => <CountryElectionRailCard initiative=\{initiative\} \/>\}/,
    );
    assert.match(section, /lifecycleProfile=STANDARD/);
    assert.match(section, /lifecycleProfile=PUBLIC_CHOICE/);
    assert.match(rail, /\.horizontal-rail__slide > \*,[\s\S]*\.media-horizontal-rail__slide > \* \{[^}]*height:\s*100%/);
    assert.match(rail, /scroll-snap-type:\s*x mandatory/);
  });
});
