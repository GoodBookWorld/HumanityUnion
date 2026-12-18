"use client";

import type { Initiative, PublicInitiativeExperienceProjection } from "@hu/types";
import {
  isInitiativeLifecycleAuthorWorkspaceStage,
  resolveParticipantFacingCurrentStageId,
} from "@hu/types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";

import { toggleInitiativeBookmark, updateInitiativeSupportSignal } from "../api";
import { InitiativeExperienceRefreshProvider } from "../initiative-experience-refresh-context";
import { isLifecycleStageSelectable } from "../lifecycle-stage-navigation";
import {
  publicSafeOptionalSectionMessage,
  resolveLifecycleShellHash,
  selectLifecycleNavStagesForDisplay,
} from "../initiative-lifecycle-shell";
import { resolveLifecycleStageDisplayLabel } from "../initiative-experience-i18n";
import { useControlledLifecyclePreferredTermsLocale } from "../../language/components/useControlledLifecyclePreferredTermsLocale";
import { parseCollaborationParticipantIdFromSearch } from "../discussion-comment-deep-link";
import { PublicCivicRecordExperienceLayout } from "./PublicCivicRecordExperienceLayout";
import { PublicExperienceHero, buildInitiativeHeroProps } from "./PublicExperienceHero";
import { PublicExperienceSidebarOrChannel } from "./PublicExperienceSidebarOrChannel";
import type { CollaborationTab } from "./InitiativeCollaborationWorkspace";
import type { AdminReadOnlyElectionBallot } from "./AdminReadOnlyElectionBallot";
import { PublicInitiativeCenterPanel, type CenterTab } from "./PublicInitiativeCenterPanel";
import { PublicInitiativeLifecycleNav } from "./PublicInitiativeLifecycleNav";
import { InitiativeOwnerManagePanel } from "../../initiative-owner-studio/components/InitiativeOwnerManagePanel";
import { InitiativePetitionsHeroWidget } from "../../initiative-petition-lifecycle/components/InitiativePetitionsHeroWidget";
import type { PetitionDocumentScrollOutcome } from "../../initiative-petition-lifecycle/components/InitiativePetitionPublicResult";
import {
  buildPetitionSelectionHref,
  hasMalformedPetitionQuery,
  isDefinitivelyInvalidPetitionRequest,
  petitionListAfterFetchFailure,
  petitionListForInitiative,
  readRequestedPetitionId,
  removePetitionQueryParam,
  resolvePetitionViewerSelection,
  type InitiativePetitionListState,
  type PetitionViewerSelection,
} from "../../initiative-petition-lifecycle/petition-viewer-selection";
import { getPublicInitiativePetitions } from "../../petition/api";
import { buildInitiativeExperienceHref } from "../../initiative-owner-studio/initiative-experience-routes";
import { selectInitiativeDetailDescription } from "../select-initiative-detail-description";
import { useInitiativePublicPresentation } from "../use-initiative-public-presentation";
import { usePublicInitiativeCommunityName } from "../use-public-initiative-community-name";

import "../public-initiative-experience.css";

interface PublicInitiativeExperiencePageProps {
  experience: PublicInitiativeExperienceProjection;
  canonicalSharePath?: string;
  /** Steward Manage panel record — loaded only when viewer is steward; never grants Manage by itself. */
  manageInitiative?: Initiative | null;
  onManageInitiativeUpdated?: (initiative: Initiative) => void;
  /** Refetch canonical experience (lifecycleStages, viewerIsSteward, sidebar). */
  onExperienceRefetch?: () => Promise<void>;
  /** Pack 08I.9 — SSR-localized title/description seed. */
  initialPresentation?: {
    readonly title: string;
    readonly description: string;
  };
  /**
   * Administrator full-page read. Hides participation controls and supplies
   * preloaded election data so public candidate and decision endpoints are not called.
   */
  readOnly?: boolean;
  readOnlyElection?: AdminReadOnlyElectionBallot | null;
}

