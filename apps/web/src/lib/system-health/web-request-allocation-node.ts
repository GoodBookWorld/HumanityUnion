import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { IncomingMessage, ServerResponse } from "node:http";

import {
  beginWebHttpAllocation,
  endWebAllocation,
  isWebAllocationDiagnosticsActive,
  startWebAllocationDiagnostics,
} from "./web-request-allocation-diagnostic";

const START = "http.server.request.start";
const FINISH = "http.server.response.finish";
const ticketKey = "__huWebAllocationHttpTicket";
type ResponseWithTicket = ServerResponse & { [ticketKey]?: number };
type HttpEvent = { request: IncomingMessage; response: ResponseWithTicket };

function settle(response: ResponseWithTicket, aborted: boolean): void {
  const ticket = response[ticketKey];
  if (!ticket) return;
  delete response[ticketKey];
  response.removeListener("close", onClose);
  if (!isWebAllocationDiagnosticsActive()) return;
  endWebAllocation(
    ticket,
    aborted,
    response.headersSent ? response.statusCode : undefined,
    response.headersSent ? response.getHeader("content-length") : undefined,
  );
}

function onClose(this: ResponseWithTicket): void {
  settle(this, !this.writableFinished);
}

function onStart(message: unknown): void {
  if (!isWebAllocationDiagnosticsActive()) return;
  const { request, response } = message as HttpEvent;
  if (response[ticketKey]) return;
  const navigation = request.method === "GET" || request.method === "HEAD";
  const prefetch = navigation && (request.headers["next-router-prefetch"] === "1" ||
    request.headers["next-router-segment-prefetch"] !== undefined ||
    request.headers.purpose === "prefetch");
  const requestClass = prefetch ? "prefetch" : navigation && request.headers.rsc === "1" ? "rsc" : "html";
  const ticket = beginWebHttpAllocation(navigation ? request.url : undefined, requestClass);
  if (!ticket) return;
  // Store one scalar on the response that already owns this lifecycle.
  // No observer map, response retention, wrapping write/end, or admission.
  response[ticketKey] = ticket;
  response.on("close", onClose);
}

function onFinish(message: unknown): void {
  settle((message as HttpEvent).response, false);
}

/** Node public diagnostics channels; these do not indicate Next render settlement. */
export function startNodeWebAllocationDiagnostics(expiry: string | undefined): void {
  if (!startWebAllocationDiagnostics(expiry, {
    detach: () => {
      unsubscribe(START, onStart);
      unsubscribe(FINISH, onFinish);
    },
  })) return;
  subscribe(START, onStart);
  subscribe(FINISH, onFinish);
}
