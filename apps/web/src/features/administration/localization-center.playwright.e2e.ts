import { isDeepStrictEqual } from "node:util";

import { expect, test, type Locator, type Page } from "@playwright/test";
import type {
  LocalizationActivationReconciliation,
  LocalizationContentStatus,
  LocalizationGeminiPreparation,
  LocalizationLanguagePlan,
  LocalizationPreparedPublicationResult,
  LocalizationRecoveryIdentity,
  LocalizationRecoveryPreview,
  LocalizationRecoveryRun,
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
const pricingPath = "/api/v1/admin/languages/localization-settings/gemini-pricing";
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

const prepare = (token: string, acceptEstimatedAllowance?: true): ApiCall => ({
  method: "POST",
  path: `${path}/prepare-with-gemini`,
  body: { token, ...(acceptEstimatedAllowance && { acceptEstimatedAllowance }) },
});

function geminiOffer(token: string): LocalizationGeminiPreparation {
  return {
    status: "idle",
    offer: {
      token,
      languages: [{ locale: "ar", count: 2 }, { locale: "fr", count: 1 }],
      model: "test-gemini",
      inputTokenLimit: 80,
      outputTokenLimit: 60,
      thinkingTokenLimit: 20,
      maxAttempts: 3,
      maxCostMicros: 125_000,
      estimatedCostMicros: null,
      priceBasis: "fixture rates",
      expiresAt: "2099-03-01T10:00:00Z",
    },
  };
}

async function mockApi(
  page: Page,
  steps: readonly {
    call: ApiCall;
    response: LocalizationSynchronizationPlan | LocalizationPreparedPublicationResult |
      LocalizationActivationReconciliation |
      LocalizationContentStatus | LocalizationRecoveryPreview | LocalizationRecoveryRun |
      readonly LocalizationRecoveryRun[] | Record<string, unknown> | null;
    status?: number;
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
      "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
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
    if (
      url.pathname !== path &&
      !url.pathname.startsWith(`${path}/`) &&
      url.pathname !== pricingPath &&
      !/^\/api\/v1\/admin\/languages\/[^/]+\/(?:content-localization-status|activation-status-reconciliation|localization-recovery(?:\/[^/]+)?)$/.test(url.pathname)
    ) {
      return reply(null, 404);
    }

    const call: ApiCall = { method, path: url.pathname + url.search };
    if (request.postData() !== null) call.body = request.postDataJSON();
    const step = steps[calls.length];
    calls.push(call);
    if (!step || !isDeepStrictEqual(call, step.call)) return reply(null, 409);
    await step.wait;
    return reply(step.response, step.status ?? (step.response == null ? 503 : 200));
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

test("checks civic coverage only on demand, pages locally, and keeps stale evidence read-only", async ({ page }) => {
  const measuredAt = "2026-03-01T10:01:00Z";
  await page.clock.install({ time: new Date(measuredAt) });
  const report = plan(language("ar", "Arabic"), language("fr", "French"));
  const refreshed = { ...report, source: { ...report.source, revision: "source-2" } };
  const contentPath = "/api/v1/admin/languages/lang-ar/content-localization-status";
  const request = (query = ""): ApiCall => ({ method: "GET", path: contentPath + query });
  const heldCheck = holdResponse();
  const ct: LocalizationContentStatus["owners"][number] = {
    owner: "ct", measurement: "partial", checked: 10, current: 8, gaps: 2,
    potential: 0, ineligible: 0, unknown: 0, pending: 0, running: 0,
    historicalFailures: 1, satisfied: 0, obsolete: 0, unmeasured: ["not_yet_measured"],
  };
  const first: LocalizationContentStatus = {
    locale: "ar", checkedAt: measuredAt, expiresAt: "2026-03-01T10:05:00Z",
    nextCursor: "key/ar +=&",
    activation: { status: "not_recorded", updatedAt: null, reconciliation: "requires_more_evidence" },
    owners: [ct],
    entries: [{
      owner: "ct", kind: "initiative", sourceId: "مبادرة-1", locale: "ar",
      version: "version/01", schemaVersion: "schema/v2", state: "gap",
      reason: "missing_current_artifact", recoveryCandidate: true,
    }],
  };
  const second: LocalizationContentStatus = {
    ...first, nextCursor: "next-again", owners: [{ ...ct, checked: 3, current: 3, gaps: 0 }],
    entries: [],
  };
  const steps = [
    { call: checkPlan, response: report },
    { call: request(), response: first, wait: heldCheck.wait },
    { call: checkPlan, response: refreshed },
    { call: request("?cursor=key%2Far+%2B%3D%26"), response: second },
    { call: request("?cursor=next-again"), response: null },
    { call: request("?refresh=1"), response: { ...first, expiresAt: "2026-03-01T10:03:00Z" } },
  ];
  const calls = await mockApi(page, steps);
  const center = await openCenter(page);
  await detailToggle(center, /^Language details and diagnostics$/).click();
  const arabicToggle = detailToggle(center, /^Arabic/);
  const frenchToggle = detailToggle(center, /^French/);
  await arabicToggle.click();
  await frenchToggle.click();
  const arabic = arabicToggle.locator("..");
  const next = arabic.getByRole("button", { name: "Next civic content page" });
  const recheck = arabic.getByRole("button", { name: "Recheck civic content coverage", exact: true });
  const initialCheck = arabic.getByRole("button", { name: "Check civic content coverage", exact: true });
  await expect(initialCheck).toBeVisible();
  expect(calls).toEqual([checkPlan]);

  try {
    await initialCheck.evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
    await expect(arabic.getByRole("button", { name: /Checking content/ })).toBeDisabled();
    await expect.poll(() => [...calls]).toEqual(steps.slice(0, 2).map(({ call }) => call));
  } finally {
    heldCheck.release();
  }
  await expect(arabicToggle).toContainText("Checked page 1");
  await expect(frenchToggle).toContainText("Civic content: Not checked");
  await detailToggle(arabic, /^CT\/PLP evidence and exact recovery details$/).click();
  await expect(arabic.locator("bdi code", { hasText: /^مبادرة-1$/ })).toBeVisible();
  await expect(arabic.locator("bdi code", { hasText: /^version\/01$/ })).toBeVisible();
  await expect(arabic.getByRole("button", { name: "Reconcile activation status", exact: true })).toHaveCount(0);

  const refreshOverview = center.getByRole("button", { name: "Check synchronization status", exact: true });
  await refreshOverview.click();
  await expect(refreshOverview).toBeEnabled();
  await expect(arabicToggle).toContainText("Checked page 1");
  expect(calls).toEqual(steps.slice(0, 3).map(({ call }) => call));

  await next.click();
  await expect(arabicToggle).toContainText("Checked page 2");
  await expect(arabic).toContainText("Source identities inspected: 3 · Current among inspected sources: 3 · Confirmed gaps reported: 0");
  await expect(arabic).not.toContainText("10 checked");
  await expect(arabic.locator("bdi code", { hasText: /^مبادرة-1$/ })).toHaveCount(0);

  await next.click();
  await expect(arabic.getByRole("alert")).toContainText("Could not check civic content coverage");
  await expect(arabicToggle).toContainText("Stale — last checked page 2");
  await expect(arabic).toContainText("Source identities inspected: 3 · Current among inspected sources: 3 · Confirmed gaps reported: 0");
  await expect(next).toHaveCount(0);
  await expect(frenchToggle).toContainText("Civic content: Not checked");

  await recheck.click();
  await expect(arabicToggle).toContainText("Checked page 1");
  await expect(arabic.getByRole("alert")).toHaveCount(0);
  await expect(next).toBeVisible();
  await page.clock.fastForward(3 * 60_000);
  await expect(arabicToggle).toContainText("Stale — last checked page 1");
  await expect(next).toHaveCount(0);
  expect(calls).toEqual(steps.map(({ call }) => call));
});

const reconciliationPath = "/api/v1/admin/languages/lang-ar/activation-status-reconciliation";
const checkReconciliation: ApiCall = { method: "GET", path: reconciliationPath };
const applyReconciliation = (token: string): ApiCall => ({
  method: "POST",
  path: reconciliationPath,
  body: { token },
});
const ready: LocalizationActivationReconciliation = {
  locale: "ar",
  state: "ready",
  reason: "Exact CT and PLP evidence supports completion.",
  checkedAt: date,
  token: "opaque-preflight",
};

async function openReconciliationLocale(center: Locator) {
  await detailToggle(center, /^Language details and diagnostics$/).click();
  const arabicToggle = detailToggle(center, /^Arabic/);
  await arabicToggle.click();
  return arabicToggle.locator("..");
}

test("reconciles one activation status only after a fresh check and explicit confirmation", async ({ page }) => {
  const report = plan(language("ar", "Arabic"), language("fr", "French", { planToken: "ui-only" }));
  const heldCheck = holdResponse();
  const steps = [
    { call: checkPlan, response: report },
    { call: checkReconciliation, response: ready, wait: heldCheck.wait },
    {
      call: applyReconciliation("opaque-preflight"),
      response: { locale: "ar", state: "completed", reason: "Activation status recorded as complete.", checkedAt: date } as const,
    },
  ];
  const calls = await mockApi(page, steps);
  const posts: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "POST" && url.pathname.startsWith("/api/v1/admin/languages/")) {
      posts.push(url.pathname);
    }
  });
  const center = await openCenter(page);
  await expect(center.getByRole("button", { name: "Check activation status for reconciliation", exact: true })).toHaveCount(0);
  const arabic = await openReconciliationLocale(center);
  const check = arabic.getByRole("button", { name: "Check activation status for reconciliation", exact: true });
  const apply = arabic.getByRole("button", { name: "Reconcile activation status", exact: true });
  const sync = center.getByRole("button", { name: "Synchronize all languages", exact: true });
  await expect(sync).toBeEnabled();
  expect(calls).toEqual([checkPlan]);
  await expect(apply).toHaveCount(0);
  try {
    await check.evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
    await expect(arabic.getByRole("button", { name: "Checking activation status for reconciliation…" })).toBeDisabled();
    await expect.poll(() => [...calls]).toEqual([checkPlan, checkReconciliation]);
    await expect(apply).toHaveCount(0);
  } finally {
    heldCheck.release();
  }
  await expect(arabic.getByText(ready.reason, { exact: true })).toBeVisible();
  await expect(apply).toBeDisabled();
  const consent = arabic.getByRole("checkbox", { name: /updating only the activation status for Arabic/ });
  await consent.check();
  expect(posts).toEqual([]);
  await apply.evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(arabic.getByText("Activation status recorded as complete.", { exact: true })).toBeVisible();
  await expect(apply).toHaveCount(0);
  await expect(consent).toHaveCount(0);
  await expect(arabic).not.toContainText("opaque-preflight");
  await expect(arabic.getByRole("button", { name: "Check civic content coverage", exact: true })).toBeEnabled();
  const frenchToggle = detailToggle(center, /^French/);
  await frenchToggle.click();
  const french = frenchToggle.locator("..");
  await expect(french.getByRole("button", { name: "Check activation status for reconciliation", exact: true })).toBeVisible();
  await expect(french.getByRole("button", { name: "Reconcile activation status", exact: true })).toHaveCount(0);
  await expect(french).not.toContainText("Activation status recorded as complete.");
  await expect(sync).toBeEnabled();
  expect(calls).toEqual(steps.map(({ call }) => call));
  expect(posts).toEqual([reconciliationPath]);
});

