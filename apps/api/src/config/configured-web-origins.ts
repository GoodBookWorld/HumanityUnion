/**
 * Configured Humanity Union Web origins.
 *
 * This is the same CORS_ORIGIN / WEB_ORIGIN list used by the credentialed
 * origin allow-list. It does not import the environment loader, so the
 * evaluation command can read it without replacing a shell credential.
 * No platform domain is hardcoded here.
 */

function readOriginEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function parseOriginList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/** First non-empty CORS_ORIGIN, otherwise WEB_ORIGIN. Matches resolveCorsOrigin. */
export function readConfiguredWebOriginRaw(): string | undefined {
  return readOriginEnv("CORS_ORIGIN") ?? readOriginEnv("WEB_ORIGIN");
}

export function resolveConfiguredWebOrigins(): string[] {
  const fromEnv = parseOriginList(readConfiguredWebOriginRaw());
  if (fromEnv.length > 0) return [...new Set(fromEnv)];
  return ["http://localhost:3000"];
}

/**
 * Hosts whose absolute URLs are internal platform routes.
 * The www host of a configured apex is the same site. Other subdomains,
 * including api and staging, count only when that origin is configured.
 */
export function configuredPlatformHostnames(
  origins: readonly string[] = resolveConfiguredWebOrigins(),
): readonly string[] {
  const hosts = new Set<string>();
  for (const origin of origins) {
    try {
      const hostname = new URL(origin).hostname.toLowerCase().replace(/\.$/, "");
      if (!hostname) continue;
      hosts.add(hostname);
      const labels = hostname.split(".");
      if (labels.length === 2 && !hostname.startsWith("www.")) {
        hosts.add(`www.${hostname}`);
      }
    } catch {
      // A malformed configured origin is ignored. No substitute domain is added.
    }
  }
  return [...hosts];
}
