import type {
  LanguageActivationJobRecord,
  LanguageRegistryRecord,
  LocalizationContentOwner,
  LocalizationContentStatus,
  LocalizationContentStatusEntry,
  LocalizationContentStatusOwner,
} from "@hu/types";

import { getLatestLanguageActivationJobByLocale } from "./language-localization-activation/language-activation-job.repository.js";
import {
  LanguageRegistryNotFoundError,
  LanguageRegistryValidationError,
} from "./language-registry/language-registry.errors.js";
import { listAdminPersistedLanguagesForDiagnostics } from "./language-registry/language-registry.service.js";
import { ctContentStatusReader } from "./localization-content-status-ct.js";
import { plpContentStatusReader } from "./localization-content-status-plp.js";
import type {
  ContentStatusIdentity,
  ContentStatusLive,
  ContentStatusPage,
  ContentStatusReader,
} from "./localization-content-status.types.js";

const OWNERS = ["ct", "plp"] as const;
const PAGE_SIZE = 12;
const MAX_CURSOR_LENGTH = 4096;
const TTL_MS = 2 * 60 * 1000;
const MAX_CACHE_SIZE = 64;

// null starts a stream; false marks an exhausted stream on subsequent pages.
type Position = string | null | false;
type Positions = [Position, Position, Position, Position];
type CursorState = { positions: Positions; series: number | null };

type Dependencies = {
  listLanguages(actorUserId: string): Promise<readonly LanguageRegistryRecord[]>;
  activation(locale: string): Promise<LanguageActivationJobRecord | null>;
  readers: Record<LocalizationContentOwner, ContentStatusReader>;
  now(): number;
};

function decodeCursor(cursor: unknown, locale: string, eligible: boolean): CursorState {
  if (cursor === undefined) return { positions: [null, null, null, null], series: null };
  if (typeof cursor === "string" && cursor.length <= MAX_CURSOR_LENGTH && /^[\w-]+$/.test(cursor)) {
    try {
      const { v, scope, enabled, positions, series } = JSON.parse(
        Buffer.from(cursor, "base64url").toString("utf8"),
      );
      if (
        v === 1 &&
        scope === locale &&
        enabled === eligible &&
        Number.isSafeInteger(series) &&
        Array.isArray(positions) &&
        positions.length === 4 &&
        positions.every(
          (value) =>
            value === false ||
            (typeof value === "string" && value.length > 0 && value.length <= 640),
        ) &&
        positions.some((value) => value !== false)
      ) {
        return { positions: positions as Positions, series };
      }
    } catch {
      // Invalid data is never forwarded to an adapter.
    }
  }
  throw new LanguageRegistryValidationError(
    "Invalid content localization cursor. Check synchronization status again.",
  );
}

async function observe<T>(read: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  try {
    return { ok: true, value: await read() };
  } catch {
    return { ok: false };
  }
}

function readPage<T>(
  position: Position,
  read: (cursor: string | null) => Promise<ContentStatusPage<T>>,
) {
  return observe(() =>
    position === false
      ? Promise.resolve<ContentStatusPage<T>>({ items: [], nextCursor: null })
      : read(position),
  );
}

const identityKey = (identity: ContentStatusIdentity) =>
  JSON.stringify([identity.kind, identity.sourceId]);

