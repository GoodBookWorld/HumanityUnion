"use client";

import { useTranslations } from "next-intl";

export function PublicChoiceBallotStaleNotice({ className }: { className?: string }) {
  const t = useTranslations("initiativeExperience.publicChoice.votingMode");
  return <p className={className} role="alert">{t("stale")}</p>;
}
