/**
 * HU-AI-03C.4D — route extraction for supplementary assistance.
 *
 * A slash between ordinary words is not a route. Inline code, Markdown
 * destinations, plain paths, locale prefixes, and absolute URLs on a
 * configured Humanity Union Web origin are routes. The host list comes from
 * CORS_ORIGIN / WEB_ORIGIN. Encoded or parent-directory forms are rejected
 * rather than ignored.
 */

import { configuredPlatformHostnames } from "../../config/configured-web-origins.js";

const BOUNDARY_ROUTE = /(?:^|(?<=[\s`(\["'“”]))(\/[A-Za-z0-9._~%\\/-]+)/g;
const ABSOLUTE_URL = /\bhttps?:\/\/[^\s)\]>'"`]+/gi;
const LOCALE_SEGMENT = /^[a-z]{2}(?:-[a-z0-9]{2,8})?$/i;

export interface ExtractedRoute {
  readonly raw: string;
  readonly normalized: string | null;
  readonly malformed: boolean;
}

function cleanTail(value: string): string {
  return value.replace(/[.,;:!?)]+$/g, "");
}

function decodeRoute(value: string): { readonly text: string; readonly malformed: boolean } {
  let current = value.replace(/\\\//g, "/");
  if (/%25/i.test(current)) return { text: current, malformed: true };
  if (/%(?![0-9A-Fa-f]{2})/.test(current)) return { text: current, malformed: true };
  if (/%[0-9A-Fa-f]{2}/.test(current)) {
    try {
      current = decodeURIComponent(current);
    } catch {
      return { text: value, malformed: true };
    }
  }
  if (current.includes("%") || current.includes("\\") || current.includes("..")) {
    return { text: current, malformed: true };
  }
  return { text: current, malformed: false };
}

export function normalizeAssistanceRoute(route: string): ExtractedRoute {
  const cleaned = cleanTail(route.trim());
  const decoded = decodeRoute(cleaned);
  if (decoded.malformed || !decoded.text.startsWith("/")) {
    return { raw: route, normalized: null, malformed: true };
  }
  const hashless = (decoded.text.split("#")[0] ?? decoded.text).split("?")[0] ?? decoded.text;
  if (hashless.includes("{") || hashless.includes("}") || hashless.includes(" ")) {
    return { raw: route, normalized: null, malformed: true };
  }
  const segments = hashless.split("/").filter(Boolean);
  if (segments.length === 0) return { raw: route, normalized: "/", malformed: false };
  const body = stripLocale(segments);
  return { raw: route, normalized: `/${body.join("/")}`.replace(/\/+$/g, "") || "/", malformed: false };
}

function stripLocale(segments: readonly string[]): readonly string[] {
  if (segments.length < 2) return segments;
  return LOCALE_SEGMENT.test(segments[0] ?? "") ? segments.slice(1) : segments;
}

export function extractAssistanceRoutes(text: string): readonly ExtractedRoute[] {
  const found: ExtractedRoute[] = [];
  const seen = new Set<string>();
  const add = (candidate: string) => {
    const route = normalizeAssistanceRoute(candidate);
    const key = `${route.malformed}:${route.normalized ?? route.raw}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push(route);
  };

  const platformHosts = new Set(configuredPlatformHostnames());
  for (const match of text.matchAll(ABSOLUTE_URL)) {
    try {
      const url = new URL(match[0] ?? "");
      const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
      if (platformHosts.has(hostname)) add(url.pathname);
    } catch {
      add(match[0] ?? "");
    }
  }

  for (const match of text.matchAll(BOUNDARY_ROUTE)) {
    add(match[1] ?? "");
  }
  for (const match of text.matchAll(/%(?:25)+2F[A-Za-z0-9._~%/-]*/gi)) {
    add(match[0] ?? "");
  }
  for (const match of text.matchAll(/%2F[A-Za-z0-9._~%/-]*/gi)) {
    try {
      add(decodeURIComponent(match[0] ?? ""));
    } catch {
      add(match[0] ?? "");
    }
  }
  for (const match of text.matchAll(/\\\/[A-Za-z0-9._~/-]+/g)) {
    add((match[0] ?? "").replace("\\/", "/"));
  }
  return found;
}

export function routeAllowed(normalized: string, allowedRoutes: readonly string[]): boolean {
  const target = normalized.replace(/\/+$/g, "") || "/";
  return allowedRoutes.some((route) => {
    const allowed = normalizeAssistanceRoute(route);
    if (!allowed.normalized) return false;
    if (allowed.normalized === target) return true;
    return route.endsWith("/") && (target === allowed.normalized || target.startsWith(`${allowed.normalized}/`));
  });
}
