import { randomUUID } from "node:crypto";

import type { InitiativeSupportSignalKind } from "@hu/types";

type StoredSignal = "like" | "dislike";

export interface RegisteredSupportRecord {
  signalId: string;
  initiativeId: string;
  userId: string;
  signal: StoredSignal;
  audienceKind: "participants" | "members";
  createdAt: string;
  updatedAt: string;
}

export interface VisitorSupportRecord {
  signalId: string;
  initiativeId: string;
  visitorKey: string;
  signal: StoredSignal;
  createdAt: string;
  updatedAt: string;
}

export interface BookmarkRecord {
  initiativeId: string;
  userId: string;
  createdAt: string;
}

export interface ViewRecord {
  initiativeId: string;
  viewerKey: string;
  viewedAt: string;
}

const registeredSignals = new Map<string, RegisteredSupportRecord>();
const visitorSignals = new Map<string, VisitorSupportRecord>();
const bookmarks = new Map<string, BookmarkRecord>();
const views = new Map<string, ViewRecord>();

export function registeredKey(initiativeId: string, userId: string): string {
  return `${initiativeId}::${userId}`;
}

export function visitorStoreKey(initiativeId: string, visitorKeyValue: string): string {
  return `${initiativeId}::${visitorKeyValue}`;
}

export function bookmarkKey(initiativeId: string, userId: string): string {
  return `${initiativeId}::${userId}`;
}

export function viewKey(initiativeId: string, viewerKeyValue: string): string {
  return `${initiativeId}::${viewerKeyValue}`;
}

export function resetInitiativeSupportMemoryStore(): void {
  registeredSignals.clear();
  visitorSignals.clear();
  bookmarks.clear();
  views.clear();
}

export function getRegisteredSupportRecord(
  initiativeId: string,
  userId: string,
): RegisteredSupportRecord | undefined {
  return registeredSignals.get(registeredKey(initiativeId, userId));
}

