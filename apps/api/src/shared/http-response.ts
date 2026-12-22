import type { Response } from "express";
import { logger } from "./observability/logger.js";

export interface ApiResponse<T = unknown> {
  success: boolean;
  data: T;
  meta: Record<string, unknown>;
  links: Record<string, unknown>;
  message: string;
}

export function createSuccessResponse<T>(
  data: T,
  message = "",
  meta: Record<string, unknown> = {},
  links: Record<string, unknown> = {},
): ApiResponse<T> {
  return {
    success: true,
    data,
    meta,
    links,
    message,
  };
}

export function createFailureResponse(
  message: string,
  meta: Record<string, unknown> = {},
): ApiResponse<null> {
  return { success: false, data: null, meta, links: {}, message };
}

function describeRequestError(error: unknown, depth = 0): unknown {
  if (!(error instanceof Error)) {
    return typeof error === "string" ? { message: error } : { type: typeof error };
  }
  return {
    name: error.name,
    message: error.message,
    stack: error.stack,
    cause: error.cause !== undefined && depth < 2
      ? describeRequestError(error.cause, depth + 1)
      : undefined,
  };
}

/** Unexpected errors go to server logs, never into the public response envelope. */
export function sendUnexpectedRequestError(
  res: Response,
  error: unknown,
  operation: string,
  status: 500 | 503 = 500,
): void {
  logger.error("http.request_failed", { operation, status, error: describeRequestError(error) });
  const unavailable = status === 503;
  res.status(status).json(createFailureResponse(
    unavailable ? "This service is temporarily unavailable. Please try again." : "Something went wrong. Please try again.",
    { code: unavailable ? "SERVICE_UNAVAILABLE" : "INTERNAL_ERROR" },
  ));
}
