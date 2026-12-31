import { isMongoConfigured } from "../mongodb/mongo-config.js";
import { connectMongoClient } from "../mongodb/mongo-connection.js";
import { ensureMongoIndexes } from "../mongodb/mongo-indexes.js";
import { registerWorkspaceProjectionHandlers } from "../../modules/workspace/index.js";
import { registerParticipantActionHandlers } from "../../modules/participant-action/index.js";
import { registerInitiativeLifecycleStageHandlers } from "../../shared/initiative-lifecycle-stage/index.js";
import { registerInitiativePetitionOpenCompletionHandler } from "../../modules/initiative-petition-lifecycle/initiative-petition-open-completion.consumer.js";
import { registerBlogPublicationDeliveryHandlers } from "../../modules/blog/blog-publication-delivery.index.js";
import { registerBlogAdminSubscriberMessageHandlers } from "../../modules/blog/blog-subscription-admin-message.index.js";
import { registerAdminNotificationHandlers } from "../../modules/admin-notifications/index.js";
import { registerEditorNotificationHandlers } from "../../modules/editor-notifications/index.js";
import { registerContentTranslationWarmHandlers } from "../../modules/language/content-translation-warm-consumer.js";
import { registerInitiativeSocialPreviewHandlers } from "../../modules/social-preview/social-preview-lifecycle.js";
import { startOutboxDispatcher } from "../outbox/outbox.dispatcher.js";
import { logger } from "../../shared/observability/logger.js";

/**
 * Ensures event infrastructure indexes exist and starts the outbox dispatcher when enabled.
 * Safe to call on every API boot; no-op when MongoDB is not configured.
 *
 * RESET 05C.1 — PLP auto-build processor is bootstrapped from index.ts AFTER
 * published-localization persistence (not fire-and-forget here).
 */
export async function bootstrapEventInfrastructure(): Promise<void> {
  if (!isMongoConfigured()) {
    logger.info("event_infrastructure.skipped", {
      component: "event-infrastructure",
      reason: "mongodb_not_configured",
    });
    return;
  }

  await connectMongoClient();
  await ensureMongoIndexes();
  registerWorkspaceProjectionHandlers();
  registerParticipantActionHandlers();
  registerInitiativeLifecycleStageHandlers();
  registerInitiativePetitionOpenCompletionHandler();
  registerBlogPublicationDeliveryHandlers();
  registerBlogAdminSubscriberMessageHandlers();
  registerAdminNotificationHandlers();
  registerEditorNotificationHandlers();
  registerContentTranslationWarmHandlers();
  registerInitiativeSocialPreviewHandlers();
  startOutboxDispatcher();

  logger.info("event_infrastructure.ready", { component: "event-infrastructure" });
}

export async function shutdownEventInfrastructure(): Promise<void> {
  const { stopOutboxDispatcher } = await import("../outbox/outbox.dispatcher.js");
  stopOutboxDispatcher();
}
