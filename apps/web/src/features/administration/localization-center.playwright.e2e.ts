import { isDeepStrictEqual } from "node:util";

import { expect, test, type Locator, type Page } from "@playwright/test";
import type {
  LocalizationLanguagePlan,
  LocalizationPreparedPublicationResult,
  LocalizationSynchronizationPlan,
  LocalizationTranslationReviewBatch,
} from "@hu/types";

const baseUrl = process.env.LOCALIZATION_CENTER_E2E_BASE_URL;
const webUrl = baseUrl ? new URL(baseUrl) : undefined;
if (webUrl && (
  !["http:", "https:"].includes(webUrl.protocol) ||
  !["localhost", "127.0.0.1", "[::1]"].includes(webUrl.hostname)
)) {
  throw new Error("Localization Center browser checks require a local WEB origin.");
}
test.skip(!webUrl, "Run against a local WEB server with LOCALIZATION_CENTER_E2E_BASE_URL set.");
test.use({
  channel: process.env.LOCALIZATION_CENTER_E2E_BROWSER_CHANNEL,
  serviceWorkers: "block",
});

const path = "/api/v1/admin/languages/localization-synchronization-plan";
const date = "2026-03-01T10:00:00Z";
const blocker = "Packaged catalog does not match WEB.";
const unconfirmed = "Publication could not be confirmed. Check the latest status before retrying.";
const followUp = "Synchronization finished — follow-up required.";

function language(
  locale: string,
  englishName: string,
  { planToken = null, published = false, blockers = [], unverified = 0 }: {
    planToken?: string | null;
    published?: boolean;
    blockers?: string[];
    unverified?: number;
  } = {},
): LocalizationLanguagePlan {
  const missing = planToken || blockers.length > 0 ? 1 : 0;
  const eligible = planToken ? 1 : 0;
  return {
    languageId: `lang-${locale}`,
    locale,
    englishName,
    health: missing || unverified ? "attention" : "up_to_date",
    catalog: {
      publication: "published",
      packaged: "available",
      publishedRevision: published ? 8 : 7,
      publishedUpdatedAt: date,
      counts: {
        required: 10,
        current: 10 - missing - unverified,
        missing,
        stale: 0,
        unverified,
        invalid: 0,
        packagedCandidates: missing,
        readyToPublish: eligible,
      },
      preparedPublication: {
        evidenceRevision: "evidence-1",
        eligibleCount: eligible,
        reviewCount: unverified,
        alreadyPublishedCount: published ? 1 : 0,
        totalKeyCount: missing + unverified + (published ? 1 : 0),
        blockers,
        planToken,
        translationProviderCalls: 0,
      },
    },
    activation: { status: "not_recorded", updatedAt: null, lastRecordedContentWork: null },
    searchEnabled: true,
    content: { status: "not_checked", coverage: [] },
    issues: [],
  };
}

function plan(...languages: LocalizationLanguagePlan[]): LocalizationSynchronizationPlan {
  return {
    checkedAt: date,
    health: languages.some(({ health }) => health !== "up_to_date") ? "attention" : "up_to_date",
    source: { basis: "api_packaged_english", revision: "source-1", scope: "public_and_participant" },
    parity: { checkout: "unavailable", deployment: "unverified" },
    languages,
  };
}

function published(locale: string, reviewCount = 0): LocalizationPreparedPublicationResult {
  return {
    locale,
    publishedKeyCount: 1,
    previousRevision: 7,
    publishedRevision: 8,
    publishedAt: date,
    reviewCount,
    translationProviderCalls: 0,
  };
}

function holdResponse() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { wait, release };
}

type ApiCall = { method: string; path: string; body?: unknown };
const checkPlan: ApiCall = { method: "GET", path };
const publish = (locale: string, planToken: string): ApiCall => ({
  method: "POST",
  path: `${path}/lang-${locale}/publish-prepared`,
  body: { planToken },
});

async function mockApi(
  page: Page,
  steps: readonly {
    call: ApiCall;
    response: LocalizationSynchronizationPlan | LocalizationPreparedPublicationResult | Record<string, unknown> | null;
    wait?: Promise<void>;
  }[],
) {
  const calls: ApiCall[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const headers = {
      "access-control-allow-origin": webUrl!.origin,
      "access-control-allow-credentials": "true",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type",
    };
    const reply = (data: unknown, status = 200) =>
      route.fulfill({ status, headers, json: { success: status < 400, data } });
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (method === "GET" && url.pathname === "/api/v1/auth/me") {
      return reply({ role: "admin", emailVerified: true });
    }
    if (method === "GET" && url.pathname === "/api/v1/admin/languages") {
      return reply({ languages: [] });
    }
    if (url.pathname !== path && !url.pathname.startsWith(`${path}/`)) return reply(null, 404);

    const call: ApiCall = { method, path: url.pathname + url.search };
    if (request.postData() !== null) call.body = request.postDataJSON();
    const step = steps[calls.length];
    calls.push(call);
    if (!step || !isDeepStrictEqual(call, step.call)) return reply(null, 409);
    await step.wait;
    return step.response == null ? reply(null, 503) : reply(step.response);
  });
  return calls;
}

