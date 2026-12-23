// Offline build gate. Candidate completeness and published readiness are checked separately.
import { fileURLToPath } from "node:url";

import {
  compareWebUiCatalogParity,
  formatWebUiCatalogParityReport,
} from "../apps/api/src/modules/web-ui-message-packs/web-ui-catalog-parity.ts";

const defaultWebDir = fileURLToPath(
  new URL("../apps/web/src/features/i18n/messages/", import.meta.url),
);
const defaultPackagedDir = fileURLToPath(
  new URL("../apps/api/assets/packaged-web-ui-catalogs/", import.meta.url),
);

try {
  const dirs = process.argv.slice(2);
  if (dirs.length !== 0 && (dirs.length !== 2 || dirs.some((dir) => !dir))) {
    throw new Error(
      "Usage: node --import tsx scripts/check-web-ui-catalog-parity.mjs [WEB_DIR API_DIR]",
    );
  }
  const [webMessagesDir = defaultWebDir, packagedDir = defaultPackagedDir] = dirs;
  const report = compareWebUiCatalogParity({ webMessagesDir, packagedDir });
  if (report.ok) {
    console.log(formatWebUiCatalogParityReport(report));
  } else {
    console.error(formatWebUiCatalogParityReport(report));
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`WEB/API catalog parity: FAIL — ${error.message}`);
  process.exitCode = 1;
}
