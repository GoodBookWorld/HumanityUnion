import type { AssistantPresentationTranslate } from "./resolve-assistant-presentation";

const PAGE_LABEL_KEYS = [
  "assistant.modal.pageHome",
  "assistant.modal.pageInstitutions",
  "assistant.modal.pageKnowledge",
  "assistant.modal.pageMembership",
  "assistant.modal.pageAccount",
  "assistant.modal.pageVolunteer",
  "assistant.modal.pageRegionalProgram",
  "assistant.modal.pageBlog",
  "assistant.modal.pageWorkspace",
  "assistant.modal.pageInitiativeCreate",
  "assistant.modal.pageInitiatives",
  "assistant.modal.pageInitiative",
  "assistant.modal.pageBlogAuthor",
  "assistant.modal.pageAuthoring",
  "assistant.modal.pageProfile",
  "assistant.modal.pagePreferences",
  "assistant.modal.pageNotifications",
  "assistant.modal.pageMessages",
] as const;

type AssistantPageLabelKey = (typeof PAGE_LABEL_KEYS)[number];

function isPageLabelKey(value: string): value is AssistantPageLabelKey {
  return (PAGE_LABEL_KEYS as readonly string[]).includes(value);
}

/** Localized page label. Unknown keys keep the existing surface label. */
export function translateAssistantPageLabel(
  t: AssistantPresentationTranslate,
  pageLabelKey: string | null | undefined,
): string | null {
  if (!pageLabelKey || !isPageLabelKey(pageLabelKey)) return null;
  return t(pageLabelKey);
}
