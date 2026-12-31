import assert from "node:assert/strict";
import { test } from "node:test";

import {
  inspectTranslationCatalogPath,
  isSafeTranslationCatalogPath,
  prepareTranslationReviewCandidate,
} from "../apps/api/src/modules/web-ui-message-packs/discover-translation-candidates.js";
import { discoverWebUiTranslationReview } from "./discover-web-ui-translation-review.js";

const batch = { id: "ui-changes", title: "UI wording changes" };

test("shared catalog inspection distinguishes own nested values, absence, conflicts, and aliases", () => {
  const path = "common.group.label";
  assert.equal(isSafeTranslationCatalogPath(path), true);
  for (const unsafe of ["", "common..label", "common.prototype.label", "a".repeat(513)]) {
    assert.equal(isSafeTranslationCatalogPath(unsafe), false);
    assert.deepEqual(inspectTranslationCatalogPath({}, unsafe), { kind: "blocked" });
  }
  const tree = { common: { group: { label: " Exact ", nullable: null } } };
  assert.deepEqual(inspectTranslationCatalogPath(tree, path), {
    kind: "present",
    value: " Exact ",
  });
  assert.deepEqual(inspectTranslationCatalogPath(tree, "common.group.nullable"), {
    kind: "present",
    value: null,
  });
  assert.deepEqual(inspectTranslationCatalogPath(Object.create(tree), path), { kind: "missing" });
  assert.deepEqual(inspectTranslationCatalogPath({ common: { group: [] } }, path), {
    kind: "blocked",
  });
  assert.deepEqual(inspectTranslationCatalogPath({ ...tree, "common.group": {} }, path), {
    kind: "ambiguous",
  });
  assert.deepEqual(inspectTranslationCatalogPath({ common: { "group.label": "Alias" } }, path), {
    kind: "ambiguous",
  });
  const withAccessor = {
    get common(): never {
      throw new Error("Inspection must not call this getter");
    },
  };
  assert.deepEqual(inspectTranslationCatalogPath(withAccessor, path), { kind: "blocked" });
});

test("shared candidate preparation accepts unchanged published wording for confirmation", () => {
  const result = prepareTranslationReviewCandidate({
    locale: "fr",
    path: "common.save",
    source: "Save",
    previousSource: "Save",
    published: { common: { save: " Enregistrer " } },
    target: " Enregistrer ",
  });
  assert.deepEqual(result, {
    candidate: {
      locale: "fr",
      path: "common.save",
      source: "Save",
      operation: "confirm",
      expectedTarget: " Enregistrer ",
      target: " Enregistrer ",
    },
    reason: null,
  });
});

test("shared candidate preparation rejects conflicts and enforces discovery policies", () => {
  const input = {
    locale: "fr",
    path: "common.save",
    source: "Save",
    published: {},
    target: "Enregistrer",
  };
  for (const [changes, reason] of [
    [{ published: { common: { save: undefined } } }, /published/],
    [{ published: { ...input.published, "common.save": "Ancien" } }, /published/],
    [{ path: "seo.title" }, /localization lifecycle coverage/],
    [{ path: "workspace.administration.title" }, /localization lifecycle coverage/],
    [{ path: "legalPublic.privacy" }, /Privacy Policy/],
    [{ source: "Save at Humanity Union Society" }, /Humanity Union Society/],
    [{ previousSource: "Café", target: " Cafe\u0301 " }, /previous English/],
    [{ source: "Total: {count, number}", target: "Total : {count}" }, /ICU/],
    [{ published: { common: { save: "a".repeat(8_193) } } }, /manifest length/],
  ] as const) {
    const result = prepareTranslationReviewCandidate({ ...input, ...changes });
    assert.equal(result.candidate, null);
    assert.match(result.reason ?? "", reason);
  }
});

