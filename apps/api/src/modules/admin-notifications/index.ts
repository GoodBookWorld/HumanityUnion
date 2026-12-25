/**
 * Pack 22E.1 — register Admin notification projection consumers.
 */
import { registerDomainEventHandler } from "../../infrastructure/integration/event-handler-registry.js";
import { CATALOGUE_EVENTS } from "../../infrastructure/events/catalogue-events.js";
import {
  ADMIN_NOTIFICATIONS_BLOG_POST_PUBLISHED_CONSUMER_ID,
  ADMIN_NOTIFICATIONS_BLOG_SUBSCRIBER_CONFIRMED_CONSUMER_ID,
  ADMIN_NOTIFICATIONS_INITIATIVE_PUBLISHED_CONSUMER_ID,
  ADMIN_NOTIFICATIONS_MEMBER_REGISTERED_CONSUMER_ID,
  ADMIN_NOTIFICATIONS_RRP_APPLICATION_SUBMITTED_CONSUMER_ID,
  handleBlogPostPublishedAdminNotification,
  handleBlogSubscriptionConfirmedAdminNotification,
  handleInitiativePublishedAdminNotification,
  handleMemberRegisteredAdminNotification,
  handleRrpApplicationSubmittedAdminNotification,
} from "./admin-notification.consumers.js";

let adminNotificationHandlersRegistered = false;

export function resetAdminNotificationHandlersForTests(): void {
  adminNotificationHandlersRegistered = false;
}

export function registerAdminNotificationHandlers(): void {
  if (adminNotificationHandlersRegistered) {
    return;
  }

  registerDomainEventHandler({
    consumerId: ADMIN_NOTIFICATIONS_MEMBER_REGISTERED_CONSUMER_ID,
    eventName: CATALOGUE_EVENTS.memberRegistered,
    handle: handleMemberRegisteredAdminNotification,
  });

  registerDomainEventHandler({
    consumerId: ADMIN_NOTIFICATIONS_BLOG_SUBSCRIBER_CONFIRMED_CONSUMER_ID,
    eventName: CATALOGUE_EVENTS.blogSubscriptionConfirmed,
    handle: handleBlogSubscriptionConfirmedAdminNotification,
  });

  registerDomainEventHandler({
    consumerId: ADMIN_NOTIFICATIONS_INITIATIVE_PUBLISHED_CONSUMER_ID,
    eventName: CATALOGUE_EVENTS.initiativePublished,
    handle: handleInitiativePublishedAdminNotification,
  });

  registerDomainEventHandler({
    consumerId: ADMIN_NOTIFICATIONS_BLOG_POST_PUBLISHED_CONSUMER_ID,
    eventName: CATALOGUE_EVENTS.blogPostPublished,
    handle: handleBlogPostPublishedAdminNotification,
  });

  registerDomainEventHandler({
    consumerId: ADMIN_NOTIFICATIONS_RRP_APPLICATION_SUBMITTED_CONSUMER_ID,
    eventName: CATALOGUE_EVENTS.rrpApplicationSubmitted,
    handle: handleRrpApplicationSubmittedAdminNotification,
  });

  adminNotificationHandlersRegistered = true;
}

