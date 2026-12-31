"use client";

import { type ComponentProps, useEffect, useState } from "react";

import {
  isInitiativeLifecycleAuthorWorkspaceStage,
  resolveInitiativeLifecycleProfile,
  type InitiativeLifecycleProfile,
} from "@hu/types";

import { getInitiativeActiveAlliesTeam } from "../../initiative-active-allies/api";
import { InitiativeLifecycleWorkingSidebar } from "../../initiative-lifecycle-stage-workspace";
import { PublicExperienceSidebar } from "./PublicExperienceSidebar";

type CollaborationTab = "channel" | "sessions";

type PublicExperienceSidebarProps = ComponentProps<typeof PublicExperienceSidebar>;

interface PublicExperienceSidebarOrChannelProps extends PublicExperienceSidebarProps {
  /**
   * Retained for the experience page contract. Standard Initiative sidebars
   * no longer swap to Channel/Sessions based on overall lifecycle progress.
   */
  currentStageId: string;
  /** Canonical Lifecycle Profile from the experience projection (Fix 02 Archive gating). */
  lifecycleProfile?: InitiativeLifecycleProfile | string | null;
  /**
   * Communication UX Pack 03.7 Part 10 — Channel/Sessions now live on the
   * Messages workspace. The prop remains so existing page/hash wiring stays
   * intact without mounting collaboration UI in the Initiative sidebar.
   */
  collaborationTab?: CollaborationTab;
  /**
   * Initiative Lifecycle — Part A Completion Part 4/6 — the nav-SELECTED
   * stage (`null` when the lifecycle panel is not showing), distinct from
   * `currentStageId` (the Initiative's overall progress). Author working-
   * sidebar tools are contextual to whichever stage the Author is actively
   * viewing, so this must track navigation, not overall progress.
   */
  workspaceStageId?: string | null;
  onOpenPublicPreview?: () => void;
  onNavigateStage?: (stageId: string, hash: string) => void;
  /**
   * Initiative Lifecycle — Part B, Section 7 (Public Preview): while the
   * Author has toggled the shared shell into Public Preview, the sidebar
   * must show exactly what a visitor would see — the Public Sidebar —
   * never the Author's own Working Sidebar.
   */
  isStagePreviewMode?: boolean;
  /**
   * Phase 02 — when Allies team fetch fails, stewards must still resolve as
   * Author so Author Mode tools do not disappear due to an optional Allies
   * projection failure.
   */
  isInitiativeSteward?: boolean;
  /** HU-LC-05C.4C.7F.7N.1 — retained page contract; Channel title parity is owned by Messages. */
  initiativeDisplayTitle?: string | null;
}

/**
 * HU-INITIATIVE-SIDEBAR-01 / 01B — Standard Initiative detail pages share one
 * civic right sidebar. Channel/Sessions membership must not replace that
 * sidebar. Author Working Sidebar remains the lifecycle-stage authoring
 * surface because stage assistant insights, draft completeness, and the
 * Commitment/Tracking inboxes live only there. Public Choice and admin
 * read-only keep the allowlisted public sidebar.
 */
export function PublicExperienceSidebarOrChannel({
  currentStageId: _currentStageId,
  lifecycleProfile,
  collaborationTab: _collaborationTab,
  workspaceStageId,
  onOpenPublicPreview,
  onNavigateStage,
  isStagePreviewMode = false,
  isInitiativeSteward = false,
  initiativeDisplayTitle: _initiativeDisplayTitle = null,
  ...sidebarProps
}: PublicExperienceSidebarOrChannelProps) {
  const [viewerRole, setViewerRole] = useState<"author" | "active_ally" | "other" | "loading">(
    () => (isInitiativeSteward ? "author" : "loading"),
  );

  useEffect(() => {
    let cancelled = false;
    if (!isInitiativeSteward) {
      setViewerRole("loading");
    } else {
      setViewerRole("author");
    }

    getInitiativeActiveAlliesTeam(sidebarProps.initiativeId)
      .then((team) => {
        if (cancelled) {
          return;
        }

        // Phase 03 — stewardship wins over Allies projection for Author Mode.
        if (isInitiativeSteward) {
          setViewerRole("author");
          return;
        }

        setViewerRole(
          team.viewerRole === "author" || team.viewerRole === "active_ally" ? team.viewerRole : "other",
        );
      })
      .catch(() => {
        if (!cancelled) {
          setViewerRole(isInitiativeSteward ? "author" : "other");
        }
      });

    return () => {
      cancelled = true;
    };
  }, [sidebarProps.initiativeId, isInitiativeSteward]);

  const isPublicChoice =
    resolveInitiativeLifecycleProfile(lifecycleProfile) === "PUBLIC_CHOICE";

  /**
   * Fix 07B — PUBLIC_CHOICE Overview always uses the public allowlisted sidebar.
   * Author must not enter Working Sidebar or Channel on PC.
   */
  if (sidebarProps.readOnly || isPublicChoice) {
    return <PublicExperienceSidebar {...sidebarProps} lifecycleProfile={lifecycleProfile} />;
  }

  // Initiative Lifecycle Part A Completion Part 4/6 — Author working sidebar
  // remains available only while a stage-specific lifecycle panel is selected.
  // Active Allies stay on the civic sidebar; Channel/Sessions are reached
  // through the Messages workspace rather than this Initiative sidebar slot.
  if (
    !isStagePreviewMode &&
    viewerRole === "author" &&
    workspaceStageId &&
    isInitiativeLifecycleAuthorWorkspaceStage(workspaceStageId) &&
    onOpenPublicPreview &&
    onNavigateStage
  ) {
    return (
      <InitiativeLifecycleWorkingSidebar
        initiativeId={sidebarProps.initiativeId}
        stageId={workspaceStageId}
        lifecycleProfile={lifecycleProfile}
        ballotMode={sidebarProps.ballotMode}
        onOpenPublicPreview={onOpenPublicPreview}
        onNavigateNextStage={onNavigateStage}
        supportStatistics={sidebarProps.statistics}
        onSupportSignalChange={sidebarProps.onSignalChange}
        onSupportBookmarkToggle={sidebarProps.onBookmarkToggle}
        supportBusy={sidebarProps.supportBusy}
      />
    );
  }

  return <PublicExperienceSidebar {...sidebarProps} lifecycleProfile={lifecycleProfile} />;
}