test("clears stale or concurrent activation results and requires a fresh check and confirmation", async ({ page }) => {
  const report = plan(language("ar", "Arabic"));
  const gap = { locale: "ar", state: "gap", reason: "A current source is missing coverage.", checkedAt: date } as const;
  const concurrent = { locale: "ar", state: "concurrent", reason: "Evidence changed during reconciliation.", checkedAt: date } as const;
  const steps = [
    { call: checkPlan, response: report },
    { call: checkReconciliation, response: ready },
    { call: applyReconciliation("opaque-preflight"), response: concurrent },
    { call: checkReconciliation, response: { ...ready, token: "second-token" } },
    { call: applyReconciliation("second-token"), response: null, status: 409 },
    { call: checkReconciliation, response: gap },
  ];
  const calls = await mockApi(page, steps);
  const arabic = await openReconciliationLocale(await openCenter(page));
  const recheck = arabic.getByRole("button", { name: "Recheck activation status for reconciliation", exact: true });
  const apply = arabic.getByRole("button", { name: "Reconcile activation status", exact: true });
  const consent = arabic.getByRole("checkbox", { name: /updating only the activation status for Arabic/ });
  await arabic.getByRole("button", { name: "Check activation status for reconciliation", exact: true }).click();
  await consent.check();
  await apply.click();
  await expect(arabic.getByText(concurrent.reason, { exact: true })).toBeVisible();
  await expect(apply).toHaveCount(0);
  await recheck.click();
  await expect(arabic.getByText(concurrent.reason, { exact: true })).toHaveCount(0);
  await expect(consent).not.toBeChecked();
  await expect(apply).toBeDisabled();
  await consent.check();
  await apply.click();
  await expect(arabic.getByRole("alert")).toContainText("Run a fresh check before trying again.");
  await expect(apply).toHaveCount(0);
  await recheck.click();
  await expect(arabic.getByText(gap.reason, { exact: true })).toBeVisible();
  await expect(arabic.getByRole("alert")).toHaveCount(0);
  await expect(apply).toHaveCount(0);
  expect(calls).toEqual(steps.map(({ call }) => call));
});

