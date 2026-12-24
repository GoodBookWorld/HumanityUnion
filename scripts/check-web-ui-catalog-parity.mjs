// Offline build gate. Candidate completeness and published readiness are checked separately.
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  compareWebUiCatalogParity,
  formatWebUiCatalogParityReport,
} from "../apps/api/src/modules/web-ui-message-packs/web-ui-catalog-parity.ts";
import {
  readWebUiDiscoveryCatalogDirectory,
  serializeWebUiDiscoveryArtifact,
  WEB_UI_DISCOVERY_ARTIFACT_FILENAME,
} from "../apps/api/src/modules/web-ui-message-packs/web-ui-discovery-baseline-artifact.ts";

const defaultWebDir = fileURLToPath(
  new URL("../apps/web/src/features/i18n/messages/", import.meta.url),
);
const defaultPackagedDir = fileURLToPath(
  new URL("../apps/api/assets/packaged-web-ui-catalogs/", import.meta.url),
);
const apiDist = fileURLToPath(new URL("../apps/api/dist/", import.meta.url));

try {
  const packageArtifact =
    process.argv.length === 3 && process.argv[2] === "--package-api-artifact";
  const dirs = packageArtifact ? [] : process.argv.slice(2);
  if (dirs.length !== 0 && (dirs.length !== 2 || dirs.some((dir) => !dir))) {
    throw new Error(
      "Usage: node --import tsx scripts/check-web-ui-catalog-parity.mjs [WEB_DIR API_DIR]",
    );
  }
  const [webMessagesDir = defaultWebDir, packagedDir = defaultPackagedDir] = dirs;
  const manifest = join(apiDist, WEB_UI_DISCOVERY_ARTIFACT_FILENAME);
  if (packageArtifact) rmSync(manifest, { force: true });

  const report = compareWebUiCatalogParity({ webMessagesDir, packagedDir });
  if (report.ok) {
    if (packageArtifact) {
      // Recheck identity on the same strict inputs that produce the marker.
      // The marker attests to build-time parity, never to the live WEB deployment.
      const web = readWebUiDiscoveryCatalogDirectory(webMessagesDir);
      const packaged = readWebUiDiscoveryCatalogDirectory(packagedDir);
      if (web.catalogIdentity !== packaged.catalogIdentity) {
        throw new Error("WEB and API catalogs changed during release verification.");
      }
      mkdirSync(apiDist, { recursive: true });
      const temporary = `${manifest}.${process.pid}.tmp`;
      try {
        writeFileSync(temporary, serializeWebUiDiscoveryArtifact(packaged.catalogIdentity));
        renameSync(temporary, manifest);
      } finally {
        rmSync(temporary, { force: true });
      }
    }
    console.log(formatWebUiCatalogParityReport(report));
  } else {
    console.error(formatWebUiCatalogParityReport(report));
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`WEB/API catalog parity: FAIL — ${error.message}`);
  process.exitCode = 1;
}
