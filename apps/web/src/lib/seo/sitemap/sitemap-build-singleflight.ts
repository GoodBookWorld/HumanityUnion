/**
 * Process-wide in-flight single-flight for equivalent public sitemap builds.
 *
 * Concurrent callers with the same identity share one in-flight promise.
 * The map holds only work that is still running. Fulfillment and removal
 * happen in the same synchronous turn, before promise reactions run, so a
 * later call cannot join a settled result.
 *
 * No settled-result cache, TTL, timers, or follower list. Joiners await the
 * leader promise only. Aggregate counters distinguish builds from joins.
 *
 * Stored on globalThis so duplicated server module instances share one map.
 */

const SITEMAP_BUILD_SINGLEFLIGHT_KEY = "__huSitemapBuildSingleFlight";

interface SingleFlightEntry<T> {
  readonly promise: Promise<T>;
}

interface SitemapBuildSingleFlightState {
  readonly entries: Map<string, SingleFlightEntry<unknown>>;
  builds: number;
  joins: number;
  /** Live in-flight identity count (0 or small). */
  peakInFlight: number;
}

export interface SitemapBuildSingleFlightSnapshot {
  readonly activeInFlight: number;
  readonly builds: number;
  readonly joins: number;
  readonly peakInFlight: number;
}

function singleFlightState(): SitemapBuildSingleFlightState {
  const host = globalThis as unknown as Record<string, SitemapBuildSingleFlightState | undefined>;
  const existing = host[SITEMAP_BUILD_SINGLEFLIGHT_KEY];
  if (existing) {
    return existing;
  }
  const created: SitemapBuildSingleFlightState = {
    entries: new Map(),
    builds: 0,
    joins: 0,
    peakInFlight: 0,
  };
  host[SITEMAP_BUILD_SINGLEFLIGHT_KEY] = created;
  return created;
}

/**
 * Share `work` while an equivalent sitemap build is running.
 * Leaders increment builds; joiners increment joins and await the same promise.
 */
export function shareInFlightPublicSitemapBuild<T>(
  identity: string,
  work: () => Promise<T>,
): Promise<T> {
  const state = singleFlightState();
  const existing = state.entries.get(identity) as SingleFlightEntry<T> | undefined;
  if (existing) {
    state.joins += 1;
    return existing.promise;
  }

  let resolvePromise!: (value: T) => void;
  let rejectPromise!: (reason: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  const entry: SingleFlightEntry<T> = { promise };
  state.entries.set(identity, entry);
  state.builds += 1;
  if (state.entries.size > state.peakInFlight) {
    state.peakInFlight = state.entries.size;
  }

  void (async () => {
    try {
      resolvePromise(await work());
    } catch (error) {
      rejectPromise(error);
    } finally {
      // Identity-safe cleanup: only clear if this entry is still the live one.
      if (state.entries.get(identity) === entry) {
        state.entries.delete(identity);
      }
    }
  })();

  return promise;
}

export function readSitemapBuildSingleFlightSnapshot(): SitemapBuildSingleFlightSnapshot {
  const state = singleFlightState();
  return {
    activeInFlight: state.entries.size,
    builds: state.builds,
    joins: state.joins,
    peakInFlight: state.peakInFlight,
  };
}

export function resetSitemapBuildSingleFlightForTests(): void {
  const state = singleFlightState();
  state.entries.clear();
  state.builds = 0;
  state.joins = 0;
  state.peakInFlight = 0;
}
