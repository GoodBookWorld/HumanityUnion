import { Router, type Response } from "express";

import {
  createFailureResponse,
  createSuccessResponse,
  sendUnexpectedRequestError,
} from "../../shared/http-response.js";
import { requireJwtAuthenticationMiddleware } from "../auth/auth.middleware.js";
import { NotificationRequestError } from "./notification.errors.js";
import {
  archiveNotification,
  clearArchivedNotificationsForUser,
  countUnreadNotifications,
  deleteArchivedNotification,
  listMyNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "./notification.service.js";

const notificationRouter = Router();

function handleNotificationMutationError(res: Response, error: unknown, operation: string): void {
  if (error instanceof NotificationRequestError) {
    res.status(error.status).json(createFailureResponse(error.message, { code: error.code }));
    return;
  }

  sendUnexpectedRequestError(res, error, operation);
}

notificationRouter.use(requireJwtAuthenticationMiddleware);

notificationRouter.get("/mine", async (req, res: Response) => {
  try {
    const status =
      typeof req.query.status === "string" &&
      ["all", "unread", "read", "archived"].includes(req.query.status)
        ? (req.query.status as "all" | "unread" | "read" | "archived")
        : "all";

    const limit = typeof req.query.limit === "string" ? Number.parseInt(req.query.limit, 10) : 50;
    const offset = typeof req.query.offset === "string" ? Number.parseInt(req.query.offset, 10) : 0;

    const notifications = await listMyNotifications({
      userId: req.auth!.id,
      status,
      limit: Number.isNaN(limit) ? 50 : limit,
      offset: Number.isNaN(offset) ? 0 : offset,
    });

    res.json(createSuccessResponse(notifications, "Notifications loaded."));
  } catch (error) {
    sendUnexpectedRequestError(res, error, "notifications.list");
  }
});

notificationRouter.get("/unread-count", async (req, res: Response) => {
  try {
    const unreadCount = await countUnreadNotifications(req.auth!.id);
    res.json(createSuccessResponse({ unreadCount }, "Unread notification count loaded."));
  } catch (error) {
    sendUnexpectedRequestError(res, error, "notifications.unread_count");
  }
});

notificationRouter.post("/read-all", async (req, res: Response) => {
  try {
    const result = await markAllNotificationsRead(req.auth!.id);
    res.json(createSuccessResponse(result, "All notifications marked as read."));
  } catch (error) {
    sendUnexpectedRequestError(res, error, "notifications.mark_all_read");
  }
});

notificationRouter.delete("/archive", async (req, res: Response) => {
  try {
    const result = await clearArchivedNotificationsForUser(req.auth!.id);
    res.json(createSuccessResponse(result, "Archived notifications cleared."));
  } catch (error) {
    sendUnexpectedRequestError(res, error, "notifications.clear_archive");
  }
});

notificationRouter.post("/:notificationId/read", async (req, res: Response) => {
  try {
    const notification = await markNotificationRead(req.params.notificationId, req.auth!.id);
    res.json(createSuccessResponse(notification, "Notification marked as read."));
  } catch (error) {
    handleNotificationMutationError(res, error, "notifications.mark_read");
  }
});

notificationRouter.post("/:notificationId/archive", async (req, res: Response) => {
  try {
    const notification = await archiveNotification(req.params.notificationId, req.auth!.id);
    res.json(createSuccessResponse(notification, "Notification archived."));
  } catch (error) {
    handleNotificationMutationError(res, error, "notifications.archive");
  }
});

notificationRouter.delete("/:notificationId", async (req, res: Response) => {
  try {
    await deleteArchivedNotification(req.params.notificationId, req.auth!.id);
    res.json(createSuccessResponse({ deleted: true }, "Notification deleted."));
  } catch (error) {
    handleNotificationMutationError(res, error, "notifications.delete");
  }
});

export default notificationRouter;
