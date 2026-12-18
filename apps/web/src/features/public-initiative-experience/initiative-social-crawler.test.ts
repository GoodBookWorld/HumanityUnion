import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";

const webAddress = process.env.HU_SOCIAL_TEST_WEB;
const fixtureAddress = process.env.HU_SOCIAL_TEST_API;
const site = "https://huws.example";
const route = "/initiatives/public/";
const projectionRoute = "/api/v1/public/initiatives/";
const image = {
  url: "https://media.huws.example/initiatives/social-previews/v1/first.jpg",
  width: 1200, height: 630, mimeType: "image/jpeg",
};
const overrideImage = { ...image, url: image.url.replace("first", "override"), alt: "Approved image" };
const fields = [
  "og:title", "og:description", "og:image", "og:image:width", "og:image:height",
  "og:image:type", "og:image:alt", "og:url", "og:type", "og:site_name", "og:locale",
  "twitter:card", "twitter:title", "twitter:description", "twitter:image", "twitter:image:alt",
];

function parsePage(html: string) {
  const headEnd = html.indexOf("</head>");
  assert.ok(headEnd > 0);
  const head = html.slice(0, headEnd);
  assert.doesNotMatch(html.slice(headEnd), /<meta\b[^>]*(?:property="og:|name="twitter:)/i);
  const tags = [...head.matchAll(/<meta (?:name|property)="((?:og|twitter):[^"]+)" content="([^"]*)"[^>]*>/g)];
  assert.equal(new Set(tags.map(([, key]) => key)).size, tags.length, "do not duplicate any social field");
  return { head, meta: Object.fromEntries(tags.map(([, key, value]) => [key, value])) };
}

