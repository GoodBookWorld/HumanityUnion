/**
 * HU-EDITOR-PANEL-03 — Mongo aggregations for country traffic and page paths.
 * Skips when MONGODB_URI is not configured. Uses the isolated hu_test_* database.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { isMongoAvailableForTests, skipIfMongoUnavailable } from "../../helpers/test-env.js";
import {
  connectMongoClient,
  disconnectMongoClient,
} from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { ensureMongoIndexes } from "../../../src/infrastructure/mongodb/mongo-indexes.js";
import {
  dropIsolatedTestDatabase,
  TEST_DATABASE_ENV_VAR,
} from "../../../scripts/test-mongo-isolation.js";
import {
  aggregateTrafficPathViews,
  aggregateTrafficSummaryForCountry,
  insertTrafficEvent,
} from "../../../src/modules/traffic-analytics/traffic-analytics.repository.js";

if (!isMongoAvailableForTests()) {
  skipIfMongoUnavailable();
}

const testRunId = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

describe("HU-EDITOR-PANEL-03 — Mongo country traffic and page aggregations", () => {
  before(async () => {
    assert.match(process.env[TEST_DATABASE_ENV_VAR] ?? "", /^hu_test_/);
    await connectMongoClient();
    await ensureMongoIndexes();
  });

  after(async () => {
    const isolatedName = process.env[TEST_DATABASE_ENV_VAR]?.trim();
    const uri = process.env.MONGODB_URI?.trim();
    if (isolatedName?.startsWith("hu_test_") && uri) {
      try {
        await dropIsolatedTestDatabase({ databaseName: isolatedName, uri });
      } catch {
        // best-effort cleanup
      }
    }
    await disconnectMongoClient();
  });

  it("filters visitor-origin country on the server and excludes unknown origin from country totals", async () => {
    const occurredAt = new Date("2026-12-01T12:00:00.000Z");
    await insertTrafficEvent({
      eventId: `evt-ca-${testRunId}`,
      visitorId: `vid-ca-${testRunId}`,
      sessionId: `sid-ca-${testRunId}`,
      pathname: "/countries/CA",
      occurredAt,
      referrerType: "DIRECT",
      countryCode: "CA",
    });
    await insertTrafficEvent({
      eventId: `evt-us-${testRunId}`,
      visitorId: `vid-us-${testRunId}`,
      sessionId: `sid-us-${testRunId}`,
      pathname: "/countries/CA",
      occurredAt,
      referrerType: "DIRECT",
      countryCode: "US",
    });
    await insertTrafficEvent({
      eventId: `evt-unk-${testRunId}`,
      visitorId: `vid-unk-${testRunId}`,
      sessionId: `sid-unk-${testRunId}`,
      pathname: "/countries/CA",
      occurredAt,
      referrerType: "DIRECT",
    });

    const start = new Date("2026-12-01T00:00:00.000Z");
    const end = new Date("2026-12-02T00:00:00.000Z");
    const canada = await aggregateTrafficSummaryForCountry(start, end, "CA");
    assert.equal(canada.views, 1);
    assert.equal(canada.visitors, 1);
    assert.equal(canada.sessions, 1);

    const paths = await aggregateTrafficPathViews(start, end, 50);
    const countryPage = paths.find((row) => row.path === "/countries/CA");
    assert.ok(countryPage);
    assert.equal(countryPage?.views, 3);
  });
});
