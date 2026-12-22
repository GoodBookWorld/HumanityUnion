"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";

import type { DirectConversationSummary } from "@hu/types";

import { isAuthenticationRequiredError } from "../../../lib/api-client";
import { resolveParticipantErrorMessage } from "../../../lib/participant-error-message";
import { useBrandSiteName } from "../../brand-localization/useLocalizedBrand";
import { HumanityUnionAssistantWidget } from "../../humanity-union-assistant";
import { formatInitiativeDate } from "../../initiatives/initiative-lifecycle-labels";
import { fetchMyDirectConversations } from "../../direct-messaging/api";
import { DIRECT_MESSAGES_CHANGED_EVENT } from "../../direct-messaging/direct-messaging-events";
import { formatDirectConversationActivity } from "../../direct-messaging/direct-messaging-format";

import {
  archiveNotification,
  clearArchivedNotifications,
  deleteNotification,
  fetchMyNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type MemberNotificationView,
} from "../api";
import { dispatchNotificationsChanged, NOTIFICATIONS_CHANGED_EVENT } from "../notification-events";
import { resolveNotificationActionError } from "../notification-error-messages";
import {
  resolveNotificationPresentation,
  resolveNotificationPriorityLabel,
  type NotificationsTranslator,
} from "../resolve-notification-presentation";
import {
  completeReminder,
  deleteReminder,
  fetchMyReminders,
  type CommunicationReminderView,
} from "../reminders-api";

import { CommunicationCard } from "./CommunicationCard";
import { CommunicationSummary } from "./CommunicationSummary";
import { EmailNotificationsSettingsWidget } from "./EmailNotificationsSettingsWidget";
import { NotificationCenterParticipantIdentity } from "./NotificationCenterParticipantIdentity";
import { ConfirmDialog } from "../../../design-system/components/ConfirmDialog";
import { AuthorApplicationReviewModal } from "../../blog/components/AuthorApplicationReviewModal";
import { fetchAuthSession } from "../../auth/auth-api";
import { ImplementationCommitmentProposalActions } from "./ImplementationCommitmentProposalActions";

import "../notifications-page.css";

const IMPLEMENTATION_COMMITMENT_PROPOSED_EVENT = "implementation_commitment_proposed";
const IMPLEMENTATION_COMMITMENT_ENTITY = "implementation_commitment";

/**
 * Lifecycle UX Correction Pack 01 Part 1 — Communication event types.
 * Direct Messages and Initiative Collaboration Channel / Group Chat
 * activity are person-to-person communication, never a platform/Initiative
 * Notification (Part 1's routing table). They are excluded from the
 * Notifications section entirely and surfaced in Messages instead — a
 * presentation-only routing decision; the underlying `MemberNotification`
 * row is untouched (still exists, still counted, still powers the header
 * bell exactly as before).
 */
const DIRECT_MESSAGE_EVENT_TYPE = "direct_message_received";
const CHANNEL_EVENT_TYPES = [
  "initiative_collaboration_channel_message_received",
  "initiative_collaboration_channel_system_event",
] as const;

function isCommunicationEventType(eventType: string): boolean {
  return (
    eventType === DIRECT_MESSAGE_EVENT_TYPE ||
    (CHANNEL_EVENT_TYPES as readonly string[]).includes(eventType)
  );
}

function isPlatformNotification(notification: MemberNotificationView): boolean {
  return !isCommunicationEventType(notification.eventType);
}

function isChannelNotification(notification: MemberNotificationView): boolean {
  return (CHANNEL_EVENT_TYPES as readonly string[]).includes(notification.eventType);
}

/** One unread Collaboration Channel/Group Chat notification per Initiative — this is a "conversation" card, not one row per message. */
function dedupeChannelNotificationsByInitiative(
  notifications: MemberNotificationView[],
): MemberNotificationView[] {
  const latestByInitiative = new Map<string, MemberNotificationView>();

  for (const notification of notifications) {
    const existing = latestByInitiative.get(notification.relatedEntityId);

    if (!existing || new Date(notification.createdAt).getTime() > new Date(existing.createdAt).getTime()) {
      latestByInitiative.set(notification.relatedEntityId, notification);
    }
  }

  return [...latestByInitiative.values()];
}

