import type { DecisionSession } from "@hu/types";

import { isPublicDecisionSessionStatus } from "./decision-session-public-access.js";
import { resolveDecisionSessionPersistenceAdapter } from "./persistence/resolve-decision-session-persistence.js";
import { snapshotFromSessions } from "./persistence/decision-session-persistence.types.js";

export interface DecisionSessionUpdate {
  title?: string;
  purpose?: string;
  decisionQuestion?: string;
  opensAt?: string;
  closesAt?: string;
  status?: DecisionSession["status"];
  initiativeVersion?: number;
  publishedAt?: string;
  closedAt?: string;
  packageReferences?: DecisionSession["packageReferences"];
  structuredContent?: DecisionSession["structuredContent"];
  traceability?: DecisionSession["traceability"];
}

const persistence = resolveDecisionSessionPersistenceAdapter();

function loadSessionsMap(): Map<string, DecisionSession> {
  const snapshot = persistence.load();

  return new Map<string, DecisionSession>(
    Object.entries(snapshot.sessions).map(([sessionId, session]) => [
      sessionId,
      structuredClone(session),
    ]),
  );
}

function persistSessionsMap(sessions: Map<string, DecisionSession>): void {
  persistence.save(snapshotFromSessions(sessions));
}

const sessions = loadSessionsMap();

/**
 * Re-bind the Decision Session store from the Mongo adapter cache after hydrate.
 * Module import copies the cache once; that copy stays empty if it ran first.
 * Does not save, so a rebind cannot create or rewrite durable rows.
 */
export function syncDecisionSessionStoreAfterMongoHydrate(): void {
  if (persistence.mode !== "mongodb") {
    return;
  }

  const reloaded = loadSessionsMap();
  sessions.clear();
  for (const [sessionId, session] of reloaded) {
    sessions.set(sessionId, session);
  }
}

export function getSessionById(sessionId: string): DecisionSession | null {
  const session = sessions.get(sessionId);

  return session ? structuredClone(session) : null;
}

export function listSessions(): DecisionSession[] {
  return Array.from(sessions.values(), (session) => structuredClone(session));
}

export function listSessionsByInitiative(initiativeId: string): DecisionSession[] {
  return listSessions().filter((session) => session.initiativeId === initiativeId);
}

export function listSessionsBySteward(stewardId: string): DecisionSession[] {
  return listSessions().filter((session) => session.stewardId === stewardId);
}

export function listPublicSessionsByInitiative(initiativeId: string): DecisionSession[] {
  return listSessionsByInitiative(initiativeId)
    .filter((session) => isPublicDecisionSessionStatus(session.status))
    .sort((left, right) =>
      (right.publishedAt ?? right.updatedAt).localeCompare(left.publishedAt ?? left.updatedAt),
    );
}

/**
 * Test-only cleanup helper (Recovery Task 08), mirroring the pattern
 * established in Recovery Tasks 06-07 for modules backed by file
 * persistence with no built-in reset mechanism. Deletes sessions authored
 * (stewarded) by the given member ID and returns the number removed.
 * Scoped narrowly by stewardId; must not be used in production code paths.
 */
export function deleteSessionsByStewardIdForTests(stewardId: string): number {
  let removed = 0;

  for (const [sessionId, session] of sessions.entries()) {
    if (session.stewardId === stewardId) {
      sessions.delete(sessionId);
      removed += 1;
    }
  }

  if (removed > 0) {
    persistSessionsMap(sessions);
  }

  return removed;
}

export function createSession(session: DecisionSession): DecisionSession {
  sessions.set(session.sessionId, structuredClone(session));
  persistSessionsMap(sessions);

  return structuredClone(session);
}

export function updateSession(
  sessionId: string,
  update: DecisionSessionUpdate,
): DecisionSession | null {
  const session = sessions.get(sessionId);

  if (!session) {
    return null;
  }

  if (update.title !== undefined) {
    session.title = update.title;
  }

  if (update.purpose !== undefined) {
    session.purpose = update.purpose;
  }

  if (update.decisionQuestion !== undefined) {
    session.decisionQuestion = update.decisionQuestion;
  }

  if (update.opensAt !== undefined) {
    session.opensAt = update.opensAt;
  }

  if (update.closesAt !== undefined) {
    session.closesAt = update.closesAt;
  }

  if (update.status !== undefined) {
    session.status = update.status;
  }

  if (update.initiativeVersion !== undefined) {
    session.initiativeVersion = update.initiativeVersion;
  }

  if (update.publishedAt !== undefined) {
    session.publishedAt = update.publishedAt;
  }

  if (update.closedAt !== undefined) {
    session.closedAt = update.closedAt;
  }

  if (update.packageReferences !== undefined) {
    session.packageReferences = structuredClone(update.packageReferences);
  }

  if (update.structuredContent !== undefined) {
    session.structuredContent = update.structuredContent
      ? structuredClone(update.structuredContent)
      : null;
  }

  if (update.traceability !== undefined) {
    session.traceability = update.traceability ? structuredClone(update.traceability) : null;
  }

  session.updatedAt = new Date().toISOString();

  persistSessionsMap(sessions);

  return structuredClone(session);
}
