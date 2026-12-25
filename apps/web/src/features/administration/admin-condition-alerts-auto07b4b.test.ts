/**
 * HU-LOCALIZATION-AUTO-07B.4B — SEO view addressing and Admin condition hrefs.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { resolveAdminSeoView } from "./admin-seo-console-model";
import {
  isSafeAdminConditionHref,
  resolveAdminNotificationHref,
} from "./admin-notification-labels";
import { readWebSeoConditionEvidence } from "../../lib/seo/web-seo-condition-evidence";

const webSrc = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function read(relativeFromWebSrc: string): string {
  return readFileSync(path.join(webSrc, relativeFromWebSrc), "utf8");
}

describe("AUTO-07B.4B Admin SEO navigation and trusted evidence", () => {
  it("allows only the approved Search, SEO, and memory destinations", () => {
    assert.equal(isSafeAdminConditionHref("/admin/seo?view=search-performance"), true);
    assert.equal(isSafeAdminConditionHref("/admin/seo?view=diagnostics"), true);
    assert.equal(isSafeAdminConditionHref("/admin/diagnostics#web-memory-critical-loads"), true);
    assert.equal(isSafeAdminConditionHref("/admin/seo"), false);
    assert.equal(isSafeAdminConditionHref("/admin/seo?view=pages"), false);
    assert.equal(
      resolveAdminNotificationHref({
        type: "admin_condition",
        targetHref: "https://evil.example/admin/seo?view=search-performance",
      }),
      null,
    );
    assert.equal(
      resolveAdminNotificationHref({
        type: "admin_condition",
        targetHref: "/admin/seo?view=search-performance",
      }),
      "/admin/seo?view=search-performance",
    );
  });

  it("defaults SEO Overview when view is missing or invalid", () => {
    assert.equal(resolveAdminSeoView(null), "overview");
    assert.equal(resolveAdminSeoView("search-performance"), "search-performance");
    assert.equal(resolveAdminSeoView("diagnostics"), "diagnostics");
    assert.equal(resolveAdminSeoView("unknown"), "overview");
    const section = read("features/administration/components/AdminSeoSection.tsx");
    assert.match(section, /useSearchParams/);
    assert.match(section, /resolveAdminSeoView/);
    const header = read("features/administration/components/AdminWorkspaceHeader.tsx");
    assert.match(header, /evaluateAdminInboxConditions/);
    assert.doesNotMatch(header, /setInterval/);
  });

  it("reads production origin and indexing from WEB helpers only", () => {
    const missing = readWebSeoConditionEvidence({
      NODE_ENV: "production",
      NEXT_PUBLIC_PLATFORM_MODE: "production",
    });
    assert.equal(missing.siteOriginConfigured, false);
    assert.equal(missing.indexingAllowed, true);
    assert.equal(missing.indexingMode, "production");

    const configured = readWebSeoConditionEvidence({
      NEXT_PUBLIC_SITE_URL: "https://humanity.example",
      NEXT_PUBLIC_PLATFORM_MODE: "beta",
    });
    assert.equal(configured.siteOriginConfigured, true);
    assert.equal(configured.indexingAllowed, true);
    assert.equal(configured.indexingMode, "beta");

    const route = read("app/api/internal/admin-conditions/seo-evidence/route.ts");
    assert.match(route, /systemHealthTokenMatches/);
    assert.doesNotMatch(route, /request\.json|searchParams/);
  });
});