const recoveryPath = "/api/v1/admin/languages/lang-ar/localization-recovery";
const recoveryCoverage = "/api/v1/admin/languages/lang-ar/content-localization-status";
const recoveryIdentity: LocalizationRecoveryIdentity = {
  owner: "plp", kind: "civic_media_editorial", sourceId: "media/1", version: "version/01",
  locale: "ar", schemaVersion: "schema/v2",
};
const ctIdentity: LocalizationRecoveryIdentity = {
  owner: "ct", kind: "blog_post", sourceId: "post/2", version: "version/02", locale: "ar",
};
const plpGap = {
  ...recoveryIdentity, state: "gap", reason: "missing_current_artifact", recoveryCandidate: true,
} as const;
const ctGap = { ...ctIdentity, state: "gap", reason: "needs_current_translation", recoveryCandidate: true } as const;
const measuredRecovery: LocalizationContentStatus = {
  locale: "ar", checkedAt: date, expiresAt: "2026-03-01T10:05:00Z", nextCursor: "another-page",
  activation: { status: "not_recorded", updatedAt: null, reconciliation: "requires_more_evidence" },
  owners: [],
  entries: [
    plpGap, ctGap,
    { ...ctGap, sourceId: "potential/1", state: "potential" },
    { ...ctGap, sourceId: "unversioned/1", version: null },
    { ...ctGap, sourceId: "unmarked/1", recoveryCandidate: undefined },
    { ...ctGap, sourceId: "old/1", state: "historical_failure" },
  ],
};
const recoveryOffer: LocalizationRecoveryPreview = {
  identity: recoveryIdentity, state: "ready", reason: "One current PLP artifact is missing.",
  token: "opaque-recovery-token", expiresAt: "2026-03-01T10:02:00Z",
  operations: ["build_presentation"], model: "test-gemini", estimatedRequests: 1, maxRequests: 1,
  maxRetries: 0, estimatedInputTokens: 123, maxOutputTokens: 456, maxRequestBytes: 48000,
  estimatedUsdMicros: 231, classification: "create_missing", pricingRevision: "pricing-rev-1",
  executionExpiresAt: "2026-03-01T10:15:00Z",
};
const queuedRecovery: LocalizationRecoveryRun = {
  id: "run/ar +1", identity: recoveryIdentity, state: "queued", reason: "Approved and queued.",
  requests: 0, maxRequests: 1, inputTokens: null, generatedTokens: null, estimatedUsdMicros: 231,
  observedUsdMicros: null, updatedAt: "2026-03-01T10:00:15Z",
};
const loadRecovery: ApiCall = { method: "GET", path: recoveryPath };
const fetchRecovery: ApiCall = { method: "GET", path: `${recoveryPath}/run%2Far%20%2B1` };
const previewRecovery = (identity: LocalizationRecoveryIdentity): ApiCall => ({
  method: "POST", path: `${recoveryPath}/preview`, body: identity,
});
const approveRecovery: ApiCall = {
  method: "POST", path: recoveryPath, body: { token: recoveryOffer.token },
};

