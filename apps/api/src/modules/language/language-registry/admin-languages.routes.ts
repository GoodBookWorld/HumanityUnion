import { Router, type Response } from "express";

import { createSuccessResponse } from "../../../shared/http-response.js";
import {
  CORRELATION_ID_HEADER,
  createCorrelationId,
  getCorrelationContext,
  readCorrelationIdFromHeader,
} from "../../../shared/observability/correlation.js";
import { beginAdminActivationStatusObservation } from "./admin-activation-status-observation.js";
import {
  AdministrationForbiddenError,
  AdministrationUnauthorizedError,
  AdministrationValidationError,
} from "../../administration/administration.errors.js";
import {
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  requireJwtAuthenticationMiddleware,
} from "../../auth/auth.middleware.js";
import {
  LanguageRegistryConflictError,
  LanguageRegistryNotFoundError,
  LanguageRegistryPersistenceError,
  LanguageRegistryValidationError,
} from "./language-registry.errors.js";
import {
  createAdminLanguage,
  listAdminLanguages,
  updateAdminLanguage,
} from "./language-registry.service.js";
import {
  LanguageActivationJobValidationError,
} from "../language-localization-activation/language-activation-job.errors.js";
import {
  getLanguageActivationAdminView,
  startOrResumeLanguageActivationJob,
} from "../language-localization-activation/language-activation-job.service.js";
import {
  AdminContentTranslationRecoveryBusyError,
  checkAdminContentTranslations,
  getAdminContentTranslationRecoveryOptions,
  updateAdminContentTranslations,
} from "../admin-content-translation-recovery.js";
import { planLocalizationSynchronization } from "../localization-synchronization-plan.service.js";
import { readAdminLocalizationContentStatus } from "../localization-content-status.service.js";
import { activationStatusReconciliation } from "../language-localization-activation/activation-status-reconciliation.js";
import {
  approveScopedLocalizationRecovery,
  listScopedLocalizationRecovery,
  previewScopedLocalizationRecovery,
  readScopedLocalizationRecovery,
} from "../scoped-localization-recovery.service.js";
import {
  approveGroupedLocalizationRecoveryPlan,
  buildGroupedLocalizationRecoveryPlan,
  readCurrentGroupedLocalizationRecoveryPlan,
  readGroupedLocalizationRecoveryPlan,
  stopGroupedLocalizationRecoveryPlan,
} from "../grouped-localization-recovery.service.js";
import {
  WebUiMessagePackRevisionConflictError,
  WebUiMessagePackValidationError,
} from "../../web-ui-message-packs/web-ui-message-pack.errors.js";
import {
  approveAdminBulkTranslationReview,
  approveAdminTranslationReview,
  getAdminWebUiGeminiPricing,
  prepareAdminWebUiTranslationsWithGemini,
  publishAdminPreparedWebUiTranslations,
  updateAdminWebUiGeminiPricing,
} from "../../web-ui-message-packs/web-ui-message-pack.service.js";

const adminLanguagesRouter = Router();

function createFailureResponse(message: string) {
  return {
    success: false,
    data: null,
    meta: {},
    links: {},
    message,
  };
}

function resolveErrorStatus(error: unknown): number {
  if (error instanceof AdministrationUnauthorizedError) {
    return 401;
  }
  if (error instanceof AdministrationForbiddenError) {
    return 403;
  }
  if (error instanceof LanguageRegistryNotFoundError) {
    return 404;
  }
  if (
    error instanceof LanguageRegistryConflictError ||
    error instanceof WebUiMessagePackRevisionConflictError ||
    error instanceof AdminContentTranslationRecoveryBusyError
  ) {
    return 409;
  }
  if (
    error instanceof LanguageRegistryValidationError ||
    error instanceof WebUiMessagePackValidationError ||
    error instanceof AdministrationValidationError ||
    error instanceof LanguageActivationJobValidationError
  ) {
    return 400;
  }
  if (error instanceof LanguageRegistryPersistenceError) {
    return 503;
  }
  return 500;
}

