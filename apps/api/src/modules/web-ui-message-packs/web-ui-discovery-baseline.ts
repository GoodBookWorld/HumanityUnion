import { fileURLToPath } from "node:url";

import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import {
  verifyWebUiDiscoveryArtifact,
  WEB_UI_DISCOVERY_ARTIFACT_FILENAME,
  type VerifiedWebUiDiscoveryArtifact,
} from "./web-ui-discovery-baseline-artifact.js";
import {
  createWebUiDiscoveryBaselineStore,
  type WebUiDiscoveryBaselineDocument,
} from "./web-ui-discovery-baseline-store.js";

/** Read-side contract for runtime discovery. Registration is a separate startup operation. */
export interface WebUiDiscoveryBaselineVersion {
  readonly catalogIdentity: string;
  readonly englishByPath: Readonly<Record<string, string>>;
  /** Registry-normalized locale key → dotted path → SHA-256 of exact target value. */
  readonly targetFingerprintsByLocale: Readonly<
    Record<string, Readonly<Record<string, string>>>
  >;
}

export type WebUiDiscoveryBaseline = {
  readonly status: "ready" | "unregistered" | "unavailable" | "mismatch";
  /** This API's verified packaged catalog identity, or null if unverified. */
  readonly catalogIdentity: string | null;
  /** Current verified source/target fingerprints, usable only when this artifact is the head. */
  readonly currentVersion: WebUiDiscoveryBaselineVersion | null;
  /** Permanent first verified snapshot. At bootstrap it equals the current artifact. */
  readonly initialAnchor: WebUiDiscoveryBaselineVersion | null;
  /** Other retained snapshots, newest first; includes the anchor if it differs from current. */
  readonly previousVersions: readonly WebUiDiscoveryBaselineVersion[];
};

const manifest = new URL(`../../${WEB_UI_DISCOVERY_ARTIFACT_FILENAME}`, import.meta.url);
const packagedDirectory = fileURLToPath(new URL(
  "../../../assets/packaged-web-ui-catalogs/",
  import.meta.url,
));

let artifact: VerifiedWebUiDiscoveryArtifact = { status: "unregistered" };
let store: ReturnType<typeof createWebUiDiscoveryBaselineStore> | null = null;

/** Production boot only, after Mongo bootstrap. Does not approve, stamp, or publish. */
export async function registerWebUiDiscoveryBaselineAtStartup(): Promise<WebUiDiscoveryBaseline["status"]> {
  artifact = verifyWebUiDiscoveryArtifact(manifest, packagedDirectory);
  if (artifact.status !== "verified") return artifact.status;
  try {
    store = createWebUiDiscoveryBaselineStore(
      getMongoCollection<WebUiDiscoveryBaselineDocument>(MONGO_COLLECTIONS.webUiDiscoveryBaseline),
    );
    return await store.register(artifact.version);
  } catch {
    return "unavailable";
  }
}

/** This API verifies only its own packaged artifact, not an independently deployed WEB. */
export async function readWebUiDiscoveryBaseline(): Promise<WebUiDiscoveryBaseline> {
  if (artifact.status === "verified" && store) {
    return store.read(artifact.version.catalogIdentity);
  }
  return {
    status: artifact.status === "verified" ? "unavailable" : artifact.status,
    catalogIdentity: artifact.status === "verified" ? artifact.version.catalogIdentity : null,
    currentVersion: null,
    initialAnchor: null,
    previousVersions: [],
  };
}
