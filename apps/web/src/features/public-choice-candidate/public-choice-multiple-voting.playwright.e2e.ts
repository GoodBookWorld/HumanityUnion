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
const description = "Browser test fixture.\nA second line in the first paragraph.\n\nA separate paragraph.";
let server: ReturnType<typeof createServer> | undefined;

const coverSizes = {
  en: [640, 360],
  ar: [300, 500],
  de: [400, 400],
  he: [640, 360],
} as const;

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
  const initiative = {
    initiativeId, title: "Fixture election", description,
    lifecycleProfile: "PUBLIC_CHOICE",
    metadata: {
      ballotMode: votingMode,
      participationScope: "world",
      countrySlug: "CA",
      regionSlug: "CA-BC",
      communitySlug: "16536",
      imageUrl: "/images/legacy-election-thumbnail.png",
      imageAltText: "Election cover fixture",
      coverMedia: {
        type: "image",
        url: "/images/full-election-cover.svg",
        verificationStatus: "approved",
      },
    },
  };
  const routes: Record<string, unknown> = {
    "/api/v1/languages": {
      languages: cases.map(([locale, textDirection]) => ({
        languageId: `lang-${locale}`, locale, textDirection, aliases: [], seoIndexingEnabled: true,
      })),
    },
    [root]: initiative,
    [`${root}/experience`]: {
      initiativeId, initiative, viewerIsSteward: false, lifecycleProfile: "PUBLIC_CHOICE",
      currentStageId: "initiative", lifecycleStages: [], stageContent: [],
      hero: {
        title: initiative.title, summary: description, status: "discussion",
        geography: { activityArea: "", label: "" }, activityArea: "", currentStageLabel: "",
        firstPublishedAt: decision.openedAt, lastUpdatedAt: decision.openedAt, stewardDisplayName: "Owner",
        imageUrl: initiative.metadata.imageUrl, coverMedia: initiative.metadata.coverMedia,
      },
      supportStatistics: { currentUserSignal: "none" },
      revisionHistory: { initiative, versions: [], revisions: [] },
      relatedCivicRecords: [], relatedInitiatives: [], latestInitiatives: [],
      discussion: { commentCount: 0, initialComments: [], hasMoreComments: false },
    },
    [`${root}/candidates`]: { candidates },
    [`${root}/collective-decisions`]: [decision],
    [`/api/v1/public/initiative-collective-decisions/${decisionId}`]: decision,
  };
  return routes[path];
}