async function openRecoveryDetails(arabic: Locator) {
  const toggle = detailToggle(arabic, /^CT\/PLP evidence and exact recovery details$/);
  await toggle.click();
  return toggle.locator("..");
}

test("approves one exact CT/PLP gap with bounded terms and refreshes the durable run by ID", async ({ page }) => {
  await page.clock.install({ time: new Date(date) });
  const report = plan(language("ar", "Arabic"));
  const running: LocalizationRecoveryRun = { ...queuedRecovery, state: "running", requests: 1, reason: "Request in progress." };
  const succeeded: LocalizationRecoveryRun = {
    ...running, state: "succeeded", reason: "Artifact created.", inputTokens: 114,
    generatedTokens: 222, observedUsdMicros: 0,
  };
  const steps = [
    { call: checkPlan, response: report },
    { call: { method: "GET", path: recoveryCoverage }, response: measuredRecovery },
    { call: previewRecovery(recoveryIdentity), response: recoveryOffer },
    { call: approveRecovery, response: queuedRecovery },
    { call: fetchRecovery, response: running },
    { call: fetchRecovery, response: succeeded },
  ];
  const calls = await mockApi(page, steps);
  const center = await openCenter(page);
  await expect(center.getByRole("button", { name: /Preview recovery|Refresh recovery activity/ })).toHaveCount(0);
  const arabic = await openReconciliationLocale(center);
  const recovery = await openRecoveryDetails(arabic);
  expect(calls).toEqual([checkPlan]);
  await arabic.getByRole("button", { name: "Check civic content coverage", exact: true }).click();
  await expect(recovery.getByRole("button", { name: /^Preview recovery for/ })).toHaveCount(2);
  await expect(recovery.getByText("potential/1", { exact: true })).toBeVisible();
  await expect(recovery.getByText("unversioned/1", { exact: true })).toBeVisible();
  await recovery.getByRole("button", { name: "Preview recovery for plp civic_media_editorial media/1", exact: true }).click();

  const approve = recovery.getByRole("button", { name: "Approve CT/PLP recovery" });
  const consent = recovery.getByRole("checkbox", { name: /I approve recovery for this one item/ });
  await expect(approve).toBeDisabled();
  await expect(recovery).toContainText("1 candidate · Ready for confirmation");
  await expect(recovery).toContainText("Classification: create_missing");
  await expect(recovery).toContainText("Confirmed gap: missing_current_artifact");
  await expect(recovery).toContainText("Operations: build_presentation · Model: test-gemini");
  await expect(recovery).toContainText("Estimated provider requests: 1 · Request limit: 1 · Retry attempts: 0");
  await expect(recovery).toContainText("Estimated input: 123 tokens · Estimated output: up to 456 tokens (limit)");
  await expect(recovery).toContainText("Request size limit: 48000 bytes");
  await expect(recovery).toContainText("Estimated cost: $0.000231 USD (not a billing total)");
  await expect(recovery).toContainText("Pricing revision: pricing-rev-1");
  await expect(recovery.locator(`time[datetime="${recoveryOffer.expiresAt}"]`)).toBeVisible();
  await expect(recovery.locator(`time[datetime="${recoveryOffer.executionExpiresAt}"]`)).toBeVisible();
  await expect(recovery).not.toContainText(recoveryOffer.token!);
  await consent.check();
  expect(calls).toEqual(steps.slice(0, 3).map(({ call }) => call));
  await approve.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await recovery.getByText("Recovery run history", { exact: true }).click();
  await expect(recovery.getByText("Queued", { exact: true })).toBeVisible();
  await expect(recovery).toContainText("Provider requests: 0 of 1 · Usage: unknown input tokens");
  await expect(recovery).toContainText("Observed usage cost: unknown");
  await expect(approve).toHaveCount(0);
  await expect(consent).toHaveCount(0);
  await expect(recovery.getByRole("button", { name: /^Preview recovery for/ })).toHaveCount(0);
  await expect(arabic).toContainText("Stale — last checked page 1");

  const refreshRun = recovery.getByRole("button", { name: `Refresh recovery run ${queuedRecovery.id}` });
  await page.clock.fastForward(30_000);
  expect(calls).toEqual(steps.slice(0, 4).map(({ call }) => call));
  await refreshRun.click();
  await expect(recovery.getByText("Running", { exact: true })).toBeVisible();
  await refreshRun.click();
  await expect(recovery.getByText("Succeeded", { exact: true })).toBeVisible();
  await expect(recovery).toContainText("Provider requests: 1 of 1 · Usage: 114 input tokens · 222 generated tokens");
  await expect(recovery).toContainText("Observed usage cost: $0.00 USD");
  expect(calls).toEqual(steps.map(({ call }) => call));
});