export function PublicInitiativeExperiencePage({
  experience: initialExperience,
  canonicalSharePath,
  manageInitiative = null,
  onManageInitiativeUpdated,
  onExperienceRefetch,
  initialPresentation,
  readOnly = false,
  readOnlyElection = null,
}: PublicInitiativeExperiencePageProps) {
  const t = useTranslations("initiativeExperience");
  const locale = useControlledLifecyclePreferredTermsLocale();
  const geographyLocale = useLocale();
  const [experience, setExperience] = useState(initialExperience);
  const [showManageTab, setShowManageTab] = useState(false);
  const [activeTab, setActiveTab] = useState<CenterTab>("overview");
  /** DISPLAY-ONLY selected stage — never mutates experience.currentStageId. */
  const [selectedStageId, setSelectedStageId] = useState(initialExperience.currentStageId);
  const [showLifecyclePanel, setShowLifecyclePanel] = useState(false);
  const [isStagePreviewMode, setIsStagePreviewMode] = useState(false);
  const [supportBusy, setSupportBusy] = useState(false);
  const [initialDiscussionFilter, setInitialDiscussionFilter] = useState<"collaboration" | undefined>(
    undefined,
  );
  const [focusDiscussionCommentId, setFocusDiscussionCommentId] = useState<string | undefined>(
    undefined,
  );
  const [focusCollaborationParticipantId, setFocusCollaborationParticipantId] = useState<
    string | undefined
  >(undefined);
  const [collaborationTab, setCollaborationTab] = useState<CollaborationTab | undefined>(undefined);
  const [openCandidateSubmit, setOpenCandidateSubmit] = useState(false);
  /** HU-LC-05C.4C.3C — `?petition=` request; honoured only after validation below. */
  const [requestedPetitionId, setRequestedPetitionId] = useState<string | null>(null);
  /** HU-LC-05C.4C.7C.3A — a Petition chosen from a list, scrolled to once its document renders. */
  const [petitionScrollRequestId, setPetitionScrollRequestId] = useState<string | null>(null);
  const [petitionList, setPetitionList] = useState<InitiativePetitionListState>({
    status: "loading",
  });
  /** Bumped after Sign / Withdraw (and on Retry) so the hero counts are re-read from the server. */
  const [petitionListRevision, setPetitionListRevision] = useState(0);
  const contentRef = useRef<HTMLDivElement>(null);

  const viewerIsSteward = Boolean(experience.viewerIsSteward);
  const canShowManage = viewerIsSteward && manageInitiative != null;
  const navStages = useMemo(
    () => selectLifecycleNavStagesForDisplay(experience.lifecycleStages, experience.lifecycleProfile),
    [experience.lifecycleStages, experience.lifecycleProfile],
  );
  /** Fix 07B — same presentation resolver for nav, hero, and sidebar stage cues. */
  const presentationCurrentStageId = useMemo(
    () =>
      resolveParticipantFacingCurrentStageId(
        experience.currentStageId,
        experience.lifecycleProfile,
      ),
    [experience.currentStageId, experience.lifecycleProfile],
  );
  const presentationCurrentStageLabel = useMemo(() => {
    return resolveLifecycleStageDisplayLabel(
      presentationCurrentStageId,
      t,
      navStages.find((stage) => stage.stageId === presentationCurrentStageId)?.label ??
        experience.lifecycleStages.find((stage) => stage.stageId === presentationCurrentStageId)
          ?.label ??
        experience.hero.currentStageLabel,
      { locale },
    );
  }, [
    t,
    locale,
    navStages,
    presentationCurrentStageId,
    experience.lifecycleStages,
    experience.hero.currentStageLabel,
  ]);
  /** PUBLIC_CHOICE and profiles without a Petition stage never show the widget or honour `?petition=`. */
  const petitionNavStage = navStages.find((stage) => stage.stageId === "petition") ?? null;
  const showPetitionsWidget = petitionNavStage !== null && !readOnly;
  const initiativePetitionList = petitionListForInitiative(petitionList, experience.initiativeId);
  const petitionSelection: PetitionViewerSelection = showPetitionsWidget
    ? resolvePetitionViewerSelection({
        initiativeId: experience.initiativeId,
        requestedPetitionId,
        list: initiativePetitionList,
      })
    : { kind: "default" };
  const petitionDegradedSection = publicSafeOptionalSectionMessage(
    experience.optionalStageDiagnostics,
    "petition",
  );
  const civicArchiveDegradedSection = publicSafeOptionalSectionMessage(
    experience.optionalStageDiagnostics,
    "civicArchive",
  );
  const returnToInitiativeHref = buildInitiativeExperienceHref(experience.initiativeId);

  const refreshExperience = useCallback(async () => {
    if (readOnly) {
      return;
    }
    if (onExperienceRefetch) {
      await onExperienceRefetch();
      return;
    }

    const { getPublicInitiativeExperience } = await import("../api");
    const next = await getPublicInitiativeExperience(experience.initiativeId);
    setExperience(next);
  }, [experience.initiativeId, onExperienceRefetch, readOnly]);

  useEffect(() => {
    setExperience(initialExperience);
  }, [initialExperience]);

  useEffect(() => {
    if (showManageTab && canShowManage) {
      setActiveTab("manage");
      setShowLifecyclePanel(false);
    }
  }, [showManageTab, canShowManage]);

  const scrollToContent = useCallback(() => {
    contentRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  /** A document that cannot be loaded falls back to the stage top. */
  const handlePetitionScrollHandled = useCallback(
    (outcome: PetitionDocumentScrollOutcome) => {
      setPetitionScrollRequestId(null);
      if (outcome === "unavailable") {
        scrollToContent();
      }
    },
    [scrollToContent],
  );

  const applyHash = useCallback(
    (hash: string) => {
      const resolution = resolveLifecycleShellHash(hash, experience.lifecycleStages, {
        allowManage: canShowManage,
        viewerIsSteward,
        lifecycleProfile: experience.lifecycleProfile,
      });

      switch (resolution.kind) {
        case "manage":
          setShowLifecyclePanel(false);
          setActiveTab("manage");
          setFocusDiscussionCommentId(undefined);
          setShowManageTab(true);
          return;
        case "discussion_tab":
          setShowLifecyclePanel(false);
          setActiveTab("discussion");
          setSelectedStageId("discussion");
          setFocusDiscussionCommentId(resolution.focusCommentId);
          setShowManageTab(false);
          return;
        case "collaboration":
          setCollaborationTab(resolution.tab);
          setShowLifecyclePanel(false);
          setActiveTab("overview");
          setFocusDiscussionCommentId(undefined);
          setShowManageTab(false);
          return;
        case "lifecycle_stage":
          setSelectedStageId(resolution.stageId);
          setShowLifecyclePanel(true);
          setFocusDiscussionCommentId(undefined);
          setShowManageTab(false);
          return;
        case "fallback_overview":
        default:
          setShowLifecyclePanel(false);
          setActiveTab("overview");
          setFocusDiscussionCommentId(undefined);
          setShowManageTab(false);
          if (
            resolution.kind === "fallback_overview" &&
            resolution.reason === "add_candidate"
          ) {
            setOpenCandidateSubmit(true);
          }
      }
    },
    [experience.lifecycleStages, experience.lifecycleProfile, canShowManage, viewerIsSteward],
  );

  useEffect(() => {
    applyHash(window.location.hash);

    const onHashChange = () => applyHash(window.location.hash);
    window.addEventListener("hashchange", onHashChange);

    return () => window.removeEventListener("hashchange", onHashChange);
  }, [applyHash]);

  useEffect(() => {
    if (!showPetitionsWidget) {
      return;
    }

    let cancelled = false;
    const initiativeId = experience.initiativeId;
    getPublicInitiativePetitions(initiativeId)
      .then((result) => {
        if (cancelled) {
          return;
        }
        if (result.initiativeId !== initiativeId) {
          setPetitionList((current) => petitionListAfterFetchFailure(current, initiativeId));
          return;
        }
        setPetitionList({ status: "ready", initiativeId, petitions: result.petitions });
      })
      .catch(() => {
        if (!cancelled) {
          setPetitionList((current) => petitionListAfterFetchFailure(current, initiativeId));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [experience.initiativeId, showPetitionsWidget, petitionListRevision]);

  const invalidPetitionRequest =
    showPetitionsWidget &&
    isDefinitivelyInvalidPetitionRequest({
      initiativeId: experience.initiativeId,
      requestedPetitionId,
      list: petitionList,
    });

  useEffect(() => {
    if (
      invalidPetitionRequest &&
      readRequestedPetitionId(window.location.search) === requestedPetitionId
    ) {
      window.history.replaceState(null, "", removePetitionQueryParam(window.location.href));
    }
  }, [invalidPetitionRequest, requestedPetitionId]);

  // A chosen Petition that turns out not to be this Initiative's never renders.
  useEffect(() => {
    if (invalidPetitionRequest && petitionScrollRequestId === requestedPetitionId) {
      scrollToContent();
    }
  }, [invalidPetitionRequest, petitionScrollRequestId, requestedPetitionId, scrollToContent]);

  const refreshPetitionList = useCallback(() => {
    setPetitionListRevision((current) => current + 1);
  }, []);

  const applyQueryParams = useCallback(
    (search: string) => {
      setRequestedPetitionId(readRequestedPetitionId(search));
      if (hasMalformedPetitionQuery(search)) {
        window.history.replaceState(null, "", removePetitionQueryParam(window.location.href));
      }
      const params = new URLSearchParams(search);
      const filterParam = params.get("filter");

      if (filterParam !== "collaboration") {
        return;
      }

      setShowLifecyclePanel(false);
      setActiveTab("discussion");
      setSelectedStageId("discussion");
      setShowManageTab(false);
      setInitialDiscussionFilter("collaboration");
      const participantId = parseCollaborationParticipantIdFromSearch(search);
      setFocusCollaborationParticipantId(participantId ?? undefined);
      // Fix 05C/05D — desktop Collaboration deep-links are owned by pie-layout__center
      // (PublicDiscussionPanel). Avoid document scrollIntoView that lifts the Hero.
      if (window.matchMedia("(max-width: 767px)").matches) {
        scrollToContent();
      }
    },
    [scrollToContent],
  );

  useEffect(() => {
    applyQueryParams(window.location.search);
  }, [applyQueryParams]);

  /**
   * HU-LC-05C.4C.7C.3A — `petitionDocument`: the selected Petition's document
   * scrolls itself into view once rendered, so the stage top is not used.
   */
  const openStage = (
    stageId: string,
    hash: string,
    scrollTarget: "content" | "petitionDocument",
  ) => {
    if (
      !isLifecycleStageSelectable(experience.lifecycleStages, stageId, {
        viewerIsSteward,
      })
    ) {
      return;
    }

    if (stageId === "discussion") {
      setSelectedStageId("discussion");
      setShowLifecyclePanel(false);
      setActiveTab("discussion");
      setIsStagePreviewMode(false);
      setFocusDiscussionCommentId(undefined);
      setShowManageTab(false);
      setPetitionScrollRequestId(null);
      window.history.replaceState(null, "", "#discussion");
      scrollToContent();
      return;
    }

    setSelectedStageId(stageId);
    setShowLifecyclePanel(true);
    setIsStagePreviewMode(false);
    setShowManageTab(false);
    window.history.replaceState(null, "", `#${hash}`);

    if (scrollTarget === "content") {
      setPetitionScrollRequestId(null);
      scrollToContent();
    }
  };

  const handleStageSelect = (stageId: string, hash: string) => {
    openStage(stageId, hash, "content");
  };

  const handlePetitionSelect = (petitionId: string) => {
    if (
      !petitionNavStage ||
      !isLifecycleStageSelectable(experience.lifecycleStages, petitionNavStage.stageId, {
        viewerIsSteward,
      })
    ) {
      return;
    }

    setRequestedPetitionId(petitionId);
    setPetitionScrollRequestId(petitionId);
    window.history.replaceState(
      null,
      "",
      buildPetitionSelectionHref(window.location.href, petitionId, petitionNavStage.hash),
    );
    openStage(petitionNavStage.stageId, petitionNavStage.hash, "petitionDocument");
  };

  const handlePetitionSelectionClear = () => {
    setRequestedPetitionId(null);
    setPetitionScrollRequestId(null);
    window.history.replaceState(null, "", removePetitionQueryParam(window.location.href));
  };

  const handleOpenStagePublicPreview = () => {
    setIsStagePreviewMode(true);
    scrollToContent();
  };

  const handleTabChange = (tab: CenterTab) => {
    setActiveTab(tab);
    setShowLifecyclePanel(false);
    setPetitionScrollRequestId(null);

    if (tab === "manage") {
      setShowManageTab(true);
      window.history.replaceState(null, "", "#manage");
    } else if (tab === "discussion") {
      setSelectedStageId("discussion");
      setFocusDiscussionCommentId(undefined);
      setShowManageTab(false);
      window.history.replaceState(null, "", "#discussion");
    } else {
      setShowManageTab(false);
      window.history.replaceState(null, "", window.location.pathname);
    }

    scrollToContent();
  };

  const handleRevisionSelect = (version: number) => {
    if (readOnly) {
      return;
    }
    const href = `${returnToInitiativeHref}/revisions/${version}`;
    window.location.assign(href);
  };

  const handleSignalChange = async (
    signal: Parameters<typeof updateInitiativeSupportSignal>[1],
  ) => {
    if (readOnly) {
      return;
    }
    setSupportBusy(true);

    try {
      const stats = await updateInitiativeSupportSignal(experience.initiativeId, signal);
      setExperience((current) => ({
        ...current,
        supportStatistics: {
          ...stats,
          currentUserSignal: stats.currentUserSignal,
          currentUserBookmarked: stats.currentUserBookmarked,
        },
      }));
    } finally {
      setSupportBusy(false);
    }
  };

  const handleBookmarkToggle = async () => {
    if (readOnly) {
      return;
    }
    setSupportBusy(true);

    try {
      const stats = await toggleInitiativeBookmark(experience.initiativeId);
      setExperience((current) => ({
        ...current,
        supportStatistics: {
          ...stats,
          currentUserSignal: stats.currentUserSignal,
          currentUserBookmarked: stats.currentUserBookmarked,
        },
      }));
    } catch {
      // Bookmark requires authentication.
    } finally {
      setSupportBusy(false);
    }
  };

  const refreshApi = useMemo(
    () => ({
      refresh: refreshExperience,
    }),
    [refreshExperience],
  );

  const initiativePresentation = useInitiativePublicPresentation({
    initiativeId: experience.initiativeId,
    canonical: {
      title: experience.hero.title,
      description: selectInitiativeDetailDescription(experience.initiative.description),
    },
    initialPresentation,
  });
  const { participationScope, countrySlug, regionSlug, communitySlug } = experience.initiative.metadata;
  const communityName = usePublicInitiativeCommunityName({
    participationScope,
    countryCode: countrySlug ?? experience.hero.geography.countryCode,
    regionCode: regionSlug ?? experience.hero.geography.regionCode,
    communitySlug,
  }) ?? experience.hero.geography.city;

  return (
    <InitiativeExperienceRefreshProvider value={refreshApi}>
      <PublicCivicRecordExperienceLayout
        hero={
          <PublicExperienceHero
            {...buildInitiativeHeroProps(
              {
                ...experience.hero,
                currentStageLabel: presentationCurrentStageLabel,
              },
              {
                t,
                locale,
                geographyLocale,
                currentStageId: presentationCurrentStageId,
                lifecycleProfile: experience.lifecycleProfile,
                participationScope,
                communityName,
              },
            )}
            presentation={initiativePresentation}
            contentFooter={
              showPetitionsWidget && petitionNavStage ? (
                <InitiativePetitionsHeroWidget
                  list={initiativePetitionList}
                  selectedPetitionId={
                    petitionSelection.kind === "selected" ? petitionSelection.petitionId : null
                  }
                  stageHash={petitionNavStage.hash}
                  onSelectPetition={handlePetitionSelect}
                  onRetry={refreshPetitionList}
                />
              ) : undefined
            }
          />
        }
        lifecycle={
          <PublicInitiativeLifecycleNav
            stages={navStages}
            currentStageId={presentationCurrentStageId}
            selectedStageId={selectedStageId}
            viewerIsSteward={viewerIsSteward}
            lifecycleProfile={experience.lifecycleProfile}
            onStageSelect={handleStageSelect}
          />
        }
        center={
          <>
            {petitionDegradedSection &&
            showLifecyclePanel &&
            selectedStageId === "petition" ? (
              <p className="pie-optional-degraded" role="status">
                {t(`common.optionalStageUnavailable.${petitionDegradedSection}`)}
              </p>
            ) : null}
            {civicArchiveDegradedSection &&
            showLifecyclePanel &&
            selectedStageId === "archive" ? (
              <p className="pie-optional-degraded" role="status">
                {t(`common.optionalStageUnavailable.${civicArchiveDegradedSection}`)}
              </p>
            ) : null}
            <PublicInitiativeCenterPanel
              experience={experience}
              canonicalSharePath={canonicalSharePath}
              communityName={communityName}
              activeTab={activeTab}
              activeStageId={selectedStageId}
              showLifecyclePanel={showLifecyclePanel}
              onTabChange={handleTabChange}
              contentRef={contentRef}
              showManageTab={canShowManage}
              initialDiscussionFilter={initialDiscussionFilter}
              focusDiscussionCommentId={focusDiscussionCommentId}
              focusCollaborationParticipantId={focusCollaborationParticipantId}
              presentationTitle={initiativePresentation.title}
              presentationDescription={initiativePresentation.description}
              managePanel={
                canShowManage && manageInitiative ? (
                  <InitiativeOwnerManagePanel
                    initiative={manageInitiative}
                    onInitiativeUpdated={(updated) => {
                      onManageInitiativeUpdated?.(updated);
                      void refreshExperience();
                    }}
                  />
                ) : null
              }
              onNavigateStage={handleStageSelect}
              returnToInitiativeHref={returnToInitiativeHref}
              isOwnerRoute={viewerIsSteward}
              isStagePreviewMode={isStagePreviewMode}
              onToggleStagePreviewMode={() => setIsStagePreviewMode((current) => !current)}
              openCandidateSubmit={openCandidateSubmit}
              onOpenCandidateSubmitConsumed={() => setOpenCandidateSubmit(false)}
              readOnly={readOnly}
              readOnlyElection={readOnlyElection}
              petitionSelection={petitionSelection}
              onPetitionSignatureChange={showPetitionsWidget ? refreshPetitionList : undefined}
              petitionList={showPetitionsWidget ? initiativePetitionList : undefined}
              onSelectPetition={showPetitionsWidget ? handlePetitionSelect : undefined}
              onClearPetitionSelection={
                showPetitionsWidget ? handlePetitionSelectionClear : undefined
              }
              onRetryPetitionList={showPetitionsWidget ? refreshPetitionList : undefined}
              petitionScrollRequestId={showPetitionsWidget ? petitionScrollRequestId : null}
              onPetitionScrollHandled={handlePetitionScrollHandled}
            />
          </>
        }
        sidebar={
          <PublicExperienceSidebarOrChannel
            initiativeId={experience.initiativeId}
            currentStageId={presentationCurrentStageId}
            lifecycleProfile={experience.lifecycleProfile}
            workspaceStageId={
              showLifecyclePanel && isInitiativeLifecycleAuthorWorkspaceStage(selectedStageId)
                ? selectedStageId
                : null
            }
            isStagePreviewMode={isStagePreviewMode}
            isInitiativeSteward={viewerIsSteward}
            onOpenPublicPreview={handleOpenStagePublicPreview}
            onNavigateStage={handleStageSelect}
            collaborationTab={collaborationTab}
            initiativeDisplayTitle={initiativePresentation.title}
            statistics={experience.supportStatistics}
            revisionHistory={experience.revisionHistory}
            latestInitiatives={experience.latestInitiatives}
            onSignalChange={(signal) => void handleSignalChange(signal)}
            onBookmarkToggle={() => void handleBookmarkToggle()}
            readOnly={readOnly}
            readOnlyElection={readOnlyElection}
            onRevisionSelect={handleRevisionSelect}
            supportBusy={supportBusy}
            participationJourney={experience.participationJourney ?? null}
            viewerIsSteward={viewerIsSteward}
            ballotMode={experience.initiative.metadata.ballotMode}
          />
        }
      />
    </InitiativeExperienceRefreshProvider>
  );
}