async function openCenter(page: Page) {
  await page.goto(new URL("/admin/languages", webUrl).href);
  return page.getByRole("region", { name: "Localization Center" });
}

function detailToggle(center: Locator, text: RegExp) {
  return center.locator("summary").filter({ hasText: text });
}

test("synchronizes eligible languages sequentially, reports partial failure, and retries from the refreshed plan", async ({ page }) => {
  const arabic = language("ar", "Arabic", { planToken: "ar-initial", unverified: 2 });
  const german = language("de", "German", { blockers: [blocker] });
  const french = language("fr", "French", { planToken: "fr-initial" });
  const italian = language("it", "Italian", { published: true });
  const spanish = language("es", "Spanish", { planToken: "es-initial" });
  const publishedArabic = language("ar", "Arabic", { published: true, unverified: 2 });
  const retryableFrench = language("fr", "French", { planToken: "fr-fresh" });
  const publishedFrench = language("fr", "French", { published: true });
  const publishedSpanish = language("es", "Spanish", { published: true });
  const arabicPost = holdResponse();
  const frenchPost = holdResponse();
  const spanishPost = holdResponse();
  const steps = [
    { call: checkPlan, response: plan(arabic, german, french, italian, spanish) },
    { call: publish("ar", "ar-initial"), response: published("ar", 2), wait: arabicPost.wait },
    { call: publish("fr", "fr-initial"), response: null, wait: frenchPost.wait },
    { call: publish("es", "es-initial"), response: published("es"), wait: spanishPost.wait },
    { call: checkPlan, response: plan(publishedArabic, german, retryableFrench, italian, publishedSpanish) },
    { call: publish("fr", "fr-fresh"), response: published("fr") },
    { call: checkPlan, response: plan(publishedArabic, german, publishedFrench, italian, publishedSpanish) },
  ];
  const expectedCalls = steps.map(({ call }) => call);
  const calls = await mockApi(page, steps);
  const center = await openCenter(page);
  const sync = center.getByRole("button", { name: "Synchronize all languages", exact: true });
  const check = center.getByRole("button", { name: "Check synchronization status", exact: true });
  const running = center.getByRole("button", { name: "Synchronizing languages…", exact: true });
  const status = (text: string) => center.getByRole("status").filter({ hasText: text });
  const originalReadiness = center.getByText("Ready to publish missing translations for Arabic, French, Spanish.", { exact: true });
  const freshReadiness = center.getByText("Ready to publish missing translations for French.", { exact: true });

  await expect.poll(() => [...calls]).toEqual(expectedCalls.slice(0, 1));
  await expect(originalReadiness).toBeVisible();
  await expect(sync).toBeEnabled();
  try {
    // Both events happen in one task, before React can disable the rendered button.
    await sync.evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
    await expect(status("Publishing for Arabic…")).toContainText("0 languages published · 0 translations · 2 waiting");
    await expect.poll(() => [...calls]).toEqual(expectedCalls.slice(0, 2));
    await expect(running).toBeDisabled();
    await expect(check).toBeDisabled();
    arabicPost.release();

    await expect(status("Publishing for French…")).toContainText("1 language published · 1 translation · 1 waiting");
    await expect.poll(() => [...calls]).toEqual(expectedCalls.slice(0, 3));
    await expect(running).toBeDisabled();
    frenchPost.release();

    await expect(status("Publishing for Spanish…")).toContainText("1 language published · 1 translation · 1 not completed");
    await expect.poll(() => [...calls]).toEqual(expectedCalls.slice(0, 4));
    await expect(running).toBeDisabled();
  } finally {
    arabicPost.release();
    frenchPost.release();
    spanishPost.release();
  }

  await expect(status(followUp)).toContainText("2 languages published · 2 translations · 1 not completed");
  await expect(freshReadiness).toBeVisible();
  const resultsToggle = detailToggle(center, /^Synchronization results by language$/);
  const results = resultsToggle.locator("..");
  const rows = results.getByRole("listitem");
  await expect(results).toHaveJSProperty("open", false);
  await resultsToggle.click();
  await expect(rows).toHaveText([
    "Arabic (ar): Published 1 · Revision 7 → 8 · 2 prepared-batch keys still need review",
    `German (de): blocked. ${blocker}`,
    `French (fr): failed. ${unconfirmed}`,
    "Italian (it): skipped. No prepared publication needed.",
    "Spanish (es): Published 1 · Revision 7 → 8",
  ]);
  expect(calls).toEqual(expectedCalls.slice(0, 5));

  await sync.click();
  await expect(status(followUp)).toContainText("1 language published · 1 translation.");
  await expect(sync).toBeDisabled();
  await expect(freshReadiness).toHaveCount(0);
  await expect(rows.filter({ hasText: /^French/ })).toHaveText("French (fr): Published 1 · Revision 7 → 8");
  expect(calls).toEqual(expectedCalls);
});