test("offers no approval for excluded, unavailable, mismatched, expired, or replaced evidence", async ({ page }) => {
  await page.clock.install({ time: new Date(date) });
  const report = plan(language("ar", "Arabic"));
  const ctPreview: LocalizationRecoveryPreview = {
    ...recoveryOffer, identity: ctIdentity, operations: ["translate_blog_post"],
    expiresAt: "2026-03-01T10:04:00Z",
  };
  const steps = [
    { call: checkPlan, response: report },
    { call: { method: "GET", path: recoveryCoverage }, response: measuredRecovery },
    { call: previewRecovery(recoveryIdentity), response: recoveryOffer },
    { call: previewRecovery(ctIdentity), response: { ...ctPreview, state: "excluded", reason: "Already queued." } as const },
    { call: previewRecovery(ctIdentity), response: { ...ctPreview, state: "unavailable", reason: "Pricing verification expired." } as const },
    { call: previewRecovery(ctIdentity), response: recoveryOffer },
    { call: previewRecovery(recoveryIdentity), response: recoveryOffer },
    { call: previewRecovery(ctIdentity), response: ctPreview },
    { call: { method: "GET", path: `${recoveryCoverage}?cursor=another-page` }, response: { ...measuredRecovery, entries: [], nextCursor: null } },
  ];
  const calls = await mockApi(page, steps);
  const arabic = await openReconciliationLocale(await openCenter(page));
  const recovery = await openRecoveryDetails(arabic);
  await arabic.getByRole("button", { name: "Check civic content coverage", exact: true }).click();
  const plp = recovery.getByRole("button", { name: "Preview recovery for plp civic_media_editorial media/1", exact: true });
  const ct = recovery.getByRole("button", { name: "Preview recovery for ct blog_post post/2", exact: true });
  const consent = recovery.getByRole("checkbox", { name: /I approve recovery for this one item/ });
  const approve = recovery.getByRole("button", { name: "Approve CT/PLP recovery" });
  await plp.click();
  await consent.check();
  await ct.click();
  await expect(recovery).toContainText("0 candidates · Excluded from recovery. Already queued.");
  await expect(approve).toHaveCount(0);
  await ct.click();
  await expect(recovery).toContainText("0 candidates · Recovery unavailable. Pricing verification expired.");
  await expect(approve).toHaveCount(0);
  await ct.click();
  await expect(recovery.getByRole("alert")).toContainText("Could not verify recovery terms");
  await expect(approve).toHaveCount(0);
  await plp.click();
  await expect(consent).not.toBeChecked();
  await consent.check();
  await page.clock.fastForward(120_000);
  await expect(recovery).toContainText("0 candidates · Preview expired");
  await expect(approve).toHaveCount(0);
  await ct.click();
  await expect(consent).not.toBeChecked();
  await consent.check();
  await arabic.getByRole("button", { name: "Next civic content page" }).click();
  await expect(recovery).toContainText("No item details on this page.");
  await expect(approve).toHaveCount(0);
  await expect(recovery.getByText("CT/PLP recovery preview", { exact: true })).toHaveCount(0);
  expect(calls).toEqual(steps.map(({ call }) => call));
});

