/**
 * Pack 22A — Public initiative mini card meta uses warm accent color.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));

function read(relativePath: string): string {
  return readFileSync(path.join(dir, relativePath), "utf8");
}

describe("Pack 22A — public initiative mini card overlay contrast", () => {
  it("keeps the title and metadata white over the lower gradient", () => {
    const css = read("public-initiative-mini-card.css");
    assert.match(css, /\.public-initiative-mini-card__title\s*\{[^}]*color:\s*#fff/s);
    assert.match(css, /\.public-initiative-mini-card__row\s*\{[^}]*color:\s*#fff/s);
    assert.match(css, /linear-gradient\(/);
  });

  it("does not keep the previous body, summary, or accent meta block", () => {
    const css = read("public-initiative-mini-card.css");
    assert.doesNotMatch(css, /\.public-initiative-mini-card__meta\s*\{/);
    assert.doesNotMatch(css, /\.public-initiative-mini-card__summary\s*\{/);
    assert.match(css, /\.public-initiative-mini-card__title\s*\{/);
    assert.match(css, /\.public-initiative-mini-card__divider\s*\{/);
  });

  it("keeps Share outside the navigation Link (nested interactive regression)", () => {
    const card = read("PublicInitiativeMiniCard.tsx");
    const shareIdx = card.indexOf("public-initiative-mini-card__share");
    const linkIdx = card.indexOf('className="public-initiative-mini-card__link"');
    assert.ok(shareIdx > 0 && linkIdx > shareIdx);
    assert.doesNotMatch(
      card.slice(linkIdx),
      /<a |<Link |<button |CivicShareButton/i,
    );
  });
});
