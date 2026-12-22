import { expect, test, type Page } from "@playwright/test";
import type { CivicSearchResult, DirectConversationDetail, InitiativeLifecycleSearchGroup } from "@hu/types";

const baseUrl = process.env.UI_HYGIENE_E2E_BASE_URL;
const date = "2026-03-01T12:00:00Z";
const authoredTitle = "[QA] Our actual garden initiative";

if (baseUrl && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseUrl).hostname)) {
  throw new Error("UI hygiene browser checks require a local WEB origin.");
}
test.skip(!baseUrl, "Run against a local WEB build with UI_HYGIENE_E2E_BASE_URL set.");

async function mockApi(
  page: Page,
  reply: (url: URL) => { data?: unknown; status?: number },
) {
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const { data = {}, status = 200 } = reply(url);
    await route.fulfill({
      status,
      json: { success: status < 400, data, message: status >= 400 ? "Internal fixture diagnostic" : "" },
      headers: {
        "access-control-allow-origin": new URL(baseUrl!).origin,
        "access-control-allow-credentials": "true",
      },
    });
  });
}

test("Home distinguishes unavailable and empty activity and never pads real results with demo cards", async ({ page }) => {
  let state: "unavailable" | "empty" | "live" = "unavailable";
  await mockApi(page, ({ pathname }) => {
    if (pathname === "/api/v1/public/projections/world-initiatives") {
      return state === "unavailable" ? { status: 503 } : {
        data: { initiatives: state === "empty" ? [] : [{
          initiativeId: "garden",
          title: authoredTitle,
          summary: "[Draft] Notes from the garden.",
          publicInitiativeHref: "/initiatives/public/garden",
          explanation: "Public initiative",
        }] },
      };
    }
    if (pathname === "/api/v1/public/search") {
      return state === "unavailable" ? { status: 503 } : {
        data: { results: state === "empty" ? [] : [{
          entityType: "public_impact", entityId: "impact", title: "Actual garden impact",
          summary: "[QA] Measured outcomes", status: "verified", publicUrl: "/public-impact/impact",
        }] },
      };
    }
    return { status: 404 };
  });

  const initiatives = page.locator("#public-home-initiatives");
  const impact = page.locator("#public-home-impact");
  await page.goto(baseUrl!);
  await expect(initiatives.getByRole("status")).toContainText("couldn't load published world initiatives");
  await expect(impact.getByRole("status")).toHaveText("Temporarily Unavailable");

  state = "empty";
  await page.reload();
  await expect(initiatives.getByRole("status")).toHaveText("No world initiatives have been published yet.");
  await expect(impact.getByRole("status")).toContainText("Documented outcomes will appear here");

  state = "live";
  await page.reload();
  await expect(initiatives.getByText(authoredTitle, { exact: true })).toBeVisible();
  await expect(impact.getByRole("heading", { name: "Actual garden impact" })).toBeVisible();
  await expect(impact.getByText("Verified", { exact: true })).toBeVisible();
  for (const section of [initiatives, impact]) {
    await expect(section.locator(".public-initiative-mini-card--placeholder, .public-home-v2__record-card--placeholder")).toHaveCount(0);
  }
});

test("search localizes grouped and flat status labels while sending the original filter code", async ({ page }) => {
  const decision: CivicSearchResult = {
    entityType: "collective_decision", entityId: "decision", title: "Garden proposal",
    summary: "A proposal in [Draft] form", publicUrl: "/collective-decisions/public/decision",
    status: "opened", updatedAt: date, matchedFields: [], explanation: "",
  };
  const group: InitiativeLifecycleSearchGroup = {
    kind: "initiative_group", initiativeId: "garden", title: authoredTitle,
    summary: "Local work continues", status: "projected", latestActivityAt: date,
    stages: [{
      label: "Collective Decision", stageId: "collective_decision",
      records: [decision], matched: false, matchedRecordCount: 0,
    }],
    totalChildRecordCount: 1, matchedChildRecordCount: 0,
  };
  const request = page.waitForRequest((req) => new URL(req.url()).searchParams.get("status") === "projected" && req.url().includes("/api/v1/public/search"));
  await mockApi(page, ({ pathname }) => pathname === "/api/v1/public/search" ? {
    data: {
      displayResults: [group, { kind: "standalone", result: decision }, {
        kind: "standalone", result: { ...decision, entityId: "future", title: "Future record", status: "future_internal_status" },
      }],
      totalDisplayResults: 3, total: 3, offset: 0, limit: 20,
    },
  } : { status: 404 });
  await page.goto(`${baseUrl}/search?status=projected`);
  await request;
  await expect(page.locator(".global-search-page__filter-summary")).toContainText("Projected");
  await expect(page.locator(".initiative-timeline-group__meta")).toContainText("Projected");
  await expect(page.locator(".global-search-page__meta").first()).toContainText("Opened");
  await expect(page.locator(".global-search-page__results")).not.toContainText("future_internal_status");
  await page.getByRole("button", { name: /Collective Decision/ }).click();
  await expect(page.locator(".initiative-timeline-group__record-meta")).toContainText("Opened");
  await expect(page.locator(".initiative-timeline-group").getByText(decision.summary)).toBeVisible();
});

test("direct-message history and file attachment stay available with no call, video or voice controls", async ({ page }) => {
  const conversationId = "garden-conversation";
  const message = "[QA] The garden meeting is tomorrow.";
  const detail: DirectConversationDetail = {
    conversationId, otherParticipant: { participantId: "other", displayName: "Garden participant" },
    messages: [{
      messageId: "message", conversationId, senderParticipantId: "other", text: message,
      createdAt: date, isOwnMessage: false,
    }],
    hasMoreOlderMessages: false,
  };
  await mockApi(page, ({ pathname }) => {
    if (pathname.endsWith(`/conversations/${conversationId}`)) return { data: detail };
    if (pathname.endsWith(`/conversations/${conversationId}/read`)) return {};
    if (pathname === "/api/v1/auth/me") return { data: { role: "participant", emailVerified: true } };
    if (/\/allies(?:\/|$)|\/active-allies(?:\/|$)/.test(pathname)) return { data: { items: [], alliesCount: 0 } };
    return { status: 404 };
  });
  await page.goto(`${baseUrl}/workspace/messages/${conversationId}`);
  await expect(page.getByText(message, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Attach a file" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Call|Video|Voice messages)$/i, includeHidden: true })).toHaveCount(0);
  await expect(page.locator('img[src*="/messenger/call.svg"], img[src*="/messenger/camera.svg"], img[src*="/messenger/microphone.svg"]')).toHaveCount(0);
});
