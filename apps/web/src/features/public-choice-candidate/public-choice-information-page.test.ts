import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createTranslator } from "next-intl";

import { ApiRequestError } from "../../lib/api-client";
import { updateAdminPublicChoiceCandidate } from "../administration/admin-public-choice-api";
import { updateEditorPublicChoiceCandidate } from "../administration/editor-panel-api";
import {
  createPublicChoiceCandidate,
  isInvalidPublicChoiceInformationPageUrlError,
  updatePublicChoiceCandidate,
} from "./api";

const locales = ["en", "ar", "de", "es", "fr", "he", "ka", "pt", "uk", "zh-Hant"];
const keys = [
  "collaboration.vote.campaignPage",
  "publicChoice.candidateSubmit.campaignUrlLabel",
  "publicChoice.candidateSubmit.informationPageUrlLabel",
  "publicChoice.candidateSubmit.invalidInformationPageUrl",
  "publicChoice.candidateSubmit.candidateManagerHelper",
];
const english = [
  "Information page",
  "Information page URL (optional)",
  "Information page URL",
  "Information page must be a valid http or https URL.",
  "Add the people or options voters can choose. Use the Initiative media upload for photos. The information page must use http or https.",
];

test("Information page labels, guidance, and validation are translated in all WEB and API catalogs", () => {
  for (const locale of locales) {
    const web = new URL(`../i18n/messages/${locale}.json`, import.meta.url);
    const api = new URL(
      `../../../../api/assets/packaged-web-ui-catalogs/${locale}.json`,
      import.meta.url,
    );
    const resolve = (path: URL) => {
      const t = createTranslator({
        locale,
        messages: JSON.parse(readFileSync(path, "utf8")),
        namespace: "initiativeExperience",
        onError: (error) => {
          throw error;
        },
      });
      return keys.map((key) => t(key));
    };
    const labels = resolve(web);
    assert.deepEqual(labels, resolve(api), locale);
    if (locale === "en") {
      assert.deepEqual(labels, english);
    } else {
      labels.forEach((value, index) => {
        assert.ok(value.trim(), `${locale}: ${keys[index]}`);
        assert.notEqual(value, english[index], `${locale}: ${keys[index]}`);
      });
    }
  }
});

test("candidate writes retain campaignPageUrl and expose the typed URL error to the WEB", async (t) => {
  const campaignPageUrl = "not a URL";
  const code = "PUBLIC_CHOICE_INFORMATION_PAGE_URL_INVALID";
  const message = "Information page must be a valid http or https URL.";
  const write = t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(JSON.parse(String(init?.body)).campaignPageUrl, campaignPageUrl);
    return Response.json(
      { success: false, data: null, meta: { code }, links: {}, message },
      { status: 400 },
    );
  });

  const requests = [
    () => createPublicChoiceCandidate("initiative", { name: "Candidate", campaignPageUrl }),
    () => updatePublicChoiceCandidate("initiative", "candidate", { campaignPageUrl }),
    () =>
      updateAdminPublicChoiceCandidate({
        initiativeId: "initiative",
        candidateId: "candidate",
        campaignPageUrl,
      }),
    () => updateEditorPublicChoiceCandidate("initiative", "candidate", { campaignPageUrl }),
  ];
  for (const request of requests) {
    await assert.rejects(request, isInvalidPublicChoiceInformationPageUrlError);
  }
  assert.equal(write.mock.callCount(), requests.length);
  assert.equal(
    isInvalidPublicChoiceInformationPageUrlError(new ApiRequestError(message, 400)),
    false,
  );
});
