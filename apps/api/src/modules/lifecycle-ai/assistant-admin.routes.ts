/**
 * HU-AI-06B — read-only Admin routes for Assistant aggregates and diagnostics.
 */
import { Router } from "express";

import { createSuccessResponse } from "../../shared/http-response.js";
import { logger } from "../../shared/observability/logger.js";
import {
  AdministrationForbiddenError,
  AdministrationValidationError,
} from "../administration/administration.errors.js";
import {
  authenticationMiddleware,
  requireAuthenticationMiddleware,
} from "../auth/auth.middleware.js";
import { isAssistantAnalyticsPeriod } from "./assistant-analytics.js";
import {
  getAssistantAnalyticsAdminReport,
  getAssistantDiagnosticsAdminView,
  updateAssistantOperationalSettings,
} from "./assistant-admin.service.js";

function failure(message: string) {
  return { success: false, data: null, meta: {}, links: {}, message };
}

function requestedDiagnosticsLocale(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

export const assistantAdminAnalyticsRouter = Router();

assistantAdminAnalyticsRouter.get(
  "/assistant",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    const period = isAssistantAnalyticsPeriod(req.query.period) ? req.query.period : "7d";
    try {
      const report = await getAssistantAnalyticsAdminReport({
        actorUserId: req.auth!.id,
        period,
      });
      res.json(createSuccessResponse(report, "Assistant analytics loaded."));
    } catch (error) {
      if (error instanceof AdministrationForbiddenError) {
        res.status(403).json(failure(error.message));
        return;
      }
      logger.error("assistant_analytics.admin_read_failed", {
        message: error instanceof Error ? error.message : "unknown",
      });
      res.status(503).json(failure("Analytics unavailable"));
    }
  },
);

export const assistantAdminDiagnosticsRouter = Router();

assistantAdminDiagnosticsRouter.get(
  "/assistant",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const view = await getAssistantDiagnosticsAdminView({
        actorUserId: req.auth!.id,
        locale: requestedDiagnosticsLocale(req.query.locale),
      });
      res.json(createSuccessResponse(view, "Assistant diagnostics loaded."));
    } catch (error) {
      if (error instanceof AdministrationForbiddenError) {
        res.status(403).json(failure(error.message));
        return;
      }
      logger.error("assistant_diagnostics.admin_read_failed", {
        message: error instanceof Error ? error.message : "unknown",
      });
      res.status(503).json(failure("Diagnostics unavailable"));
    }
  },
);

assistantAdminDiagnosticsRouter.patch(
  "/assistant/operations",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const view = await updateAssistantOperationalSettings({
        actorUserId: req.auth!.id,
        body: req.body,
        locale: requestedDiagnosticsLocale(req.query.locale),
      });
      res.json(createSuccessResponse(view, "Assistant operational settings saved."));
    } catch (error) {
      if (error instanceof AdministrationForbiddenError) {
        res.status(403).json(failure(error.message));
        return;
      }
      if (error instanceof AdministrationValidationError) {
        res.status(400).json(failure(error.message));
        return;
      }
      logger.error("assistant_diagnostics.admin_update_failed", {
        message: error instanceof Error ? error.message : "unknown",
      });
      res.status(503).json(failure("Settings could not be saved."));
    }
  },
);
