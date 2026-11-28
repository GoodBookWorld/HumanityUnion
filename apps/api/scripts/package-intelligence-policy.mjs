import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, "../../../docs/HUMANITY_UNION_INTELLIGENCE_POLICY.md");
const targetDir = join(here, "../assets/intelligence-policy");
const target = join(targetDir, "HUMANITY_UNION_INTELLIGENCE_POLICY.md");

if (!existsSync(source)) {
  throw new Error(
    "Canonical Humanity Union Intelligence Policy is missing. The packaged asset must be copied from docs/HUMANITY_UNION_INTELLIGENCE_POLICY.md and cannot be maintained separately.",
  );
}

mkdirSync(targetDir, { recursive: true });
copyFileSync(source, target);

const canonical = readFileSync(source);
const packaged = readFileSync(target);
if (!canonical.equals(packaged)) {
  throw new Error("Packaged Intelligence Policy diverged from the canonical document.");
}