function relatedActionLabel(eventType: string, t: NotificationsTranslator): string {
  if (eventType === "privacy_policy_updated") {
    return t("actions.readPrivacyPolicy");
  }
  if (
    eventType.startsWith("editor_access_") ||
    eventType.startsWith("editor_permissions_") ||
    eventType.startsWith("editor_editing_area_")
  ) {
    return t("actions.viewEditorPanel");
  }
  if (eventType === "blog_publication_review_requested") {
    return t("actions.reviewPublication");
  }
  if (eventType.startsWith("blog_author_application_")) {
    return t("actions.viewAuthoring");
  }
  if (eventType.startsWith("blog_post_")) {
    return t("actions.openPublishing");
  }
  return t("actions.viewRelatedCivicRecord");
}

function NotificationRow({
  notification,
  viewerParticipantId,
  onUpdated,
  onReviewAuthorApplication,
}: {
  notification: MemberNotificationView;
  viewerParticipantId: string | null;
  onUpdated: () => void;
  onReviewAuthorApplication?: (applicationId: string) => void;
}) {
  const t = useTranslations("notifications");
  const locale = useLocale();
  const siteName = useBrandSiteName();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const presentation = resolveNotificationPresentation(notification, t, siteName);

  async function handleMarkRead() {
    setBusy(true);
    setActionError(null);

    try {
      await markNotificationRead(notification.notificationId);
      dispatchNotificationsChanged();
      onUpdated();
    } catch (error) {
      setActionError(resolveNotificationActionError(error, t));
    } finally {
      setBusy(false);
    }
  }

  async function handleArchive() {
    setBusy(true);
    setActionError(null);

    try {
      await archiveNotification(notification.notificationId);
      onUpdated();
    } catch (error) {
      setActionError(resolveNotificationActionError(error, t));
    } finally {
      setBusy(false);
    }
  }

  const isAuthorApplicationReview =
    notification.eventType === "blog_author_application_review_requested";
  const isCommitmentProposal =
    notification.eventType === IMPLEMENTATION_COMMITMENT_PROPOSED_EVENT &&
    notification.relatedEntityType === IMPLEMENTATION_COMMITMENT_ENTITY;

  return (
    <CommunicationCard
      mode="notification"
      title={presentation.title}
      description={presentation.message}
      meta={t("meta.recorded", { date: formatInitiativeDate(notification.createdAt, locale) })}
      unread={notification.status === "unread"}
      unreadLabel={t("unread.notification")}
      badge={
        <span
          className={`notifications-page__badge notifications-page__badge--${notification.priority}`}
        >
          {resolveNotificationPriorityLabel(notification.priority, t)}
        </span>
      }
      actions={
        <>
          {actionError ? <p className="notifications-page__error" role="alert">{actionError}</p> : null}
          {isCommitmentProposal ? (
            <ImplementationCommitmentProposalActions
              commitmentId={notification.relatedEntityId}
              relatedUrl={notification.relatedUrl}
              viewerParticipantId={viewerParticipantId}
              onResolved={() => {
                if (notification.status === "unread") {
                  void handleMarkRead();
                } else {
                  onUpdated();
                }
              }}
            />
          ) : isAuthorApplicationReview && onReviewAuthorApplication ? (
            <button
              type="button"
              className="notifications-page__link"
              onClick={() => {
                if (notification.status === "unread") {
                  void handleMarkRead();
                }
                onReviewAuthorApplication(notification.relatedEntityId);
              }}
            >
              {t("actions.reviewApplication")}
            </button>
          ) : notification.relatedUrl ? (
            <Link
              className="notifications-page__link"
              href={notification.relatedUrl}
              onClick={() => {
                if (notification.status === "unread") {
                  void handleMarkRead();
                }
              }}
            >
              {relatedActionLabel(notification.eventType, t)}
            </Link>
          ) : null}
          {notification.status === "unread" ? (
            <button
              type="button"
              className="notifications-page__button"
              disabled={busy}
              onClick={() => void handleMarkRead()}
            >
              {t("actions.markRead")}
            </button>
          ) : null}
          <button
            type="button"
            className="notifications-page__button"
            disabled={busy}
            onClick={() => void handleArchive()}
          >
            {t("actions.archive")}
          </button>
        </>
      }
    />
  );
}