function handleError(res: Response, error: unknown): void {
  const message = error instanceof Error ? error.message : "Admin languages request failed.";
  res.status(resolveErrorStatus(error)).json(createFailureResponse(message));
}

adminLanguagesRouter.get(
  "/",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const result = await listAdminLanguages({
        actorUserId: req.auth!.id,
      });
      res.json(createSuccessResponse(result, "Admin languages loaded."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

adminLanguagesRouter.get(
  "/localization-settings/gemini-pricing",
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      res.json(createSuccessResponse(await getAdminWebUiGeminiPricing(req.auth!.id)));
    } catch (error) {
      if (resolveErrorStatus(error) >= 500) {
        res.status(503).json(createFailureResponse("Could not load Gemini pricing settings."));
      } else {
        handleError(res, error);
      }
    }
  },
);

adminLanguagesRouter.put(
  "/localization-settings/gemini-pricing",
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const updated = await updateAdminWebUiGeminiPricing(req.auth!.id, req.body);
      const { evaluateAdminPricingConditions } = await import(
        "../../admin-notifications/conditions/evaluate-admin-pricing-conditions.js"
      );
      await evaluateAdminPricingConditions({ skipThrottle: true }).catch(() => undefined);
      res.json(createSuccessResponse(updated));
    } catch (error) {
      if (resolveErrorStatus(error) >= 500) {
        res.status(503).json(createFailureResponse("Could not confirm the pricing update. Reload the settings."));
      } else {
        handleError(res, error);
      }
    }
  },
);

adminLanguagesRouter.get(
  "/localization-synchronization-plan",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const plan = await planLocalizationSynchronization({
        actorUserId: req.auth!.id,
        contentLanguageId: req.query.contentLanguageId,
      });
      if (req.query.contentLanguageId == null) {
        const { evaluateAdminLocalizationConditions } = await import(
          "../../admin-notifications/conditions/evaluate-admin-localization-conditions.js"
        );
        await evaluateAdminLocalizationConditions(plan).catch(() => undefined);
      }
      res.json(createSuccessResponse(plan, "Localization synchronization status checked."));
    } catch (error) {
      const status = resolveErrorStatus(error);
      if (status >= 500) {
        res.status(status).json(createFailureResponse("Could not check localization synchronization status."));
      } else {
        handleError(res, error);
      }
    }
  },
);

adminLanguagesRouter.post(
  "/localization-synchronization-plan/prepare-with-gemini",
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const result = await prepareAdminWebUiTranslationsWithGemini({
        actorUserId: req.auth!.id,
        body: req.body,
      });
      res.json(createSuccessResponse(result, "Preparation checked. No translations were published."));
    } catch (error) {
      if (resolveErrorStatus(error) >= 500) {
        res.status(503).json(createFailureResponse(
          "Gemini preparation could not be confirmed. Check synchronization status before taking further action.",
        ));
      } else {
        handleError(res, error);
      }
    }
  },
);

adminLanguagesRouter.post(
  "/localization-synchronization-plan/translation-review/bulk-approve",
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const result = await approveAdminBulkTranslationReview({
        actorUserId: req.auth!.id,
        body: req.body,
      });
      res.json(createSuccessResponse(result, "Bulk translation review approved. Nothing was published."));
    } catch (error) {
      const status = resolveErrorStatus(error);
      if (status >= 500) {
        res.status(status).json(createFailureResponse("Bulk translation review approval could not be confirmed."));
      } else {
        handleError(res, error);
      }
    }
  },
);

adminLanguagesRouter.post(
  "/localization-synchronization-plan/translation-review/:batchId/approve",
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const { batchId } = req.params;
      if (typeof batchId !== "string" || !batchId.trim()) {
        throw new AdministrationValidationError("Select one translation review batch.");
      }
      const result = await approveAdminTranslationReview({
        actorUserId: req.auth!.id,
        batchId,
        body: req.body,
      });
      res.json(createSuccessResponse(result, "Translation review approved. Nothing was published."));
    } catch (error) {
      const status = resolveErrorStatus(error);
      if (status >= 500) {
        res.status(status).json(createFailureResponse("Translation review approval could not be confirmed."));
      } else {
        handleError(res, error);
      }
    }
  },
);