test("does not replay an unconfirmed approval and manually recovers run history", async ({ page }) => {
  await page.clock.install({ time: new Date(date) });
  const report = plan(language("ar", "Arabic"));
  const steps = [
    { call: checkPlan, response: report },
    { call: { method: "GET", path: recoveryCoverage }, response: measuredRecovery },
    { call: previewRecovery(recoveryIdentity), response: recoveryOffer },
    { call: approveRecovery, response: null },
    { call: checkPlan, response: report },
    { call: loadRecovery, response: [
      { ...queuedRecovery, state: "uncertain", reason: "No confirmed provider response.", requests: 1 },
      { ...queuedRecovery, id: "run-2", state: "failed", reason: "Provider unavailable." },
      { ...queuedRecovery, id: "run-3", state: "skipped", reason: "Already current." },
    ] as const },
  ];
  const calls = await mockApi(page, steps);
  const arabic = await openReconciliationLocale(await openCenter(page));
  const recovery = await openRecoveryDetails(arabic);
  await arabic.getByRole("button", { name: "Check civic content coverage", exact: true }).click();
  await recovery.getByRole("button", { name: "Preview recovery for plp civic_media_editorial media/1", exact: true }).click();
  await recovery.getByRole("checkbox", { name: /I approve recovery for this one item/ }).check();
  await recovery.getByRole("button", { name: "Approve CT/PLP recovery" }).click();
  await expect(recovery.getByRole("alert")).toContainText("Could not confirm whether recovery was queued");
  await expect(recovery.getByRole("button", { name: "Approve CT/PLP recovery" })).toHaveCount(0);
  await expect(recovery.getByRole("button", { name: /^Preview recovery for/ })).toHaveCount(0);
  expect(calls).toEqual(steps.slice(0, 4).map(({ call }) => call));

  const reloaded = await openRecoveryDetails(await openReconciliationLocale(await openCenter(page)));
  expect(calls).toEqual(steps.slice(0, 5).map(({ call }) => call));
  await reloaded.getByRole("button", { name: "Refresh recovery activity", exact: true }).click();
  await reloaded.getByText("Recovery run history", { exact: true }).click();
  for (const state of ["Uncertain", "Failed", "Skipped"]) {
    await expect(reloaded.getByText(state, { exact: true })).toBeVisible();
  }
  await expect(reloaded).toContainText("No confirmed provider response");
  expect(calls).toEqual(steps.map(({ call }) => call));
});

test("keeps Gemini pricing in advanced settings and refreshes the offer only after verified pricing is saved", async ({ page }) => {
  const report = { ...plan(language("es", "Spanish")), geminiPreparation: geminiOffer("old-pricing") };
  const pricing = {
    status: "current", revision: "fixture-revision",
    policy: {
      model: "gemini-3.5-flash-lite", inputMicrosPerMillion: 300_000, generatedMicrosPerMillion: 2_500_000,
      sourceUrl: "https://ai.google.dev/gemini-api/docs/pricing", verifiedOn: "2026-12-24", verifyBy: "2027-01-01",
    },
  };
  const { model, ...oldFields } = pricing.policy;
  const nextFields = { ...oldFields, inputMicrosPerMillion: 350_000, verifiedOn: "2027-01-01", verifyBy: "2027-02-01" };
  const newReport = { ...report, geminiPreparation: geminiOffer("fresh-pricing") };
  const steps = [
    { call: checkPlan, response: report },
    { call: { method: "GET", path: pricingPath }, response: pricing },
    {
      call: { method: "PUT", path: pricingPath, body: {
        ...nextFields, revision: pricing.revision, confirmedVerification: true,
      } },
      response: { ...pricing, revision: "next-revision", policy: { model, ...nextFields } },
    },
    { call: checkPlan, response: newReport },
  ];
  const calls = await mockApi(page, steps);
  const center = await openCenter(page);
  const offerConsent = center.getByRole("checkbox", { name: /I consent to send the English source UI text/ });
  await offerConsent.check();
  expect(calls).toEqual([checkPlan]);
  await page.getByRole("tab", { name: "Advanced Localization Tools" }).click();
  const settings = page.locator("#gemini-pricing");
  await expect(settings).toHaveJSProperty("open", false);
  await settings.locator("summary").click();
  await settings.getByRole("button", { name: "Load Gemini pricing" }).click();
  const input = settings.getByLabel("Input (USD per million tokens)");
  await expect(input).toHaveValue("0.3");
  await input.fill("0.35");
  await settings.getByLabel("Pricing verified on (UTC)").fill(nextFields.verifiedOn);
  await settings.getByLabel("Next verification deadline (00:00 UTC)").fill(nextFields.verifyBy);
  const save = settings.getByRole("button", { name: "Save Gemini pricing" });
  await expect(save).toBeDisabled();
  await settings.getByRole("checkbox", { name: /I checked the official Gemini source/ }).check();
  await save.click();
  await expect(settings.getByRole("status")).toContainText("Pricing saved");
  await expect.poll(() => [...calls]).toEqual(steps.map(({ call }) => call));
  await page.getByRole("tab", { name: "Localization Center" }).click();
  await expect(offerConsent).not.toBeChecked();
  await expect(center.getByRole("button", { name: "Prepare with Gemini" })).toBeDisabled();
});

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
  const oldSummary = center.getByText("1 missing · 0 outdated · 0 invalid · 1 ready to publish", { exact: true });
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
  await expect(center.getByText("0 missing · 0 outdated · 0 invalid · 0 ready to publish", { exact: true })).toBeVisible();
  await expect(center.getByText("2 historical unverified translations are preserved. They are not missing or outdated.", { exact: true })).toBeVisible();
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
      counts: { ready, confirm, replace: 0, packaged: 0, languageNeutral: 0, needsPreparation: 0, blocked: 0, historical: 1 },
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
  const history = detailToggle(center, /^Completed review history$/);
  const historical = detailToggle(center, /^Historical labels/);

  await expect(panel.getByText(/0 ready to synchronize · 1 to review for confirmation.*1 historical/).first()).toBeVisible();
  await expect(panel.getByRole("button")).toHaveCount(0);
  await expect(evidence).toBeHidden();
  await detailToggle(panel, /^Technical evidence$/).click();
  await expect(evidence).toBeVisible();
  await history.click();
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
  await history.click();
  await expect(batchToggle).toContainText("Completed");
  await expect(historical).toHaveText("Historical labels · 1 entry · Completed");
  await expect(center.getByText("0 inserted · 1 confirmed · 0 replaced.", { exact: true })).toBeVisible();
  expect(calls).toEqual(expectedCalls);
});