function DirectMessageRow({ conversation }: { conversation: DirectConversationSummary }) {
  const t = useTranslations("notifications");
  const locale = useLocale();

  return (
    <CommunicationCard
      mode="message"
      avatarUrl={conversation.otherParticipant.avatarUrl}
      title={conversation.otherParticipant.displayName}
      description={conversation.lastMessagePreview ?? t("empty.noMessagesYet")}
      meta={formatDirectConversationActivity(conversation.lastMessageAt, locale)}
      unread={conversation.unread}
      unreadLabel={t("unread.messageFrom", { name: conversation.otherParticipant.displayName })}
      href={`/workspace/messages/${encodeURIComponent(conversation.conversationId)}`}
      ariaLabel={t("openConversationAria", { name: conversation.otherParticipant.displayName })}
    />
  );
}

/**
 * Part 1/5 — an unread Initiative Collaboration Channel/Group Chat
 * "conversation" card. Opening it deep-links into Workspace Messages
 * (Channel mode), which already marks the Channel — and, via this pack's
 * `markInitiativeCollaborationChannelNotificationsRead` wiring — this same
 * underlying notification as read, so it naturally drops out of this
 * unread-only list on next load without any extra call from here.
 */
function ChannelMessageRow({ notification }: { notification: MemberNotificationView }) {
  const t = useTranslations("notifications");
  const locale = useLocale();
  const siteName = useBrandSiteName();
  const presentation = resolveNotificationPresentation(notification, t, siteName);

  return (
    <CommunicationCard
      mode="message"
      title={presentation.title}
      description={presentation.message}
      meta={formatInitiativeDate(notification.createdAt, locale)}
      unread
      unreadLabel={t("unread.channelActivity")}
      href={notification.relatedUrl}
      ariaLabel={presentation.title}
    />
  );
}

function ReminderRow({
  reminder,
  viewerParticipantId,
  onFollowed,
  onUpdated,
}: {
  reminder: CommunicationReminderView;
  viewerParticipantId: string | null;
  onFollowed: (reminderId: string) => void;
  onUpdated: () => void;
}) {
  const locale = useLocale();
  const isCommitmentProposal = reminder.relatedEntityType === IMPLEMENTATION_COMMITMENT_ENTITY;

  if (isCommitmentProposal) {
    return (
      <CommunicationCard
        mode="reminder"
        title={reminder.title}
        description={reminder.message}
        meta={formatInitiativeDate(reminder.createdAt, locale)}
        actions={
          <ImplementationCommitmentProposalActions
            commitmentId={reminder.relatedEntityId}
            relatedUrl={reminder.relatedUrl}
            viewerParticipantId={viewerParticipantId}
            onResolved={() => {
              void completeReminder(reminder.reminderId)
                .catch(() => undefined)
                .finally(() => {
                  onFollowed(reminder.reminderId);
                  onUpdated();
                });
            }}
          />
        }
      />
    );
  }

  return (
    <CommunicationCard
      mode="reminder"
      title={reminder.title}
      description={reminder.message}
      meta={formatInitiativeDate(reminder.createdAt, locale)}
      href={reminder.relatedUrl}
      ariaLabel={reminder.title}
      onClick={() => {
        void completeReminder(reminder.reminderId).catch(() => {});
        onFollowed(reminder.reminderId);
      }}
    />
  );
}

