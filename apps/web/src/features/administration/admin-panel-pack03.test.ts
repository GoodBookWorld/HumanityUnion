import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ADMIN_PANEL_SECTIONS,
  ADMIN_VIEWS_SECTIONS,
  resolveAdminPanelSectionId,
  resolveAdminViewsSectionId,
} from "./admin-panel-sections";
import { isAdminAccountRole } from "./is-admin-role";

const webSrc = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function read(relativePath: string): string {
  return readFileSync(path.resolve(webSrc, relativePath), "utf8");
}

describe("Admin Panel Pack 03 — Views & Participant directory", () => {
  it("Views appears in canonical Admin navigation after Overview", () => {
    const labels = ADMIN_PANEL_SECTIONS.map((section) => section.label);
    assert.deepEqual(labels.slice(0, 3), ["Overview", "Views", "Participants"]);
    const initiativesIndex = labels.indexOf("Initiatives");
    assert.equal(labels[initiativesIndex + 1], "Public Choice");
    assert.equal(labels[initiativesIndex + 2], "Publishing");
    assert.equal(resolveAdminPanelSectionId("/admin/views"), "views");
    assert.equal(resolveAdminPanelSectionId("/admin/views/insights"), "views");
    assert.equal(resolveAdminPanelSectionId("/admin/public-choice"), "public-choice");
  });

  it("Views secondary navigation has Traffic, Insights, Civic Activity, Subscribers, and AI Assistant", () => {
    assert.deepEqual(
      ADMIN_VIEWS_SECTIONS.map((section) => section.label),
      ["Traffic", "Insights", "Civic Activity", "Subscribers", "AI Assistant"],
    );
    assert.equal(resolveAdminViewsSectionId("/admin/views"), "traffic");
    assert.equal(resolveAdminViewsSectionId("/admin/views/insights"), "insights");
    assert.equal(resolveAdminViewsSectionId("/admin/views/civic-activity"), "civic-activity");
    assert.equal(resolveAdminViewsSectionId("/admin/views/subscribers"), "subscribers");
    assert.equal(resolveAdminViewsSectionId("/admin/views/assistant"), "assistant");

    const nav = read("features/administration/components/AdminViewsNavigation.tsx");
    assert.match(nav, /ADMIN_VIEWS_SECTIONS/);
    assert.match(
      read("features/administration/components/admin-views-navigation.css"),
      /overflow-x:\s*auto/,
    );
  });

  it("Views routes enforce AdminAccessGate", () => {
    for (const relative of [
      "app/admin/views/page.tsx",
      "app/admin/views/insights/page.tsx",
      "app/admin/views/civic-activity/page.tsx",
      "app/admin/views/subscribers/page.tsx",
      "app/admin/views/assistant/page.tsx",
    ]) {
      assert.match(read(relative), /AdminAccessGate/);
    }
  });

  it("unsupported analytics metrics never invent values", () => {
    const traffic = read("features/administration/components/AdminViewsTrafficSection.tsx");
    // Pack 11C — Traffic uses live first-party analytics (no CapabilityGap placeholders).
    assert.match(traffic, /fetchAdminTrafficReport/);
    assert.match(traffic, /Analytics unavailable/);
    assert.doesNotMatch(traffic, /fakeViews|sampleTraffic/i);
    assert.doesNotMatch(traffic, /AdminCapabilityGap/);

    const subscribers = read(
      "features/administration/components/AdminViewsSubscribersSection.tsx",
    );
    // Pack 21C — live Subscribers directory replaced CapabilityGap placeholders.
    assert.doesNotMatch(subscribers, /AdminCapabilityGap/);
    assert.match(subscribers, /listAdminBlogSubscribers/);
    assert.match(subscribers, /Subscriber is not Participant/i);
    assert.match(subscribers, /Subscriber is not Member/i);

    // AdminCapabilityGap remains a legitimate shared component for other Admin gaps.
    assert.match(
      read("features/administration/components/AdminCapabilityGap.tsx"),
      /Not collected yet/,
    );
  });

  it("Insights uses Pack 11D historical API and does not invent traffic", () => {
    const insights = read("features/administration/components/AdminViewsInsightsSection.tsx");
    assert.doesNotMatch(insights, /Operational totals|PublicStatisticsGrid|ADMIN_OVERVIEW/);
    assert.match(insights, /fetchAdminTrafficInsights/);
    assert.match(insights, /Analytics unavailable/);
    assert.doesNotMatch(insights, /AdminCapabilityGap/);
    assert.doesNotMatch(insights, /wordpress|ga4|posthog|fakeViews|sampleTraffic/i);
  });

  it("Participant directory UI uses admin API with pagination and filters", () => {
    const section = read("features/administration/components/AdminParticipantsSection.tsx");
    assert.match(section, /listAdminParticipants/);
    assert.match(section, /admin-participants-table/);
    assert.match(section, /Previous/);
    assert.match(section, /Next/);
    assert.match(section, /membershipStatus/);
    assert.match(section, /adminParticipantPublicProfilePath/);
    assert.match(section, /View profile/);
    assert.match(section, /Clear selection/);
    assert.match(section, /Select all participants on this page/);
    assert.match(section, /Account status/);
    assert.match(section, /Email verification/);
    assert.match(section, /emailVerificationStatus/);
    assert.match(section, /Review \/ Restore/);
    assert.match(section, /View Order/);
    assert.match(section, /Each successful suspension sends the existing review email/);
    assert.match(section, /Each successful restore sends the existing notification email/);
    assert.doesNotMatch(section, /passwordHash|refreshToken|accessToken|reviewToken/);
    assert.doesNotMatch(section, /Change role|Reset password|Edit identity/);
    assert.doesNotMatch(section, /\/member\/\$\{encodeURIComponent\(row\.uniqueName\)\}/);

    const selection = read("features/administration/participant-directory-selection.ts");
    assert.match(selection, /PARTICIPANT_SELECTION_CAP = 25/);
    assert.match(selection, /selectAllParticipantsOnPage/);
    assert.match(selection, /blockedDuplicate/);

    const api = read("features/administration/admin-participant-directory-api.ts");
    assert.match(api, /\/api\/v1\/admin\/participants/);
    assert.match(api, /public-profile/);
  });

  it("isAdminAccountRole remains canonical for client gates", () => {
    assert.equal(isAdminAccountRole("admin"), true);
    assert.equal(isAdminAccountRole("member"), false);
  });
});
