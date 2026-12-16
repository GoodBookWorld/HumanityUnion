/**
 * HU-MEM-15C.1 — process-wide public sitemap single-flight.
 */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { buildPublicSitemap, publicSitemapBuildIdentity } from "./build-public-sitemap";
import {
  readSitemapBuildSingleFlightSnapshot,
  resetSitemapBuildSingleFlightForTests,
  shareInFlightPublicSitemapBuild,
} from "./sitemap-build-singleflight";
import { resetSitemapBuildOverlapForTests } from "../../system-health/sitemap-build-diagnostic";
import {
  readActiveSitemapBuilds,
  readWebWorkloadGauges,
  resetSeoOperationGaugesForTests,
} from "../../system-health/web-memory-gauges";

function envelope(data: unknown): Response {
  return Response.json({
    success: true,
    data,
    meta: {},
    links: {},
    message: "",
  });
}

function installProductionEnv(): () => void {
  const previousMode = process.env.NEXT_PUBLIC_PLATFORM_MODE;
  const previousSite = process.env.NEXT_PUBLIC_SITE_URL;
  const previousToken = process.env.WEB_SYSTEM_HEALTH_TOKEN;
  process.env.NEXT_PUBLIC_PLATFORM_MODE = "production";
  process.env.NEXT_PUBLIC_SITE_URL = "https://huws.org";
  delete process.env.WEB_SYSTEM_HEALTH_TOKEN;
  return () => {
    if (previousMode === undefined) delete process.env.NEXT_PUBLIC_PLATFORM_MODE;
    else process.env.NEXT_PUBLIC_PLATFORM_MODE = previousMode;
    if (previousSite === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
    else process.env.NEXT_PUBLIC_SITE_URL = previousSite;
    if (previousToken === undefined) delete process.env.WEB_SYSTEM_HEALTH_TOKEN;
    else process.env.WEB_SYSTEM_HEALTH_TOKEN = previousToken;
  };
}

function installControlledProviderFetch(counters: {
  blog: number;
  initiatives: number;
  knowledge: number;
  civic: number;
  profiles: number;
  regions: number;
  languages: number;
  other: number;
  gate?: () => Promise<void>;
}): () => void {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL) => {
    if (counters.gate) {
      await counters.gate();
    }
    const url = String(input);
    if (url.includes("/api/v1/public/blog?")) {
      counters.blog += 1;
      return envelope({
        items: [{ slug: "hello", publishedAt: "2026-01-02T00:00:00.000Z" }],
        total: 1,
        limit: 100,
        offset: 0,
        page: 1,
        pageSize: 100,
        totalPages: 1,
      });
    }
    if (url.includes("/api/v1/public/sitemap/initiatives")) {
      counters.initiatives += 1;
      return envelope({
        entries: [{ initiativeId: "init-1", updatedAt: "2026-03-04T00:00:00.000Z" }],
      });
    }
    if (url.includes("/api/v1/public/knowledge")) {
      counters.knowledge += 1;
      return envelope({ categories: [] });
    }
    if (url.includes("/api/v1/public/civic-archive")) {
      counters.civic += 1;
      return Response.json({ success: true, data: [], meta: { total: 0 } });
    }
    if (url.includes("/api/v1/public/sitemap/participant-profiles")) {
      counters.profiles += 1;
      return envelope({ entries: [] });
    }
    if (url.includes("/api/v1/public/sitemap/regions")) {
      counters.regions += 1;
      return envelope({ entries: [] });
    }
    if (url.includes("/api/v1/public/sitemap/countries")) {
      counters.other += 1;
      return envelope({ countries: [] });
    }
    if (url.includes("/api/v1/languages") || url.includes("/api/v1/public/languages")) {
      counters.languages += 1;
      return envelope({ languages: [] });
    }
    // Other optional endpoints: empty-safe.
    counters.other += 1;
    return envelope({ entries: [], countries: [], regions: [] });
  };
  return () => {
    globalThis.fetch = previousFetch;
  };
}