function ArchiveRow({
  item,
  onDeleted,
}: {
  item:
    | { kind: "notification"; record: MemberNotificationView; timestamp: number }
    | { kind: "reminder"; record: CommunicationReminderView; timestamp: number };
  onDeleted: () => void;
}) {
  const t = useTranslations("notifications");
  const locale = useLocale();
  const siteName = useBrandSiteName();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  async function handleDelete() {
    setBusy(true);
    setActionError(null);

    try {
      if (item.kind === "notification") {
        await deleteNotification(item.record.notificationId);
      } else {
        await deleteReminder(item.record.reminderId);
      }

      onDeleted();
    } catch (error) {
      setActionError(resolveNotificationActionError(error, t));
    } finally {
      setBusy(false);
    }
  }

  const record = item.record;
  const timestampLabel =
    item.kind === "notification"
      ? item.record.archivedAt ?? item.record.createdAt
      : item.record.completedAt ?? item.record.createdAt;

  const presentation =
    item.kind === "notification"
      ? resolveNotificationPresentation(item.record, t, siteName)
      : { title: record.title, message: record.message };

  return (
    <CommunicationCard
      mode={item.kind}
      title={presentation.title}
      description={presentation.message}
      meta={t("meta.archived", { date: formatInitiativeDate(timestampLabel, locale) })}
      actions={
        <>
          {actionError ? <p className="notifications-page__error" role="alert">{actionError}</p> : null}
          <button
            type="button"
            className="notifications-page__button"
            disabled={busy}
            onClick={() => void handleDelete()}
          >
            <img
              className="notifications-page__button-icon"
              src="/icons/workspace/trash.png"
              alt=""
              aria-hidden="true"
              width={58}
              height={58}
            />
            {t("actions.delete")}
          </button>
        </>
      }
    />
  );
}

type SectionLoadState = "loading" | "unauthenticated" | "ready" | "error";

