import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  loadInitiativeCoverCropSource,
  validateUncroppedInitiativeCoverSource,
} from "../media-upload/initiative-cover-crop";

function read(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

test("uncropped cover validation accepts landscape, square, and portrait without requiring the recommended size", async (t) => {
  let dimensions: [number, number] | undefined;
  const released = t.mock.method(URL, "revokeObjectURL", URL.revokeObjectURL);
  const imageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "Image");
  class FixtureImage {
    naturalWidth = dimensions?.[0] ?? 0;
    naturalHeight = dimensions?.[1] ?? 0;
    onload?: () => void;
    onerror?: () => void;

    set src(_url: string) {
      if (dimensions) {
        this.onload?.();
      } else {
        this.onerror?.();
      }
    }
  }
  Object.defineProperty(globalThis, "Image", { configurable: true, value: FixtureImage });
  t.after(() => {
    if (imageDescriptor) {
      Object.defineProperty(globalThis, "Image", imageDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, "Image");
    }
  });
  const file = new File(["fixture"], "cover.png", { type: "image/png" });

  for (const shape of [[600, 300], [400, 400], [80, 600]] as const) {
    dimensions = [...shape];
    await validateUncroppedInitiativeCoverSource(file);
  }
  assert.equal(released.mock.callCount(), 3);

  // Standard's minimum for crop editing is unchanged; Public Choice guidance is advisory.
  await assert.rejects(loadInitiativeCoverCropSource(file), /at least 128×128/);
  dimensions = undefined;
  await assert.rejects(validateUncroppedInitiativeCoverSource(file), /Unable to read image file/);
  await assert.rejects(
    validateUncroppedInitiativeCoverSource(new File(["fixture"], "cover.gif", { type: "image/gif" })),
    /Unsupported image type/,
  );
  assert.equal(released.mock.callCount(), 5);
});

test("all initiative forms use the shared field; only Public Choice uploads and previews the original", () => {
  const sharedForm = read("../initiatives/components/InitiativeFormFields.tsx");
  assert.match(sharedForm, /<InitiativeCoverMediaField[\s\S]+?preserveImageAspectRatio=\{presentation\.isPublicChoice\}/);
  for (const file of [
    "../initiatives/components/StartNewInitiativeButton.tsx",
    "../initiatives/components/InitiativeDraftEditor.tsx",
    "../initiatives/components/InitiativePublishedEditor.tsx",
    "../administration/components/EditorInitiativeEditPanel.tsx",
  ]) {
    const form = read(file);
    assert.match(form, /<InitiativeFormFields[\s\S]+?lifecycleProfile=/);
    assert.match(form, /onUncroppedImageUploadPendingChange=\{setCoverUploadPending\}/);
  }
  const field = read("../media-upload/components/InitiativeCoverMediaField.tsx");
  assert.match(field, /await validateUncroppedInitiativeCoverSource\(originalFile\);\s+await onImageUpload\(originalFile\);/);
  assert.match(field, /!preserveImageAspectRatio && cropSource \? \(\s+<ImageCropZoomEditor/);
  assert.match(field, /t\("manage\.cover\.publicChoiceImageGuidance"\)/);
  const css = read("../media-upload/components/initiative-cover-media-field.css");
  assert.match(css, /__preview--uncropped\s*\{[^}]*aspect-ratio:\s*auto/);
  assert.match(css, /__preview--uncropped .initiative-cover-media-field__image\s*\{[^}]*object-fit:\s*contain/);
});

test("the election intro reuses hero layout and uses the full approved cover with election controls intact", () => {
  const page = read("./components/PublicChoiceElectionPage.tsx");
  assert.match(page, /resolveInitiativeCoverMedia\(initiative\.metadata\)/);
  assert.match(page, /coverMedia\?\.type === "image"\s+\? resolveMediaUrl\(coverMedia\.url\)/);
  assert.match(page, /className="pie-page pie-election-page__hero-shell">\s*<section className="pie-hero pie-election-page__intro"/);
  assert.match(page, /className="pie-hero__top"[\s\S]+?className="pie-hero__image"[\s\S]+?className="pie-hero__title"[\s\S]+?className="pie-hero__description"/);
  assert.match(page, /<dt>\{t\("hero\.status"\)\}<\/dt><dd>\{electionStatusLabel\}[\s\S]+?votingOpen[\s\S]+?href=\{overviewVoteHref\}/);
  assert.match(page, /className="pie-hero__description"[\s\S]+?chrome="body"[\s\S]+?content=\{initiativePresentation\.description\}/);
  assert.match(page, /className="pie-election-page pie-election-page--expired"/);
  assert.match(page, /<\/section>\s*<\/div>\s*<div className="pie-page pie-election-page__results">/);
  const css = read("./public-initiative-experience.css");
  assert.match(css, /__intro-media\s*\{[^}]*aspect-ratio:\s*auto;[^}]*overflow:\s*visible/);
  assert.match(css, /__intro-media .pie-hero__image\s*\{[^}]*object-fit:\s*contain/);
});
