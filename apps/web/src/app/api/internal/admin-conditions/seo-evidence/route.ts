import { readWebSeoConditionEvidence } from "../../../../../lib/seo/web-seo-condition-evidence";
import {
  readConfiguredSystemHealthToken,
  systemHealthTokenMatches,
  WEB_SYSTEM_HEALTH_TOKEN_HEADER,
} from "../../../../../lib/system-health/system-health-token";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Internal bridge for API Admin SEO condition evaluation.
 * Closed unless WEB_SYSTEM_HEALTH_TOKEN is configured. No browser session.
 */
export async function GET(request: Request): Promise<Response> {
  const configured = readConfiguredSystemHealthToken();
  const presented = request.headers.get(WEB_SYSTEM_HEALTH_TOKEN_HEADER);
  if (!configured || !systemHealthTokenMatches(presented)) {
    return new Response(null, {
      status: configured ? 401 : 404,
      headers: { "Cache-Control": "no-store" },
    });
  }

  return Response.json(readWebSeoConditionEvidence(), {
    headers: { "Cache-Control": "no-store" },
  });
}
