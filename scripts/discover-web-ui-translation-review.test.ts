import assert from "node:assert/strict";
import { test } from "node:test";

import { discoverWebUiTranslationReview } from "./discover-web-ui-translation-review.js";

const batch = { id: "ui-changes", title: "UI wording changes" };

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
