import { registerDomainEventHandler } from "../../infrastructure/integration/event-handler-registry.js";
import { CATALOGUE_EVENTS } from "../../infrastructure/events/catalogue-events.js";
import {
  EDITOR_NOTIFICATIONS_INITIATIVE_PUBLISHED_CONSUMER_ID,
  handleInitiativePublishedEditorNotification,
} from "./editor-notification.consumers.js";

let editorNotificationHandlersRegistered = false;

export function resetEditorNotificationHandlersForTests(): void {
  editorNotificationHandlersRegistered = false;
}

export function registerEditorNotificationHandlers(): void {
  if (editorNotificationHandlersRegistered) {
    return;
  }
  registerDomainEventHandler({
    consumerId: EDITOR_NOTIFICATIONS_INITIATIVE_PUBLISHED_CONSUMER_ID,
    eventName: CATALOGUE_EVENTS.initiativePublished,
    handle: handleInitiativePublishedEditorNotification,
  });
  editorNotificationHandlersRegistered = true;
}

export {
  countEditorNotificationsForActor,
  dismissAllEditorNotificationsForActor,
  dismissEditorNotificationForActor,
  listEditorNotificationsForActor,
  projectEditorNotificationForCountryPeopleChange,
  projectEditorNotificationForPublishedInitiative,
  projectEditorNotificationForRepublishedInitiative,
} from "./editor-notification.service.js";
