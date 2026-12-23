import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./check-web-ui-catalog-parity.mjs", import.meta.url));

function run(...dirs) {
  const { status, signal, stdout, stderr, error } = spawnSync(
    process.execPath,
    ["--import", "tsx", cli, ...dirs],
    { encoding: "utf8", cwd: fileURLToPath(new URL("..", import.meta.url)) },
  );
  assert.ifError(error);
  assert.equal(signal, null);
  return { status, stdout, stderr };
}

test("the release parity command passes on the checked-in catalogs", () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /WEB\/API catalog parity: PASS/);
});

const english = { en: { common: { save: "Save" } } };
const translated = { uk: { common: { save: "Зберегти" } } };

for (const [label, web, api, diagnostic] of [
  ["missing API file", translated, {}, /uk\t\tmissing-packaged-file/],
  ["missing WEB file", {}, translated, /uk\t\tmissing-web-file/],
  ["missing key", translated, { uk: {} }, /uk\tcommon\.save\tmissing-key/],
  ["extra key", translated, { uk: { ...translated.uk, extra: "Extra" } }, /uk\textra\textra-key/],
  ["changed value", translated, { uk: english.en }, /uk\tcommon\.save\tvalue-mismatch/],
]) {
  test(`the release parity command fails on: ${label}`, (t) => {
    const root = mkdtempSync(join(tmpdir(), "hu-catalog-parity-"));
    t.after(() => rmSync(root, { force: true, recursive: true }));
    const dirs = ["web", "api"].map((side) => join(root, side));
    for (const [dir, catalogs] of [
      [dirs[0], web],
      [dirs[1], api],
    ]) {
      mkdirSync(dir);
      for (const [locale, tree] of Object.entries({ ...english, ...catalogs })) {
        writeFileSync(join(dir, `${locale}.json`), JSON.stringify(tree));
      }
    }

    const result = run(...dirs);
    assert.equal(result.status, 1, result.stdout || result.stderr);
    assert.match(result.stderr, diagnostic);
  });
}