test("requires explicit estimated consent, trusts refreshed Gemini status, and leaves ICU drafts for review", async ({ page }) => {
  const ready = plan(language("de", "German", { planToken: "de-ready" }));
  const refresh = holdResponse();
  const result = {
    completed: 1,
    attempts: 2,
    reservedMicros: 15_040,
    costMode: "estimated-allowance" as const,
    reportedUsage: null,
    actualCostMicros: null,
  };
  const completed: LocalizationSynchronizationPlan = {
    ...ready,
    geminiPreparation: { status: "complete", result },
    reviewBatches: [{
      id: "gemini-review",
      title: "Gemini-generated drafts",
      evidenceDigest: "generated-evidence",
      state: "review",
      reviewToken: "review-only",
      approvedAt: null,
      entries: [{
        locale: "ar",
        path: "workspace.messages",
        operation: "insert",
        source: "{count, plural, one {One message} other {# messages}}",
        expectedTarget: null,
        target: "{count, plural, one {رسالة واحدة} other {# رسائل}}",
        sourceFingerprint: "source-id",
        targetFingerprint: "target-id",
        validation: "passed",
        state: "review",
        reason: null,
      }],
    }],
  };
  const preparation: LocalizationGeminiPreparation = {
    status: "idle",
    offer: {
      ...geminiOffer("offer-1").offer!,
      costMode: "estimated-allowance", model: "gemini-3.5-flash-lite",
      maxCostMicros: 50_000, modeledMaxCostMicros: 30_080, maxAttempts: 4, maxCountRequests: 4,
      inputTokenLimit: 8_000, outputTokenLimit: 2_048, thinkingTokenLimit: 2_048,
    },
  };
  const steps = [
    { call: checkPlan, response: { ...ready, geminiPreparation: preparation } },
    { call: prepare("offer-1", true), response: { state: "complete" } },
    {
      call: checkPlan,
      response: { ...ready, geminiPreparation: { status: "running" as const, result } },
      wait: refresh.wait,
    },
    { call: checkPlan, response: completed },
    { call: checkPlan, response: completed },
  ];
  const expectedCalls = steps.map(({ call }) => call);
  const calls = await mockApi(page, steps);
  const center = await openCenter(page);
  const panel = center.getByRole("region", { name: "Gemini preparation" });
  const consent = panel.getByRole("checkbox", { name: /I consent to send the English source UI text/ });
  const start = panel.getByRole("button", { name: "Prepare with Gemini" });
  const check = center.getByRole("button", { name: "Check synchronization status", exact: true });
  const sync = center.getByRole("button", { name: "Synchronize all languages", exact: true });
  const diagnostics = detailToggle(center, /^Language details and diagnostics$/).locator("..");

  await expect(panel.getByText(/Estimated cost for all allowed attempts: up to \$0\.03008 USD/)).toBeVisible();
  await expect(panel.getByText("This is not a billing cap.")).toBeVisible();
  await expect(consent).toHaveAccessibleName(/actual billing may exceed it/);
  await expect(detailToggle(panel, /^Token limits and pricing$/).locator("..")).toHaveJSProperty("open", false);
  await expect(diagnostics).toHaveJSProperty("open", false);
  await expect(sync).toHaveClass(/hu-button--primary/);
  await expect(sync).toBeEnabled();
  await expect(start).toBeDisabled();
  await consent.check();
  await expect(start).toBeEnabled();
  expect(calls).toEqual(expectedCalls.slice(0, 1));

  try {
    await start.evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
    await expect.poll(() => [...calls]).toEqual(expectedCalls.slice(0, 3));
    await expect(panel.getByRole("status")).toContainText("refreshing its status");
    await expect(panel.getByRole("status")).not.toContainText("completed");
    await expect(sync).toBeDisabled();
    await expect(check).toBeDisabled();
  } finally {
    refresh.release();
  }
  await expect(panel.getByRole("status")).toContainText("Gemini preparation is running");
  await expect(start).toHaveCount(0);
  const accounting = detailToggle(panel, /^Preparation accounting$/);
  await expect(accounting.locator("..")).toHaveJSProperty("open", false);
  await accounting.click();
  await expect(panel.getByText(/Actual cost: unknown. Provider-reported token usage: unknown/)).toBeVisible();

  await check.click();
  await expect(panel.getByRole("status")).toHaveText("Gemini preparation completed.");
  await expect(start).toHaveCount(0);
  const review = detailToggle(center, /^Gemini-generated drafts/);
  await expect(review).toHaveText("Gemini-generated drafts · 1 entry · Needs review");
  await expect(review.locator("..")).toHaveJSProperty("open", false);
  await review.click();
  await expect(review.locator("..").getByText(/representative counts and the target locale’s plural categories/)).toBeVisible();
  await expect(review.locator("..").getByRole("button", { name: "Approve entire review group" })).toBeDisabled();
  await expect(sync).toBeEnabled();

  await page.reload();
  await expect(panel.getByRole("status")).toHaveText("Gemini preparation completed.");
  await expect(review).toContainText("Needs review");
  expect(calls).toEqual(expectedCalls);
});