async function measureOwner(
  owner: LocalizationContentOwner,
  reader: ContentStatusReader,
  locale: string,
  sourcePosition: Position,
  workPosition: Position,
  firstPage: boolean,
  eligible: boolean,
) {
  const [inventory, work] = await Promise.all([
    readPage(eligible ? sourcePosition : false, (cursor) =>
      reader.listSources(locale, cursor, PAGE_SIZE),
    ),
    readPage(workPosition, (cursor) => reader.listObserved(locale, cursor, PAGE_SIZE)),
  ]);
  const counts = {
    checked: 0,
    current: 0,
    gaps: 0,
    potential: 0,
    ineligible: 0,
    unknown: 0,
    pending: 0,
    running: 0,
    historicalFailures: 0,
    satisfied: 0,
    obsolete: 0,
  };
  const entries: LocalizationContentStatusEntry[] = [];
  const inspected = new Map<string, ContentStatusLive>();
  const liveReported = new Set<string>();
  const sourcesSeen = new Set<string>();
  const unmeasured = new Set<string>([
    ...(inventory.ok ? (inventory.value.unmeasured ?? []) : ["SOURCE_INVENTORY_UNAVAILABLE"]),
    ...(work.ok ? (work.value.unmeasured ?? []) : ["WORK_HISTORY_UNAVAILABLE"]),
  ]);

  const entry = (
    identity: ContentStatusIdentity | null,
    version: string | null,
    state: LocalizationContentStatusEntry["state"],
    reason: string,
    schemaVersion?: string,
    recoveryCandidate?: true,
  ) => {
    entries.push({
      owner,
      locale,
      kind: identity?.kind ?? "unknown",
      sourceId: identity?.sourceId ?? "",
      version,
      state,
      reason,
      ...(schemaVersion ? { schemaVersion } : {}),
      ...(recoveryCandidate ? { recoveryCandidate } : {}),
    });
  };

  const inspect = async (identity: ContentStatusIdentity) => {
    const key = identityKey(identity);
    const existing = inspected.get(key);
    if (existing) return existing;
    const read = await observe<ContentStatusLive>(() =>
      eligible
        ? reader.inspect(locale, identity)
        : Promise.resolve({
            state: "ineligible",
            version: null,
            reason: "LOCALE_NOT_ENABLED_FOR_CONTENT",
          }),
    );
    const live: ContentStatusLive = read.ok
      ? read.value
      : { state: "unknown", version: null, reason: "SOURCE_CHECK_UNAVAILABLE" };
    const result: ContentStatusLive =
      (live.state === "current" || live.state === "gap" || live.state === "potential") &&
      !live.version
        ? { state: "unknown", version: null, reason: "LIVE_VERSION_UNPROVEN" }
        : live;
    inspected.set(key, result);
    return result;
  };

  const reportLive = (identity: ContentStatusIdentity, live: ContentStatusLive) => {
    const key = identityKey(identity);
    if (live.state === "current" || liveReported.has(key)) return;
    liveReported.add(key);
    if (live.state === "gap") counts.gaps += 1;
    else counts[live.state] += 1;
    entry(identity, live.version, live.state, live.reason, live.schemaVersion);
  };

  // Keep the source measurement separate from work observations. Live gaps found
  // via history are useful, but do not expand the measured inventory denominator.
  let inventoryUnknown = false;
  if (inventory.ok) {
    for (const identity of inventory.value.items) {
      const key = identityKey(identity);
      if (sourcesSeen.has(key)) continue;
      sourcesSeen.add(key);
      const live = await inspect(identity);
      counts.checked += 1;
      if (live.state === "current") counts.current += 1;
      if (live.state === "unknown") inventoryUnknown = true;
      reportLive(identity, live);
    }
  }

  // Active and ambiguous work are never treated as proof that a retry is safe.
  const active = new Set(
    (work.ok ? work.value.items : [])
      .filter((row) => row.state !== "failed" && row.identity)
      .map((row) => identityKey(row.identity!)),
  );
  if (work.ok) {
    for (const row of work.value.items) {
      const { identity } = row;
      if (!identity) {
        counts.unknown += 1;
        entry(null, row.version, "unknown", row.reason);
        continue;
      }
      if (row.state === "failed") {
        counts.historicalFailures += 1;
      } else {
        counts[row.state] += 1;
        entry(identity, row.version, row.state, row.reason);
      }
      const live = await inspect(identity);
      reportLive(identity, live);
      if (live.state === "ineligible") {
        counts.obsolete += 1;
        entry(identity, row.version, "obsolete", live.reason);
      } else if (live.version && row.version && live.version !== row.version) {
        counts.obsolete += 1;
        entry(identity, row.version, "obsolete", "SOURCE_VERSION_SUPERSEDED", live.schemaVersion);
      } else if (live.state === "current") {
        counts.satisfied += 1;
        entry(identity, row.version, "satisfied", "USABLE_CURRENT_OUTPUT", live.schemaVersion);
      } else if (!row.version || !live.version || live.state === "unknown") {
        counts.unknown += 1;
        entry(
          identity,
          row.version,
          "unknown",
          live.state === "unknown" ? live.reason : "WORK_VERSION_UNPROVEN",
        );
      } else if (row.state === "failed") {
        entry(identity, row.version, "historical_failure", row.reason, live.schemaVersion);
      }
    }
  }
  // Candidate eligibility is about the exact current identity, not a complete
  // scan of unrelated historical failures. Preview and approval still re-run
  // the exact recovery preflight. Disabled recovery configuration does not
  // hide a substantive candidate.
  const activeWorkUnmeasured = new Set([
    "ct_pending_and_running",
    "ct_running_claims",
    "ct_active_locale_unproven",
    "WORK_HISTORY_UNAVAILABLE",
  ]);
  const resultEntries: LocalizationContentStatusEntry[] = [];
  for (const item of entries) {
    const eligibleState = item.state === "gap" || item.state === "potential";
    if (!eligibleState || !item.sourceId || !item.version || !work.ok) {
      resultEntries.push(item);
      continue;
    }
    if (active.has(identityKey(item))) {
      resultEntries.push(item);
      continue;
    }
    let blocked = false;
    if (reader.hasActiveWork) {
      const checked = await observe(() => reader.hasActiveWork!(locale, {
        kind: item.kind, sourceId: item.sourceId,
      }));
      blocked = !checked.ok || checked.value;
    } else if (
      (work.value.unmeasured ?? []).some((reason) => activeWorkUnmeasured.has(reason)) ||
      work.value.items.some((row) => row.state !== "failed" && !row.identity)
    ) {
      blocked = true;
    }
    resultEntries.push(blocked ? item : { ...item, recoveryCandidate: true });
  }
  const nextSource = inventory.ok ? inventory.value.nextCursor : null;
  const nextWork = work.ok ? work.value.nextCursor : null;
  const measurement: LocalizationContentStatusOwner["measurement"] = !eligible
    ? "not_applicable"
    : !inventory.ok
      ? "unavailable"
      : firstPage && !nextSource && !inventoryUnknown && !inventory.value.unmeasured?.length
        ? "complete"
        : "partial";
  const summary: LocalizationContentStatusOwner = {
    owner,
    measurement,
    ...counts,
    unmeasured: [...unmeasured],
  };
  return { summary, entries: resultEntries, nextSource, nextWork };
}