test("keeps the previous report and confirmed results when refresh fails, then recovers on recheck", async ({ page }) => {
  const steps = [
    { call: checkPlan, response: plan(language("ar", "Arabic", { planToken: "ar-initial", unverified: 2 })) },
    { call: publish("ar", "ar-initial"), response: published("ar", 2) },
    { call: checkPlan, response: null },
    { call: checkPlan, response: plan(language("ar", "Arabic", { published: true, unverified: 2 })) },
  ];
  const expectedCalls = steps.map(({ call }) => call);
  const calls = await mockApi(page, steps);
  const center = await openCenter(page);
  const sync = center.getByRole("button", { name: "Synchronize all languages", exact: true });
  const check = center.getByRole("button", { name: "Check synchronization status", exact: true });
  const advanced = center.getByRole("button", { name: "Publish prepared translations for Arabic", exact: true });
  const oldSummary = center.getByText("1 missing · 1 eligible to publish · 0 stale · 2 unverified", { exact: true });
  await expect.poll(() => [...calls]).toEqual(expectedCalls.slice(0, 1));
  await expect(oldSummary).toBeVisible();
  await expect(advanced).toHaveCount(0);
  await detailToggle(center, /^Language details and diagnostics$/).click();
  await expect(advanced).toHaveCount(0);
  const arabicToggle = detailToggle(center, /^Arabic \(ar\)/);
  await arabicToggle.click();
  const arabic = arabicToggle.locator("..");
  await expect(advanced).toBeEnabled();
  await expect(arabic.getByText(/Published · Revision 7 · Record updated/)).toBeVisible();

  await sync.click();
  const warning = center.getByRole("alert").filter({ hasText: "The report could not be refreshed." });
  await expect(warning).toHaveText("The report could not be refreshed. Confirmed results are shown below. Check synchronization status before retrying.");
  await expect(center.getByRole("status").filter({ hasText: followUp })).toContainText("1 language published · 1 translation");
  await expect(oldSummary).toBeVisible();
  await expect(arabic.getByText(/Published · Revision 7 · Record updated/)).toBeVisible();
  await expect(sync).toBeDisabled();
  await expect(advanced).toBeDisabled();
  await expect(check).toBeEnabled();
  const resultsToggle = detailToggle(center, /^Synchronization results by language$/);
  await resultsToggle.click();
  const confirmed = resultsToggle.locator("..").getByRole("listitem");
  await expect(confirmed).toHaveText("Arabic (ar): Published 1 · Revision 7 → 8 · 2 prepared-batch keys still need review");
  expect(calls).toEqual(expectedCalls.slice(0, 3));

  await check.click();
  await expect(warning).toHaveCount(0);
  await expect(oldSummary).toHaveCount(0);
  await expect(center.getByText("0 missing · 0 eligible to publish · 0 stale · 2 unverified", { exact: true })).toBeVisible();
  await expect(arabic.getByText(/Published · Revision 8 · Record updated/)).toBeVisible();
  await expect(confirmed).toBeVisible();
  await expect(advanced).toHaveCount(0);
  await expect(sync).toBeDisabled();
  expect(calls).toEqual(expectedCalls);
});