afterEach(() => {
  resetSitemapBuildSingleFlightForTests();
  resetSitemapBuildOverlapForTests();
  resetSeoOperationGaugesForTests();
});

describe("HU-MEM-15C.1 sitemap single-flight primitive", () => {
  it("shares one work execution across 2, 8, and 32 concurrent equivalent callers", async () => {
    for (const n of [2, 8, 32] as const) {
      resetSitemapBuildSingleFlightForTests();
      let runs = 0;
      let release!: () => void;
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });

      const promises = Array.from({ length: n }, (_, index) =>
        shareInFlightPublicSitemapBuild("fixture-key", async () => {
          runs += 1;
          await hold;
          return { n, index: 0 };
        }),
      );

      await Promise.resolve();
      assert.equal(runs, 1);
      assert.equal(readSitemapBuildSingleFlightSnapshot().activeInFlight, 1);
      assert.equal(readSitemapBuildSingleFlightSnapshot().builds, 1);
      assert.equal(readSitemapBuildSingleFlightSnapshot().joins, n - 1);

      release();
      const results = await Promise.all(promises);
      assert.equal(runs, 1);
      assert.equal(results.length, n);
      for (const result of results) {
        assert.deepEqual(result, { n, index: 0 });
      }
      assert.equal(readSitemapBuildSingleFlightSnapshot().activeInFlight, 0);
    }
  });

  it("clears in-flight after failure and allows a later fresh build", async () => {
    const failure = new Error("boom");
    const leader = shareInFlightPublicSitemapBuild("fail-key", async () => {
      throw failure;
    });
    const joiner = shareInFlightPublicSitemapBuild("fail-key", async () => "unexpected");
    assert.equal(joiner, leader);
    assert.deepEqual(await Promise.allSettled([leader, joiner]), [
      { status: "rejected", reason: failure },
      { status: "rejected", reason: failure },
    ]);
    assert.equal(readSitemapBuildSingleFlightSnapshot().activeInFlight, 0);

    const value = await shareInFlightPublicSitemapBuild("fail-key", async () => "ok");
    assert.equal(value, "ok");
    assert.equal(readSitemapBuildSingleFlightSnapshot().builds, 2);
    assert.equal(readSitemapBuildSingleFlightSnapshot().activeInFlight, 0);
  });

  it("does not reuse settled results across sequential groups", async () => {
    const first = await shareInFlightPublicSitemapBuild("seq", async () => 1);
    const second = await shareInFlightPublicSitemapBuild("seq", async () => 2);
    assert.equal(first, 1);
    assert.equal(second, 2);
    assert.equal(readSitemapBuildSingleFlightSnapshot().builds, 2);
    assert.equal(readSitemapBuildSingleFlightSnapshot().joins, 0);
  });

  it("does not let an old completion clear a replacement or a different identity", async () => {
    let finishOld!: (value: string) => void;
    let finishReplacement!: (value: string) => void;
    let finishOther!: (value: string) => void;
    const old = shareInFlightPublicSitemapBuild(
      "same",
      () =>
        new Promise((resolve) => {
          finishOld = resolve;
        }),
    );
    resetSitemapBuildSingleFlightForTests();
    const replacement = shareInFlightPublicSitemapBuild(
      "same",
      () =>
        new Promise((resolve) => {
          finishReplacement = resolve;
        }),
    );
    const other = shareInFlightPublicSitemapBuild(
      "other",
      () =>
        new Promise((resolve) => {
          finishOther = resolve;
        }),
    );
    finishOld("old");
    assert.equal(await old, "old");
    assert.equal(readSitemapBuildSingleFlightSnapshot().activeInFlight, 2);
    const joiner = shareInFlightPublicSitemapBuild("same", async () => "unexpected");
    assert.equal(joiner, replacement);
    finishOther("other");
    finishReplacement("replacement");
    assert.deepEqual(await Promise.all([other, joiner]), ["other", "replacement"]);
    assert.equal(readSitemapBuildSingleFlightSnapshot().activeInFlight, 0);
  });
});