test.describe("Public Choice Multiple Choice results in Chromium", () => {
  test.use({ serviceWorkers: "block" });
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

  for (const [locale, direction, catalog] of [cases[0], cases[1]] as const) {
    test(`live Voting Mode confirmation from workspace and Manage Initiative in ${locale}`, async ({ page, context }) => {
      const singleMode = "SELECT_ONE_CANDIDATE";
      let mode: typeof singleMode | typeof votingMode = votingMode;
      let revision = 2;
      const patches: unknown[] = [];
      const now = new Date().toISOString();
      const root = `/api/v1/public/initiatives/${initiativeId}`;
      const ownerRoot = `/api/v1/initiatives/${initiativeId}`;
      const source = dataFor(new URL(root, fixtureOrigin!)) as {
        title: string; description: string; metadata: Record<string, unknown>;
      };
      await context.addCookies([{ name: "hu_lang", value: locale, url: webOrigin! }]);
      await page.route(`${fixtureOrigin}/api/v1/**`, (route) => {
        const request = route.request();
        const { pathname } = new URL(request.url());
        const initiative = {
          ...source, initiativeId, stewardId: "owner", lifecycleProfile: "PUBLIC_CHOICE",
          lifecyclePhase: "projected", status: "discussion", visibility: { policy: "public" },
          createdAt: now, updatedAt: now, firstPublishedAt: now, revisions: [], contributions: [], timeline: [],
          metadata: { ...source.metadata, ballotMode: mode, ballotModeRevision: revision, tags: [], communitySlug: "" },
        };
        const headers = {
          "Access-Control-Allow-Origin": webOrigin!,
          "Access-Control-Allow-Credentials": "true",
          "Access-Control-Allow-Headers": "content-type",
          "Access-Control-Allow-Methods": "GET, PATCH, OPTIONS",
        };
        const reply = (data: unknown) => route.fulfill({ headers, json: { success: true, data } });
        if (request.method() === "OPTIONS") return route.fulfill({ headers, status: 204 });
        if (pathname === "/api/v1/initiatives/mine") return reply([initiative]);
        if (pathname === `${ownerRoot}/owner-access`) return reply({ canManage: true, initiative });
        if (pathname === `${root}/experience`) {
          return reply({
            initiativeId, initiative, viewerIsSteward: true, lifecycleProfile: "PUBLIC_CHOICE",
            currentStageId: "initiative", lifecycleStages: [], stageContent: [],
            hero: {
              title: source.title, summary: source.description, status: "discussion",
              geography: { activityArea: "", label: "" }, activityArea: "", currentStageLabel: "",
              firstPublishedAt: now, lastUpdatedAt: now, stewardDisplayName: "Owner",
            },
            supportStatistics: { currentUserSignal: "none" },
            revisionHistory: { initiative, versions: [], revisions: [] },
            relatedCivicRecords: [], relatedInitiatives: [], latestInitiatives: [],
            discussion: { commentCount: 0, initialComments: [], hasMoreComments: false },
          });
        }
        if (pathname !== `${ownerRoot}/voting-mode`) return route.fallback();
        if (request.method() === "PATCH") {
          patches.push(request.postDataJSON());
          if (patches.length === 1) {
            return route.fulfill({
              headers, status: 409,
              json: { success: false, message: "Conflict", meta: { code: "PUBLIC_CHOICE_BALLOT_MODE_CONFLICT" } },
            });
          }
          mode = singleMode;
          revision++;
        }
        return reply({ ballotMode: mode, ballotModeRevision: revision, editable: true });
      });

      const copy = catalog.initiativeExperience.publicChoice.votingMode;
      await page.goto(`${webOrigin}/workspace/initiatives`);
      await page.locator('input[name="lifecycleProfile"][value="PUBLIC_CHOICE"]').check();
      const draftSelector = page.getByRole("combobox", { name: copy.label });
      await expect(draftSelector).toHaveValue(singleMode);
      await expect(draftSelector.locator("option")).toHaveText([copy.single, copy.multiple]);
      await page.locator(`a[href="/initiatives/public/${initiativeId}"]`).first().click();
      await page.getByRole("tab", { name: catalog.initiativeExperience.tabs.manage, exact: true }).click();
      await expect(page.locator("html")).toHaveAttribute("dir", direction);

      const change = page.getByRole("button", { name: copy.change, exact: true });
      const chooseSingle = async () => {
        await change.click();
        const selector = page.getByRole("combobox", { name: copy.label });
        await expect(selector).toHaveValue(votingMode);
        await expect(selector.locator("option")).toHaveText([copy.single, copy.multiple]);
        await selector.selectOption(singleMode);
      };
      await chooseSingle();
      const dialog = page.getByRole("dialog", { name: copy.confirmTitle });
      await expect(dialog).toContainText(copy.single);
      await expect(dialog).toContainText(copy.multiple);
      await dialog.getByRole("button", { name: catalog.common.cancel }).click();
      expect(patches).toHaveLength(0);
      await chooseSingle();
      await dialog.getByRole("button", { name: copy.confirmAction }).click();
      await expect(page.getByRole("alert").filter({ hasText: copy.conflict })).toBeVisible();
      await chooseSingle();
      await dialog.getByRole("button", { name: copy.confirmAction }).click();
      await expect(page.locator("#manage-initiative")).toContainText(copy.single);
      await expect(page.getByRole("alert").filter({ hasText: copy.conflict })).toHaveCount(0);
      expect(patches).toEqual(Array(2).fill({ ballotMode: singleMode, expectedBallotModeRevision: 2, confirmed: true }));
    });
  }

  test("Community geography resolves the city name from a cold browser", async ({ page }) => {
    const root = `/api/v1/public/initiatives/${initiativeId}`;
    await page.route(`${fixtureOrigin}${root}`, (route) => {
      const fixture = dataFor(new URL(route.request().url())) as {
        metadata: Record<string, unknown>;
      };
      return route.fulfill({
        headers: {
          "Access-Control-Allow-Origin": webOrigin!,
          "Access-Control-Allow-Credentials": "true",
        },
        json: { success: true, data: {
          ...fixture,
          metadata: { ...fixture.metadata, participationScope: "community" },
        } },
      });
    });
    await page.goto(`${webOrigin}/initiatives/public/${initiativeId}/election`);
    await expect(page.locator(".pie-election-page__meta")).toContainText(
      "Kelowna · British Columbia · Canada",
    );
  });

  for (const [locale, direction, catalog] of cases) {
    test(`election results columns and stacking: ${locale} ${direction}`, async ({ page, context }) => {
      await context.addCookies([{ name: "hu_lang", value: locale, url: webOrigin! }]);
      await page.goto(`${webOrigin}/initiatives/public/${initiativeId}/election`);
      await expect(page.locator("html")).toHaveAttribute("dir", direction);
      const results = page.locator(".pie-election-page__results");
      const primary = results.locator(":scope > .pie-election-results");
      const sidebar = results.locator(":scope > .pie-election-page__results-sidebar");
      const participation = sidebar.locator(":scope > .pie-election-results__participation");
      const disclaimer = sidebar.getByRole("note", { name: catalog.initiativeExperience.publicChoice.results.disclaimerTitle });
      await expect(results.locator(".pie-election-results__participation")).toHaveCount(1);
      await expect(participation.getByRole("heading", {
        name: catalog.initiativeExperience.publicChoice.results.participationTitle, level: 2,
      })).toBeVisible();
      await expect(participation.locator("li strong")).toHaveText(["3", "1 (33.3%)", "1 (33.3%)", "1 (33.3%)"]);
      await expect(primary.getByRole("meter")).toHaveCount(2);
      await expect(primary.getByRole("meter").first()).toHaveAttribute("aria-valuenow", "66.7");
      await expect(disclaimer).toHaveCSS("border-inline-start-width", "3px");
      await expect(disclaimer).toHaveCSS("border-inline-end-width", "0px");

      for (const width of [1440, 900, 899, 390]) {
        await page.setViewportSize({ width, height: 900 });
        const [shell, hero, board, side, breakdown, note] = await Promise.all([
          results.boundingBox(), page.locator(".pie-election-page__hero-shell").boundingBox(),
          primary.boundingBox(), sidebar.boundingBox(), participation.boundingBox(), disclaimer.boundingBox(),
        ]);
        if (!shell || !hero || !board || !side || !breakdown || !note) {
          throw new Error(`Election layout is missing a section at ${width}px`);
        }
        const heroContent = (await page.locator(".pie-election-page__intro > .pie-hero__top").boundingBox())!;
        const start = ({ x, width: inlineSize }: typeof board) => direction === "rtl" ? x + inlineSize : x;
        const end = ({ x, width: inlineSize }: typeof board) => direction === "rtl" ? x : x + inlineSize;
        expect(shell.x).toBeCloseTo(hero.x, 0);
        expect(shell.width).toBeCloseTo(hero.width, 0);
        expect(start(board)).toBeCloseTo(start(heroContent), 0);
        expect(end(side)).toBeCloseTo(end(heroContent), 0);
        expect(side.y).toBeCloseTo(breakdown.y, 0);
        expect(note.y - (breakdown.y + breakdown.height)).toBeGreaterThanOrEqual(16);
        if (width >= 900) {
          expect(board.y).toBeCloseTo(side.y, 0);
          const gap = direction === "rtl" ? end(board) - start(side) : start(side) - end(board);
          expect(gap).toBeGreaterThanOrEqual(16);
          expect(board.width / (board.width + side.width)).toBeCloseTo(0.7, 1);
        } else {
          expect(side.y - (board.y + board.height)).toBeGreaterThanOrEqual(16);
          expect(board.width).toBeCloseTo(side.width, 0);
        }
        for (const section of [primary, sidebar]) {
          expect(await section.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
        }
      }
    });

    for (const width of [1440, 390]) {
      test(`initiative and election hero parity: ${locale} ${direction} at ${width}px`, async ({ page, context }) => {
        const apiEvents: string[] = [];
        page.on("response", (response) => {
          if (response.url().includes("/api/v1/")) apiEvents.push(`${response.status()} ${response.url()}`);
        });
        page.on("requestfailed", (request) => {
          if (request.url().includes("/api/v1/")) apiEvents.push(`${request.failure()?.errorText} ${request.url()}`);
        });
        await context.addCookies([{ name: "hu_lang", value: locale, url: webOrigin! }]);
        await page.setViewportSize({ width, height: 900 });
        const initiativePage = await context.newPage();
        await initiativePage.setViewportSize({ width, height: 900 });
        const [coverWidth, coverHeight] = coverSizes[locale];
        await context.route("**/images/full-election-cover.svg", (route) =>
          route.fulfill({
            contentType: "image/svg+xml",
            body: `<svg xmlns="http://www.w3.org/2000/svg" width="${coverWidth}" height="${coverHeight}"><rect width="100%" height="100%" fill="green"/></svg>`,
          }),
        );
        const path = `/initiatives/public/${initiativeId}`;
        const [response, initiativeResponse] = await Promise.all([
          page.goto(`${webOrigin}${path}/election`),
          initiativePage.goto(`${webOrigin}${path}`),
        ]);
        expect(response?.status()).toBe(200);
        expect(initiativeResponse?.status()).toBe(200);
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
        const hero = election.locator(".pie-election-page__intro");
        const referenceHero = initiativePage.locator(".pie-layout__hero > .pie-hero");
        const backLink = hero.locator(":scope > .pie-hero__parent").getByRole("link", {
          name: copy.election.backToInitiativePlain, exact: true,
        });
        await expect(backLink).toBeInViewport();
        await expect(backLink).toHaveAttribute("href", path);
        const arrow = backLink.locator(".pie-election-page__back-arrow");
        await expect(arrow).toHaveAttribute("aria-hidden", "true");
        await expect(arrow).toHaveCSS("transform", direction === "rtl" ? "matrix(-1, 0, 0, 1, 0, 0)" : "none");
        const linkBox = (await backLink.boundingBox())!;
        const arrowBox = (await arrow.boundingBox())!;
        const topBox = (await hero.locator(".pie-hero__top").boundingBox())!;
        const inlineStart = ({ x, width }: typeof linkBox) => direction === "rtl" ? x + width : x;
        expect(inlineStart(linkBox)).toBeCloseTo(inlineStart(topBox), 0);
        expect(inlineStart(arrowBox)).toBeCloseTo(inlineStart(linkBox), 0);
        expect(topBox.y - (linkBox.y + linkBox.height)).toBeGreaterThanOrEqual(16);
        const metadata = hero.locator(".pie-election-page__meta");
        await expect(metadata.getByText(catalog.initiativeExperience.manage.scopes.world, { exact: true })).toBeVisible();
        await expect(metadata).not.toContainText(/Canada|كندا|Kanada|קנדה/);
        for (const label of [
          catalog.initiativeExperience.manage.fields.startOfVoting,
          catalog.initiativeExperience.manage.fields.endOfVoting,
          catalog.initiativeExperience.hero.status, copy.votingMode.label, copy.results.totalVoters,
        ]) {
          await expect(metadata.getByText(label, { exact: true })).toBeVisible();
        }
        const cover = hero.getByRole("img", { name: "Election cover fixture" });
        const referenceCover = referenceHero.locator("img.pie-hero__image");
        for (const image of [cover, referenceCover]) {
          await expect(image).toHaveAttribute("src", "/images/full-election-cover.svg");
          await expect(image).toHaveCSS("object-fit", "contain");
          await expect.poll(() => image.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]))
            .toEqual([coverWidth, coverHeight]);
        }
        for (const selector of [".pie-hero__top", ".pie-hero__media", ".pie-hero__content", ".pie-hero__description"]) {
          const rendered = (await hero.locator(selector).boundingBox())!;
          const reference = (await referenceHero.locator(selector).boundingBox())!;
          expect(rendered.x, selector).toBeCloseTo(reference.x, 0);
          expect(rendered.width, selector).toBeCloseTo(reference.width, 0);
        }
        for (const selector of [
          ".pie-hero__title .hu-translated-content__body",
          ".pie-hero__meta dt",
          ".pie-hero__meta dd",
          ".pie-hero__description .hu-translated-content__body",
        ]) {
          const typeStyle = (node: Element) => {
            const style = getComputedStyle(node);
            return [style.fontSize, style.fontWeight, style.lineHeight, style.textTransform];
          };
          expect(await hero.locator(selector).first().evaluate(typeStyle), selector)
            .toEqual(await referenceHero.locator(selector).first().evaluate(typeStyle));
        }
        const narrative = hero.locator(".pie-hero__description .hu-translated-content__body");
        await expect(narrative).toHaveCSS("white-space", "pre-wrap");
        expect(await narrative.textContent()).toBe(description);
        await expect(hero.locator(".pie-hero__media")).toHaveCSS("aspect-ratio", "auto");
        await expect(hero.locator(".pie-hero__media")).toHaveCSS("overflow", "visible");
        const coverBox = await cover.boundingBox();
        const titleBox = await hero.getByRole("heading", { name: "Fixture election", level: 1 }).boundingBox();
        expect(coverBox).not.toBeNull();
        expect(titleBox).not.toBeNull();
        expect(coverBox!.width / coverBox!.height).toBeCloseTo(coverWidth / coverHeight, 2);
        if (width === 390) {
          expect(titleBox!.y).toBeGreaterThanOrEqual(coverBox!.y + coverBox!.height);
        } else if (direction === "rtl") {
          expect(coverBox!.x).toBeGreaterThanOrEqual(titleBox!.x + titleBox!.width);
        } else {
          expect(titleBox!.x).toBeGreaterThanOrEqual(coverBox!.x + coverBox!.width);
        }
        expect(await election.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
        const overview = election.getByRole("link", { name: copy.results.voteOnOverview }).first();
        await overview.focus();
        await expect(overview).toBeFocused();
        await expect(overview).toHaveAttribute("href", `${path}#overview`);
      });
    }
  }
});
