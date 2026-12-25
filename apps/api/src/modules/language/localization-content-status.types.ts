export type ContentStatusIdentity = { kind: string; sourceId: string };
export type ContentStatusObserved = {
  identity: ContentStatusIdentity | null;
  version: string | null;
  state: "failed" | "pending" | "running";
  reason: string;
};
export type ContentStatusPage<T> = {
  items: readonly T[];
  nextCursor: string | null;
  unmeasured?: readonly string[];
};
export type ContentStatusLive = {
  state: "current" | "gap" | "potential" | "ineligible" | "unknown";
  version: string | null;
  reason: string;
  schemaVersion?: string;
};
export type ContentStatusReader = {
  listSources(
    locale: string,
    cursor: string | null,
    limit: number,
  ): Promise<ContentStatusPage<ContentStatusIdentity>>;
  listObserved(
    locale: string,
    cursor: string | null,
    limit: number,
  ): Promise<ContentStatusPage<ContentStatusObserved>>;
  inspect(locale: string, identity: ContentStatusIdentity): Promise<ContentStatusLive>;
  /** Exact current active work for one identity. Historical failures are ignored. */
  hasActiveWork?(locale: string, identity: ContentStatusIdentity): Promise<boolean>;
};
