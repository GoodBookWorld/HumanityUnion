"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";

import type { EditorNotification } from "@hu/types";

import {
  clearEditorNotifications,
  dismissEditorNotification,
  fetchEditorNotificationCount,
  fetchEditorNotifications,
} from "../editor-activity-api";

import "./admin-workspace-header.css";

const ATTENTION_ICON = "/icons/messenger/attention.png";
const CLEAR_ICON = "/icons/workspace/cross.svg";

function formatNotificationDate(value: string, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(value));
  } catch {
    return value;
  }
}

export function EditorNotificationWidget({ enabled }: { enabled: boolean }) {
  const t = useTranslations("editorPanel");
  const locale = useLocale();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(0);
  const [notifications, setNotifications] = useState<EditorNotification[] | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [clearError, setClearError] = useState<string | null>(null);
  const [clearingId, setClearingId] = useState<string | null>(null);
  const openRef = useRef(open);
  openRef.current = open;

  const refreshCount = useCallback(async () => {
    if (!enabled) {
      setCount(0);
      return;
    }
    try {
      const result = await fetchEditorNotificationCount();
      setCount(typeof result.count === "number" ? result.count : 0);
    } catch {
      setCount(0);
    }
  }, [enabled]);

  const loadList = useCallback(async () => {
    if (!enabled) {
      setNotifications([]);
      return;
    }
    setListLoading(true);
    setListError(null);
    setClearError(null);
    try {
      const result = await fetchEditorNotifications({ limit: 50 });
      setNotifications([...(result.notifications ?? [])]);
    } catch (error) {
      setListError(error instanceof Error ? error.message : t("notifications.error"));
      setNotifications(null);
    } finally {
      setListLoading(false);
    }
  }, [enabled, t]);

  useEffect(() => {
    void refreshCount();
  }, [refreshCount]);

  useEffect(() => {
    if (!enabled) {
      setOpen(false);
      setNotifications(null);
      setCount(0);
    }
  }, [enabled]);

  useEffect(() => {
    function onVisibilityChange() {
      if (document.visibilityState !== "visible") {
        return;
      }
      void refreshCount();
      if (openRef.current) {
        void loadList();
      }
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [loadList, refreshCount]);

  if (!enabled) {
    return null;
  }

  async function handleToggle() {
    const next = !open;
    setOpen(next);
    if (next) {
      await loadList();
    }
  }

  async function handleClear(notification: EditorNotification, event: React.MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    setClearError(null);
    setClearingId(notification.editorNotificationId);
    try {
      await dismissEditorNotification(notification.editorNotificationId);
      setNotifications((current) =>
        (current ?? []).filter(
          (row) => row.editorNotificationId !== notification.editorNotificationId,
        ),
      );
      await refreshCount();
    } catch (error) {
      setClearError(error instanceof Error ? error.message : t("notifications.clearError"));
    } finally {
      setClearingId(null);
    }
  }

  async function handleClearAll() {
    setClearError(null);
    try {
      await clearEditorNotifications();
      setNotifications([]);
      await refreshCount();
    } catch (error) {
      setClearError(error instanceof Error ? error.message : t("notifications.clearError"));
    }
  }

  return (
    <div className="admin-workspace-header editor-notification-widget">
      <button
        type="button"
        className="admin-workspace-header__trigger"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={
          count > 0
            ? t("notifications.countAria", { count })
            : t("notifications.title")
        }
        onClick={() => void handleToggle()}
      >
        <img
          src={ATTENTION_ICON}
          alt=""
          width={22}
          height={22}
          className="admin-workspace-header__icon"
          draggable={false}
        />
        <span className="admin-workspace-header__label">{t("notifications.title")}</span>
        {count > 0 ? (
          <span className="admin-workspace-header__count" aria-hidden="true">
            {count}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          id={panelId}
          className="admin-workspace-header__panel"
          role="region"
          aria-label={t("notifications.title")}
        >
          {listLoading ? (
            <p className="admin-workspace-header__status" role="status">
              {t("notifications.loading")}
            </p>
          ) : null}
          {listError ? (
            <p className="admin-workspace-header__error" role="alert">
              {listError}
            </p>
          ) : null}
          {clearError ? (
            <p className="admin-workspace-header__error" role="alert">
              {clearError}
            </p>
          ) : null}
          {!listLoading && !listError && notifications && notifications.length === 0 ? (
            <p className="admin-workspace-header__empty" role="status">
              {t("notifications.empty")}
            </p>
          ) : null}
          {!listLoading && notifications && notifications.length > 0 ? (
            <>
              <button type="button" onClick={() => void handleClearAll()}>
                {t("notifications.clearAll")}
              </button>
              <ul className="admin-workspace-header__list">
                {notifications.map((notification) => {
                  const typeLabel = t(`notifications.types.${notification.type}`);
                  const href = notification.targetHref?.startsWith("/workspace/")
                    ? notification.targetHref
                    : null;
                  const content = (
                    <>
                      <time
                        className="admin-workspace-header__row-date"
                        dateTime={notification.createdAt}
                      >
                        {formatNotificationDate(notification.createdAt, locale)}
                      </time>
                      {notification.severity ? (
                        <span
                          className={`admin-workspace-header__severity admin-workspace-header__severity--${notification.severity}`}
                        >
                          {t(`notifications.severity.${notification.severity}`)}
                        </span>
                      ) : null}
                      <span className="admin-workspace-header__row-title">{typeLabel}</span>
                      <span className="admin-workspace-header__row-target">
                        {t(`notifications.descriptions.${notification.type}`)}
                      </span>
                      {notification.targetLabel ? (
                        <span className="admin-workspace-header__row-actor">
                          {notification.targetLabel}
                        </span>
                      ) : null}
                    </>
                  );
                  return (
                    <li key={notification.editorNotificationId} className="admin-workspace-header__row">
                      {href ? (
                        <Link href={href} className="admin-workspace-header__row-link">
                          {content}
                        </Link>
                      ) : (
                        <div className="admin-workspace-header__row-body">{content}</div>
                      )}
                      <button
                        type="button"
                        className="admin-workspace-header__clear"
                        aria-label={t("notifications.clearOne", { title: typeLabel })}
                        disabled={clearingId === notification.editorNotificationId}
                        onClick={(event) => void handleClear(notification, event)}
                      >
                        <img src={CLEAR_ICON} alt="" width={14} height={14} draggable={false} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
