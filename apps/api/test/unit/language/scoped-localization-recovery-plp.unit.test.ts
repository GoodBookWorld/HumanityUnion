import assert from "node:assert/strict";
import { test } from "node:test";

import { callMediaPlpMaterializerProviderOnce } from "../../../src/modules/language/media-plp-materializer/provider-boundary.js";
import { resetMediaPlpMaterializerCountersForTests } from "../../../src/modules/language/media-plp-materializer/counters.js";
import {
  FakeLocalMediaPlpTransport,
  MEDIA_PLP_FAKE_LOCAL_TRANSPORT_ID,
  MEDIA_PLP_THIN_GEMINI_TRANSPORT_ID,
} from "../../../src/modules/language/media-plp-materializer/thin-gemini-transport.js";
import { planScopedPlpRequest } from "../../../src/modules/language/scoped-localization-recovery-plp.js";

const terminologyContext = "Participant => Учасник";

test("PLP plan only admits one full Brand-stripped batch and counts UTF-8 prompt bytes", () => {
  const plan = planScopedPlpRequest({ title: "Заголовок" }, "uk", terminologyContext, 4096);
  assert.ok(plan);
  assert.equal(plan.maxOutputTokens, 4096);
  assert.ok(plan.estimatedInputTokens > Buffer.byteLength(terminologyContext, "utf8"));
  const sevenPaths = Object.fromEntries(Array.from({ length: 7 }, (_, index) => [`path${index}`, `Some text ${index}`]));
  assert.equal(planScopedPlpRequest(sevenPaths, "uk", terminologyContext, 4096), null);
  assert.equal(planScopedPlpRequest({ title: "{siteName}" }, "uk", terminologyContext, 4096), null);
  assert.equal(planScopedPlpRequest({ title: "Some text" }, "uk", terminologyContext, 1_000_000), null);
});

test("PLP one-shot mode neither falls back to another transport nor resends incomplete output", async () => {
  resetMediaPlpMaterializerCountersForTests();
  const provider = new FakeLocalMediaPlpTransport({ responseText: () => JSON.stringify({ translations: [] }) });
  const input = {
    provider, locale: "uk", autoValues: { title: "An original source title" },
    sourceRecordId: "civic_media_principle:test", sourceVersion: "v1",
    terminologyContext, terminologyConcepts: [], singleRequest: true,
  } as const;
  const alternate = await callMediaPlpMaterializerProviderOnce({
    ...input, PROVIDER_TRANSPORT: MEDIA_PLP_FAKE_LOCAL_TRANSPORT_ID,
  });
  assert.equal(alternate.ok, false);
  assert.equal(provider.getRequestCountForTests(), 0);

  const incomplete = await callMediaPlpMaterializerProviderOnce({
    ...input, PROVIDER_TRANSPORT: MEDIA_PLP_THIN_GEMINI_TRANSPORT_ID,
  });
  assert.equal(incomplete.ok, false);
  assert.equal(provider.getRequestCountForTests(), 1);
});