describe("HU-MEM-15C.1 buildPublicSitemap single-flight", () => {
  for (const callers of [2, 8, 32]) {
    it(`runs one actual build and provider wave for ${callers} equivalent callers`, async () => {
      const restoreEnv = installProductionEnv();
      let releaseProviders!: () => void;
      const providersHeld = new Promise<void>((resolve) => {
        releaseProviders = resolve;
      });
      const counters: {
        blog: number;
        initiatives: number;
        knowledge: number;
        civic: number;
        profiles: number;
        regions: number;
        languages: number;
        other: number;
        gate?: () => Promise<void>;
      } = {
        blog: 0,
        initiatives: 0,
        knowledge: 0,
        civic: 0,
        profiles: 0,
        regions: 0,
        languages: 0,
        other: 0,
        gate: async () => {
          await providersHeld;
        },
      };
      const restoreFetch = installControlledProviderFetch(counters);

      const requests = Array.from({ length: callers }, () =>
        buildPublicSitemap({ seoIndexableLocales: [] }),
      );
      try {
        assert.equal(readSitemapBuildSingleFlightSnapshot().builds, 1);
        assert.equal(readSitemapBuildSingleFlightSnapshot().joins, callers - 1);
        assert.equal(readActiveSitemapBuilds(), 1);
        assert.equal(readWebWorkloadGauges().sitemapSingleFlightInFlight, 1);

        releaseProviders();
        const results = await Promise.all(requests);

        assert.equal(results.length, callers);
        const serialized = JSON.stringify(results[0]);
        for (const result of results) {
          assert.equal(JSON.stringify(result), serialized);
        }
        assert.ok(
          results[0]?.some((entry) => entry.url === "https://huws.org/initiatives/public/init-1"),
        );
        assert.ok(results[0]?.some((entry) => entry.url.includes("/blog/hello")));

        assert.equal(counters.blog, 1);
        assert.equal(counters.initiatives, 1);
        assert.equal(counters.knowledge, 1);
        assert.equal(counters.civic, 1);
        assert.equal(counters.profiles, 1);

        assert.equal(readActiveSitemapBuilds(), 0);
        assert.equal(readSitemapBuildSingleFlightSnapshot().activeInFlight, 0);
        assert.equal(readWebWorkloadGauges().sitemapSingleFlightBuilds, 1);
        assert.equal(readWebWorkloadGauges().sitemapSingleFlightJoins, callers - 1);
      } finally {
        releaseProviders();
        await Promise.allSettled(requests);
        restoreFetch();
        restoreEnv();
      }
    });
  }

  it("starts a fresh build after settlement", async () => {
    const restoreEnv = installProductionEnv();
    const counters = {
      blog: 0,
      initiatives: 0,
      knowledge: 0,
      civic: 0,
      profiles: 0,
      regions: 0,
      languages: 0,
      other: 0,
    };
    const restoreFetch = installControlledProviderFetch(counters);
    try {
      await buildPublicSitemap({ seoIndexableLocales: [] });
      await buildPublicSitemap({ seoIndexableLocales: [] });
      assert.equal(counters.blog, 2);
      assert.equal(counters.initiatives, 2);
      assert.equal(readSitemapBuildSingleFlightSnapshot().builds, 2);
      assert.equal(readSitemapBuildSingleFlightSnapshot().joins, 0);
      assert.equal(readSitemapBuildSingleFlightSnapshot().activeInFlight, 0);
    } finally {
      restoreFetch();
      restoreEnv();
    }
  });

  it("isolates provider failure without retaining a partial sitemap", async () => {
    const restoreEnv = installProductionEnv();
    const previousFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      calls += 1;
      if (url.includes("/api/v1/public/blog?")) {
        throw new Error("blog provider failed");
      }
      if (url.includes("/api/v1/public/sitemap/initiatives")) {
        return envelope({
          entries: [{ initiativeId: "init-ok", updatedAt: "2026-03-04T00:00:00.000Z" }],
        });
      }
      if (url.includes("/api/v1/public/knowledge")) {
        return envelope({ categories: [] });
      }
      if (url.includes("/api/v1/public/civic-archive")) {
        return Response.json({ success: true, data: [], meta: { total: 0 } });
      }
      if (url.includes("/api/v1/public/sitemap/participant-profiles")) {
        return envelope({ entries: [] });
      }
      if (url.includes("/api/v1/public/sitemap/regions")) {
        return envelope({ entries: [] });
      }
      if (url.includes("/api/v1/public/sitemap/countries")) {
        return envelope({ countries: [] });
      }
      return envelope({ entries: [], countries: [], regions: [] });
    };
    try {
      const sitemap = await buildPublicSitemap({ seoIndexableLocales: [] });
      assert.ok(sitemap.some((entry) => entry.url.includes("/initiatives/public/init-ok")));
      assert.equal(
        sitemap.some((entry) => entry.url.includes("/blog/")),
        false,
      );
      assert.ok(calls > 0);
      assert.equal(readSitemapBuildSingleFlightSnapshot().activeInFlight, 0);

      // Failure path did not stick the single-flight map.
      const again = await buildPublicSitemap({ seoIndexableLocales: [] });
      assert.ok(again.some((entry) => entry.url.includes("/initiatives/public/init-ok")));
      assert.equal(readSitemapBuildSingleFlightSnapshot().builds, 2);
    } finally {
      globalThis.fetch = previousFetch;
      restoreEnv();
    }
  });

  it("keeps indexing-disallowed empty without provider fetches for concurrent callers", async () => {
    const previousMode = process.env.NEXT_PUBLIC_PLATFORM_MODE;
    const previousSite = process.env.NEXT_PUBLIC_SITE_URL;
    process.env.NEXT_PUBLIC_PLATFORM_MODE = "staging";
    process.env.NEXT_PUBLIC_SITE_URL = "https://staging.example";
    let fetches = 0;
    const previousFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      fetches += 1;
      throw new Error("indexing must stay disabled");
    };
    try {
      const results = await Promise.all(Array.from({ length: 8 }, () => buildPublicSitemap()));
      for (const result of results) {
        assert.deepEqual(result, []);
      }
      assert.equal(fetches, 0);
      assert.equal(readSitemapBuildSingleFlightSnapshot().builds, 0);
      assert.equal(readSitemapBuildSingleFlightSnapshot().joins, 0);
      assert.equal(readActiveSitemapBuilds(), 0);
    } finally {
      globalThis.fetch = previousFetch;
      if (previousMode === undefined) delete process.env.NEXT_PUBLIC_PLATFORM_MODE;
      else process.env.NEXT_PUBLIC_PLATFORM_MODE = previousMode;
      if (previousSite === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
      else process.env.NEXT_PUBLIC_SITE_URL = previousSite;
    }
  });

  it("keys by origin and effective SEO locales, preserving override semantics", () => {
    const restoreEnv = installProductionEnv();
    try {
      const a = publicSitemapBuildIdentity({ seoIndexableLocales: ["uk", "ar"] });
      const b = publicSitemapBuildIdentity({ seoIndexableLocales: ["ar", "uk"] });
      assert.equal(a, b);
      assert.deepEqual(JSON.parse(a), ["https://huws.org", ["ar", "uk"]]);
      assert.equal(
        a,
        publicSitemapBuildIdentity({ seoIndexableLocales: ["en", "ar", " uk ", "uk"] }),
      );
      assert.notEqual(a, publicSitemapBuildIdentity({ seoIndexableLocales: ["ar,uk"] }));
      assert.notEqual(
        a,
        publicSitemapBuildIdentity({ seoIndexableLocales: ["ar", "uk"] }, "https://other.example"),
      );
      assert.notEqual(
        publicSitemapBuildIdentity(),
        publicSitemapBuildIdentity({ seoIndexableLocales: [] }),
      );
      assert.notEqual(
        publicSitemapBuildIdentity({ seoIndexableLocales: ["pt-br", "pt-BR"] }),
        publicSitemapBuildIdentity({ seoIndexableLocales: ["pt-BR", "pt-br"] }),
      );
    } finally {
      restoreEnv();
    }
  });
});
