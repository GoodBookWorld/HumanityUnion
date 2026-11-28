import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { translateAssistantPageLabel } from "./assistant-page-label.js";

describe("assistant page labels", () => {
  it("translates a catalog key and ignores an unknown key", () => {
    const seen: string[] = [];
    const label = translateAssistantPageLabel((key) => {
      seen.push(key);
      return `translated:${key}`;
    }, "assistant.modal.pageVolunteer");
    assert.equal(label, "translated:assistant.modal.pageVolunteer");
    assert.deepEqual(seen, ["assistant.modal.pageVolunteer"]);
    assert.equal(translateAssistantPageLabel(() => "unused", "assistant.modal.notAPage"), null);
  });
});
