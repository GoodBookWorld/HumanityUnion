/**
 * HU-INIT-CARD-01D — shared public initiative mini card overlay.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const webSrc = path.resolve(here, "../..");
const repoRoot = path.resolve(webSrc, "../../..");
const locales = ["en", "ar", "de", "es", "fr", "he", "ka", "pt", "uk", "zh-Hant"];

function read(relativePath: string): string {
  return readFileSync(path.join(repoRoot, relativePath), "utf8");
}

function leaves(value: unknown, prefix: string, out: Map<string, string>): void {
  if (typeof value === "string") {
    out.set(prefix, value);
    return;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    leaves(child, prefix ? `${prefix}.${key}` : key, out);
  }
}

describe("HU-INIT-CARD-01D shared mini card", () => {
  const card = read("apps/web/src/features/public-initiative-mini-card/PublicInitiativeMiniCard.tsx");
  const css = read("apps/web/src/features/public-initiative-mini-card/public-initiative-mini-card.css");

  it("is the shared Home and Institutions card at an exact 16:9 ratio", () => {
    const home = read("apps/web/src/features/public-home-v2/components/PublicHomeLatestInitiativesSection.tsx");
    const institutions = read(
      "apps/web/src/features/institutions/components/InstitutionsLatestInitiativesSection.tsx",
    );
    assert.match(home, /PublicInitiativeMiniCard/);
    assert.match(institutions, /PublicInitiativeMiniCard/);
    assert.match(css, /\.public-initiative-mini-card\s*\{[^}]*aspect-ratio:\s*16 \/ 9/s);
    assert.match(css, /object-fit:\s*cover/);
    assert.match(
      css,
      /\.horizontal-rail__slide > \.public-initiative-mini-card[\s\S]*height:\s*auto/,
    );
    assert.match(card, /PUBLIC_INITIATIVE_MINI_CARD_FALLBACK_IMAGE/);
    assert.match(card, /public-initiative-mini-card--placeholder/);
  });

  it("shows support total and first publication date, and omits unavailable groups", () => {
    assert.match(card, /supportSummary\?\.likes/);
    assert.match(card, /firstPublishedAt/);
    assert.match(card, /formatInitiativeExperienceDate/);
    assert.match(card, /\/icons\/workspace\/people\.svg/);
    assert.match(card, /\/icons\/workspace\/date\.svg/);
    assert.match(card, /\/icons\/workspace\/arrow\.svg/);
    assert.match(card, /aria-hidden="true"/);
    assert.doesNotMatch(
      card,
      /initiative\.publishedAt|initiative\.createdAt|initiative\.updatedAt|supportSummary\?\.dislikes|t\("viewInitiative"\)/,
    );
  });

  it("keeps Share outside the link and mirrors the arrow for RTL", () => {
    const shareIndex = card.indexOf("public-initiative-mini-card__share");
    const linkIndex = card.indexOf('className="public-initiative-mini-card__link"');
    assert.ok(shareIndex > 0 && linkIndex > shareIndex);
    assert.doesNotMatch(card.slice(linkIndex), /CivicShareButton/);
    assert.match(card, /t\("shareAria"/);
    assert.match(css, /inset-inline-end/);
    assert.match(css, /\[dir="rtl"\][\s\S]*scaleX\(-1\)/);
    assert.match(css, /filter:\s*brightness\(0\) invert\(1\)/);
  });

  it("adds supporters and publishedOn in every WEB and API catalog", () => {
    for (const locale of locales) {
      const web = new Map<string, string>();
      const api = new Map<string, string>();
      leaves(JSON.parse(read(`apps/web/src/features/i18n/messages/${locale}.json`)), "", web);
      leaves(JSON.parse(read(`apps/api/assets/packaged-web-ui-catalogs/${locale}.json`)), "", api);
      const supporters = web.get("publicInitiativeMiniCard.supporters");
      const publishedOn = web.get("publicInitiativeMiniCard.publishedOn");
      assert.equal(typeof supporters, "string", locale);
      assert.match(supporters ?? "", /\{count, plural,/, locale);
      assert.match(publishedOn ?? "", /\{date\}/, locale);
      assert.equal(api.get("publicInitiativeMiniCard.supporters"), supporters, locale);
      assert.equal(api.get("publicInitiativeMiniCard.publishedOn"), publishedOn, locale);
      assert.equal(web.size, api.size, locale);
    }
  });
});
