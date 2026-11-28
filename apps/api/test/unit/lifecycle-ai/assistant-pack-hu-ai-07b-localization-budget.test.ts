process.env.NODE_TEST_ENV = "true";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it, beforeEach, afterEach } from "node:test";

import type { AuthUserRecord } from "@hu/types";

import { AdministrationForbiddenError } from "../../../src/modules/administration/administration.errors.js";
import { AdministrationValidationError } from "../../../src/modules/administration/administration.errors.js";
import {
  resetAdministrationAuditMemoryForTests,
  setAdministrationAuditForceMemoryForTests,
} from "../../../src/modules/administration/persistence/administration-audit.repository.js";
import { listAdministrationAuditByTarget } from "../../../src/modules/administration/persistence/administration-audit.repository.js";
import { setFindAuthUserByIdForTests } from "../../../src/modules/auth/auth-user.repository.js";
import { renderAuthoritativeFactsDetailed } from "../../../src/modules/lifecycle-ai/compose-authoritative-answer.js";
import { resolveAssistanceTextDirection } from "../../../src/modules/lifecycle-ai/external-assistance-response-contract.js";
import {
  classifyKnowledgeTranslationLeaves,
  knowledgeStatementSourceVersion,
  resetPublishedKnowledgeTranslationsForTests,
  resolveLocalizedKnowledgeText,
} from "../../../src/modules/lifecycle-ai/knowledge-statement-localization.js";
import {
  readAssistantLimitConsumption,
  reserveAssistantExternalAttempt,
  resetAssistantOperationalStoreForTests,
  saveAssistantOperationalSettings,
  setAssistantOperationalStoreModeForTests,
  setAssistantOperationsUnreadableForTests,
} from "../../../src/modules/lifecycle-ai/assistant-operational-store.js";
import {
  getAssistantDiagnosticsAdminView,
  updateAssistantOperationalSettings,
} from "../../../src/modules/lifecycle-ai/assistant-admin.service.js";
import { composeNativeKnowledgeAnswer } from "../../../src/modules/lifecycle-ai/platform-knowledge/compose-native-knowledge-answer.js";
import { PLATFORM_KNOWLEDGE_MODULES } from "../../../src/modules/lifecycle-ai/platform-knowledge/catalog.js";
import { knowledgeLocalizationEnglishLeaves } from "../../../src/modules/lifecycle-ai/platform-knowledge/localization-answer-key-manifest.js";
import { mergeMissingPackagedWebUiMessages } from "../../../src/modules/web-ui-message-packs/merge-missing-packaged-web-ui-messages.js";
import { fingerprintWebUiEnglishLeaf } from "../../../src/modules/web-ui-message-packs/web-ui-draft-builder.js";

const admin: AuthUserRecord = {
  userId: "admin-07b",
  email: "admin@example.test",
  passwordHash: "x",
  displayName: "Admin",
  role: "admin",
  status: "active",
  memberId: "admin-07b",
  emailVerificationStatus: "verified",
  createdAt: "2026-11-27T00:00:00.000Z",
  updatedAt: "2026-11-27T00:00:00.000Z",
};

function factFixture() {
  const module = PLATFORM_KNOWLEDGE_MODULES.find((item) =>
    item.facts.some((fact) => fact.labelKey.startsWith("platformKnowledge.fact.")),
  );
  const fact = module?.facts.find((item) => item.labelKey.startsWith("platformKnowledge.fact."));
  if (!module || !fact) throw new Error("expected a catalog fact");
  return fact;
}

