/**
 * HU-INITIATIVE-SIDEBAR-01 — unified Standard Initiative sidebar and Revision History presentation.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { loadUiMessagesForLocale } from "../i18n/load-ui-messages.js";
import { resolveInitiativeExperienceMessage } from "./initiative-experience-i18n.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const webSrc = path.resolve(here, "../..");

function readWeb(relative: string): string {
  return readFileSync(path.join(webSrc, relative), "utf8");
}

describe("HU-INITIATIVE-SIDEBAR-01 — unified Standard Initiative sidebar", () => {
  it("does not mount Channel/Sessions in the Standard Initiative sidebar slot", () => {
    const sidebarSlot = readWeb(
      "features/public-initiative-experience/components/PublicExperienceSidebarOrChannel.tsx",
    );
    const page = readWeb(
      "features/public-initiative-experience/components/PublicInitiativeExperiencePage.tsx",
    );
    const groupChat = readWeb(
      "features/initiative-group-chat/components/InitiativeGroupChatWorkspace.tsx",
    );

    assert.match(page, /PublicExperienceSidebarOrChannel/);
    assert.doesNotMatch(sidebarSlot, /<InitiativeCollaborationWorkspace/);
    assert.doesNotMatch(sidebarSlot, /icc-channel/);
    assert.doesNotMatch(sidebarSlot, /showChannel/);
    assert.match(sidebarSlot, /return <PublicExperienceSidebar \{\.\.\.sidebarProps\} lifecycleProfile=\{lifecycleProfile\} \/>;/);
    assert.match(groupChat, /InitiativeCollaborationWorkspace/);
  });

  it("keeps the Standard civic widget order and Public Choice allowlist", () => {
    const sidebar = readWeb(
      "features/public-initiative-experience/components/PublicExperienceSidebar.tsx",
    );
    const standardAt = sidebar.indexOf("<PublicInitiativeSupportStatistics");
    const pcBlock = sidebar.slice(sidebar.indexOf("if (isPublicChoice)"), standardAt);
    const standardBlock = sidebar.slice(standardAt);

    assert.doesNotMatch(pcBlock, /PublicInitiativeSupportStatistics/);
    assert.doesNotMatch(pcBlock, /InitiativeActiveAlliesWidget/);
    assert.doesNotMatch(pcBlock, /PublicInitiativeRevisionHistory/);
    assert.match(pcBlock, /PublicChoiceElectionSidebarWidget/);
    assert.match(pcBlock, /DeferredRelatedInitiatives/);

    const supportAt = standardBlock.indexOf("PublicInitiativeSupportStatistics");
    const participationAt = standardBlock.indexOf("YourParticipationPanel");
    const alliesAt = standardBlock.indexOf("InitiativeActiveAlliesWidget");
    const revisionsAt = standardBlock.indexOf("PublicInitiativeRevisionHistory");
    const relatedAt = standardBlock.indexOf("DeferredRelatedInitiatives");

    assert.ok(supportAt >= 0);
    assert.ok(participationAt > supportAt);
    assert.ok(alliesAt > participationAt);
    assert.ok(revisionsAt > alliesAt);
    assert.ok(relatedAt > revisionsAt);
    assert.doesNotMatch(sidebar, /PublicInitiativeLatestInitiatives/);
    assert.doesNotMatch(standardBlock, /PublicInitiativeLatestInitiatives/);
  });

  it("keeps the Author Working Sidebar for stage-only authoring tools", () => {
    const sidebarSlot = readWeb(
      "features/public-initiative-experience/components/PublicExperienceSidebarOrChannel.tsx",
    );
    const workingSidebar = readWeb(
      "features/initiative-lifecycle-stage-workspace/components/InitiativeLifecycleWorkingSidebar.tsx",
    );
    const stageWorkspace = readWeb(
      "features/initiative-lifecycle-stage-workspace/components/InitiativeLifecycleStageWorkspace.tsx",
    );

    assert.match(sidebarSlot, /<InitiativeLifecycleWorkingSidebar/);
    assert.match(sidebarSlot, /viewerRole === "author"/);
    assert.match(sidebarSlot, /isInitiativeLifecycleAuthorWorkspaceStage/);
    assert.match(workingSidebar, /InitiativeImplementationCommitmentProposalInbox/);
    assert.match(workingSidebar, /InitiativeImplementationTrackingProgressInbox/);
    assert.match(workingSidebar, /HumanityUnionAssistantOpenButton/);
    assert.match(workingSidebar, /author\.sidebar\.draftCompleteness/);
    assert.match(stageWorkspace, /author\.shared\.publicPreview/);
    assert.match(stageWorkspace, /author\.shared\.nextStage/);
  });

  it("stacks Revision History version, status labels, and date without a technical initiative id", async () => {
    const revisions = readWeb(
      "features/public-initiative-experience/components/PublicInitiativeRevisionHistory.tsx",
    );
    const css = readWeb("features/public-initiative-experience/public-initiative-experience.css");

    assert.match(revisions, /pie-revisions__version/);
    assert.match(revisions, /pie-revisions__status/);
    assert.match(revisions, /pie-revisions__badge--current/);
    assert.match(revisions, /pie-revisions__badge--original/);
    assert.match(revisions, /pie-revisions__date/);
    assert.match(revisions, /sidebar\.revisions\.routeNote/);
    assert.doesNotMatch(revisions, /initiativeId\}/);
    assert.doesNotMatch(revisions, /pie-revisions__initiative-id/);
    assert.match(css, /\.pie-revisions__item[\s\S]*display:\s*grid/);
    assert.match(css, /\.pie-revisions__summary[\s\S]*margin-block-start:/);

    const heCatalog = (await import("../i18n/messages/he.json", { with: { type: "json" } })).default;
    const catalogs = [
      ["en", (await loadUiMessagesForLocale("en")).messages],
      ["uk", (await loadUiMessagesForLocale("uk")).messages],
      ["ar", (await loadUiMessagesForLocale("ar")).messages],
      ["he", heCatalog],
    ] as const;

    for (const [, messages] of catalogs) {
      const routeNote = resolveInitiativeExperienceMessage(
        messages,
        "sidebar.revisions.routeNote",
      );
      const currentLabel = resolveInitiativeExperienceMessage(
        messages,
        "sidebar.revisions.currentLabel",
      );
      const originalLabel = resolveInitiativeExperienceMessage(
        messages,
        "sidebar.revisions.originalLabel",
      );
      assert.ok(routeNote);
      assert.ok(currentLabel);
      assert.ok(originalLabel);
      assert.doesNotMatch(routeNote, /\{initiativeId\}/);
      assert.doesNotMatch(routeNote, /<id>/);
    }

    const en = await loadUiMessagesForLocale("en");
    assert.equal(
      resolveInitiativeExperienceMessage(en.messages, "sidebar.revisions.routeNote"),
      "View revisions in the Revision stage.",
    );
  });
});