function canScreenForReconciliation(
  job: LanguageActivationJobRecord,
  owners: readonly LocalizationContentStatusOwner[],
  nextCursor: string | null,
  firstPage: boolean,
) {
  const { brand, terminology, webUi, controlledVocabulary } = job.domains;
  return (
    firstPage &&
    !nextCursor &&
    brand.status === "ready" &&
    terminology.status === "ready" &&
    webUi.status === "ready" &&
    webUi.dataReady &&
    webUi.checkpointId === null &&
    controlledVocabulary.status === "ready" &&
    owners.every(
      (owner) =>
        owner.measurement === "complete" &&
        !owner.unmeasured.length &&
        !owner.gaps &&
        !owner.potential &&
        !owner.unknown &&
        !owner.pending &&
        !owner.running,
    )
  );
}

export function createLocalizationContentStatusReader(deps: Dependencies) {
  const cache = new Map<string, LocalizationContentStatus>();
  const inFlight = new Map<string, Promise<LocalizationContentStatus>>();

  async function measure(
    locale: string,
    { positions, series }: CursorState,
    eligible: boolean,
  ): Promise<LocalizationContentStatus> {
    const checkedAt = deps.now();
    const firstPage = series === null;
    const [activation, results] = await Promise.all([
      observe(() => deps.activation(locale)),
      Promise.all(
        OWNERS.map((owner, index) =>
          measureOwner(
            owner,
            deps.readers[owner],
            locale,
            positions[index * 2]!,
            positions[index * 2 + 1]!,
            firstPage,
            eligible,
          ),
        ),
      ),
    ]);
    const next = results.flatMap(({ nextSource, nextWork }) => [
      nextSource ?? false,
      nextWork ?? false,
    ]);
    const nextCursor = next.some(Boolean)
      ? Buffer.from(
          JSON.stringify({
            v: 1,
            scope: locale,
            enabled: eligible,
            positions: next,
            series: series ?? checkedAt,
          }),
        ).toString("base64url")
      : null;
    const owners = results.map((result) => result.summary);
    const job = activation.ok ? activation.value : null;
    return {
      locale,
      checkedAt: new Date(checkedAt).toISOString(),
      expiresAt: new Date(checkedAt + TTL_MS).toISOString(),
      nextCursor,
      activation: {
        status: activation.ok ? (job?.status ?? "not_recorded") : "unavailable",
        updatedAt: job?.updatedAt ?? null,
        reconciliation: !activation.ok
          ? "requires_more_evidence"
          : !job || job.status === "completed" || !eligible
            ? "not_applicable"
            : job.status !== "queued" &&
                canScreenForReconciliation(job, owners, nextCursor, firstPage)
              ? "candidate"
              : "requires_more_evidence",
      },
      owners,
      entries: results.flatMap((result) => result.entries),
    };
  }

  return async (input: {
    actorUserId: string;
    languageId: string;
    cursor?: unknown;
    refresh?: unknown;
  }) => {
    // Authorize every request, including hits in the in-memory cache. This read
    // uses persisted registry records and cannot seed or refresh activation.
    const languages = await deps.listLanguages(input.actorUserId);
    const language = languages.find((row) => row.languageId === input.languageId);
    if (!language) throw new LanguageRegistryNotFoundError("Language not found.");
    const { locale } = language;
    const eligible =
      language.enabled && language.contentTranslationEnabled && locale.toLowerCase() !== "en";
    const cursor = decodeCursor(input.cursor, locale, eligible);
    const key = JSON.stringify([locale, eligible, cursor]);
    const cached = cache.get(key);
    if (input.refresh !== "1" && cached && Date.parse(cached.expiresAt) > deps.now()) return cached;
    const existing = inFlight.get(key);
    if (existing) return existing;
    const reading = measure(locale, cursor, eligible);
    inFlight.set(key, reading);
    try {
      const result = await reading;
      cache.delete(key);
      if (cache.size >= MAX_CACHE_SIZE) cache.delete(cache.keys().next().value!);
      cache.set(key, result);
      return result;
    } finally {
      inFlight.delete(key);
    }
  };
}

export const readAdminLocalizationContentStatus = createLocalizationContentStatusReader({
  listLanguages: listAdminPersistedLanguagesForDiagnostics,
  activation: getLatestLanguageActivationJobByLocale,
  readers: { ct: ctContentStatusReader, plp: plpContentStatusReader },
  now: Date.now,
});
