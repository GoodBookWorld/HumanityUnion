import { fileURLToPath } from "node:url";

import {
  verifyWebUiDiscoveryArtifact,
  WEB_UI_DISCOVERY_ARTIFACT_FILENAME,
} from "../dist/modules/web-ui-message-packs/web-ui-discovery-baseline-artifact.js";

const artifact = verifyWebUiDiscoveryArtifact(
  new URL(`../dist/${WEB_UI_DISCOVERY_ARTIFACT_FILENAME}`, import.meta.url),
  fileURLToPath(new URL("../assets/packaged-web-ui-catalogs/", import.meta.url)),
);

if (artifact.status !== "verified") {
  console.error(`WEB_UI discovery build artifact: FAIL (${artifact.status})`);
  process.exitCode = 1;
} else {
  console.log(`WEB_UI discovery build artifact: PASS (${artifact.version.catalogIdentity})`);
}