async function respondToGroupedRecovery(res: Response, run: () => Promise<unknown>) {
  res.set("Cache-Control", "private, no-store");
  try {
    res.json(createSuccessResponse(await run()));
  } catch (error) {
    if (resolveErrorStatus(error) >= 500) {
      res.status(503).json(createFailureResponse("Could not verify the grouped recovery result. Check the current plan before trying again."));
    } else {
      handleError(res, error);
    }
  }
}

adminLanguagesRouter.post("/localization-recovery-plans", requireJwtAuthenticationMiddleware, async (req, res) => {
  await respondToGroupedRecovery(res, () => buildGroupedLocalizationRecoveryPlan({
    actorUserId: req.auth!.id, languageIds: (req.body as { languageIds?: unknown } | undefined)?.languageIds,
  }));
});

adminLanguagesRouter.get("/localization-recovery-plans/current", requireJwtAuthenticationMiddleware, async (req, res) => {
  await respondToGroupedRecovery(res, () => readCurrentGroupedLocalizationRecoveryPlan({ actorUserId: req.auth!.id }));
});

adminLanguagesRouter.get("/localization-recovery-plans/:planId", requireJwtAuthenticationMiddleware, async (req, res) => {
  await respondToGroupedRecovery(res, () => readGroupedLocalizationRecoveryPlan({
    actorUserId: req.auth!.id, planId: (req.params as { planId: string }).planId,
  }));
});

adminLanguagesRouter.post("/localization-recovery-plans/:planId/approve", requireJwtAuthenticationMiddleware, async (req, res) => {
  await respondToGroupedRecovery(res, () => approveGroupedLocalizationRecoveryPlan({
    actorUserId: req.auth!.id, planId: (req.params as { planId: string }).planId,
  }));
});

adminLanguagesRouter.post("/localization-recovery-plans/:planId/stop", requireJwtAuthenticationMiddleware, async (req, res) => {
  await respondToGroupedRecovery(res, () => stopGroupedLocalizationRecoveryPlan({
    actorUserId: req.auth!.id, planId: (req.params as { planId: string }).planId,
  }));
});

adminLanguagesRouter.post(
  "/localization-synchronization-plan/:languageId/publish-prepared",
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const { languageId } = req.params;
      if (typeof languageId !== "string" || !languageId.trim()) {
        throw new AdministrationValidationError("Select one active language to publish.");
      }
      const result = await publishAdminPreparedWebUiTranslations({
        actorUserId: req.auth!.id,
        languageId,
        body: req.body,
      });
      res.json(createSuccessResponse(result, "Reviewed translation operations applied."));
    } catch (error) {
      const status = resolveErrorStatus(error);
      if (status >= 500) {
        res
          .status(status)
          .json(
            createFailureResponse(
              "Publication could not be confirmed. Check synchronization status before retrying.",
            ),
          );
      } else {
        handleError(res, error);
      }
    }
  },
);

