"use client";

import type { Initiative } from "@hu/types";
import Link from "next/link";
import { useState } from "react";
import { useTranslations } from "next-intl";

import { ProfileSection } from "../../../components/member/ProfileSection";
import { InitiativeDraftEditor } from "../../initiatives/components/InitiativeDraftEditor";
import { InitiativePublishedEditor } from "../../initiatives/components/InitiativePublishedEditor";
import { ViewCollaborativeAnalysisLink } from "../../initiatives/components/ViewCollaborativeAnalysisLink";
import { ViewCollectiveDecisionLink } from "../../collective-decision/components/ViewCollectiveDecisionLink";
import { ViewPetitionLink } from "../../petition/components/ViewPetitionLink";
import { getPublicInitiativeExperience } from "../../public-initiative-experience/api";
import { buildWorkspaceInitiativesHref } from "../initiative-experience-routes";

import "./initiative-owner-manage-panel.css";

interface InitiativeOwnerManagePanelProps {
  initiative: Initiative;
  onInitiativeUpdated: (initiative: Initiative) => void;
}

function renderManagementEditor(
  initiative: Initiative,
  onUpdated: (initiative: Initiative, update?: "votingMode") => void,
) {
  if (initiative.lifecyclePhase === "draft") {
    return <InitiativeDraftEditor initiative={initiative} onUpdated={onUpdated} />;
  }

  if (
    initiative.lifecyclePhase === "published" ||
    initiative.lifecyclePhase === "projected" ||
    initiative.lifecyclePhase === "archived"
  ) {
    return <InitiativePublishedEditor initiative={initiative} onUpdated={onUpdated} />;
  }

  return null;
}

export function InitiativeOwnerManagePanel({
  initiative,
  onInitiativeUpdated,
}: InitiativeOwnerManagePanelProps) {
  const t = useTranslations("initiativeExperience");
  const [currentInitiative, setCurrentInitiative] = useState(initiative);

  async function handleUpdated(updated: Initiative, update?: "votingMode") {
    setCurrentInitiative(updated);
    onInitiativeUpdated(updated);

    if (updated.lifecyclePhase === "projected") {
      try {
        await getPublicInitiativeExperience(updated.initiativeId);
        if (update !== "votingMode") window.location.reload();
      } catch {
        // Public projection may lag; owner view remains authoritative.
      }
    }
  }

  return (
    <div className="initiative-owner-manage-panel">
      <p className="initiative-owner-manage-panel__back">
        <Link href={buildWorkspaceInitiativesHref()}>{t("manage.backToWorkspace")}</Link>
      </p>

      <ProfileSection title={t("manage.title")} id="manage-initiative">
        {renderManagementEditor(currentInitiative, (updated, update) => void handleUpdated(updated, update))}
        <ViewCollaborativeAnalysisLink
          initiativeId={currentInitiative.initiativeId}
          label={t("manage.links.viewCollaborativeAnalysis")}
        />
        <ViewCollectiveDecisionLink
          initiativeId={currentInitiative.initiativeId}
          label={t("manage.links.viewCollectiveDecision")}
        />
        <ViewPetitionLink
          initiativeId={currentInitiative.initiativeId}
          label={t("manage.links.viewPetition")}
        />
      </ProfileSection>
    </div>
  );
}