export {
  ADMIN_NOTIFICATIONS_BLOG_POST_PUBLISHED_CONSUMER_ID,
  ADMIN_NOTIFICATIONS_BLOG_SUBSCRIBER_CONFIRMED_CONSUMER_ID,
  ADMIN_NOTIFICATIONS_INITIATIVE_PUBLISHED_CONSUMER_ID,
  ADMIN_NOTIFICATIONS_MEMBER_REGISTERED_CONSUMER_ID,
  ADMIN_NOTIFICATIONS_RRP_APPLICATION_SUBMITTED_CONSUMER_ID,
  handleBlogPostPublishedAdminNotification,
  handleBlogSubscriptionConfirmedAdminNotification,
  handleInitiativePublishedAdminNotification,
  handleMemberRegisteredAdminNotification,
  handleRrpApplicationSubmittedAdminNotification,
} from "./admin-notification.consumers.js";
export {
  countAdminNotificationsForActor,
  deleteAdminNotificationForActor,
  listAdminNotificationsForActor,
  listActiveAdminUserIds,
  projectAdminNotificationForAdmins,
  updateAdminNotificationsBySourceEventId,
  deleteAdminNotificationsBySourceEventId,
  ADMIN_NOTIFICATION_RETENTION_DAYS,
  computeAdminNotificationExpireAt,
} from "./admin-notification.service.js";
export {
  createBlogSubscriptionConfirmedEvent,
  emitBlogSubscriptionConfirmed,
  buildBlogSubscriptionConfirmedEventId,
} from "./events/blog-subscription-confirmed.event.js";
export {
  createInitiativePublishedEvent,
  emitInitiativePublished,
  buildInitiativePublishedEventId,
} from "./events/initiative-published.event.js";
export {
  resetMemoryAdminNotificationPersistenceForTests,
} from "./persistence/admin-notification-memory.persistence.js";
export {
  resetAdminNotificationPersistenceResolverForTests,
} from "./persistence/resolve-admin-notification-persistence.js";
export {
  detectOperationalConditions,
  evaluateAdminOperationalAlerts,
  collectLiveOperationalHealthSnapshot,
  resetAdminOperationalAlertEvaluationForTests,
} from "./operational/evaluate-admin-operational-alerts.js";
export {
  resetAdminOperationalIncidentStoreForTests,
  resolveAdminOperationalIncidentStore,
} from "./operational/admin-operational-incident.store.js";
export {
  detectAdminPricingCondition,
  ADMIN_PRICING_CONDITION_KEY,
} from "./conditions/detect-admin-pricing-condition.js";
export {
  detectAdminUiIssueCondition,
  detectAdminUiReviewCondition,
  detectAdminRecoveryNotificationCondition,
  detectAdminReconciliationNotificationCondition,
} from "./conditions/detect-admin-localization-conditions.js";
export {
  evaluateAdminPricingConditions,
  resetAdminPricingConditionEvaluationForTests,
} from "./conditions/evaluate-admin-pricing-conditions.js";
export {
  evaluateAdminLocalizationConditions,
  resetAdminLocalizationConditionEvaluationForTests,
} from "./conditions/evaluate-admin-localization-conditions.js";
export {
  detectAdminSearchProviderCondition,
  detectAdminGoogleSitemapCondition,
  ADMIN_SEARCH_GOOGLE_CONDITION_KEY,
  ADMIN_SEARCH_BING_CONDITION_KEY,
  ADMIN_SEARCH_GOOGLE_SITEMAPS_CONDITION_KEY,
} from "./conditions/detect-admin-search-conditions.js";
export {
  detectAdminWebMemoryCondition,
  ADMIN_WEB_MEMORY_CONDITION_KEY,
} from "./conditions/detect-admin-web-memory-condition.js";
export {
  detectAdminSeoConditions,
  parseTrustedWebSeoEvidence,
  ADMIN_SEO_PRODUCTION_ORIGIN_CONDITION_KEY,
  ADMIN_SEO_PRODUCTION_INDEXING_CONDITION_KEY,
} from "./conditions/detect-admin-seo-conditions.js";
export { evaluateAdminSearchConditions } from "./conditions/evaluate-admin-search-conditions.js";
export {
  evaluateAdminWebMemoryCondition,
  resetAdminWebMemoryConditionEvaluationForTests,
} from "./conditions/evaluate-admin-web-memory-condition.js";
export { evaluateAdminSeoConditions } from "./conditions/evaluate-admin-seo-conditions.js";
export {
  evaluateAdminInboxConditions,
  resetAdminInboxConditionEvaluationForTests,
} from "./conditions/evaluate-admin-inbox-conditions.js";