export function NotificationCenterPageContent() {
  const t = useTranslations("notifications");
  const [authenticated, setAuthenticated] = useState(false);
  const [viewerParticipantId, setViewerParticipantId] = useState<string | null>(null);

  const [notificationsState, setNotificationsState] = useState<SectionLoadState>("loading");
  const [notifications, setNotifications] = useState<MemberNotificationView[]>([]);
  const [notificationsError, setNotificationsError] = useState<string | null>(null);
  const [markAllError, setMarkAllError] = useState<string | null>(null);
  const [markingAllRead, setMarkingAllRead] = useState(false);

  const [conversationsState, setConversationsState] = useState<SectionLoadState>("loading");
  const [conversations, setConversations] = useState<DirectConversationSummary[]>([]);
  const [conversationsError, setConversationsError] = useState<string | null>(null);

  const [remindersState, setRemindersState] = useState<SectionLoadState>("loading");
  const [reminders, setReminders] = useState<CommunicationReminderView[]>([]);
  const [clearArchiveOpen, setClearArchiveOpen] = useState(false);
  const [clearingArchive, setClearingArchive] = useState(false);
  const [clearArchiveError, setClearArchiveError] = useState<string | null>(null);
  const [reviewApplicationId, setReviewApplicationId] = useState<string | null>(null);

  const loadNotifications = useCallback(async () => {
    setNotificationsState((current) => (current === "ready" ? current : "loading"));

    try {
      /*
       * Part 3 — the Notification Center no longer exposes an "All"
       * filter; every status is fetched once here and split client-side
       * into "active" (Notifications section) and "archived" (Archive
       * section), exactly like the existing communication-type exclusion
       * below. One fetch, two derived views — never a duplicated query.
       */
      const response = await fetchMyNotifications({ status: "all", limit: 100 });
      setAuthenticated(true);
      setNotifications(response.notifications);
      setNotificationsState("ready");
      try {
        const session = await fetchAuthSession();
        setViewerParticipantId(session.user?.memberId ?? null);
      } catch {
        setViewerParticipantId(null);
      }
    } catch (fetchError) {
      if (isAuthenticationRequiredError(fetchError)) {
        setAuthenticated(false);
        setViewerParticipantId(null);
        setNotificationsState("unauthenticated");
        setNotifications([]);
      } else {
        setNotificationsError(
          resolveParticipantErrorMessage(fetchError, t("errors.notificationsFailed")),
        );
        setNotificationsState("error");
      }
    }
  }, [t]);

  const loadConversations = useCallback(async () => {
    setConversationsState((current) => (current === "ready" ? current : "loading"));

    try {
      const response = await fetchMyDirectConversations();
      setConversations(response.conversations);
      setConversationsState("ready");
    } catch (fetchError) {
      if (isAuthenticationRequiredError(fetchError)) {
        setConversationsState("unauthenticated");
        setConversations([]);
      } else {
        setConversationsError(
          resolveParticipantErrorMessage(fetchError, t("errors.messagesFailed")),
        );
        setConversationsState("error");
      }
    }
  }, [t]);

  const loadReminders = useCallback(async () => {
    setRemindersState((current) => (current === "ready" ? current : "loading"));

    try {
      const response = await fetchMyReminders({ status: "all", limit: 100 });
      setReminders(response.reminders);
      setRemindersState("ready");
    } catch {
      setRemindersState("error");
    }
  }, []);

  useEffect(() => {
    void loadNotifications();
    void loadConversations();
    void loadReminders();
  }, [loadNotifications, loadConversations, loadReminders]);

  useEffect(() => {
    function handleNotificationsChanged() {
      void loadNotifications();
    }

    function handleMessagesChanged() {
      void loadConversations();
    }

    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, handleNotificationsChanged);
    window.addEventListener(DIRECT_MESSAGES_CHANGED_EVENT, handleMessagesChanged);

    return () => {
      window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, handleNotificationsChanged);
      window.removeEventListener(DIRECT_MESSAGES_CHANGED_EVENT, handleMessagesChanged);
    };
  }, [loadNotifications, loadConversations]);

  const activeNotifications = useMemo(
    () =>
      notifications.filter((notification) => isPlatformNotification(notification) && notification.status !== "archived"),
    [notifications],
  );
  const archivedNotifications = useMemo(
    () => notifications.filter((notification) => isPlatformNotification(notification) && notification.status === "archived"),
    [notifications],
  );
  const unreadChannelConversations = useMemo(
    () =>
      dedupeChannelNotificationsByInitiative(
        notifications.filter((notification) => isChannelNotification(notification) && notification.status === "unread"),
      ),
    [notifications],
  );
  const unreadDirectConversations = useMemo(
    () => conversations.filter((conversation) => conversation.unread),
    [conversations],
  );
  const activeReminders = useMemo(() => reminders.filter((reminder) => reminder.status === "active"), [reminders]);
  const archivedReminders = useMemo(() => reminders.filter((reminder) => reminder.status === "archived"), [reminders]);

  /*
   * Every count below is derived from data already fetched for its own
   * section (no new backend call, no new aggregation service).
   */
  const unreadNotificationsCount = useMemo(
    () => activeNotifications.filter((notification) => notification.status === "unread").length,
    [activeNotifications],
  );
  const unreadMessagesCount = unreadDirectConversations.length + unreadChannelConversations.length;
  const pendingRemindersCount = activeReminders.length;

  type ArchiveEntry =
    | { kind: "notification"; record: MemberNotificationView; timestamp: number }
    | { kind: "reminder"; record: CommunicationReminderView; timestamp: number };

  const archiveItems = useMemo<ArchiveEntry[]>(() => {
    const items: ArchiveEntry[] = [
      ...archivedNotifications.map((record) => ({
        kind: "notification" as const,
        record,
        timestamp: new Date(record.archivedAt ?? record.createdAt).getTime(),
      })),
      ...archivedReminders.map((record) => ({
        kind: "reminder" as const,
        record,
        timestamp: new Date(record.completedAt ?? record.archivedAt ?? record.createdAt).getTime(),
      })),
    ];

    return items.sort((left, right) => right.timestamp - left.timestamp);
  }, [archivedNotifications, archivedReminders]);

  async function handleMarkAllRead() {
    setMarkingAllRead(true);
    setMarkAllError(null);
    try {
      await markAllNotificationsRead();
      dispatchNotificationsChanged();
      await loadNotifications();
    } catch (error) {
      setMarkAllError(resolveNotificationActionError(error, t));
    } finally {
      setMarkingAllRead(false);
    }
  }

  function handleReminderFollowed(reminderId: string) {
    const timestamp = new Date().toISOString();
    setReminders((current) =>
      current.map((reminder) =>
        reminder.reminderId === reminderId
          ? { ...reminder, status: "archived", completedAt: timestamp, archivedAt: timestamp }
          : reminder,
      ),
    );
  }

  async function handleClearArchiveConfirm() {
    setClearingArchive(true);
    setClearArchiveError(null);
    try {
      await clearArchivedNotifications();
      setClearArchiveOpen(false);
      await loadNotifications();
      dispatchNotificationsChanged();
    } catch (error) {
      setClearArchiveError(resolveNotificationActionError(error, t));
    } finally {
      setClearingArchive(false);
    }
  }

  return (
    <main className="notifications-page">
      <header className="notifications-page__header">
        <div className="notifications-page__header-copy">
          <div className="notifications-page__title-row">
            {authenticated ? <NotificationCenterParticipantIdentity /> : null}
            <h1 className="notifications-page__title hu-heading-1">{t("title")}</h1>
          </div>
          <p className="notifications-page__summary">{t("summary")}</p>
        </div>
        <div className="notifications-page__header-assistant">
          <HumanityUnionAssistantWidget surfaceId="notifications" />
        </div>
      </header>

      {authenticated ? <EmailNotificationsSettingsWidget /> : null}

      {!authenticated ? (
        <div className="notifications-page__login-prompt">
          {notificationsState === "error" ? (
            <p className="notifications-page__error" role="alert">{notificationsError}</p>
          ) : notificationsState === "unauthenticated" ? (
            <>
              <p>{t("signInPrompt")}</p>
              <Link className="notifications-page__link" href="/login">
                {t("signIn")}
              </Link>
            </>
          ) : (
            <p>{t("loading.notifications")}</p>
          )}
        </div>
      ) : (
        <>
          <CommunicationSummary
            unreadNotifications={unreadNotificationsCount}
            unreadMessages={unreadMessagesCount}
            pendingReminders={pendingRemindersCount}
          />

          <div className="notifications-page__columns">
            <section
              className="notifications-page__section"
              aria-labelledby="notifications-section-heading"
            >
              <div className="notifications-page__section-header">
                <h2 id="notifications-section-heading" className="notifications-page__section-title">
                  {t("sections.notifications")}
                </h2>
                {unreadNotificationsCount > 0 ? (
                  <button
                    type="button"
                    className="notifications-page__button"
                    disabled={markingAllRead}
                    onClick={() => void handleMarkAllRead()}
                  >
                    {t("actions.markAllRead")}
                  </button>
                ) : null}
              </div>

              {notificationsState === "loading" ? (
                <p className="notifications-page__empty">{t("loading.notifications")}</p>
              ) : null}
              {notificationsState === "error" ? (
                <p className="notifications-page__error" role="alert">{notificationsError}</p>
              ) : null}
              {markAllError ? <p className="notifications-page__error" role="alert">{markAllError}</p> : null}
              {notificationsState === "ready" && activeNotifications.length === 0 ? (
                <p className="notifications-page__empty">{t("empty.notifications")}</p>
              ) : null}
              {notificationsState === "ready" && activeNotifications.length > 0 ? (
                <ul className="notifications-page__list">
                  {activeNotifications.map((notification) => (
                    <NotificationRow
                      key={notification.notificationId}
                      notification={notification}
                      viewerParticipantId={viewerParticipantId}
                      onUpdated={() => void loadNotifications()}
                      onReviewAuthorApplication={setReviewApplicationId}
                    />
                  ))}
                </ul>
              ) : null}
            </section>

            <section className="notifications-page__section" aria-labelledby="messages-section-heading">
              <div className="notifications-page__section-header">
                <h2 id="messages-section-heading" className="notifications-page__section-title">
                  {t("sections.messages")}
                </h2>
                <Link className="notifications-page__link" href="/workspace/messages">
                  {t("actions.openWorkspaceMessages")}
                </Link>
              </div>

              {conversationsState === "loading" ? (
                <p className="notifications-page__empty">{t("loading.messages")}</p>
              ) : null}
              {conversationsState === "error" ? (
                <p className="notifications-page__error" role="alert">{conversationsError}</p>
              ) : null}
              {conversationsState === "ready" &&
              unreadDirectConversations.length === 0 &&
              unreadChannelConversations.length === 0 ? (
                <p className="notifications-page__empty">{t("empty.messages")}</p>
              ) : null}
              {conversationsState === "ready" &&
              (unreadDirectConversations.length > 0 || unreadChannelConversations.length > 0) ? (
                <ul className="notifications-page__list">
                  {unreadDirectConversations.map((conversation) => (
                    <DirectMessageRow key={conversation.conversationId} conversation={conversation} />
                  ))}
                  {unreadChannelConversations.map((notification) => (
                    <ChannelMessageRow key={notification.notificationId} notification={notification} />
                  ))}
                </ul>
              ) : null}
            </section>

            <section className="notifications-page__section" aria-labelledby="reminders-section-heading">
              <div className="notifications-page__section-header">
                <h2 id="reminders-section-heading" className="notifications-page__section-title">
                  {t("sections.reminders")}
                </h2>
              </div>

              {remindersState === "loading" ? (
                <p className="notifications-page__empty">{t("loading.reminders")}</p>
              ) : null}
              {remindersState === "ready" && activeReminders.length === 0 ? (
                <p className="notifications-page__empty">{t("empty.reminders")}</p>
              ) : null}
              {remindersState === "ready" && activeReminders.length > 0 ? (
                <ul className="notifications-page__list">
                  {activeReminders.map((reminder) => (
                    <ReminderRow
                      key={reminder.reminderId}
                      reminder={reminder}
                      viewerParticipantId={viewerParticipantId}
                      onFollowed={handleReminderFollowed}
                      onUpdated={() => void loadReminders()}
                    />
                  ))}
                </ul>
              ) : null}
            </section>
          </div>

          {/*
           * Part 3/9 — Archive is a separate area below the three active
           * sections, never a fourth tab sharing their scroll: only
           * completed Notifications and Reminders ever appear here, and
           * Messages are never archived (their history lives in Workspace
           * Messages).
           */}
          <section className="notifications-page__archive" aria-labelledby="archive-section-heading">
            <div className="notifications-page__section-header">
              <h2 id="archive-section-heading" className="notifications-page__section-title">
                <img
                  className="notifications-page__section-title-icon"
                  src="/icons/workspace/archive.png"
                  alt=""
                  aria-hidden="true"
                  width={58}
                  height={58}
                />
                {t("sections.archive")}
              </h2>
              {archivedNotifications.length > 0 ? (
                <button
                  type="button"
                  className="notifications-page__button"
                  onClick={() => {
                    setClearArchiveError(null);
                    setClearArchiveOpen(true);
                  }}
                >
                  {t("actions.clearArchived")}
                </button>
              ) : null}
            </div>

            {archiveItems.length === 0 ? (
              <p className="notifications-page__empty">{t("empty.archive")}</p>
            ) : (
              <ul className="notifications-page__archive-list">
                {archiveItems.map((item) => (
                  <ArchiveRow
                    key={`${item.kind}-${
                      item.kind === "notification" ? item.record.notificationId : item.record.reminderId
                    }`}
                    item={item}
                    onDeleted={() => {
                      void loadNotifications();
                      void loadReminders();
                    }}
                  />
                ))}
              </ul>
            )}
          </section>

          <ConfirmDialog
            isOpen={clearArchiveOpen}
            title={t("clearArchiveDialog.title")}
            description={
              <>
                {t("clearArchiveDialog.description")}
                {clearArchiveError ? (
                  <p className="notifications-page__error" role="alert">{clearArchiveError}</p>
                ) : null}
              </>
            }
            cancelLabel={t("actions.cancel")}
            confirmLabel={t("clearArchiveDialog.confirm")}
            destructive
            isConfirming={clearingArchive}
            onCancel={() => {
              if (!clearingArchive) {
                setClearArchiveOpen(false);
              }
            }}
            onConfirm={() => void handleClearArchiveConfirm()}
          />

          {reviewApplicationId ? (
            <AuthorApplicationReviewModal
              applicationId={reviewApplicationId}
              isOpen
              onClose={() => setReviewApplicationId(null)}
              onDecided={() => void loadNotifications()}
            />
          ) : null}
        </>
      )}
    </main>
  );
}