adminLanguagesRouter.post(
  "/",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const language = await createAdminLanguage({
        actorUserId: req.auth!.id,
        body: req.body,
      });
      res.status(201).json(createSuccessResponse(language, "Language created."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

adminLanguagesRouter.patch(
  "/:languageId",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const languageId = Array.isArray(req.params.languageId)
        ? req.params.languageId[0]
        : req.params.languageId;
      const language = await updateAdminLanguage({
        actorUserId: req.auth!.id,
        languageId: languageId ?? "",
        body: req.body,
      });
      res.json(createSuccessResponse(language, "Language updated."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

function readContentTranslationScope(body: unknown): {
  locale?: string;
  sourceKind?: string;
} {
  if (!body || typeof body !== "object") {
    return {};
  }
  const record = body as Record<string, unknown>;
  return {
    locale: typeof record.locale === "string" ? record.locale : undefined,
    sourceKind: typeof record.sourceKind === "string" ? record.sourceKind : undefined,
  };
}

adminLanguagesRouter.get(
  "/content-translations/options",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const options = await getAdminContentTranslationRecoveryOptions({
        actorUserId: req.auth!.id,
      });
      res.json(createSuccessResponse(options, "Content translation recovery options loaded."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

adminLanguagesRouter.post(
  "/content-translations/check",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const scope = readContentTranslationScope(req.body);
      const result = await checkAdminContentTranslations({
        actorUserId: req.auth!.id,
        locale: scope.locale,
        sourceKind: scope.sourceKind,
      });
      res.json(createSuccessResponse(result, "Content translation check completed."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

adminLanguagesRouter.post(
  "/content-translations/update",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const scope = readContentTranslationScope(req.body);
      const result = await updateAdminContentTranslations({
        actorUserId: req.auth!.id,
        locale: scope.locale,
        sourceKind: scope.sourceKind,
      });
      res.json(createSuccessResponse(result, "Content translation recovery queued."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

adminLanguagesRouter.get(
  "/:languageId/content-localization-status",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const { languageId } = req.params as { languageId: string };
      const result = await readAdminLocalizationContentStatus({
        actorUserId: req.auth!.id,
        languageId,
        cursor: req.query.cursor,
        refresh: req.query.refresh,
      });
      res.json(createSuccessResponse(result, "Content localization status checked."));
    } catch (error) {
      if (resolveErrorStatus(error) >= 500) {
        res.status(503).json(createFailureResponse("Could not check content localization status."));
      } else {
        handleError(res, error);
      }
    }
  },
);

const activationStatusReconciliationPath = "/:languageId/activation-status-reconciliation";

const scopedRecoveryPath = "/:languageId/localization-recovery";

async function respondToScopedRecovery(res: Response, run: () => Promise<unknown>) {
  res.set("Cache-Control", "private, no-store");
  try {
    res.json(createSuccessResponse(await run()));
  } catch (error) {
    if (resolveErrorStatus(error) >= 500) {
      res.status(503).json(createFailureResponse("Could not verify the recovery result. Check status before trying again."));
    } else {
      handleError(res, error);
    }
  }
}

adminLanguagesRouter.post(`${scopedRecoveryPath}/preview`, requireJwtAuthenticationMiddleware, async (req, res) => {
  await respondToScopedRecovery(res, () => previewScopedLocalizationRecovery({
    actorUserId: req.auth!.id, languageId: (req.params as { languageId: string }).languageId, identity: req.body,
  }));
});

adminLanguagesRouter.post(scopedRecoveryPath, requireJwtAuthenticationMiddleware, async (req, res) => {
  await respondToScopedRecovery(res, () => approveScopedLocalizationRecovery({
    actorUserId: req.auth!.id, languageId: (req.params as { languageId: string }).languageId,
    token: (req.body as { token?: unknown } | undefined)?.token,
  }));
});

adminLanguagesRouter.get(scopedRecoveryPath, requireJwtAuthenticationMiddleware, async (req, res) => {
  await respondToScopedRecovery(res, () => listScopedLocalizationRecovery({
    actorUserId: req.auth!.id, languageId: (req.params as { languageId: string }).languageId,
  }));
});

adminLanguagesRouter.get(`${scopedRecoveryPath}/:id`, requireJwtAuthenticationMiddleware, async (req, res) => {
  const { languageId, id } = req.params as { languageId: string; id: string };
  await respondToScopedRecovery(res, () => readScopedLocalizationRecovery({
    actorUserId: req.auth!.id, languageId, id,
  }));
});

adminLanguagesRouter.get(
  activationStatusReconciliationPath,
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const { languageId } = req.params as { languageId: string };
      res.json(createSuccessResponse(await activationStatusReconciliation.preview({
        actorUserId: req.auth!.id, languageId,
      })));
    } catch (error) {
      if (resolveErrorStatus(error) >= 500) {
        res.status(503).json(createFailureResponse("Could not check activation status reconciliation."));
      } else {
        handleError(res, error);
      }
    }
  },
);

adminLanguagesRouter.post(
  activationStatusReconciliationPath,
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const { languageId } = req.params as { languageId: string };
      res.json(createSuccessResponse(await activationStatusReconciliation.apply({
        actorUserId: req.auth!.id, languageId,
        token: (req.body as { token?: unknown } | undefined)?.token,
      })));
    } catch (error) {
      if (resolveErrorStatus(error) >= 500) {
        res.status(503).json(createFailureResponse("Could not confirm activation status reconciliation."));
      } else {
        handleError(res, error);
      }
    }
  },
);

/**
 * Closure 07 — localization readiness for one Admin language (provider-free).
 * Does not enqueue backfill and does not mutate seoIndexingEnabled.
 */
adminLanguagesRouter.get(
  "/:languageId/localization-readiness",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      await listAdminLanguages({ actorUserId: req.auth!.id });
      const languageId = Array.isArray(req.params.languageId)
        ? req.params.languageId[0]
        : req.params.languageId;
      const { listLanguageRegistry } = await import("./language-registry.repository.js");
      const { evaluateLanguageLocalizationReadiness } = await import(
        "../language-localization-activation/index.js"
      );
      const records = await listLanguageRegistry();
      const record = records.find((row) => row.languageId === (languageId ?? ""));
      if (!record) {
        throw new LanguageRegistryNotFoundError(
          `Language registry record not found: ${languageId}`,
        );
      }
      const readiness = await evaluateLanguageLocalizationReadiness({
        locale: record.locale,
        registryRecord: record,
      });
      res.json(
        createSuccessResponse(readiness, "Language localization readiness loaded."),
      );
    } catch (error) {
      handleError(res, error);
    }
  },
);

/**
 * Explicit Admin activate-localization — queues durable async job (no provider in request).
 * Rejects disabled locales. Interface-only when CT is disabled or frozen. Does not mutate Search/SEO.
 */
adminLanguagesRouter.post(
  "/:languageId/activate-localization",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const languageId = Array.isArray(req.params.languageId)
        ? req.params.languageId[0]
        : req.params.languageId;
      const view = await startOrResumeLanguageActivationJob({
        actorUserId: req.auth!.id,
        languageId: languageId ?? "",
      });
      res.status(202).json(
        createSuccessResponse(view, "Language localization activation accepted."),
      );
    } catch (error) {
      handleError(res, error);
    }
  },
);

/**
 * Activation job + authoritative readiness snapshot (provider-free refresh).
 */
adminLanguagesRouter.get(
  "/:languageId/activation-status",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    const languageId = Array.isArray(req.params.languageId)
      ? req.params.languageId[0]
      : req.params.languageId;
    const correlationId =
      getCorrelationContext()?.correlationId ??
      readCorrelationIdFromHeader(req.headers[CORRELATION_ID_HEADER]) ??
      createCorrelationId();
    const observation = beginAdminActivationStatusObservation({
      correlationId,
      languageId: languageId ?? "",
    });
    let outcome: {
      result: "ok" | "error";
      httpStatus: number;
      locale: string | null;
    } = { result: "error", httpStatus: 500, locale: null };
    try {
      const view = await getLanguageActivationAdminView({
        actorUserId: req.auth!.id,
        languageId: languageId ?? "",
        refreshJob: req.query.observeOnly !== "1",
      });
      outcome = {
        result: "ok",
        httpStatus: 200,
        locale: view.readiness.locale,
      };
      res.json(
        createSuccessResponse(view, "Language localization activation status loaded."),
      );
    } catch (error) {
      handleError(res, error);
      outcome = {
        result: "error",
        httpStatus: res.statusCode || 500,
        locale: null,
      };
    } finally {
      observation.complete(outcome);
    }
  },
);

export default adminLanguagesRouter;