describe("HU-AI-07B knowledge localization and operational budget", () => {
  const previous = { ...process.env };

  beforeEach(() => {
    resetAssistantOperationalStoreForTests();
    resetPublishedKnowledgeTranslationsForTests();
    resetAdministrationAuditMemoryForTests();
    setAssistantOperationalStoreModeForTests("memory");
    setAdministrationAuditForceMemoryForTests(true);
    setFindAuthUserByIdForTests(async () => admin);
    process.env.LIFECYCLE_AI_EXTERNAL_MAX_ATTEMPTS_PER_DAY = "4";
    process.env.LIFECYCLE_AI_EXTERNAL_MAX_USD_PER_DAY = "2";
    process.env.LIFECYCLE_AI_EXTERNAL_MAX_ATTEMPTS_PER_PARTICIPANT_PER_DAY = "3";
    process.env.LIFECYCLE_AI_ANONYMOUS_MAX_REQUESTS_PER_DAY = "10";
    process.env.LIFECYCLE_AI_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "test-key";
    process.env.LIFECYCLE_AI_ESCALATION = "on";
  });

  afterEach(() => {
    process.env = { ...previous };
    setFindAuthUserByIdForTests(null);
    setAdministrationAuditForceMemoryForTests(false);
  });

  it("uses only a published translation whose source version matches", () => {
    const fact = factFixture();
    const english = fact.statement;
    assert.equal(knowledgeStatementSourceVersion(fact.labelKey, english), fact.statementDigest);
    assert.equal(
      knowledgeStatementSourceVersion("platformKnowledge.routing.restricted", "I can't help."),
      fingerprintWebUiEnglishLeaf("I can't help."),
    );
    const current = resolveLocalizedKnowledgeText({
      locale: "ar",
      key: fact.labelKey,
      english,
      sourceVersion: fact.statementDigest,
      published: {
        locale: "ar",
        values: { [fact.labelKey]: "ترجمة حالية" },
        fingerprints: { [fact.labelKey]: fact.statementDigest },
      },
    });
    assert.equal(current.status, "localized");
    assert.equal(current.direction, "rtl");
    const missing = resolveLocalizedKnowledgeText({
      locale: "ar",
      key: fact.labelKey,
      english,
      sourceVersion: fact.statementDigest,
      published: { locale: "ar", values: {}, fingerprints: {} },
    });
    assert.equal(missing.status, "english_fallback");
    assert.equal(missing.direction, "ltr");
    const unpublished = resolveLocalizedKnowledgeText({
      locale: "ar",
      key: fact.labelKey,
      english,
      sourceVersion: fact.statementDigest,
      published: null,
    });
    assert.equal(unpublished.text, english);
    const stale = resolveLocalizedKnowledgeText({
      locale: "ar",
      key: fact.labelKey,
      english,
      sourceVersion: fact.statementDigest,
      published: {
        locale: "ar",
        values: { [fact.labelKey]: "ترجمة قديمة" },
        fingerprints: { [fact.labelKey]: "0".repeat(64) },
      },
    });
    assert.equal(stale.text, english);
    assert.equal(stale.status, "english_fallback");
  });

  it("lets the existing add-missing merge discover a knowledge key and classifies stale leaves", () => {
    const leaves = knowledgeLocalizationEnglishLeaves();
    const englishCatalog = JSON.parse(
      readFileSync(new URL("../../../../../apps/web/src/features/i18n/messages/en.json", import.meta.url), "utf8"),
    ) as { platformKnowledge?: { routing?: { restricted?: string } } };
    assert.equal(typeof englishCatalog.platformKnowledge?.routing?.restricted, "string");
    assert.equal(leaves["platformKnowledge.routing.restricted"], englishCatalog.platformKnowledge?.routing?.restricted);
    const merge = mergeMissingPackagedWebUiMessages({
      existing: {},
      packaged: {
        platformKnowledge: {
          routing: { restricted: leaves["platformKnowledge.routing.restricted"] },
        },
      },
    });
    assert.equal(merge.addedPaths.includes("platformKnowledge.routing.restricted"), true);
    const fact = factFixture();
    const counts = classifyKnowledgeTranslationLeaves({
      published: {
        locale: "de",
        values: { [fact.labelKey]: "alte Fassung" },
        fingerprints: { [fact.labelKey]: "stale" },
      },
    });
    assert.equal(counts.stale, 1);
    assert.equal(counts.current, 0);
    assert.ok(counts.missing > 0);
  });

  it("localizes a current fact, keeps English for a stale fact, and marks a mixed answer", () => {
    const facts = PLATFORM_KNOWLEDGE_MODULES.flatMap((module) => module.facts)
      .filter((fact) => fact.labelKey.startsWith("platformKnowledge.fact."))
      .slice(0, 2);
    assert.equal(facts.length, 2);
    const [first, second] = facts;
    if (!first || !second) return;
    const rendered = renderAuthoritativeFactsDetailed([first, second], {
      locale: "xx-future",
      published: {
        locale: "xx-future",
        values: { [first.labelKey]: "Localized fact" },
        fingerprints: { [first.labelKey]: first.statementDigest },
      },
    });
    assert.match(rendered.text, /Localized fact/);
    assert.match(rendered.text, new RegExp(second.statement.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.equal(rendered.translationStatus, "mixed");
    assert.equal(rendered.direction, "ltr");
    assert.equal(rendered.responseLanguage, "mixed");
    assert.equal(resolveAssistanceTextDirection("xx-future"), "ltr");
    assert.equal(resolveAssistanceTextDirection("ar"), "rtl");
    const answer = composeNativeKnowledgeAnswer({
      instructions: "How do I register?",
      locale: "ar",
    });
    assert.equal(answer.responseLanguage, "en");
    assert.equal(answer.translationStatus, "english_fallback");
    assert.equal(answer.direction, "ltr");
    assert.ok(answer.links.some((link) => link.href.startsWith("/ar/")));
  });

  it("rejects invalid operational settings and keeps updates administrator-only", async () => {
    setFindAuthUserByIdForTests(async () => ({ ...admin, role: "member", userId: "member-07b" }));
    await assert.rejects(
      () => updateAssistantOperationalSettings({ actorUserId: "member-07b", body: { confirm: true } }),
      (error: unknown) => error instanceof AdministrationForbiddenError,
    );
    setFindAuthUserByIdForTests(async () => admin);
    const cases = [
      { confirm: false, dailyBudgetUsd: 1, globalAttemptsPerDay: 1, participantAttemptsPerDay: 1, anonymousRequestsPerDay: 1, generativeEnabled: true, supplementaryEnabled: true },
      { confirm: true, dailyBudgetUsd: -1, globalAttemptsPerDay: 1, participantAttemptsPerDay: 1, anonymousRequestsPerDay: 1, generativeEnabled: true, supplementaryEnabled: true },
      { confirm: true, dailyBudgetUsd: Number.NaN, globalAttemptsPerDay: 1, participantAttemptsPerDay: 1, anonymousRequestsPerDay: 1, generativeEnabled: true, supplementaryEnabled: true },
      { confirm: true, dailyBudgetUsd: Number.POSITIVE_INFINITY, globalAttemptsPerDay: 1, participantAttemptsPerDay: 1, anonymousRequestsPerDay: 1, generativeEnabled: true, supplementaryEnabled: true },
      { confirm: true, dailyBudgetUsd: 3, globalAttemptsPerDay: 1, participantAttemptsPerDay: 1, anonymousRequestsPerDay: 1, generativeEnabled: true, supplementaryEnabled: true },
      { confirm: true, dailyBudgetUsd: 1, globalAttemptsPerDay: 1.5, participantAttemptsPerDay: 1, anonymousRequestsPerDay: 1, generativeEnabled: true, supplementaryEnabled: true },
      { confirm: true, dailyBudgetUsd: 1, globalAttemptsPerDay: 1, participantAttemptsPerDay: 1, anonymousRequestsPerDay: 1, generativeEnabled: "yes", supplementaryEnabled: true },
    ];
    for (const body of cases) {
      await assert.rejects(
        () => updateAssistantOperationalSettings({ actorUserId: admin.userId, body }),
        (error: unknown) => error instanceof AdministrationValidationError,
      );
    }
  });

  it("applies a lower budget without resetting consumption and shares the external limit", async () => {
    await saveAssistantOperationalSettings({
      dailyBudgetUsd: 2,
      globalAttemptsPerDay: 4,
      participantAttemptsPerDay: 3,
      anonymousRequestsPerDay: 10,
      generativeEnabled: true,
      supplementaryEnabled: true,
    });
    const first = await reserveAssistantExternalAttempt({
      subject: "participant-07b",
      promptChars: 100,
      maxOutputTokens: 128,
    });
    assert.equal(first, "reserved");
    const before = await readAssistantLimitConsumption();
    await updateAssistantOperationalSettings({
      actorUserId: admin.userId,
      body: {
        confirm: true,
        dailyBudgetUsd: 0,
        globalAttemptsPerDay: 1,
        participantAttemptsPerDay: 1,
        anonymousRequestsPerDay: 10,
        generativeEnabled: true,
        supplementaryEnabled: true,
      },
    });
    const after = await readAssistantLimitConsumption();
    assert.equal(after?.attempts, before?.attempts);
    assert.equal(after?.reservedNanoUsd, before?.reservedNanoUsd);
    const denied = await reserveAssistantExternalAttempt({
      subject: "participant-07b",
      promptChars: 100,
      maxOutputTokens: 128,
    });
    assert.equal(denied, "denied");
    const audit = await listAdministrationAuditByTarget({
      targetType: "assistant.operational_settings",
      targetId: "platform",
    });
    assert.equal(audit.length, 1);
    assert.equal(audit[0]?.action, "assistant.operational_settings.update");
    assert.match(audit[0]?.beforeSummary ?? "", /budgetUsd=2/);
    assert.match(audit[0]?.afterSummary ?? "", /budgetUsd=0/);
    const view = await getAssistantDiagnosticsAdminView({ actorUserId: admin.userId });
    assert.equal(view.limits.estimatedUsdPerDay, 0);
    assert.equal(view.limits.serverEstimatedUsdPerDay, 2);
    assert.equal(view.limits.expenditureIsEstimate, true);
    assert.equal(view.limits.reservationIsNotInvoice, true);
    assert.equal(JSON.stringify(view).includes("test-key"), false);
    process.env.LIFECYCLE_AI_PROVIDER = "deterministic";
    delete process.env.GEMINI_API_KEY;
    delete process.env.LIFECYCLE_AI_ESCALATION;
    const disabled = await getAssistantDiagnosticsAdminView({ actorUserId: admin.userId });
    assert.equal(disabled.limits.generativeEnabled, false);
    assert.equal(disabled.limits.supplementaryEnabled, false);
  });

  it("fails closed when settings cannot be read and does not couple translation to the budget", async () => {
    await saveAssistantOperationalSettings({
      dailyBudgetUsd: 2,
      globalAttemptsPerDay: 2,
      participantAttemptsPerDay: 2,
      anonymousRequestsPerDay: 10,
      generativeEnabled: true,
      supplementaryEnabled: true,
    });
    await reserveAssistantExternalAttempt({ subject: "participant-07b", promptChars: 40, maxOutputTokens: 32 });
    const consumed = await readAssistantLimitConsumption();
    setAssistantOperationsUnreadableForTests(true);
    assert.equal(
      await reserveAssistantExternalAttempt({ subject: "participant-07b", promptChars: 40, maxOutputTokens: 32 }),
      "unavailable",
    );
    setAssistantOperationsUnreadableForTests(false);
    const still = await readAssistantLimitConsumption();
    assert.equal(still?.attempts, consumed?.attempts);
    const answer = composeNativeKnowledgeAnswer({ instructions: "How do I register?", locale: "de" });
    assert.equal(answer.translationStatus, "english_fallback");
    assert.equal((await readAssistantLimitConsumption())?.attempts, consumed?.attempts);
  });
});
