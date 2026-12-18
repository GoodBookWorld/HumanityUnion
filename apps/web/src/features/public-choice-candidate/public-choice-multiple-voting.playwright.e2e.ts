import { createServer } from "node:http";
import { expect, test } from "@playwright/test";

import arabic from "../i18n/messages/ar.json";
import german from "../i18n/messages/de.json";
import english from "../i18n/messages/en.json";
import hebrew from "../i18n/messages/he.json";

const webOrigin = process.env.PUBLIC_CHOICE_E2E_WEB_ORIGIN;
const fixtureOrigin = process.env.PUBLIC_CHOICE_E2E_FIXTURE_ORIGIN;
const initiativeId = "initiative-browser-fixture";
const decisionId = "collective-decision-browser-fixture";
const votingMode = "SELECT_MULTIPLE_CANDIDATES";
let server: ReturnType<typeof createServer> | undefined;

const cases = [
  ["en", "ltr", english],
  ["ar", "rtl", arabic],
  ["de", "ltr", german],
  ["he", "rtl", hebrew],
] as const;

function dataFor(url: URL) {
  const path = url.pathname;
  if (path === "/api/v1/web-ui-message-packs") {
    const locale = url.searchParams.get("locale");
    const localized = cases.find(([tag]) => tag === locale && (tag === "de" || tag === "he"));
    if (localized) {
      return { locale, messages: localized[2] };
    }
  }
  const candidates = [
    { candidateId: "a", name: "Candidate A", initiativeId, sortOrder: 0 },
    { candidateId: "b", name: "Candidate B", initiativeId, sortOrder: 1 },
  ];
  const ballotAggregates = {
    ballotMode: votingMode,
    totalEffectiveVoters: 3,
    abstain: 1,
    abstainPercentage: 100 / 3,
    totalCandidateSelections: 4,
    participationBreakdown: {
      visitors: 1, participants: 1, members: 1, totalEffectiveVoters: 3,
      visitorPercentage: 100 / 3, participantPercentage: 100 / 3, memberPercentage: 100 / 3,
    },
    candidates: candidates.map(({ candidateId }) => ({
      candidateId, count: 2, percentage: 200 / 3, rank: 1, isTie: true,
    })),
  };
  const decision = {
    decisionId, initiativeId, status: "opened", question: "Fixture election",
    openedAt: new Date(Date.now() - 10_000).toISOString(),
    closesAt: new Date(Date.now() + 3_600_000).toISOString(),
    sequenceNumber: 1, ballotMode: votingMode, ballotAggregates, statistics: { totalVotesCast: 3 },
  };
  const root = `/api/v1/public/initiatives/${initiativeId}`;
  const routes: Record<string, unknown> = {
    "/api/v1/languages": {
      languages: cases.map(([locale, textDirection]) => ({
        languageId: `lang-${locale}`, locale, textDirection, aliases: [], seoIndexingEnabled: true,
      })),
    },
    [root]: {
      initiativeId, title: "Fixture election", description: "Browser test fixture",
      lifecycleProfile: "PUBLIC_CHOICE",
      metadata: { ballotMode: votingMode, participationScope: "world", communitySlug: "" },
    },
    [`${root}/candidates`]: { candidates },
    [`${root}/collective-decisions`]: [decision],
    [`/api/v1/public/initiative-collective-decisions/${decisionId}`]: decision,
  };
  return routes[path];
}

test.describe("Public Choice Multiple Choice results in Chromium", () => {
  test.skip(!webOrigin || !fixtureOrigin,
    "Set both loopback origins and point the WEB build at PUBLIC_CHOICE_E2E_FIXTURE_ORIGIN.");
  test.beforeAll(async () => {
    const web = new URL(webOrigin!);
    const fixture = new URL(fixtureOrigin!);
    for (const url of [web, fixture]) {
      expect(url.protocol).toBe("http:");
      expect(url.hostname).toBe("127.0.0.1");
      expect(url.port).not.toBe("");
    }
    server = createServer((request, response) => {
      const data = dataFor(new URL(request.url!, fixture));
      response.setHeader("Access-Control-Allow-Origin", web.origin);
      response.setHeader("Access-Control-Allow-Credentials", "true");
      response.setHeader("Access-Control-Allow-Headers", request.headers["access-control-request-headers"] ?? "");
      if (request.method === "OPTIONS") {
        response.writeHead(204).end();
        return;
      }
      response.writeHead(data ? 200 : 404, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ success: Boolean(data), data: data ?? null, meta: {}, links: {} }));
    });
    await new Promise<void>((resolve, reject) => {
      server!.once("error", reject);
      server!.listen(Number(fixture.port), fixture.hostname, resolve);
    });
  });
  test.afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  });

  for (const [locale, direction, catalog] of cases) {
    for (const width of [1440, 390]) {
      test(`${locale} ${direction} at ${width}px`, async ({ page, context }) => {
        const apiEvents: string[] = [];
        page.on("response", (response) => {
          if (response.url().includes("/api/v1/")) apiEvents.push(`${response.status()} ${response.url()}`);
        });
        page.on("requestfailed", (request) => {
          if (request.url().includes("/api/v1/")) apiEvents.push(`${request.failure()?.errorText} ${request.url()}`);
        });
        await context.addCookies([{ name: "hu_lang", value: locale, url: webOrigin! }]);
        await page.setViewportSize({ width, height: 900 });
        const path = `/initiatives/public/${initiativeId}`;
        const response = await page.goto(`${webOrigin}${path}/election`);
        expect(response?.status()).toBe(200);
        const html = page.locator("html");
        await expect(html).toHaveAttribute("lang", locale);
        await expect(html).toHaveAttribute("dir", direction);
        const copy = catalog.initiativeExperience.publicChoice;
        const election = page.locator(".pie-election-page");
        try {
          await expect(election).toContainText(copy.votingMode.multiple);
        } catch (error) {
          throw new Error(apiEvents.join("\n"), { cause: error });
        }
        await expect(election).toContainText(copy.candidateBallot.percentageExplanation);
        await expect(election.getByRole("meter").first()).toHaveAttribute("aria-valuenow", "66.7");
        expect(await election.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
        const overview = election.getByRole("link", { name: copy.results.voteOnOverview }).first();
        await overview.focus();
        await expect(overview).toBeFocused();
        await expect(overview).toHaveAttribute("href", `${path}#overview`);
      });
    }
  }
});
