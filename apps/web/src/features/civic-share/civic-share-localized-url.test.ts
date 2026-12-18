import assert from "node:assert/strict";
import { it } from "node:test";

import {
  buildPublicInitiativeSharePayload,
  buildPublicPetitionSharePayload,
  shareCivicChannel,
  shareCivicViaNative,
} from "./civic-share.actions";
import { isCivicSharePayloadPublic } from "./civic-share.types";
import { buildLinkedInShareUrl, resolveAbsoluteCivicShareUrl } from "./civic-share.urls";

const origin = "https://staging.example";
const initiativeId = "river/2026";
const localeFreePath = "/initiatives/public/river%2F2026";
const localizedPath = `/zh-hant${localeFreePath}`;
const initiative = { initiativeId, title: "Clean River", origin };
const petition = { ...initiative, petitionId: "petition:two", title: "Protect the River" };

it("shares the SEO self-canonical path only for the current initiative", () => {
  const shareUrl = (canonicalSharePath?: string) =>
    buildPublicInitiativeSharePayload({ ...initiative, canonicalSharePath }).url;

  assert.equal(shareUrl(localizedPath), `${origin}${localizedPath}`);
  // No authoritative localized path (cards), or SEO canonicalized back to the base document.
  assert.equal(shareUrl(), `${origin}${localeFreePath}`);
  assert.equal(shareUrl(localeFreePath), `${origin}${localeFreePath}`);

  assert.equal(shareUrl("/zh-hant/initiatives/public/another"), `${origin}${localeFreePath}`);
  assert.equal(shareUrl(`//other.example${localeFreePath}`), `${origin}${localeFreePath}`);
});

it("preserves petition selection, other query values, fragment, and reference origin", () => {
  const payload = buildPublicPetitionSharePayload({
    ...petition,
    canonicalSharePath: localizedPath,
    shareUrl: `https://public.example${localeFreePath}?ref=archive&petition=old&ref=nav#petition-reading`,
  });
  const url = new URL(payload.url);
  assert.equal(url.origin, "https://public.example");
  assert.equal(url.pathname, localizedPath);
  assert.deepEqual(url.searchParams.getAll("ref"), ["archive", "nav"]);
  assert.deepEqual(url.searchParams.getAll("petition"), [petition.petitionId]);
  assert.equal(url.hash, "#petition-reading");
  assert.equal(isCivicSharePayloadPublic(payload), true);

  const deepLink = "?petition=petition%3Atwo#petition";
  assert.equal(
    buildPublicPetitionSharePayload({ ...petition, canonicalSharePath: localizedPath }).url,
    `${origin}${localizedPath}${deepLink}`,
  );
  assert.equal(
    buildPublicPetitionSharePayload({
      ...petition,
      canonicalSharePath: localizedPath,
      shareUrl: localeFreePath,
    }).url,
    `${origin}${localizedPath}${deepLink}`,
  );
  assert.equal(
    buildPublicPetitionSharePayload({
      ...petition,
      canonicalSharePath: localeFreePath,
      shareUrl: `${localeFreePath}#petition`,
    }).url,
    `${origin}${localeFreePath}${deepLink}`,
  );
});

it("does not turn a non-public petition reference into a shareable URL", async () => {
  const payload = buildPublicPetitionSharePayload({
    ...petition,
    canonicalSharePath: localizedPath,
    shareUrl: `/workspace${localeFreePath}#petition`,
  });
  assert.equal(isCivicSharePayloadPublic(payload), false);
  assert.equal((await shareCivicChannel("copy", payload)).ok, false);
});

it("sends the same localized deep link through all seven share actions", async (t) => {
  const payload = buildPublicPetitionSharePayload({
    ...petition,
    origin: "",
    canonicalSharePath: localizedPath,
    shareUrl: `${localeFreePath}?ref=nav#petition`,
    optionalText: "Keep it clean.",
  });
  const expected = `${origin}${localizedPath}?ref=nav&petition=petition%3Atwo#petition`;
  const location = { href: `${origin}/fr/initiatives/public/some-other-document`, origin };
  const opened: string[] = [];
  const copied: string[] = [];
  const shared: ShareData[] = [];
  let canShare = true;

  const mockBrowserGlobal = (key: "window" | "navigator", value: object) => {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) {
        Object.defineProperty(globalThis, key, original);
      } else {
        Reflect.deleteProperty(globalThis, key);
      }
    });
  };
  mockBrowserGlobal("window", { location, open: (url: string) => opened.push(url) });
  mockBrowserGlobal("navigator", {
    canShare: () => canShare,
    share: async (data: ShareData) => { shared.push(data); },
    clipboard: { writeText: async (url: string) => { copied.push(url); } },
  });

  for (const [channel, param] of [["facebook", "u"], ["x", "url"]] as const) {
    assert.equal((await shareCivicChannel(channel, payload)).ok, true);
    assert.equal(new URL(opened.at(-1)!).searchParams.get(param), expected);
  }
  assert.equal(new URL(opened[1]).searchParams.get("text"), "Keep it clean.");
  const linkedIn = new URL(buildLinkedInShareUrl(resolveAbsoluteCivicShareUrl(payload.url)));
  assert.equal(linkedIn.origin + linkedIn.pathname, "https://www.linkedin.com/sharing/share-offsite/");
  assert.deepEqual([...linkedIn.searchParams.entries()], [["url", expected]]);

  assert.equal((await shareCivicChannel("email", payload)).ok, true);
  const email = new URL(location.href);
  assert.equal(email.protocol, "mailto:");
  assert.equal(email.searchParams.get("subject"), petition.title);
  assert.equal(email.searchParams.get("body"), `Keep it clean.\n\n${expected}`);

  assert.equal((await shareCivicChannel("copy", payload)).ok, true);
  assert.equal((await shareCivicViaNative(payload)).ok, true);
  assert.equal((await shareCivicChannel("instagram", payload)).ok, true);
  assert.deepEqual(shared.map((data) => data.url), [expected, expected]);

  canShare = false;
  assert.equal((await shareCivicChannel("instagram", payload)).ok, true);
  assert.deepEqual(copied, [expected, expected]);
});
