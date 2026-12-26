import { bootstrapEventInfrastructure } from "./infrastructure/events/bootstrap-event-infrastructure.js";
import { bootstrapAuthPersistence } from "./infrastructure/mongodb/bootstrap-auth-persistence.js";
import { bootstrapMongoPersistence } from "./infrastructure/mongodb/bootstrap-mongo-persistence.js";
import { bootstrapPublishedLocalizationPersistence } from "./infrastructure/mongodb/bootstrap-published-localization-persistence.js";
import { environment, initializeEnvironment } from "./config/environment.js";

initializeEnvironment();

async function start(): Promise<void> {
  await bootstrapAuthPersistence();
  await bootstrapEventInfrastructure();
  await bootstrapMongoPersistence();
  if (process.env.NODE_ENV === "production") {
    const { registerWebUiDiscoveryBaselineAtStartup } = await import(
      "./modules/web-ui-message-packs/web-ui-discovery-baseline.js"
    );
    const status = await registerWebUiDiscoveryBaselineAtStartup();
    if (status !== "ready") {
      console.warn(`WEB_UI runtime discovery baseline is ${status}; discovery remains disabled.`);
    }
    const { seedWebUiGeminiPricingBaseline } = await import("./modules/web-ui-message-packs/web-ui-gemini-pricing.js");
    await seedWebUiGeminiPricingBaseline().catch(() => {
      console.warn("WEB_UI Gemini pricing baseline could not be initialized. Missing pricing disables preparation.");
    });
  }
  const { materializeCanonicalInitialInitiativeRevisions } = await import(
    "./modules/initiative-version-revision/materialize-canonical-initial-revisions.js"
  );
  await materializeCanonicalInitialInitiativeRevisions();
  // Reset 03E.8 — bind HTTP PLP resolve to the same durable Mongo store as
  // materialize/diagnose --mongo (never silent empty memory).
  await bootstrapPublishedLocalizationPersistence();

  const { haltInterruptedGroupedRecoveryPlans } = await import(
    "./modules/language/grouped-localization-recovery.service.js"
  );
  const groupedRecoveryHalt = await haltInterruptedGroupedRecoveryPlans();
  if (groupedRecoveryHalt.halted > 0) {
    console.log(
      `Stopped ${groupedRecoveryHalt.halted} interrupted grouped localization recovery plan(s) without resuming paid work.`,
    );
  }

  const { bootstrapPlpAutoBuildRuntime } = await import(
    "./modules/language/published-localized-presentation/universal/register-plp-auto-build-processor.js"
  );
  await bootstrapPlpAutoBuildRuntime();

  const { resumeIncompleteWebUiActivationJobsOnBoot } = await import(
    "./modules/language/language-localization-activation/language-activation-job.service.js"
  );
  const { getWebUiCatalogWriteMode } = await import("./modules/web-ui-message-packs/web-ui-catalog-write-guard.js");
  console.log(`WEB_UI catalog write mode: ${getWebUiCatalogWriteMode()}`);
  const webUiResume = await resumeIncompleteWebUiActivationJobsOnBoot();
  if (webUiResume.scheduled > 0) {
    console.log(
      `Resumed ${webUiResume.scheduled} incomplete WEB_UI activation checkpoint(s).`,
    );
  }

  // Ordinary boot does not discover the historical translation corpus.
  // Pending Outbox events stay with the event worker. Explicit activation,
  // terminology, and operator recovery keep their own reconciliation entry.
  const { resumeLocalizationReconciliationOnBoot } = await import(
    "./modules/language/localization-reconciliation-driver.js"
  );
  const reconciliationResume = await resumeLocalizationReconciliationOnBoot();
  if (reconciliationResume.scheduled > 0) {
    console.log(
      `Scheduled localization reconciliation discovery for ${reconciliationResume.scheduled} locale(s).`,
    );
  }

  const { assertNormalCivicArchiveRuntimeDatabase, logCivicArchiveRuntimeDiagnostic } =
    await import("./modules/public-civic-archive/civic-archive-runtime-diagnostic.js");

  assertNormalCivicArchiveRuntimeDatabase();
  logCivicArchiveRuntimeDiagnostic();

  const { startPublicNewsScheduler } = await import("./modules/public-news/public-news.scheduler.js");
  startPublicNewsScheduler();

  const { startPublicChoiceResultsRetentionScheduler } = await import(
    "./modules/public-choice-results-retention/public-choice-results-retention.scheduler.js"
  );
  startPublicChoiceResultsRetentionScheduler();

  const { startBlogScheduledPublishScheduler } = await import(
    "./modules/blog/blog-scheduled-publish.scheduler.js"
  );
  startBlogScheduledPublishScheduler();

  const { startIntegrityMediaAuthorActivationScheduler } = await import(
    "./modules/external-author-link/external-author-link.scheduler.js"
  );
  startIntegrityMediaAuthorActivationScheduler();

  const { startIntegrityMediaAuthorMessageScheduler } = await import(
    "./modules/integrity-media-author-messages/integrity-media-author-message.scheduler.js"
  );
  startIntegrityMediaAuthorMessageScheduler();

  const { startRrpMessageIntentScheduler } = await import(
    "./modules/rrp-application/rrp-message-intent.scheduler.js"
  );
  startRrpMessageIntentScheduler();

  const { startSearchPerformanceScheduler } = await import(
    "./modules/seo-search-performance/search-performance.scheduler.js"
  );
  startSearchPerformanceScheduler();

  const { startMemberNotificationEmailDeliveryScheduler } = await import(
    "./modules/notifications/email-delivery/scheduler.js"
  );
  startMemberNotificationEmailDeliveryScheduler();

  const { startMemberNotificationEmailDigestScheduler } = await import(
    "./modules/notifications/email-delivery/digest-scheduler.js"
  );
  startMemberNotificationEmailDigestScheduler();

  const { startAccountDeletionFinalizationScheduler } = await import(
    "./modules/account-deletion/account-deletion.scheduler.js"
  );
  startAccountDeletionFinalizationScheduler();

  const { startAuthorApplicationReconciliationOnce } = await import(
    "./modules/blog/blog-author-application-reconciliation.js"
  );
  startAuthorApplicationReconciliationOnce();

  const { startPublicationReviewReconciliationOnce } = await import(
    "./modules/blog/blog-publication-review-reconciliation.js"
  );
  startPublicationReviewReconciliationOnce();

  const { default: app } = await import("./app.js");

  app.listen(environment.apiPort, () => {
    console.log(
      `Humanity Union API is running at http://localhost:${environment.apiPort}/api/v1/health`,
    );
  });
}

start().catch((error) => {
  console.error(error);
  process.exit(1);
});
