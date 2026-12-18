import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import type { PublicSocialImage } from "@hu/types";

import { buildPublicPageMetadata } from "../../lib/seo/build-public-page-metadata";
import {
  INITIATIVE_SOCIAL_FALLBACK_PATH,
  isPublicElectionSocialMetadataEligible,
  publicElectionCanonicalPath,
  publicInitiativeCanonicalPath,
  selectInitiativeSocialImage,
  toOpenGraphLocale,
  validatePublicSocialImage,
} from "./initiative-social-metadata";

const cover: PublicSocialImage = {
  url: "https://media.example.org/initiative.png",
  width: 1100,
  height: 620,
  mimeType: "image/png",
  alt: "The public cover",
};
const override: PublicSocialImage = {
  url: "https://media.example.org/admin.jpg",
  width: 1200,
  height: 630,
  mimeType: "image/jpeg",
};
const localized = { localizedTitle: "Громадська ініціатива", localizedBrand: "Союз людства" };
const pathname = publicInitiativeCanonicalPath("initiative 1");

describe("initiative and election social metadata", () => {
  it("uses only a valid prepared override or cover descriptor, in that order", () => {
    assert.deepEqual(selectInitiativeSocialImage({
      ...localized, overrideImage: override, coverImage: cover,
    }), { ...override, alt: localized.localizedTitle });
    assert.deepEqual(selectInitiativeSocialImage({
      ...localized, overrideImage: { ...override, url: "/raw-upload.jpg" }, coverImage: cover,
    }), cover);
    assert.deepEqual(selectInitiativeSocialImage({
      ...localized, coverImage: { ...cover, alt: "   " },
    }), { ...cover, alt: localized.localizedTitle });

    for (const invalid of [
      null, {}, { ...cover, url: "//example.org/image.png" },
      { ...cover, url: "http://example.org/image.png" },
      { ...cover, url: "https:///example.org/image.png" },
      { ...cover, url: "https://account:secret@example.org/image.png" },
      { ...cover, mimeType: "image/webp" },
      { ...cover, width: 0 }, { ...cover, height: 1.5 },
      { ...cover, height: Number.POSITIVE_INFINITY },
      { ...cover, alt: false },
    ]) {
      assert.equal(validatePublicSocialImage(invalid), undefined);
    }
  });

  it("uses the real 1200x630 PNG with localized brand alt for the fallback", () => {
    const image = selectInitiativeSocialImage(localized);
    assert.deepEqual(image, {
      url: INITIATIVE_SOCIAL_FALLBACK_PATH,
      width: 1200,
      height: 630,
      mimeType: "image/png",
      alt: localized.localizedBrand,
    });
    const asset = readFileSync(new URL(`../../../public${image.url}`, import.meta.url));
    assert.equal(asset.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(asset.toString("ascii", 12, 16), "IHDR");
    assert.equal(asset.readUInt32BE(16), image.width);
    assert.equal(asset.readUInt32BE(20), image.height);
  });

  it("emits matching canonical and OG URLs, rich image tags, and X image alt", () => {
    const previousOrigin = process.env.NEXT_PUBLIC_SITE_URL;
    process.env.NEXT_PUBLIC_SITE_URL = "https://hu.example";
    try {
      const meta = buildPublicPageMetadata({
        title: localized.localizedTitle,
        canonicalPath: `/uk${pathname}`,
        socialImage: cover,
        imageUrl: "https://media.example.org/legacy.webp",
        openGraphLocale: toOpenGraphLocale("uk"),
        languageAlternates: { en: pathname, uk: `/uk${pathname}` },
      });
      assert.equal(meta.alternates?.canonical, `https://hu.example/uk${pathname}`);
      assert.equal(meta.openGraph?.url, meta.alternates?.canonical);
      assert.equal(meta.alternates?.languages?.en, `https://hu.example${pathname}`);
      assert.equal(meta.openGraph?.locale, "uk_UA");
      assert.deepEqual(meta.openGraph?.images, [{
        url: cover.url, width: cover.width, height: cover.height, type: cover.mimeType, alt: cover.alt,
      }]);
      assert.deepEqual(meta.twitter?.images, [{ url: cover.url, alt: cover.alt }]);
      assert.equal(meta.twitter?.card, "summary_large_image");

      const election = buildPublicPageMetadata({
        title: localized.localizedTitle,
        canonicalPath: publicElectionCanonicalPath("initiative 1"),
        socialImage: selectInitiativeSocialImage(localized),
      });
      assert.deepEqual(election.alternates, { canonical: `https://hu.example${pathname}/election` });
      assert.equal(election.openGraph?.url, election.alternates?.canonical);
      assert.deepEqual(election.twitter?.images, [{
        url: `https://hu.example${INITIATIVE_SOCIAL_FALLBACK_PATH}`, alt: localized.localizedBrand,
      }]);
    } finally {
      if (previousOrigin === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
      else process.env.NEXT_PUBLIC_SITE_URL = previousOrigin;
    }
  });

  it("formats document locale for Open Graph without creating a locale route", () => {
    assert.equal(toOpenGraphLocale("en"), "en_US");
    assert.equal(toOpenGraphLocale("pt-PT"), "pt_PT");
    assert.equal(toOpenGraphLocale("zh-Hant"), "zh_TW");
    assert.equal(toOpenGraphLocale(""), undefined);
    assert.equal(publicElectionCanonicalPath("initiative 1"), `${pathname}/election`);
    assert.equal(existsSync(
      new URL("../../app/[locale]/initiatives/public/[initiativeId]/election", import.meta.url),
    ), false);
  });

  it("fails closed for missing, standard, or administratively blocked election profiles", () => {
    assert.equal(isPublicElectionSocialMetadataEligible({}), false);
    assert.equal(isPublicElectionSocialMetadataEligible({ lifecycleProfile: "STANDARD" }), false);
    assert.equal(isPublicElectionSocialMetadataEligible({
      lifecycleProfile: "PUBLIC_CHOICE", isAdministrativelyBlocked: true,
    }), false);
    assert.equal(isPublicElectionSocialMetadataEligible({ lifecycleProfile: "PUBLIC_CHOICE" }), true);

    const electionRoute = readFileSync(
      new URL("../../app/initiatives/public/[initiativeId]/election/page.tsx", import.meta.url), "utf8",
    );
    assert.match(electionRoute, /if \(!isPublicElectionSocialMetadataEligible\(initiative\)\) return unavailable/);
    assert.match(electionRoute, /unavailable: Metadata = \{ robots: \{ index: false/);
    assert.match(electionRoute, /canonicalPath: publicElectionCanonicalPath\(initiativeId\)/);
    assert.doesNotMatch(electionRoute, /buildPublicPageMetadataForRequest|resultsRetention|ballotAggregates/);
  });
});
