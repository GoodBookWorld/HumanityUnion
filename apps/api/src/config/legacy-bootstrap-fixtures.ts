/** Legacy activity fixtures are opt-in, even on a developer machine. */
export function shouldSeedLegacyBootstrapFixtures(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const platformMode = env.PLATFORM_MODE?.trim();
  const nodeEnv = env.NODE_ENV?.trim();
  if (
    (platformMode && platformMode !== "development") ||
    (nodeEnv && nodeEnv !== "development" && nodeEnv !== "test")
  ) {
    return false;
  }

  const enabled = env.LEGACY_BOOTSTRAP_SEED?.trim();
  return (
    (enabled === "true" || enabled === "1") &&
    (platformMode === "development" ||
      nodeEnv === "development" ||
      nodeEnv === "test" ||
      env.NODE_TEST_ENV === "true")
  );
}