test("the built WEB serves complete crawler metadata without hydration or private API calls", {
  skip: (!webAddress || !fixtureAddress) && "Set HU_SOCIAL_TEST_WEB and HU_SOCIAL_TEST_API to local fixture origins.",
}, async () => {
  const web = new URL(webAddress!);
  const api = new URL(fixtureAddress!);
  for (const origin of [web, api]) {
    assert.equal(origin.protocol, "http:");
    assert.equal(origin.hostname, "127.0.0.1");
    assert.ok(origin.port);
  }
  const hits: { method: string | undefined; path: string }[] = [];
  let replacement = false;
  const fixture = createServer((request, response) => {
    const url = new URL(request.url!, api);
    const path = url.pathname;
    hits.push({ method: request.method, path });
    let data: unknown;
    if (path === "/api/v1/languages") {
      data = { languages: ["en", "ar"].map((locale) => ({
        languageId: `language-${locale}`, locale, enabled: true, seoIndexingEnabled: true,
        textDirection: locale === "ar" ? "rtl" : "ltr", aliases: [],
      })) };
    } else if (path.startsWith(projectionRoute)) {
      const id = path.slice(projectionRoute.length);
      if (["standard", "choice", "fallback", "no-cover", "override"].includes(id)) {
        const title = id === "standard" ? (replacement ? "Approved replacement" : "Public standard") : `Public ${id}`;
        data = {
          initiativeId: id, title, description: `${title} description`,
          lifecycleProfile: id === "choice" ? "PUBLIC_CHOICE" : "STANDARD",
          metadata: { language: "en", tags: [], ...(id === "fallback" ? {
            coverMedia: { type: "video_external", url: "https://www.youtube.com/watch?v=fixture",
              verificationStatus: "approved" },
          } : {}) },
          ...(!["fallback", "no-cover"].includes(id) ? {
            socialImage: id === "standard" && replacement
              ? { ...image, url: image.url.replace("first", "replacement") } : image,
          } : {}),
        };
      }
    } else if (path.startsWith("/api/v1/translations/resolve/initiative/")) {
      data = path.endsWith("/choice") && url.searchParams.get("language") === "ar"
        ? { presentationMode: "preferred_translation", isStale: false,
          content: { title: "انتخابات عامة", description: "وصف انتخابات عامة" } }
        : { presentationMode: "original" };
    } else if (path.endsWith("/initiative/fallback")) {
      // Older API may return a raw override without a prepared descriptor.
      data = { fields: { socialImageUrl: "https://example.invalid/video" } };
    } else if (path.endsWith("/initiative/override")) {
      data = { fields: { socialImageUrl: "https://media.huws.example/initiatives/admin.webp" },
        socialImage: overrideImage };
    }
    response.writeHead(data ? 200 : 404, { "content-type": "application/json" });
    response.end(JSON.stringify({ success: Boolean(data), data }));
  });
  await new Promise<void>((resolve, reject) => {
    fixture.once("error", reject);
    fixture.listen(Number(api.port), api.hostname, resolve);
  });
  try {
    async function read(path: string, agent = "Twitterbot/1.0") {
      const response = await fetch(new URL(path, web), {
        headers: { "User-Agent": agent, Accept: "text/html" },
        redirect: "manual", signal: AbortSignal.timeout(10_000),
      });
      assert.equal(response.status, 200);
      return parsePage(await response.text());
    }
    function check(meta: Record<string, string>, path: string, expectedImage: string, title: string) {
      assert.deepEqual(Object.keys(meta).sort(), [...fields].sort());
      assert.equal(meta["og:url"], `${site}${path}`);
      assert.equal(meta["og:title"], title);
      assert.equal(meta["twitter:title"], title);
      assert.equal(meta["twitter:card"], "summary_large_image");
      assert.equal(meta["og:image"], expectedImage);
      assert.equal(meta["twitter:image"], expectedImage);
      assert.equal(meta["og:image:alt"], meta["twitter:image:alt"]);
      assert.equal(meta["og:image:width"], "1200");
      assert.equal(meta["og:image:height"], "630");
    }

    const standardPath = `${route}standard`;
    const standard = await read(standardPath, "facebookexternalhit/1.1");
    check(standard.meta, standardPath, image.url, "Public standard");
    assert.equal(standard.meta["og:locale"], "en_US");
    assert.equal(standard.meta["og:image:type"], "image/jpeg");

    const electionPath = `${route}choice/election`;
    const election = await read(electionPath, "LinkedInBot/1.0");
    check(election.meta, electionPath, image.url, "Public choice");
    assert.match(election.head, /<link rel="canonical" [^>]*\/election"/);
    assert.doesNotMatch(election.head, /hrefLang=/i);

    const localizedPath = `/ar${route}choice`;
    const localized = await read(localizedPath);
    check(localized.meta, localizedPath, image.url, "انتخابات عامة");
    assert.match(localized.meta["og:locale"], /^ar_[A-Z]{2}$/);
    assert.match(localized.head, /<html\b[^>]*\blang="ar"[^>]*\bdir="rtl"/);
    assert.match(localized.head, /hreflang="ar"/i);
    const unavailableTranslation = await read(`/ar${standardPath}`);
    check(unavailableTranslation.meta, standardPath, image.url, "Public standard");
    assert.match(unavailableTranslation.head, /name="robots" content="noindex/);

    const fallbackPath = `${route}fallback`;
    const fallback = await read(fallbackPath);
    const fallbackImage = `${site}/brand/civic-social-card.png`;
    check(fallback.meta, fallbackPath, fallbackImage, "Public fallback");
    assert.equal(fallback.meta["og:image:type"], "image/png");
    check((await read(`${route}no-cover`)).meta, `${route}no-cover`, fallbackImage, "Public no-cover");
    const actualPng = await fetch(new URL(new URL(fallbackImage).pathname, web));
    assert.equal(actualPng.headers.get("content-type"), "image/png");
    const bytes = Buffer.from(await actualPng.arrayBuffer());
    assert.equal(bytes.subarray(1, 4).toString(), "PNG");
    assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [1200, 630]);

    const overridePath = `${route}override`;
    const override = await read(overridePath);
    check(override.meta, overridePath, overrideImage.url, "Public override");
    assert.equal(override.meta["og:image:alt"], overrideImage.alt);

    replacement = true;
    const fresh = await read(standardPath);
    check(fresh.meta, standardPath, image.url.replace("first", "replacement"), "Approved replacement");
    assert.match(fresh.meta["og:description"], /Approved replacement description/);

    const blocked = await read(`${route}blocked/election`);
    assert.deepEqual(blocked.meta, {});
    assert.match(blocked.head, /name="robots" content="noindex/);
    assert.deepEqual((await read(`${standardPath}/election`)).meta, {});
    assert.ok(hits.every(({ method, path }) => method === "GET" && !path.includes("/experience")));
  } finally {
    await new Promise<void>((resolve) => fixture.close(() => resolve()));
  }
});
