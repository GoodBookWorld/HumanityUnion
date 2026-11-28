/**
 * HU-AI-03B — in-memory routing counts.
 * Stores category, reason, corpus version, policy version, locale, and surface only.
 * Never stores questions, drafts, messages, credentials, or account data.
 */

export interface AssistantRoutingDiagnostic {
  readonly category: string;
  readonly reasonCode: string;
  readonly corpusVersion: string;
  readonly locale: string;
  readonly surfaceId: string | null;
  readonly operation: string;
  readonly providerInvoked: boolean;
  readonly providerFailure: boolean;
  readonly policyVersion?: string;
  readonly escalationPrepared?: boolean;
  readonly privacyRejected?: boolean;
  readonly contextValidated?: boolean;
  readonly responseValidated?: boolean;
  readonly providerAvailable?: boolean;
}

const recent: AssistantRoutingDiagnostic[] = [];
const counts = new Map<string, number>();
const MAX_RECENT = 100;

function increment(key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

export function recordAssistantRoutingDiagnostic(event: AssistantRoutingDiagnostic): void {
  increment(event.category);
  if (event.providerFailure) increment("provider_failure");
  if (event.escalationPrepared) increment("escalation_prepared");
  if (event.privacyRejected) increment("privacy_rejected");
  if (event.contextValidated) increment("context_validated");
  if (event.responseValidated) increment("response_validated");
  if (event.providerAvailable === false) increment("provider_unavailable");
  if (event.policyVersion) increment(`policy:${event.policyVersion}`);
  if (event.corpusVersion) increment(`corpus:${event.corpusVersion}`);
  recent.push(event);
  if (recent.length > MAX_RECENT) {
    recent.shift();
  }
}

export function getAssistantRoutingDiagnosticsForTests(): {
  readonly counts: ReadonlyMap<string, number>;
  readonly recent: readonly AssistantRoutingDiagnostic[];
} {
  return { counts, recent: [...recent] };
}

export function resetAssistantRoutingDiagnosticsForTests(): void {
  counts.clear();
  recent.length = 0;
}
