import { buildSeoPageOverrideId, type Initiative } from "@hu/types";

import { CATALOGUE_EVENTS } from "../../infrastructure/events/catalogue-events.js";
import { createDomainEvent } from "../../infrastructure/events/event-envelope.js";
import { registerDomainEventHandler } from "../../infrastructure/integration/event-handler-registry.js";
import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { isMongoConfigured } from "../../infrastructure/mongodb/mongo-config.js";
import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import { enqueueDomainEvent } from "../../infrastructure/outbox/outbox.repository.js";
import { logger } from "../../shared/observability/logger.js";
import { isInitiativeEligibleForPublicProjection } from "../initiatives/initiative-public-projection.access.js";
import { awaitInitiativeMongoPersistence } from "../initiatives/persistence/initiative-mongo.persistence.js";
import { resolveMediaStorageProviderName } from "../media-upload/media-object-storage.js";
import { getSeoPageOverrideByPageId } from "../seo-page-overrides/persistence/seo-page-overrides.repository.js";
import { prepareAndStoreSocialPreview, SocialPreviewPreparationError } from "./social-preview.service.js";
import { resolveInitiativeSocialPreviewSource, socialPreviewSourceKey } from "./social-preview-source.js";

type PreviewTarget = "all" | "cover" | "override";

export function resolveSocialPreviewTasks(
  initiative: Initiative | null | undefined,
  target: PreviewTarget,
  overrideSource?: string,
): string[] {
  if (!initiative || !isInitiativeEligibleForPublicProjection(initiative)) return [];
  const sources = new Set<string>();
  const cover = target !== "override" ? resolveInitiativeSocialPreviewSource(initiative.metadata) : undefined;
  const override = target !== "cover" ? overrideSource?.trim() : undefined;
  if (cover) sources.add(cover);
  if (override) sources.add(override);
  return [...sources];
}

/** Reuse the current durable outbox, without making publication await media work. */
export function scheduleSocialPreviewPreparation(initiativeId: string, target: PreviewTarget): void {
  if (!isMongoConfigured() || resolveMediaStorageProviderName() !== "r2") return;
  void (async () => {
    // The consumer checks the durable public state, not the process-local snapshot.
    if (target !== "override") await awaitInitiativeMongoPersistence();
    await enqueueDomainEvent(createDomainEvent({
      eventName: CATALOGUE_EVENTS.initiativeSocialPreviewRequested,
      aggregateType: "Initiative",
      aggregateId: initiativeId,
      payload: { target },
    }));
  })().catch(() => {
    logger.warn("initiative_social_preview.enqueue_failed", { initiativeId, target });
  });
}

export function registerInitiativeSocialPreviewHandlers(): void {
  registerDomainEventHandler({
    consumerId: "initiative-social-preview-v1",
    eventName: CATALOGUE_EVENTS.initiativeSocialPreviewRequested,
    handle: async ({ aggregateId: initiativeId, payload }) => {
      if (resolveMediaStorageProviderName() !== "r2") {
        throw new Error("Initiative social preview preparation requires managed R2 storage.");
      }
      const target = payload.target;
      if (target !== "all" && target !== "cover" && target !== "override") return;
      const initiative = await getMongoCollection<Initiative & { _id: string }>(MONGO_COLLECTIONS.initiatives)
        .findOne({ _id: initiativeId });
      if (!initiative || !isInitiativeEligibleForPublicProjection(initiative)) return;
      const override = target !== "cover"
        ? await getSeoPageOverrideByPageId(buildSeoPageOverrideId("initiative", initiativeId))
        : null;
      for (const source of resolveSocialPreviewTasks(initiative, target, override?.fields.socialImageUrl)) {
        const sourceKey = socialPreviewSourceKey(source);
        try {
          const result = await prepareAndStoreSocialPreview(source, { apply: true });
          if (result.kind === "fallback") {
            logger.warn("initiative_social_preview.fallback", {
              initiativeId, sourceKey, reason: result.reason ?? "unusable_image",
            });
          }
        } catch (error) {
          // Don't leak source URLs, storage endpoints, or credentials into the outbox/logs.
          const reason = error instanceof SocialPreviewPreparationError ? error.reason : "persistence_failed";
          throw new Error(`Initiative social preview preparation failed: ${reason} (${sourceKey}).`);
        }
      }
    },
  });
}
