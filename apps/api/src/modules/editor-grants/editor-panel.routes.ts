import { Router, type Response } from "express";

import { createSuccessResponse } from "../../shared/http-response.js";
import {
  authenticationMiddleware,
  requireAuthenticationMiddleware,
} from "../auth/auth.middleware.js";
import {
  AdministrationForbiddenError,
  AdministrationInsufficientCapabilityError,
  AdministrationScopeMismatchError,
  AdministrationUnauthorizedError,
  AdministrationValidationError,
} from "../administration/administration.errors.js";
import {
  PublicChoiceInformationPageUrlError,
  updatePublicChoiceCandidateAsAdmin,
} from "../public-choice-candidate/public-choice-candidate.service.js";
import {
  activateAdminMediaResource,
  createAdminMediaResource,
  deactivateAdminMediaResource,
  updateAdminMediaResource,
} from "../media-resources/media-resource.service.js";
import {
  activateAdminCountryAffiliation,
  createAdminCountryAffiliation,
  deactivateAdminCountryAffiliation,
  updateAdminCountryAffiliation,
} from "../country-affiliation/country-affiliation.service.js";
import {
  createBetaInviteForAdmin,
  listBetaInvitesForAdmin,
  revokeBetaInviteForAdmin,
} from "../beta-invite/beta-invite.service.js";
import {
  getInitiativeForEditor,
  republishInitiativeAsEditor,
  updateInitiativeAsEditor,
} from "../initiatives/initiative-editor.service.js";
import { InitiativeBallotModeError } from "../initiatives/initiative-ballot-mode.js";
import { validateSaveInitiativeDraftInput } from "../initiatives/initiative.validators.js";
import {
  blockInitiativeAsEditor,
  blockPublicChoiceCandidateAsEditor,
  unblockInitiativeAsEditor,
  unblockPublicChoiceCandidateAsEditor,
} from "./editor-moderation.service.js";
import { listEditorDirectory } from "./editor-directory.service.js";
import { parseTrafficInsightsPeriod } from "../traffic-analytics/traffic-insights-period.js";
import { getEditorCountryTrafficAnalytics } from "../traffic-analytics/editor-country-traffic.service.js";
import { getEditorCountryPageAnalytics } from "../traffic-analytics/editor-country-pages.service.js";
import { getEditorCivicActivityAnalytics } from "../civic-activity/civic-activity.service.js";
import { getEditorGeoDevelopment } from "./editor-geo-development.service.js";
import { getEditorRrpOverview } from "../rrp-application/rrp-overview.service.js";
import {
  countEditorNotificationsForActor,
  dismissAllEditorNotificationsForActor,
  dismissEditorNotificationForActor,
  listEditorNotificationsForActor,
} from "../editor-notifications/editor-notification.service.js";
import { listEditorModerationHistory } from "./editor-moderation-history.service.js";
import { parseBoundedLimit, parseBoundedOffset } from "./editor-country-scope.js";
import {
  getEditorPanel,
  listEditorCountryPeople,
  listEditorInitiatives,
  listEditorMediaResources,
  listEditorPublicChoice,
  listEditorPublicChoiceCandidates,
} from "./editor-panel.service.js";
import { MemberProfilePersistenceUnavailableError } from "../member-profile/member-profile.errors.js";

const editorPanelRouter = Router();

editorPanelRouter.use((_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  next();
});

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
  if (
    error instanceof AdministrationForbiddenError ||
    error instanceof AdministrationInsufficientCapabilityError ||
    error instanceof AdministrationScopeMismatchError
  ) {
    return 403;
  }
  if (error instanceof AdministrationValidationError) {
    return 400;
  }
  if (error instanceof MemberProfilePersistenceUnavailableError) {
    return 503;
  }
  if (
    error instanceof Error &&
    /Traffic analytics unavailable|Page analytics unavailable/.test(error.message)
  ) {
    return 503;
  }
  const message = error instanceof Error ? error.message : "";
  if (/authentication|required/i.test(message)) {
    return 401;
  }
  if (/permission|forbidden|editor|blocked by an administrator/i.test(message)) {
    return 403;
  }
  if (/not found|required|invalid/i.test(message)) {
    return 400;
  }
  return 500;
}

function handleError(res: Response, error: unknown): void {
  if (
    error instanceof InitiativeBallotModeError ||
    error instanceof PublicChoiceInformationPageUrlError
  ) {
    res.status(error.status).json({
      ...createFailureResponse(error.message),
      meta: { code: error.code },
    });
    return;
  }
  const message =
    error instanceof Error ? error.message : "Editor Panel request failed.";
  res.status(resolveErrorStatus(error)).json(createFailureResponse(message));
}