test("displays discovery read-only and requires separate approval and synchronization", async ({ page }) => {
  const batch: LocalizationTranslationReviewBatch = {
    id: "workspace-review",
    title: "Workspace labels",
    origin: "discovered",
    evidenceDigest: "workspace-evidence",
    state: "review",
    reviewToken: "workspace-review-token",
    approvedAt: null,
    entries: [{
      locale: "ar",
      path: "workspace.messages",
      operation: "confirm",
      source: "Messages",
      previousSource: "Your messages",
      expectedTarget: "الرسائل",
      target: "الرسائل",
      sourceFingerprint: "source-id",
      targetFingerprint: "target-id",
      validation: "passed",
      state: "review",
      reason: null,
    }],
  };
  const approval: ApiCall = {
    method: "POST",
    path: `${path}/translation-review/workspace-review/approve`,
    body: { reviewToken: batch.reviewToken },
  };
  const reviewedLanguage = language("ar", "Arabic", { unverified: 1 });
  const operationCounts = { inserted: 0, confirmed: 1, replaced: 0 };
  const eligibleLanguage: LocalizationLanguagePlan = {
    ...reviewedLanguage,
    catalog: {
      ...reviewedLanguage.catalog,
      preparedPublication: {
        ...reviewedLanguage.catalog.preparedPublication!,
        eligibleCount: 1,
        reviewCount: 0,
        planToken: "ar-fresh",
        operationCounts,
      },
    },
  };
  const approvedBatch: LocalizationTranslationReviewBatch = {
    ...batch,
    state: "approved",
    reviewToken: null,
    approvedAt: date,
    entries: batch.entries.map((entry) => ({ ...entry, state: "approved" })),
  };
  const completedBatch: LocalizationTranslationReviewBatch = {
    ...approvedBatch,
    state: "completed",
    entries: batch.entries.map((entry) => ({ ...entry, state: "completed" })),
  };
  const historicalBatch: LocalizationTranslationReviewBatch = {
    ...completedBatch,
    origin: undefined,
    id: "historical-review",
    title: "Historical labels",
  };
  const discovery = (ready: number, confirm: number) => ({
    baseline: "ready" as const,
    catalogIdentity: "runtime-catalog-identity",
    languages: [{
      locale: "ar",
      counts: { ready, confirm, replace: 0, packaged: 0, needsPreparation: 0, blocked: 0, historical: 1 },
    }],
  });
  const refresh = holdResponse();
  const steps = [
    {
      call: checkPlan,
      response: {
        ...plan(reviewedLanguage),
        runtimeDiscovery: discovery(0, 1),
        reviewBatches: [batch, historicalBatch],
      },
    },
    { call: approval, response: { state: "completed" } },
    {
      call: checkPlan,
      response: {
        ...plan(eligibleLanguage),
        runtimeDiscovery: discovery(1, 0),
        reviewBatches: [approvedBatch, historicalBatch],
      },
      wait: refresh.wait,
    },
    { call: publish("ar", "ar-fresh"), response: { ...published("ar"), operationCounts } },
    {
      call: checkPlan,
      response: {
        ...plan(language("ar", "Arabic", { published: true })),
        runtimeDiscovery: discovery(0, 0),
        reviewBatches: [completedBatch, historicalBatch],
      },
    },
  ];
  const expectedCalls = steps.map(({ call }) => call);
  const calls = await mockApi(page, steps);
  const center = await openCenter(page);
  const batchToggle = detailToggle(center, /^Workspace labels/);
  const group = batchToggle.locator("..");
  const checkbox = group.getByRole("checkbox", { name: /I reviewed every listed translation/ });
  const approve = group.getByRole("button", { name: "Approve entire review group" });
  const sync = center.getByRole("button", { name: "Synchronize all languages", exact: true });
  const panel = center.getByRole("region", { name: "Automatic UI translation discovery" });
  const evidence = panel.getByText("runtime-catalog-identity", { exact: true });
  const historical = detailToggle(center, /^Historical labels/);

  await expect(panel.getByText(/0 ready to synchronize · 1 to review for confirmation.*1 historical/).first()).toBeVisible();
  await expect(panel.getByRole("button")).toHaveCount(0);
  await expect(evidence).toBeHidden();
  await detailToggle(panel, /^Technical evidence$/).click();
  await expect(evidence).toBeVisible();
  await expect(historical).toHaveText("Historical labels · 1 entry · Completed");
  await expect(group).toHaveJSProperty("open", false);
  await expect(batchToggle).toContainText("Automatically discovered");
  await expect(batchToggle).toContainText("Needs review");
  await expect(sync).toHaveClass(/hu-button--primary/);
  await expect(sync).toBeDisabled();
  await batchToggle.click();
  await expect(group.getByText("Your messages", { exact: true })).toBeVisible();
  await expect(approve).toBeDisabled();
  await checkbox.check();
  await expect(approve).toBeEnabled();
  expect(calls).toEqual(expectedCalls.slice(0, 1));

  try {
    await approve.click();
    await expect.poll(() => [...calls]).toEqual(expectedCalls.slice(0, 3));
    await expect(batchToggle).toContainText("Needs review");
    await expect(sync).toBeDisabled();
  } finally {
    refresh.release();
  }
  await expect(batchToggle).toContainText("Approved for synchronization");
  await expect(approve).toHaveCount(0);
  await expect(sync).toBeEnabled();
  await expect(panel.getByText(/1 ready to synchronize · 0 to review for confirmation/).first()).toBeVisible();
  expect(calls).toEqual(expectedCalls.slice(0, 3));

  await sync.click();
  await expect(batchToggle).toContainText("Completed");
  await expect(historical).toHaveText("Historical labels · 1 entry · Completed");
  await expect(center.getByText("0 inserted · 1 confirmed · 0 replaced.", { exact: true })).toBeVisible();
  expect(calls).toEqual(expectedCalls);
});
