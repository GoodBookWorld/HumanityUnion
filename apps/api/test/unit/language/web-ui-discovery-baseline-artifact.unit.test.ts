import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  readWebUiDiscoveryCatalogDirectory,
  serializeWebUiDiscoveryArtifact,
  verifyWebUiDiscoveryArtifact,
} from "../../../src/modules/web-ui-message-packs/web-ui-discovery-baseline-artifact.js";

test("the packaged identity covers exact English and targets, independent of JSON formatting", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hu-discovery-artifact-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = join(dir, "manifest"); // Not a locale JSON file.
  const english = join(dir, "en.json");
  const target = join(dir, "zh-Hant.json");
  writeFileSync(english, '{"common":{"save":"Save","quit":"Quit"}}');
  writeFileSync(target, '{"common":{"save":"儲存","quit":"離開"}}');

  assert.equal(verifyWebUiDiscoveryArtifact(manifest, dir).status, "unregistered");
  const version = readWebUiDiscoveryCatalogDirectory(dir);
  assert.equal(
    version.targetFingerprintsByLocale["zh-hant"]?.["common.save"],
    createHash("sha256").update("儲存").digest("hex"),
  );
  writeFileSync(manifest, serializeWebUiDiscoveryArtifact(version.catalogIdentity));
  assert.equal(verifyWebUiDiscoveryArtifact(manifest, dir).status, "verified");
  writeFileSync(english, '{ "common": { "quit": "Quit", "save": "Save" } }\n');
  assert.equal(verifyWebUiDiscoveryArtifact(manifest, dir).status, "verified");

  writeFileSync(english, '{"common":{"save":"Save now","quit":"Quit"}}');
  assert.equal(verifyWebUiDiscoveryArtifact(manifest, dir).status, "mismatch");
  writeFileSync(english, '{"common":{"save":"Save","quit":"Quit"}}');
  writeFileSync(target, '{"common":{"save":"儲存 ","quit":"離開"}}');
  assert.equal(verifyWebUiDiscoveryArtifact(manifest, dir).status, "mismatch");
  writeFileSync(target, '{"common":{"save":"儲存","quit":null}}');
  assert.equal(verifyWebUiDiscoveryArtifact(manifest, dir).status, "mismatch");
  writeFileSync(target, '{"common":{"save":"儲存","quit":"\\ud800"}}');
  assert.equal(verifyWebUiDiscoveryArtifact(manifest, dir).status, "mismatch");
  writeFileSync(target, '{"common":{"save":"儲存","quit":"離開"}}');
  writeFileSync(manifest, '{"schema":2,"catalogIdentity":"unknown"}');
  assert.equal(verifyWebUiDiscoveryArtifact(manifest, dir).status, "mismatch");
});