test("invalidates old Gemini consent and blocks stale offers until status can be refreshed", async ({ page }) => {
  const report = plan(language("ar", "Arabic"));
  const steps = [
    { call: checkPlan, response: { ...report, geminiPreparation: geminiOffer("offer-1") } },
    { call: checkPlan, response: { ...report, geminiPreparation: geminiOffer("offer-2") } },
    { call: prepare("offer-2"), response: null },
    { call: checkPlan, response: null },
    { call: checkPlan, response: { ...report, geminiPreparation: { status: "uncertain" as const } } },
  ];
  const expectedCalls = steps.map(({ call }) => call);
  const calls = await mockApi(page, steps);
  const center = await openCenter(page);
  const panel = center.getByRole("region", { name: "Gemini preparation" });
  const consent = panel.getByRole("checkbox");
  const start = panel.getByRole("button", { name: "Prepare with Gemini" });
  const check = center.getByRole("button", { name: "Check synchronization status", exact: true });

  await consent.check();
  await expect(start).toBeEnabled();
  await check.click();
  await expect.poll(() => [...calls]).toEqual(expectedCalls.slice(0, 2));
  await expect(consent).toBeEnabled();
  await expect(consent).not.toBeChecked();
  await expect(start).toBeDisabled();
  await consent.check();
  await start.click();
  const warning = center.getByRole("alert").filter({ hasText: "Could not verify Gemini preparation" });
  await expect(warning).toBeVisible();
  await expect(consent).toBeDisabled();
  await expect(start).toBeDisabled();
  await expect(panel.getByRole("status")).not.toContainText("completed");

  await check.click();
  await expect(panel.getByRole("status")).toContainText("outcome of Gemini preparation is uncertain");
  await detailToggle(panel, /^Preparation accounting$/).click();
  await expect(panel.getByText(/Actual cost: unknown/)).toBeVisible();
  await expect(start).toHaveCount(0);
  await expect(warning).toHaveCount(0);
  expect(calls).toEqual(expectedCalls);
});

test("does not mistake the prior Gemini run for a new run after a lost response", async ({ page }) => {
  const report: LocalizationSynchronizationPlan = {
    ...plan(language("ar", "Arabic")),
    geminiPreparation: { ...geminiOffer("still-available"), status: "complete" },
  };
  const steps = [
    { call: checkPlan, response: report },
    { call: prepare("still-available"), response: null },
    { call: checkPlan, response: report },
  ];
  const calls = await mockApi(page, steps);
  const center = await openCenter(page);
  const panel = center.getByRole("region", { name: "Gemini preparation" });
  const consent = panel.getByRole("checkbox");
  const start = panel.getByRole("button", { name: "Prepare with Gemini" });
  await consent.check();
  await start.click();
  await expect(center.getByText("The latest report did not confirm that Gemini preparation started.")).toBeVisible();
  await expect(panel.getByRole("status")).toHaveText("Gemini preparation completed.");
  await expect(consent).not.toBeChecked();
  await expect(start).toBeDisabled();
  expect(calls).toEqual(steps.map(({ call }) => call));
});
