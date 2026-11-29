/**
 * Selected publication must pass the 4 MB parser before the default 100 KB parser.
 * Requests go through the real Express app and stay in memory.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import type { WebUiMessageTree } from "@hu/types";

import { setAuthUserLookupOverrideForTests } from "../../../src/modules/auth/auth-active-account-gate.js";
import { createAccessToken } from "../../../src/modules/auth/auth-tokens.js";
import { setFindAuthUserByIdForTests } from "../../../src/modules/auth/auth-user.repository.js";
import type { AuthUserRecord } from "../../../src/modules/auth/auth-user.types.js";
import {
  createLanguageRegistryRecord,
  ensureLanguageRegistrySeeded,
  resetLanguageRegistryStoreForTests,
  setLanguageRegistryForceMemoryForTests,
} from "../../../src/modules/language/index.js";
import {
  assistantLocalizationSourceFingerprint,
  listApprovedAssistantLocalizationKeys,
} from "../../../src/modules/web-ui-message-packs/assistant-localization-scope.js";
import {
  resetPackagedWebUiCatalogIndexForTests,
  setPackagedWebUiCatalogsDirForTests,
} from "../../../src/modules/web-ui-message-packs/packaged-web-ui-catalog.js";
import {
  getPublishedWebUiMessagePackByLocale,
  resetWebUiMessagePackStoreForTests,
  setWebUiMessagePackForceMemoryForTests,
  upsertWebUiMessagePack,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.repository.js";
import { loadBundledEnglishWebUiMessagePack } from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.validate.js";
import app from "../../../src/app.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const catalogsDir = path.resolve(here, "../../../assets/packaged-web-ui-catalogs");
const DEFAULT_JSON_LIMIT = 100 * 1024;
const LARGE_JSON_LIMIT = 4 * 1024 * 1024;
const LANGUAGE_ADMIN_PUBLICATION_KEYS = [
  "languageAdmin.downloadPublishedCatalog",
  "languageAdmin.publishedCatalogMissing",
  "languageAdmin.verifiedAgainstCurrentEnglishSource",
  "languageAdmin.languageNeutralReviewRequired",
] as const;
const FIXTURE_LOCALE = "zz-payload";

function leaves(node: unknown, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof node === "string") {
    if (prefix) {
      out[prefix] = node;
    }
    return out;
  }
  if (node && typeof node === "object" && !Array.isArray(node)) {
    for (const [key, value] of Object.entries(node)) {
      Object.assign(out, leaves(value, prefix ? `${prefix}.${key}` : key));
    }
  }
  return out;
}

function readLeaf(tree: unknown, dotted: string): string | undefined {
  let current = tree;
  for (const segment of dotted.split(".")) {
    if (current == null || typeof current !== "object" || Array.isArray(current)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return typeof current === "string" ? current : undefined;
}

function publicationPaths(): string[] {
  const english = leaves(loadBundledEnglishWebUiMessagePack());
  return [
    ...listApprovedAssistantLocalizationKeys(Object.keys(english)),
    ...LANGUAGE_ADMIN_PUBLICATION_KEYS,
  ];
}

function publicationBody(locale: string): { readonly body: string; readonly keys: number } {
  const packaged = leaves(JSON.parse(readFileSync(path.join(catalogsDir, `${locale}.json`), "utf8")));
  const paths = publicationPaths();
  const updates = paths.map((key) => ({
    path: key,
    existingValue: "",
    proposedValue: packaged[key] ?? "",
  }));
  assert.equal(updates.filter((update) => update.proposedValue.length === 0).length, 0);
  return {
    keys: paths.length,
    body: JSON.stringify({ expectedRevision: 17, updates }),
  };
}

function user(userId: string, role: "admin" | "member"): AuthUserRecord {
  return {
    userId,
    email: `${userId}@example.test`,
    passwordHash: "x",
    displayName: userId,
    role,
    status: "active",
    memberId: `member-${userId}`,
    emailVerificationStatus: "verified",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

const USERS = new Map<string, AuthUserRecord>([
  ["admin-payload", user("admin-payload", "admin")],
  ["member-payload", user("member-payload", "member")],
]);

function tokenFor(userId: string): string {
  const record = USERS.get(userId)!;
  return createAccessToken({
    sub: record.userId,
    memberId: record.memberId,
    role: record.role,
    displayName: record.displayName,
    email: record.email,
  });
}

async function send(
  origin: string,
  method: "POST" | "PUT",
  requestPath: string,
  body: string,
  token?: string,
): Promise<{ readonly status: number; readonly text: string; readonly json: boolean }> {
  const response = await fetch(`${origin}${requestPath}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body,
  });
  const text = await response.text();
  let json = false;
  if (text.trim()) {
    try {
      JSON.parse(text);
      json = true;
    } catch {
      json = false;
    }
  }
  return { status: response.status, text, json };
}

describe("selected publication JSON payload limit", () => {
  let server: Server;
  let origin = "";
  const uk = publicationBody("uk");
  const ka = publicationBody("ka");

  before(async () => {
    setFindAuthUserByIdForTests(async (userId) => USERS.get(userId) ?? null);
    setAuthUserLookupOverrideForTests(async (userId) => USERS.get(userId) ?? null);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = address && typeof address === "object" ? address.port : 0;
    origin = `http://127.0.0.1:${port}`;
  });

  beforeEach(async () => {
    setWebUiMessagePackForceMemoryForTests(true);
    resetWebUiMessagePackStoreForTests();
    setLanguageRegistryForceMemoryForTests(true);
    resetLanguageRegistryStoreForTests();
    await ensureLanguageRegistrySeeded();
    setPackagedWebUiCatalogsDirForTests(null);
    resetPackagedWebUiCatalogIndexForTests();
  });

  after(async () => {
    setFindAuthUserByIdForTests(null);
    setAuthUserLookupOverrideForTests(null);
    setWebUiMessagePackForceMemoryForTests(false);
    setLanguageRegistryForceMemoryForTests(false);
    setPackagedWebUiCatalogsDirForTests(null);
    resetPackagedWebUiCatalogIndexForTests();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });

  it("accepts the Ukrainian 944-key publication body and preserves revision protection", async () => {
    assert.equal(uk.keys, 944);
    const bytes = Buffer.byteLength(uk.body);
    assert.ok(bytes > DEFAULT_JSON_LIMIT, `Ukrainian body is ${bytes} bytes`);
    assert.ok(bytes > 250_000 && bytes < 290_000, `Ukrainian body is ${bytes} bytes`);

    const anonymous = await send(
      origin,
      "POST",
      "/api/v1/admin/web-ui-message-packs/uk/update-selected-from-packaged",
      uk.body,
    );
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.json, true);
    assert.match(anonymous.text, /Authentication is required/);

    const member = await send(
      origin,
      "POST",
      "/api/v1/admin/web-ui-message-packs/uk/update-selected-from-packaged",
      uk.body,
      tokenFor("member-payload"),
    );
    assert.equal(member.status, 403);
    assert.match(member.text, /Administrator access is required/);

    const admin = await send(
      origin,
      "POST",
      "/api/v1/admin/web-ui-message-packs/uk/update-selected-from-packaged",
      uk.body,
      tokenFor("admin-payload"),
    );
    assert.equal(admin.status, 409);
    assert.equal(admin.json, true);
    assert.match(admin.text, /revision conflict for locale uk \(expected 17\)/);
    assert.equal(await getPublishedWebUiMessagePackByLocale("uk"), null);
  });

  it("accepts the Georgian publication body at the parser", async () => {
    assert.equal(ka.keys, 944);
    const bytes = Buffer.byteLength(ka.body);
    assert.ok(bytes > 330_000 && bytes < 380_000, `Georgian body is ${bytes} bytes`);
    const response = await send(
      origin,
      "POST",
      "/api/v1/admin/web-ui-message-packs/ka/update-selected-from-packaged",
      ka.body,
    );
    assert.equal(response.status, 401);
    assert.equal(response.json, true);
    assert.match(response.text, /Authentication is required/);
  });

  it("rejects selected publication and full-catalog replacement above 4 MB", async () => {
    const overLimit = JSON.stringify({
      expectedRevision: 1,
      updates: [
        {
          path: "common.save",
          existingValue: "",
          proposedValue: "y".repeat(LARGE_JSON_LIMIT),
        },
      ],
    });
    assert.ok(Buffer.byteLength(overLimit) > LARGE_JSON_LIMIT);
    const selected = await send(
      origin,
      "POST",
      "/api/v1/admin/web-ui-message-packs/uk/update-selected-from-packaged",
      overLimit,
    );
    const replacement = await send(
      origin,
      "PUT",
      "/api/v1/admin/web-ui-message-packs/uk",
      overLimit,
    );
    assert.equal(selected.status, 413);
    assert.equal(selected.json, false);
    assert.equal(replacement.status, 413);
    assert.equal(replacement.json, false);
  });

  it("keeps the default parser for unrelated routes and the 4 MB parser for catalog PUT", async () => {
    const medium = JSON.stringify({ payload: "z".repeat(120 * 1024) });
    assert.ok(Buffer.byteLength(medium) > DEFAULT_JSON_LIMIT);
    assert.ok(Buffer.byteLength(medium) < LARGE_JSON_LIMIT);

    const preview = await send(
      origin,
      "POST",
      "/api/v1/admin/web-ui-message-packs/uk/update-selected-from-packaged/preview",
      medium,
    );
    const addMissing = await send(
      origin,
      "POST",
      "/api/v1/admin/web-ui-message-packs/uk/add-missing-from-packaged",
      medium,
    );
    const health = await send(origin, "POST", "/api/v1/health", medium);
    const selected = await send(
      origin,
      "POST",
      "/api/v1/admin/web-ui-message-packs/uk/update-selected-from-packaged",
      medium,
    );
    const catalogPut = await send(origin, "PUT", "/api/v1/admin/web-ui-message-packs/uk", medium);

    assert.equal(preview.status, 413);
    assert.equal(addMissing.status, 413);
    assert.equal(health.status, 413);
    assert.equal(selected.status, 401);
    assert.equal(selected.json, true);
    assert.equal(catalogPut.status, 401);
    assert.equal(catalogPut.json, true);
  });

  it("applies a valid oversized selection and still rejects stale revisions and missing source reviews", async () => {
    await createLanguageRegistryRecord({
      locale: FIXTURE_LOCALE,
      englishName: "Payload fixture",
      nativeName: FIXTURE_LOCALE,
      textDirection: "ltr",
      fallbackLocale: "en",
      enabled: false,
      contentTranslationEnabled: false,
      searchEnabled: false,
      seoIndexingEnabled: false,
      pwaPersistedReadingEnabled: false,
      uiTranslationStatus: "none",
    });
    const english = leaves(loadBundledEnglishWebUiMessagePack());
    const cancel = english["common.cancel"] ?? "";
    const login = english["auth.loginSubtitle"] ?? "";
    assert.ok(cancel.length > 0);
    assert.match(login, /\{siteName\}/);
    const longTranslation = `${login} ${"translated ".repeat(12_000)}`;
    const packaged: WebUiMessageTree = {
      common: { save: "Save", cancel },
      auth: { loginSubtitle: longTranslation },
    };
    const dir = mkdtempSync(path.join(tmpdir(), "hu-selected-payload-"));
    writeFileSync(path.join(dir, `${FIXTURE_LOCALE}.json`), JSON.stringify(packaged), "utf8");
    setPackagedWebUiCatalogsDirForTests(dir);
    resetPackagedWebUiCatalogIndexForTests();
    await upsertWebUiMessagePack({
      locale: FIXTURE_LOCALE,
      status: "published",
      messages: {
        common: { save: "KEEP" },
        auth: { loginSubtitle: "old {siteName}" },
      },
      sourceNote: "seed",
    });

    const neutralBody = JSON.stringify({
      expectedRevision: 1,
      updates: [{ path: "common.cancel", existingValue: "", proposedValue: cancel }],
      note: "n".repeat(130_000),
    });
    assert.ok(Buffer.byteLength(neutralBody) > DEFAULT_JSON_LIMIT);
    const missingReview = await send(
      origin,
      "POST",
      `/api/v1/admin/web-ui-message-packs/${FIXTURE_LOCALE}/update-selected-from-packaged`,
      neutralBody,
      tokenFor("admin-payload"),
    );
    assert.equal(missingReview.status, 400);
    assert.match(missingReview.text, /Language-neutral value requires review against the current English source/);
    assert.equal((await getPublishedWebUiMessagePackByLocale(FIXTURE_LOCALE))?.revision, 1);

    const wrongReview = JSON.stringify({
      expectedRevision: 1,
      updates: [{ path: "common.cancel", existingValue: "", proposedValue: cancel }],
      sourceReviews: [
        {
          locale: FIXTURE_LOCALE,
          path: "common.cancel",
          value: cancel,
          sourceFingerprint: "f".repeat(64),
        },
      ],
      note: "n".repeat(130_000),
    });
    const mismatchedReview = await send(
      origin,
      "POST",
      `/api/v1/admin/web-ui-message-packs/${FIXTURE_LOCALE}/update-selected-from-packaged`,
      wrongReview,
      tokenFor("admin-payload"),
    );
    assert.equal(mismatchedReview.status, 400);
    assert.match(mismatchedReview.text, /Fingerprint review evidence does not match the current English source/);
    assert.equal((await getPublishedWebUiMessagePackByLocale(FIXTURE_LOCALE))?.revision, 1);

    const staleBody = JSON.stringify({
      expectedRevision: 99,
      updates: [
        {
          path: "auth.loginSubtitle",
          existingValue: "old {siteName}",
          proposedValue: longTranslation,
        },
      ],
    });
    assert.ok(Buffer.byteLength(staleBody) > DEFAULT_JSON_LIMIT);
    const stale = await send(
      origin,
      "POST",
      `/api/v1/admin/web-ui-message-packs/${FIXTURE_LOCALE}/update-selected-from-packaged`,
      staleBody,
      tokenFor("admin-payload"),
    );
    assert.equal(stale.status, 409);
    assert.match(stale.text, /expected 99/);
    assert.equal((await getPublishedWebUiMessagePackByLocale(FIXTURE_LOCALE))?.revision, 1);

    const validBody = JSON.stringify({
      expectedRevision: 1,
      updates: [
        {
          path: "auth.loginSubtitle",
          existingValue: "old {siteName}",
          proposedValue: longTranslation,
        },
      ],
      sourceReviews: [
        {
          locale: FIXTURE_LOCALE,
          path: "common.cancel",
          value: cancel,
          sourceFingerprint: assistantLocalizationSourceFingerprint("common.cancel", cancel),
        },
      ],
    });
    assert.ok(Buffer.byteLength(validBody) > DEFAULT_JSON_LIMIT);
    const applied = await send(
      origin,
      "POST",
      `/api/v1/admin/web-ui-message-packs/${FIXTURE_LOCALE}/update-selected-from-packaged`,
      validBody,
      tokenFor("admin-payload"),
    );
    assert.equal(applied.status, 200, applied.text.slice(0, 500));
    assert.equal(applied.json, true);
    const stored = await getPublishedWebUiMessagePackByLocale(FIXTURE_LOCALE);
    assert.equal(stored?.revision, 2);
    assert.equal(stored?.status, "published");
    assert.equal(readLeaf(stored?.messages, "auth.loginSubtitle"), longTranslation);
    assert.equal(readLeaf(stored?.messages, "common.save"), "KEEP");
    assert.equal(readLeaf(stored?.messages, "common.cancel"), undefined);
  });
});
