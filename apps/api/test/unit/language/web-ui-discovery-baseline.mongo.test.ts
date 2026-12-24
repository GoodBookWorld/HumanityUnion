import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { Binary, MongoClient } from "mongodb";
import { MongoMemoryServer } from "mongodb-memory-server-core";

import {
  identifyWebUiDiscoveryCatalog,
  readWebUiDiscoveryCatalogDirectory,
} from "../../../src/modules/web-ui-message-packs/web-ui-discovery-baseline-artifact.js";
import {
  createWebUiDiscoveryBaselineStore,
  MAX_WEB_UI_DISCOVERY_RECENT_VERSIONS,
  type WebUiDiscoveryBaselineDocument,
} from "../../../src/modules/web-ui-message-packs/web-ui-discovery-baseline-store.js";

let server: MongoMemoryServer;
let client: MongoClient;
let sequence = 0;

before(async () => {
  server = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
  client = await MongoClient.connect(server.getUri());
});

after(async () => {
  try {
    await client?.close();
  } finally {
    await server?.stop();
  }
});

function collection() {
  return client.db("hu_test_web_ui_discovery_baseline")
    .collection<WebUiDiscoveryBaselineDocument>(`baseline_${++sequence}`);
}

function version(source: string, target: string, extra = false) {
  const englishByPath: Record<string, string> = { "common.save": source };
  const fingerprint = (value: string) => createHash("sha256").update(value).digest("hex");
  const targets: Record<string, string> = { "common.save": fingerprint(target) };
  if (extra) {
    englishByPath["common.quit"] = "Quit";
    targets["common.quit"] = fingerprint("Вийти");
  }
  const targetFingerprintsByLocale = { uk: targets };
  return {
    catalogIdentity: identifyWebUiDiscoveryCatalog(englishByPath, targetFingerprintsByLocale),
    englishByPath,
    targetFingerprintsByLocale,
  };
}

test("GET never seeds; concurrent boots create one anchor without any previous version", async () => {
  const col = collection();
  const first = createWebUiDiscoveryBaselineStore(col);
  const other = createWebUiDiscoveryBaselineStore(col);
  const a = version("Save", "Зберегти");
  assert.equal((await first.read(a.catalogIdentity)).status, "unregistered");
  assert.equal(await col.countDocuments(), 0);
  assert.deepEqual(await Promise.all([first.register(a), other.register(a)]), ["ready", "ready"]);
  const stored = await col.findOne();
  assert.equal(await col.countDocuments(), 1);
  assert.deepEqual(stored?.observedCatalogIdentities, [a.catalogIdentity]);
  const result = await first.read(a.catalogIdentity);
  assert.equal(result.status, "ready");
  assert.equal(result.initialAnchor?.catalogIdentity, a.catalogIdentity);
  assert.equal(result.currentVersion?.englishByPath["common.save"], "Save");
  assert.deepEqual(result.previousVersions, []);
  assert.equal((await col.findOne())?.revision, stored?.revision);
});

test("keeps English and target deltas across releases without any intervening GET", async () => {
  const col = collection();
  const writer = createWebUiDiscoveryBaselineStore(col);
  const a = version("Save", "Зберегти");
  const b = version("Save changes", "Зберегти", true);
  const c = version("Save changes", "Зберегти зміни", true);
  for (const artifact of [a, b, c]) {
    assert.equal(await writer.register(artifact), "ready");
  }
  // Use a fresh instance to exercise decoding rather than the writer's cache.
  const reader = createWebUiDiscoveryBaselineStore(col);
  const result = await reader.read(c.catalogIdentity);
  assert.equal(result.status, "ready");
  assert.equal(result.initialAnchor?.catalogIdentity, a.catalogIdentity);
  assert.deepEqual(result.previousVersions.map((item) => item.catalogIdentity), [
    b.catalogIdentity, a.catalogIdentity,
  ]);
  assert.equal(result.previousVersions[1]?.englishByPath["common.save"], "Save");
  assert.equal(result.previousVersions[1]?.englishByPath["common.quit"], undefined);
  assert.equal(
    result.previousVersions[0]?.targetFingerprintsByLocale.uk?.["common.save"],
    b.targetFingerprintsByLocale.uk["common.save"],
  );
  assert.equal(
    result.currentVersion?.targetFingerprintsByLocale.uk?.["common.save"],
    c.targetFingerprintsByLocale.uk["common.save"],
  );
});