export function upsertRegisteredSupportRecord(input: {
  initiativeId: string;
  userId: string;
  signal: StoredSignal;
  audienceKind: "participants" | "members";
}): RegisteredSupportRecord {
  const key = registeredKey(input.initiativeId, input.userId);
  const existing = registeredSignals.get(key);
  const now = new Date().toISOString();

  const record: RegisteredSupportRecord = {
    signalId: existing?.signalId ?? randomUUID(),
    initiativeId: input.initiativeId,
    userId: input.userId,
    signal: input.signal,
    audienceKind: input.audienceKind,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  registeredSignals.set(key, record);
  return record;
}

export function deleteRegisteredSupportRecord(initiativeId: string, userId: string): void {
  registeredSignals.delete(registeredKey(initiativeId, userId));
}

export function listRegisteredSupportRecords(initiativeId: string): RegisteredSupportRecord[] {
  return Array.from(registeredSignals.values()).filter(
    (record) => record.initiativeId === initiativeId,
  );
}

export function getVisitorSupportRecord(
  initiativeId: string,
  visitorKeyValue: string,
): VisitorSupportRecord | undefined {
  return visitorSignals.get(visitorStoreKey(initiativeId, visitorKeyValue));
}

export function upsertVisitorSupportRecord(input: {
  initiativeId: string;
  visitorKey: string;
  signal: StoredSignal;
}): VisitorSupportRecord {
  const key = visitorStoreKey(input.initiativeId, input.visitorKey);
  const existing = visitorSignals.get(key);
  const now = new Date().toISOString();

  const record: VisitorSupportRecord = {
    signalId: existing?.signalId ?? randomUUID(),
    initiativeId: input.initiativeId,
    visitorKey: input.visitorKey,
    signal: input.signal,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  visitorSignals.set(key, record);
  return record;
}

export function deleteVisitorSupportRecord(initiativeId: string, visitorKeyValue: string): void {
  visitorSignals.delete(visitorStoreKey(initiativeId, visitorKeyValue));
}

export function listVisitorSupportRecords(initiativeId: string): VisitorSupportRecord[] {
  return Array.from(visitorSignals.values()).filter(
    (record) => record.initiativeId === initiativeId,
  );
}

export function toggleBookmarkRecord(input: { initiativeId: string; userId: string }): boolean {
  const key = bookmarkKey(input.initiativeId, input.userId);
  const existing = bookmarks.get(key);

  if (existing) {
    bookmarks.delete(key);
    return false;
  }

  bookmarks.set(key, {
    initiativeId: input.initiativeId,
    userId: input.userId,
    createdAt: new Date().toISOString(),
  });

  return true;
}

export function hasBookmarkRecord(initiativeId: string, userId: string): boolean {
  return bookmarks.has(bookmarkKey(initiativeId, userId));
}

export function countBookmarkRecords(initiativeId: string): number {
  return Array.from(bookmarks.values()).filter((record) => record.initiativeId === initiativeId)
    .length;
}

export function countViewRecords(initiativeId: string): number {
  return Array.from(views.values()).filter((record) => record.initiativeId === initiativeId).length;
}

export function recordView(input: { initiativeId: string; viewerKey: string }): number {
  const key = viewKey(input.initiativeId, input.viewerKey);

  if (!views.has(key)) {
    views.set(key, {
      initiativeId: input.initiativeId,
      viewerKey: input.viewerKey,
      viewedAt: new Date().toISOString(),
    });
  }

  return countViewRecords(input.initiativeId);
}

export function getCurrentUserSignalMemory(input: {
  initiativeId: string;
  userId?: string | null;
  visitorKeyValue?: string | null;
}): InitiativeSupportSignalKind {
  if (input.userId) {
    return getRegisteredSupportRecord(input.initiativeId, input.userId)?.signal ?? "none";
  }

  if (input.visitorKeyValue) {
    return getVisitorSupportRecord(input.initiativeId, input.visitorKeyValue)?.signal ?? "none";
  }

  return "none";
}

export interface InitiativeSupportSignalTotals {
  likes: number;
  dislikes: number;
}

/** One pass over in-memory signals. Counts only. Does not return identities. */
export function countSupportSignalsForInitiatives(
  initiativeIds: readonly string[],
): Map<string, InitiativeSupportSignalTotals> {
  const totals = emptySupportTotals(initiativeIds);
  if (totals.size === 0) {
    return totals;
  }

  for (const record of registeredSignals.values()) {
    addSupportSignal(totals, record.initiativeId, record.signal);
  }
  for (const record of visitorSignals.values()) {
    addSupportSignal(totals, record.initiativeId, record.signal);
  }
  return totals;
}

export function countSupportSignalsForInitiativeIds(
  initiativeIds: readonly string[],
  window?: { startInclusive: string | null; endExclusive: string },
): number {
  const ids = new Set(initiativeIds);
  if (ids.size === 0) {
    return 0;
  }
  const inWindow = (createdAt: string) => {
    if (!window) {
      return true;
    }
    if (window.startInclusive && createdAt < window.startInclusive) {
      return false;
    }
    return createdAt < window.endExclusive;
  };
  let count = 0;
  for (const record of registeredSignals.values()) {
    if (ids.has(record.initiativeId) && inWindow(record.createdAt)) {
      count += 1;
    }
  }
  for (const record of visitorSignals.values()) {
    if (ids.has(record.initiativeId) && inWindow(record.createdAt)) {
      count += 1;
    }
  }
  return count;
}

export function emptySupportTotals(
  initiativeIds: readonly string[],
): Map<string, InitiativeSupportSignalTotals> {
  const totals = new Map<string, InitiativeSupportSignalTotals>();
  for (const initiativeId of initiativeIds) {
    if (!initiativeId || totals.has(initiativeId)) {
      continue;
    }
    totals.set(initiativeId, { likes: 0, dislikes: 0 });
  }
  return totals;
}

function addSupportSignal(
  totals: Map<string, InitiativeSupportSignalTotals>,
  initiativeId: string,
  signal: StoredSignal,
): void {
  const bucket = totals.get(initiativeId);
  if (!bucket) {
    return;
  }
  if (signal === "like") {
    bucket.likes += 1;
  } else if (signal === "dislike") {
    bucket.dislikes += 1;
  }
}
