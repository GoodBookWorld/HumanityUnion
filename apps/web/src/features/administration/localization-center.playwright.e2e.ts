import { expect, test } from "@playwright/test";
import type {
  LocalizationLanguagePlan,
  LocalizationPreparedPublicationResult,
  LocalizationSynchronizationPlan,
} from "@hu/types";

const baseUrl = process.env.LOCALIZATION_CENTER_E2E_BASE_URL;
if (baseUrl && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseUrl).hostname)) {
  throw new Error("Localization Center browser checks require a local WEB origin.");
}
test.skip(!baseUrl, "Run against a local WEB build with LOCALIZATION_CENTER_E2E_BASE_URL set.");
test.use({ channel: process.env.LOCALIZATION_CENTER_E2E_BROWSER_CHANNEL });

const path = "/api/v1/admin/languages/localization-synchronization-plan";
const date = "2026-03-01T10:00:00Z";
const result: LocalizationPreparedPublicationResult = {
  locale: "ar",
  publishedKeyCount: 1,
  previousRevision: 7,
  publishedRevision: 8,
  publishedAt: date,
  reviewCount: 2,
  translationProviderCalls: 0,
};

function language(locale: string, englishName: string, published = false): LocalizationLanguagePlan {
  return {
    languageId: `lang-${locale}`,
    locale,
    englishName,
    health: "attention",
    catalog: {
      publication: "published",
      packaged: "available",
      publishedRevision: published ? 8 : 7,
      publishedUpdatedAt: date,
      counts: {
        required: 10,
        current: published ? 5 : 4,
        missing: published ? 1 : 2,
        stale: 1,
        unverified: 3,
        invalid: 0,
        packagedCandidates: 1,
        readyToPublish: published ? 0 : 1,
      },
      preparedPublication: {
        evidenceRevision: "evidence-1",
        eligibleCount: published ? 0 : 1,
        reviewCount: 2,
        alreadyPublishedCount: published ? 1 : 0,
        totalKeyCount: 3,
        blockers: [],
        planToken: published ? null : `${locale}-token`,
        translationProviderCalls: 0,
      },
    },
    activation: { status: "not_recorded", updatedAt: null, lastRecordedContentWork: null },
    searchEnabled: true,
    content: { status: "not_checked", coverage: [] },
    issues: [],
  };
}

test("publishes one locale once, preserves the result when refresh fails, and recovers on recheck", async ({ page }) => {
  let published = false;
  let failRefresh = false;
  let releasePost!: () => void;
  const pendingPost = new Promise<void>((resolve) => { releasePost = resolve; });
  const posts: { path: string; body: unknown }[] = [];

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = {
      "access-control-allow-origin": new URL(baseUrl!).origin,
      "access-control-allow-credentials": "true",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type",
    };
    const reply = (data: unknown, status = 200) =>
      route.fulfill({ status, headers, json: { success: status < 400, data } });
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    switch (url.pathname) {
      case "/api/v1/auth/me":
        return reply({ role: "admin", emailVerified: true });
      case "/api/v1/admin/languages":
        return reply({ languages: [] });
      case path: {
        if (failRefresh && !url.searchParams.has("contentLanguageId")) return reply(null, 503);
        const plan: LocalizationSynchronizationPlan = {
          checkedAt: date,
          health: "attention",
          source: { basis: "api_packaged_english", revision: "source-1", scope: "public_and_participant" },
          parity: { checkout: "unavailable", deployment: "unverified" },
          languages: [language("ar", "Arabic", published), language("fr", "French")],
        };
        return reply(plan);
      }
      case `${path}/lang-ar/publish-prepared`:
        posts.push({ path: url.pathname, body: request.postDataJSON() });
        await pendingPost;
        published = true;
        failRefresh = true;
        return reply(result);
      default:
        return reply(null, 404);
    }
  });

  await page.goto(`${baseUrl}/admin/languages`);
  const center = page.getByRole("region", { name: "Localization Center" });
  const publishArabic = center.getByRole("button", { name: "Publish prepared translations for Arabic" });
  const publishFrench = center.getByRole("button", { name: "Publish prepared translations for French" });
  await expect(center.locator("summary").filter({ hasText: "Arabic" })).toBeVisible();
  await expect(publishArabic).toHaveCount(0);
  const arabic = center.locator("details").filter({ hasText: "Arabic" });
  await arabic.locator("summary").click();
  await center.locator("summary").filter({ hasText: "French" }).click();
  await expect(publishArabic).toBeEnabled();
  try {
    await publishArabic.evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
    await expect.poll(() => posts.length).toBe(1);
    await expect(publishFrench).toBeDisabled();
    await expect(center.getByRole("button", { name: "Check synchronization status" })).toBeDisabled();
  } finally {
    releasePost();
  }
  const success = center.getByRole("status").filter({ hasText: "Published 1 prepared translation" });
  await expect(success).toContainText("Revision 7 → 8");
  await expect(success).toContainText("2 pilot keys still need review");
  const warning = center.getByRole("alert");
  await expect(warning).toContainText("report could not be refreshed");
  await expect(arabic).toContainText("Revision 7");
  await expect(publishArabic).toHaveCount(0);
  await expect(publishFrench).toBeDisabled();
  await arabic.getByRole("button", { name: "Check civic content coverage" }).click();
  await expect(warning).toContainText("may be out of date");

  failRefresh = false;
  await center.getByRole("button", { name: "Check synchronization status" }).click();
  await expect(warning).toHaveCount(0);
  await expect(success).toBeVisible();
  await expect(arabic).toContainText("Revision 8");
  await expect(arabic).toContainText("Pilot batch (3 keys): 0 eligible to publish, 2 need review, 1 already published");
  await expect(publishArabic).toHaveCount(0);
  await expect(publishFrench).toBeEnabled();
  expect(posts).toEqual([{ path: `${path}/lang-ar/publish-prepared`, body: { planToken: "ar-token" } }]);
});