test("bounds retained versions and refuses rollback to both retained and evicted identities", async () => {
  const col = collection();
  const writer = createWebUiDiscoveryBaselineStore(col);
  const artifacts = Array.from({ length: MAX_WEB_UI_DISCOVERY_RECENT_VERSIONS + 4 },
    (_, i) => version(`Save ${i}`, "Зберегти"));
  for (const artifact of artifacts) {
    assert.equal(await writer.register(artifact), "ready");
  }
  const head = artifacts.at(-1)!;
  const result = await writer.read(head.catalogIdentity);
  assert.equal(result.previousVersions.length, MAX_WEB_UI_DISCOVERY_RECENT_VERSIONS + 1);
  assert.equal(result.initialAnchor?.catalogIdentity, artifacts[0]!.catalogIdentity);
  assert.equal(result.previousVersions.some((item) =>
    item.catalogIdentity === artifacts[1]!.catalogIdentity), false);

  const stored = await col.findOne();
  for (const older of [artifacts[0]!, artifacts[1]!, artifacts.at(-2)!]) {
    assert.equal(await writer.register(older), "mismatch");
    const rollback = await writer.read(older.catalogIdentity);
    assert.equal(rollback.status, "mismatch");
    assert.equal(rollback.initialAnchor, null);
    assert.equal(rollback.currentVersion, null);
    assert.deepEqual(rollback.previousVersions, []);
  }
  assert.equal((await col.findOne())?.revision, stored?.revision);
  assert.equal(await writer.register(head), "ready");
  assert.equal((await col.findOne())?.revision, stored?.revision);
});

test("competing new observations retain both releases, and corrupt storage fails closed", async () => {
  const col = collection();
  const anchor = version("Save", "Зберегти");
  const b = version("Save changes", "Зберегти");
  const c = version("Save and exit", "Зберегти");
  assert.equal(await createWebUiDiscoveryBaselineStore(col).register(anchor), "ready");
  assert.deepEqual(await Promise.all([
    createWebUiDiscoveryBaselineStore(col).register(b),
    createWebUiDiscoveryBaselineStore(col).register(c),
  ]), ["ready", "ready"]);
  const stored = (await col.findOne())!;
  const head = stored.catalogIdentities[0]!;
  assert.deepEqual(new Set(stored.catalogIdentities), new Set([
    anchor.catalogIdentity, b.catalogIdentity, c.catalogIdentity,
  ]));
  await col.updateOne({ _id: stored._id }, {
    $set: { payload: new Binary(Buffer.from("corrupt")) },
  });
  const reader = createWebUiDiscoveryBaselineStore(col);
  assert.equal((await reader.read(head)).status, "unavailable");
  assert.equal((await col.findOne())?.revision, stored.revision);
});

test("the checked-in catalogs fit the singleton and decode to the same identity", async () => {
  const col = collection();
  const directory = fileURLToPath(new URL(
    "../../../assets/packaged-web-ui-catalogs/",
    import.meta.url,
  ));
  const packaged = readWebUiDiscoveryCatalogDirectory(directory);
  assert.equal(await createWebUiDiscoveryBaselineStore(col).register(packaged), "ready");
  const result = await createWebUiDiscoveryBaselineStore(col).read(packaged.catalogIdentity);
  assert.equal(result.status, "ready");
  assert.equal(result.initialAnchor?.catalogIdentity, packaged.catalogIdentity);
});
