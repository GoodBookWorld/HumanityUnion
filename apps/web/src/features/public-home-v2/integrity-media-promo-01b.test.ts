/**
 * HU-IM-PROMO-01B — Integrity Media promotional widget contracts.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  HERO_HONEYCOMB_CYCLE_MS,
  HERO_HONEYCOMB_LIGHT_COLORS,
  heroHoneycombCellSize,
  heroHoneycombFill,
  heroHoneycombPhase,
} from "./integrity-media-honeycomb.js";

const featureRoot = path.dirname(fileURLToPath(import.meta.url));
const webSrc = path.resolve(featureRoot, "../..");
const webRoot = path.resolve(webSrc, "..");

function readFeature(relativePath: string): string {
  return readFileSync(path.resolve(featureRoot, relativePath), "utf8");
}

function readMessages(locale: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(path.resolve(webSrc, `features/i18n/messages/${locale}.json`), "utf8"),
  ) as Record<string, unknown>;
}

function leafPaths(value: unknown, prefix = ""): string[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return prefix ? [prefix] : [];
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) {
    return prefix ? [prefix] : [];
  }
  return entries.flatMap(([key, child]) =>
    leafPaths(child, prefix ? `${prefix}.${key}` : key),
  );
}

describe("HU-IM-PROMO-01B — Integrity Media promotional widget", () => {
  it("inserts after ACTUC and before Ecosystem", () => {
    const page = readFeature("components/PublicHomeV2Page.tsx");
    const actuc = page.indexOf("<PublicHomeActucSection");
    const im = page.indexOf("<PublicHomeIntegrityMediaSection");
    const ecosystem = page.indexOf("<PublicHomeEcosystemStatementSection");
    assert.ok(actuc > 0 && im > actuc);
    assert.ok(ecosystem > im);
  });

  it("uses resource chrome + integrity-media modifier and original logo asset", () => {
    const section = readFeature("components/PublicHomeIntegrityMediaSection.tsx");
    assert.match(section, /public-home-v2__section--resource/);
    assert.match(section, /public-home-v2__section--integrity-media/);
    assert.match(section, /\/illustrations\/integrity-media\/3d-logo\.webp/);
    assert.match(section, /IntegrityMediaPresentationModal/);
    assert.match(section, /IntegrityMediaHoneycomb/);
    assert.ok(
      existsSync(path.join(webRoot, "public/illustrations/integrity-media/3d-logo.webp")),
    );
  });

  it("preserves Integrity Media brand lockup styling (Inter, bold/light)", () => {
    const font = readFeature("integrity-media-inter.ts");
    assert.match(font, /from "next\/font\/google"/);
    assert.match(font, /Inter/);
    assert.doesNotMatch(font, /fonts\.googleapis\.com|fonts\.gstatic\.com/);
    const section = readFeature("components/PublicHomeIntegrityMediaSection.tsx");
    assert.match(section, /integrityMediaInter/);
    assert.match(section, /im-promo-home__title-integrity/);
    assert.match(section, /im-promo-home__title-media/);
    const css = readFeature("components/integrity-media-home.css");
    assert.match(css, /\.im-promo-home__title-integrity[\s\S]*font-weight:\s*700/);
    assert.match(css, /\.im-promo-home__title-media[\s\S]*font-weight:\s*300/);
    assert.match(css, /direction:\s*ltr/);
  });

  it("ports honeycomb timing/palette and reduced-motion/offscreen cleanup hooks", () => {
    assert.equal(HERO_HONEYCOMB_CYCLE_MS, 30_000);
    assert.equal(HERO_HONEYCOMB_LIGHT_COLORS.original, "#f1f5f9");
    assert.equal(HERO_HONEYCOMB_LIGHT_COLORS.lighter, "#ffffff");
    assert.equal(heroHoneycombPhase(0), "original");
    assert.equal(heroHoneycombPhase(6_000), "assemble");
    assert.equal(heroHoneycombFill(0, 0, 0), "original");
    const size = heroHoneycombCellSize();
    assert.ok(size.width > 30 && size.width < 40);
    assert.equal(size.height, 40);

    const honeycomb = readFeature("components/IntegrityMediaHoneycomb.tsx");
    assert.match(honeycomb, /prefers-reduced-motion/);
    assert.match(honeycomb, /IntersectionObserver/);
    assert.match(honeycomb, /im-promo-home__honeycomb/);
    assert.match(honeycomb, /cancelAnimationFrame|clearTimeout/);
    assert.match(honeycomb, /resizeObserver\.disconnect|intersectionObserver\.disconnect/);
    assert.doesNotMatch(honeycomb, /iframe|integrity\.website\/.*\.css/);
    const css = readFeature("components/integrity-media-home.css");
    assert.match(css, /\.im-promo-home__honeycomb[\s\S]*pointer-events:\s*none/);
  });

  it("modal ports connected-publishing content and secure external destinations", () => {
    const modal = readFeature("components/IntegrityMediaPresentationModal.tsx");
    assert.match(modal, /t\("modalTitle"\)/);
    assert.match(modal, /t\("modalSubtitleLead"\)/);
    assert.match(modal, /t\("modalSubtitleTrail"\)/);
    assert.match(modal, /t\("principles\.workspace\.title"\)|principles\.\$\{key\}\.title/);
    assert.match(modal, /t\(`principles\.\$\{key\}\.title`\)/);
    assert.match(modal, /t\(`principles\.\$\{key\}\.body`\)/);
    assert.match(modal, /t\("closing"\)/);
    assert.match(modal, /t\("privacyLead"\)/);
    assert.match(modal, /t\("exploreCta"\)/);
    assert.match(modal, /https:\/\/integrity\.website\//);
    assert.match(modal, /https:\/\/integrity\.website\/privacy/);
    assert.match(modal, /target="_blank"/);
    assert.match(modal, /rel="noopener noreferrer"/);
    assert.doesNotMatch(modal, /iframe|integrity\.website\/.*\.js/);

    const en = readMessages("en").integrityMedia as Record<string, unknown>;
    assert.equal(en.modalTitle, "One Platform. Your Content. Your Channels.");
    assert.equal(en.modalSubtitleLead, "Create once. Manage centrally.");
    assert.equal(en.modalSubtitleTrail, "Share wherever your audience is.");
    const principles = en.principles as Record<string, { title: string; body: string }>;
    assert.equal(
      principles.workspace?.title,
      "One workspace. Independent voices. Connected audiences.",
    );
    assert.equal(principles.independence?.title, "Author independence stays with the author.");
    assert.equal(
      principles.responsibility?.title,
      "Your Channels. Your Decisions. Your Responsibility.",
    );
    assert.equal(principles.youtube?.title, "YouTube publishing is author-controlled.");
  });

  it("modal accessibility: dialog, escape, focus trap, scroll lock, restore focus", () => {
    const modal = readFeature("components/IntegrityMediaPresentationModal.tsx");
    assert.match(modal, /role="dialog"/);
    assert.match(modal, /aria-modal="true"/);
    assert.match(modal, /trapTabKey/);
    assert.match(modal, /Escape/);
    assert.match(modal, /document\.body\.style\.overflow\s*=\s*"hidden"/);
    assert.match(modal, /previouslyFocused[\s\S]*focus/);
    assert.match(modal, /closePresentationAria|closeAria/);
    assert.match(modal, /createPortal/);
    assert.match(modal, /document\.body/);
  });

  it("mobile stacking and RTL-safe brand isolation CSS", () => {
    const css = readFeature("components/integrity-media-home.css");
    assert.match(css, /@media \(max-width: 720px\)[\s\S]*flex-direction:\s*column/);
    assert.match(css, /@media \(max-width: 900px\)[\s\S]*grid-template-columns:\s*1fr/);
    assert.match(css, /\.im-promo-home__brand[\s\S]*direction:\s*ltr/);
    assert.match(css, /unicode-bidi:\s*isolate/);
  });

  it("HU-IM-PROMO-02A — modal above header, scroll body, sticky footer, violet border", () => {
    const css = readFeature("components/integrity-media-home.css");
    assert.match(
      css,
      /\.public-home-v2__section\.public-home-v2__section--resource\.public-home-v2__section--integrity-media\s*\{[\s\S]*border-color:\s*#4f39f6/,
    );
    assert.doesNotMatch(css, /__variable_/);
    assert.match(
      css,
      /\.public-home-v2__section--integrity-media,\s*\n\s*\.im-promo-modal\s*\{[\s\S]*--im-promo-border:\s*#4f39f6/,
    );
    assert.match(css, /\.im-promo-modal\s*\{[\s\S]*z-index:\s*calc\(var\(--hu-z-modal/);
    assert.match(css, /\.im-promo-modal__dialog\s*\{[\s\S]*display:\s*flex/);
    assert.match(css, /\.im-promo-modal__dialog\s*\{[\s\S]*overflow:\s*hidden/);
    assert.match(css, /\.im-promo-modal__body\s*\{[\s\S]*overflow:\s*auto/);
    assert.match(css, /\.im-promo-modal__chrome\s*\{[\s\S]*flex:\s*0\s+0\s+auto/);
    assert.match(css, /\.im-promo-modal__footer\s*\{[\s\S]*flex:\s*0\s+0\s+auto/);
    assert.match(
      css,
      /\.im-promo-modal__explore\s*\{[\s\S]*background:\s*#4f39f6;[\s\S]*color:\s*#ffffff/,
    );

    const modal = readFeature("components/IntegrityMediaPresentationModal.tsx");
    assert.match(modal, /im-promo-modal__body/);
    assert.match(modal, /im-promo-modal__footer/);
    assert.match(modal, /t\("exploreCta"\)/);
    assert.equal(
      (modal.match(/t\("exploreCta"\)/g) ?? []).length,
      1,
      "Explore CTA must appear once",
    );
    assert.match(modal, /https:\/\/integrity\.website\//);
    assert.match(modal, /target="_blank"/);
    assert.match(modal, /rel="noopener noreferrer"/);
  });

  it("integrityMedia namespace exists with matching leaves across bundled locales", () => {
    const en = readMessages("en");
    const integrity = en.integrityMedia as Record<string, unknown>;
    assert.ok(integrity);
    assert.equal(integrity.tagline, "Navigator of Meanings");
    assert.equal(integrity.ctaBadge, "Connected Publishing, With Author Control.");
    assert.equal(integrity.modalTitle, "One Platform. Your Content. Your Channels.");
    assert.equal(integrity.exploreCta, "Explore Integrity Media");

    const enLeaves = leafPaths(integrity).sort();
    for (const locale of ["uk", "zh-Hant", "ar"] as const) {
      const catalog = readMessages(locale);
      const local = catalog.integrityMedia as Record<string, unknown>;
      assert.ok(local, `missing integrityMedia in ${locale}`);
      assert.deepEqual(leafPaths(local).sort(), enLeaves);
    }
  });

  it("registers integrityMedia in public-reader WEB_UI required prefixes for Loc V5", () => {
    const scopePath = path.resolve(
      webSrc,
      "../../../packages/types/src/domain/public-reader-web-ui-scope.ts",
    );
    const scope = readFileSync(scopePath, "utf8");
    assert.match(scope, /"integrityMedia\."/);
    assert.match(scope, /"actuc\."/);
  });

  it("does not alter ACTUC section wiring", () => {
    const page = readFeature("components/PublicHomeV2Page.tsx");
    assert.match(page, /PublicHomeActucSection/);
    const actuc = readFeature("components/PublicHomeActucSection.tsx");
    assert.match(actuc, /ActucPresentationModal/);
    assert.match(actuc, /public-home-v2__section--actuc/);
  });
});
