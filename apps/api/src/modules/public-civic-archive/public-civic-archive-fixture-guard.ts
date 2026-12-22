import type { PublicCivicArchiveRecord } from "@hu/types";

const TASK107_TITLED_FIXTURES = [
  "task-107 archive results fixture",
  "task-107b archive runtime search fixture",
  "task-107c horizontal results fixture",
] as const;
const TASK107_UNTAGGED_FIXTURE_TITLES = [
  "archive results fixture record",
  "archive runtime search fixture record",
  "horizontal results fixture record",
] as const;

export function isPublicVerificationFixtureRecord(record: PublicCivicArchiveRecord): boolean {
  if (record.verification?.isVerificationFixture) {
    return true;
  }

  const verificationTask = record.verification?.verificationTask?.trim().toLowerCase() ?? "";

  if (verificationTask.includes("task-107")) {
    return true;
  }

  const title = record.title.trim().toLowerCase();

  // Legacy verification records predate the structured flag. Match the known
  // generated titles, not those words inside ordinary content.
  return (
    TASK107_TITLED_FIXTURES.some((prefix) => title === prefix || title.startsWith(`${prefix} `)) ||
    TASK107_UNTAGGED_FIXTURE_TITLES.some((knownTitle) => title === knownTitle)
  );
}