test("discovers source and target-only edits, binding each operation to exact published wording", () => {
  const { document, skipped } = discoverWebUiTranslationReview({
    ...batch,
    baseEnglish: {
      common: { edit: "Save", approved: "Send now", unrelated: "Exit", removed: "Old" },
      workspace: { submit: "Confirm" },
    },
    english: {
      common: { edit: "Save changes", approved: "Send now", unrelated: "Exit", new: "Details" },
      workspace: { submit: "Confirm" },
    },
    locales: [
      {
        locale: "zh-Hant",
        baseTarget: { common: { edit: "儲存" } },
        packagedTarget: { common: { edit: "儲存變更", new: "詳細資訊" } },
        published: { common: { edit: " 儲存 ", new: "詳細資訊" } },
      },
      {
        locale: "fr",
        baseTarget: {
          common: {
            edit: "Enregistrer",
            approved: "Envoyer",
            unrelated: "Quitter",
            removed: "Ancien",
          },
          workspace: { submit: "Valider" },
        },
        packagedTarget: {
          common: {
            edit: "Enregistrer",
            approved: "Envoyer maintenant",
            unrelated: "Quitter",
            new: "Détails",
          },
          workspace: { submit: "Confirmer" },
        },
        published: {
          common: {
            edit: "Enregistrer",
            approved: "Envoyer maintenant",
            unrelated: "Fermer",
            removed: "Ancien",
          },
          workspace: { submit: "" },
        },
      },
    ],
  });

  assert.deepEqual(skipped, []);
  assert.deepEqual(document, {
    schemaVersion: 1,
    batches: [
      {
        ...batch,
        entries: [
          {
            locale: "fr",
            path: "common.edit",
            operation: "confirm",
            source: "Save changes",
            previousSource: "Save",
            expectedTarget: "Enregistrer",
            target: "Enregistrer",
          },
          {
            locale: "fr",
            path: "common.new",
            operation: "insert",
            source: "Details",
            expectedTarget: null,
            target: "Détails",
          },
          {
            locale: "fr",
            path: "workspace.submit",
            operation: "replace",
            source: "Confirm",
            expectedTarget: "",
            target: "Confirmer",
          },
          {
            locale: "zh-Hant",
            path: "common.edit",
            operation: "replace",
            source: "Save changes",
            previousSource: "Save",
            expectedTarget: " 儲存 ",
            target: "儲存變更",
          },
          {
            locale: "zh-Hant",
            path: "common.new",
            operation: "confirm",
            source: "Details",
            expectedTarget: "詳細資訊",
            target: "詳細資訊",
          },
        ],
      },
    ],
  });
});

test("skips unsafe, out-of-scope, protected and structurally unusable discoveries", () => {
  const { document, skipped } = discoverWebUiTranslationReview({
    ...batch,
    baseEnglish: { common: { oldCopy: "Old wording" } },
    english: {
      common: {
        ["__proto__"]: { value: "Unsafe" },
        constructor: "Unsafe",
        ["literal.dot"]: "Ambiguous",
        publishedAlias: "Ambiguous published",
        branch: { child: "Child" },
        blankSource: " ",
        blankTarget: "Title",
        currentCopy: "Copied English",
        oldCopy: "New wording",
        placeholder: "Hello {name}",
        format: "Total: {count, number}",
        tags: "<link>Click</link>",
        route: "Visit /account/preferences",
        marker: "Open",
        object: "Section",
        nullLeaf: "Empty",
      },
      workspace: { editorialPage: { title: "Steward" } },
      legalPublic: { privacy: "Policy" },
      seo: { title: "Site" },
    },
    locales: [
      {
        locale: "fr",
        baseTarget: {},
        packagedTarget: {
          common: {
            publishedAlias: "Ambigu",
            branch: { child: "Enfant" },
            blankSource: "Titre",
            blankTarget: " ",
            currentCopy: " Copied English ",
            oldCopy: "Old wording",
            placeholder: "Bonjour",
            format: "Total : {count}",
            tags: "<link>Cliquer",
            route: "Visiter /account/contact",
            marker: "Ouvrir ⟦w0⟧",
            object: "Rubrique",
            nullLeaf: "Vide",
          },
          workspace: { editorialPage: { title: "Rédaction" } },
          legalPublic: { privacy: "Politique" },
          seo: { title: "Site WEB" },
        },
        published: {
          "common.publishedAlias": "Ancien texte",
          common: { branch: "Une valeur", object: {}, nullLeaf: null },
        },
      },
    ],
  });

  assert.deepEqual(document, { schemaVersion: 1, batches: [] });
  const reasons = Object.fromEntries(skipped.map(({ path, reason }) => [path, reason]));
  assert.deepEqual(Object.keys(reasons).sort(), [
    "common.__proto__.value",
    "common.blankSource",
    "common.blankTarget",
    "common.branch.child",
    "common.constructor",
    "common.currentCopy",
    "common.format",
    "common.literal.dot",
    "common.marker",
    "common.nullLeaf",
    "common.object",
    "common.oldCopy",
    "common.placeholder",
    "common.publishedAlias",
    "common.route",
    "common.tags",
    "legalPublic.privacy",
  ]);
  assert.match(reasons["common.branch.child"]!, /published/);
  assert.match(reasons["common.publishedAlias"]!, /published/);
  assert.match(reasons["common.oldCopy"]!, /previous English/);
  assert.match(reasons["common.format"]!, /ICU/);
  assert.match(reasons["common.tags"]!, /ICU/);
});

test("rejects duplicate snapshots for one normalized locale", () => {
  const catalog = { published: {}, baseTarget: {}, packagedTarget: {} };
  assert.throws(
    () =>
      discoverWebUiTranslationReview({
        ...batch,
        baseEnglish: {},
        english: {},
        locales: [
          { ...catalog, locale: "zh-Hant" },
          { ...catalog, locale: "zh-hant" },
        ],
      }),
    /Duplicate published export locale/,
  );
});
