"use client";

import { Suspense } from "react";
import { useTranslations } from "next-intl";

import { MemberWorkspace } from "../../../components/member/MemberWorkspace";
import { WorkspaceAuthGate } from "../../../features/auth/components/WorkspaceAuthGate";
import { EditorAccessGate } from "../../../features/administration/components/EditorAccessGate";
import { EditorPanelSection } from "../../../features/administration/components/EditorPanelSection";
import { WorkspaceNavigation } from "../../../features/initiatives/components/WorkspaceNavigation";

function WorkspaceEditorPageContent() {
  const t = useTranslations("editorPanel");

  return (
    <MemberWorkspace
      title={t("title")}
      subtitle={t("subtitle")}
      workspaceNavigation={<WorkspaceNavigation />}
    >
      <EditorAccessGate>{(user) => <EditorPanelSection user={user} />}</EditorAccessGate>
    </MemberWorkspace>
  );
}

export default function WorkspaceEditorPage() {
  const t = useTranslations("editorPanel");

  return (
    <main className="humanity-workspace-page">
      <WorkspaceAuthGate>
        <Suspense fallback={<p className="hu-body">{t("loading")}</p>}>
          <WorkspaceEditorPageContent />
        </Suspense>
      </WorkspaceAuthGate>
    </main>
  );
}