editorPanelRouter.get(
  "/panel",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      setPrivateNoStore(res);
      const panel = await getEditorPanel({ actorUserId: req.auth!.id });
      res.json(createSuccessResponse(panel, "Editor Panel loaded."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.get(
  "/directory",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const result = await listEditorDirectory({
        actorUserId: req.auth!.id,
        clientCountryCode:
          typeof req.query.countryCode === "string" ? req.query.countryCode : undefined,
        search: typeof req.query.search === "string" ? req.query.search : undefined,
        regionCode: typeof req.query.regionCode === "string" ? req.query.regionCode : undefined,
        communityCode:
          typeof req.query.communityCode === "string" ? req.query.communityCode : undefined,
        membership: typeof req.query.membership === "string" ? req.query.membership : undefined,
        limit:
          typeof req.query.limit === "string" ? Number.parseInt(req.query.limit, 10) : 25,
        offset:
          typeof req.query.offset === "string" ? Number.parseInt(req.query.offset, 10) : 0,
      });
      res.json(createSuccessResponse(result, "Editor directory loaded."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.get(
  "/initiatives",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const result = await listEditorInitiatives({
        actorUserId: req.auth!.id,
        limit:
          typeof req.query.limit === "string"
            ? Number.parseInt(req.query.limit, 10)
            : 25,
        offset:
          typeof req.query.offset === "string"
            ? Number.parseInt(req.query.offset, 10)
            : 0,
      });
      res.json(createSuccessResponse(result, "Editor Initiatives loaded."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.get(
  "/initiatives/:initiativeId",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const initiative = await getInitiativeForEditor({
        actorUserId: req.auth!.id,
        initiativeId: String(req.params.initiativeId ?? "").trim(),
      });
      res.json(createSuccessResponse(initiative, "Editor Initiative loaded."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.patch(
  "/initiatives/:initiativeId",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const input = validateSaveInitiativeDraftInput(req.body);
      const initiative = await updateInitiativeAsEditor({
        actorUserId: req.auth!.id,
        initiativeId: String(req.params.initiativeId ?? "").trim(),
        body: input,
      });
      res.json(createSuccessResponse(initiative, "Initiative updated."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.post(
  "/initiatives/:initiativeId/republish",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const body =
        req.body && typeof req.body === "object" && Object.keys(req.body as object).length > 0
          ? validateSaveInitiativeDraftInput(req.body)
          : {};
      const initiative = await republishInitiativeAsEditor({
        actorUserId: req.auth!.id,
        initiativeId: String(req.params.initiativeId ?? "").trim(),
        body,
      });
      res.json(createSuccessResponse(initiative, "Initiative republished."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.post(
  "/initiatives/:initiativeId/block",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const body = req.body as { reason?: string };
      const result = await blockInitiativeAsEditor({
        actorUserId: req.auth!.id,
        initiativeId: String(req.params.initiativeId ?? "").trim(),
        reason: body.reason,
      });
      res.json(createSuccessResponse(result, "Content blocked."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.post(
  "/initiatives/:initiativeId/unblock",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const body = req.body as { reason?: string };
      const result = await unblockInitiativeAsEditor({
        actorUserId: req.auth!.id,
        initiativeId: String(req.params.initiativeId ?? "").trim(),
        reason: body.reason,
      });
      res.json(createSuccessResponse(result, "Content unblocked."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.get(
  "/public-choice",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const result = await listEditorPublicChoice({
        actorUserId: req.auth!.id,
        limit:
          typeof req.query.limit === "string"
            ? Number.parseInt(req.query.limit, 10)
            : 25,
        offset:
          typeof req.query.offset === "string"
            ? Number.parseInt(req.query.offset, 10)
            : 0,
      });
      res.json(createSuccessResponse(result, "Editor Public Choice loaded."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.get(
  "/public-choice/:initiativeId/candidates",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const result = await listEditorPublicChoiceCandidates({
        actorUserId: req.auth!.id,
        initiativeId: String(req.params.initiativeId ?? "").trim(),
      });
      res.json(createSuccessResponse(result, "Editor Public Choice candidates loaded."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.patch(
  "/public-choice/:initiativeId/candidates/:candidateId",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const body = req.body as {
        name?: string;
        photoUrl?: string | null;
        campaignPageUrl?: string | null;
      };
      const candidate = await updatePublicChoiceCandidateAsAdmin({
        actorUserId: req.auth!.id,
        initiativeId: String(req.params.initiativeId ?? "").trim(),
        candidateId: String(req.params.candidateId ?? "").trim(),
        name: body.name,
        photoUrl: body.photoUrl,
        campaignPageUrl: body.campaignPageUrl,
      });
      res.json(createSuccessResponse(candidate, "Candidate updated."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.post(
  "/public-choice/:initiativeId/candidates/:candidateId/block",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const body = req.body as { reason?: string };
      const result = await blockPublicChoiceCandidateAsEditor({
        actorUserId: req.auth!.id,
        initiativeId: String(req.params.initiativeId ?? "").trim(),
        candidateId: String(req.params.candidateId ?? "").trim(),
        reason: body.reason,
      });
      res.json(createSuccessResponse(result, "Candidate blocked."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.post(
  "/public-choice/:initiativeId/candidates/:candidateId/unblock",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const body = req.body as { reason?: string };
      const result = await unblockPublicChoiceCandidateAsEditor({
        actorUserId: req.auth!.id,
        initiativeId: String(req.params.initiativeId ?? "").trim(),
        candidateId: String(req.params.candidateId ?? "").trim(),
        reason: body.reason,
      });
      res.json(createSuccessResponse(result, "Candidate unblocked."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.get(
  "/media-resources",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const items = await listEditorMediaResources({ actorUserId: req.auth!.id });
      res.json(createSuccessResponse({ items }, "Editor Media Resources loaded."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.post(
  "/media-resources",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const resource = await createAdminMediaResource({
        actorUserId: req.auth!.id,
        ...(req.body as object),
      } as Parameters<typeof createAdminMediaResource>[0]);
      res.status(201).json(createSuccessResponse(resource, "Media resource created."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.patch(
  "/media-resources/:id",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const resource = await updateAdminMediaResource({
        actorUserId: req.auth!.id,
        id: String(req.params.id ?? "").trim(),
        ...(req.body as object),
      } as Parameters<typeof updateAdminMediaResource>[0]);
      res.json(createSuccessResponse(resource, "Media resource updated."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.post(
  "/media-resources/:id/activate",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const resource = await activateAdminMediaResource({
        actorUserId: req.auth!.id,
        id: String(req.params.id ?? "").trim(),
      });
      res.json(createSuccessResponse(resource, "Media resource activated."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.post(
  "/media-resources/:id/deactivate",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const resource = await deactivateAdminMediaResource({
        actorUserId: req.auth!.id,
        id: String(req.params.id ?? "").trim(),
      });
      res.json(createSuccessResponse(resource, "Media resource deactivated."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.get(
  "/country-people",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const items = await listEditorCountryPeople({ actorUserId: req.auth!.id });
      res.json(createSuccessResponse({ items }, "Editor Country Team loaded."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.post(
  "/country-people",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const entry = await createAdminCountryAffiliation({
        actorUserId: req.auth!.id,
        ...(req.body as object),
      } as Parameters<typeof createAdminCountryAffiliation>[0]);
      res.status(201).json(createSuccessResponse(entry, "Affiliation created."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.patch(
  "/country-people/:entryId",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const entry = await updateAdminCountryAffiliation({
        actorUserId: req.auth!.id,
        entryId: String(req.params.entryId ?? "").trim(),
        ...(req.body as object),
      } as Parameters<typeof updateAdminCountryAffiliation>[0]);
      res.json(createSuccessResponse(entry, "Affiliation updated."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.post(
  "/country-people/:entryId/activate",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const entry = await activateAdminCountryAffiliation({
        actorUserId: req.auth!.id,
        entryId: String(req.params.entryId ?? "").trim(),
      });
      res.json(createSuccessResponse(entry, "Affiliation activated."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.post(
  "/country-people/:entryId/deactivate",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const entry = await deactivateAdminCountryAffiliation({
        actorUserId: req.auth!.id,
        entryId: String(req.params.entryId ?? "").trim(),
      });
      res.json(createSuccessResponse(entry, "Affiliation deactivated."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.get(
  "/beta-invites",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const invites = await listBetaInvitesForAdmin(req.auth!.id);
      res.json(createSuccessResponse({ invites }, "Beta invites loaded."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.post(
  "/beta-invites",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const body = req.body as { email?: string };
      const result = await createBetaInviteForAdmin({
        createdBy: req.auth!.id,
        email: body.email ?? "",
      });
      res.status(201).json(createSuccessResponse(result, "Beta invite created."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.post(
  "/beta-invites/:inviteId/revoke",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    try {
      const invite = await revokeBetaInviteForAdmin({
        inviteId: String(req.params.inviteId ?? ""),
        actorUserId: req.auth!.id,
      });
      res.json(createSuccessResponse({ invite }, "Beta invite revoked."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

function setPrivateNoStore(res: Response): void {
  res.setHeader("Cache-Control", "private, no-store");
}

function routeParam(value: string | string[] | undefined): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value) && typeof value[0] === "string") {
    return value[0];
  }
  return "";
}

editorPanelRouter.get(
  "/analytics/traffic",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    setPrivateNoStore(res);
    try {
      const result = await getEditorCountryTrafficAnalytics({
        actorUserId: req.auth!.id,
        period: parseTrafficInsightsPeriod(req.query.period) ?? "30d",
        clientCountryCode:
          typeof req.query.countryCode === "string" ? req.query.countryCode : undefined,
      });
      res.json(createSuccessResponse(result, "Editor traffic analytics loaded."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.get(
  "/analytics/pages",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    setPrivateNoStore(res);
    try {
      const result = await getEditorCountryPageAnalytics({
        actorUserId: req.auth!.id,
        period: parseTrafficInsightsPeriod(req.query.period) ?? "30d",
        clientCountryCode:
          typeof req.query.countryCode === "string" ? req.query.countryCode : undefined,
      });
      res.json(createSuccessResponse(result, "Editor page analytics loaded."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.get(
  "/analytics/civic-activity",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    setPrivateNoStore(res);
    try {
      const result = await getEditorCivicActivityAnalytics({
        actorUserId: req.auth!.id,
        period: parseTrafficInsightsPeriod(req.query.period) ?? "30d",
        clientCountryCode:
          typeof req.query.countryCode === "string" ? req.query.countryCode : undefined,
      });
      res.json(createSuccessResponse(result, "Editor civic activity analytics loaded."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.get(
  "/geo-development",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    setPrivateNoStore(res);
    try {
      const result = await getEditorGeoDevelopment({
        actorUserId: req.auth!.id,
        clientCountryCode:
          typeof req.query.countryCode === "string" ? req.query.countryCode : undefined,
        search: typeof req.query.search === "string" ? req.query.search : undefined,
        regionCode: typeof req.query.regionCode === "string" ? req.query.regionCode : undefined,
        communityCode:
          typeof req.query.communityCode === "string" ? req.query.communityCode : undefined,
        sort: typeof req.query.sort === "string" ? req.query.sort : undefined,
        limit: parseBoundedLimit(req.query.limit),
        offset: parseBoundedOffset(req.query.offset),
      });
      res.json(createSuccessResponse(result, "Editor geographic development loaded."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.get(
  "/rrp-overview",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    setPrivateNoStore(res);
    try {
      const result = await getEditorRrpOverview({
        actorUserId: req.auth!.id,
        clientCountryCode:
          typeof req.query.countryCode === "string" ? req.query.countryCode : undefined,
      });
      res.json(createSuccessResponse(result, "Editor Regional Development overview loaded."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.get(
  "/notifications",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    setPrivateNoStore(res);
    try {
      const result = await listEditorNotificationsForActor({
        actorUserId: req.auth!.id,
        limit: parseBoundedLimit(req.query.limit, 50, 100),
        offset: parseBoundedOffset(req.query.offset),
        clientCountryCode:
          typeof req.query.countryCode === "string" ? req.query.countryCode : undefined,
      });
      res.json(createSuccessResponse(result, "Editor notifications loaded."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.get(
  "/notifications/count",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    setPrivateNoStore(res);
    try {
      const result = await countEditorNotificationsForActor({
        actorUserId: req.auth!.id,
        clientCountryCode:
          typeof req.query.countryCode === "string" ? req.query.countryCode : undefined,
      });
      res.json(createSuccessResponse(result, "Editor notification count loaded."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.delete(
  "/notifications",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    setPrivateNoStore(res);
    try {
      const result = await dismissAllEditorNotificationsForActor({
        actorUserId: req.auth!.id,
      });
      res.json(createSuccessResponse(result, "Editor notifications cleared."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.delete(
  "/notifications/:editorNotificationId",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    setPrivateNoStore(res);
    try {
      const result = await dismissEditorNotificationForActor({
        actorUserId: req.auth!.id,
        editorNotificationId: routeParam(req.params.editorNotificationId),
      });
      res.json(createSuccessResponse(result, "Editor notification cleared."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

editorPanelRouter.get(
  "/moderation-history",
  authenticationMiddleware,
  requireAuthenticationMiddleware,
  async (req, res) => {
    setPrivateNoStore(res);
    try {
      const result = await listEditorModerationHistory({
        actorUserId: req.auth!.id,
        action: typeof req.query.action === "string" ? req.query.action : undefined,
        from: typeof req.query.from === "string" ? req.query.from : undefined,
        to: typeof req.query.to === "string" ? req.query.to : undefined,
        limit: parseBoundedLimit(req.query.limit),
        offset: parseBoundedOffset(req.query.offset),
        clientCountryCode:
          typeof req.query.countryCode === "string" ? req.query.countryCode : undefined,
      });
      res.json(createSuccessResponse(result, "Editor moderation history loaded."));
    } catch (error) {
      handleError(res, error);
    }
  },
);

export default editorPanelRouter;
