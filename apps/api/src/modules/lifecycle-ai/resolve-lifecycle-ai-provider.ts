import { resolveLifecycleAiConfig } from "./lifecycle-ai.config.js";
import type { LifecycleAiProvider } from "./lifecycle-ai-provider.js";
import { DeterministicLifecycleAiProvider } from "./providers/deterministic-lifecycle-ai-provider.js";
import { GeminiLifecycleAiProvider } from "./providers/gemini-lifecycle-ai-provider.js";

let activeProvider: LifecycleAiProvider | null = null;

/**
 * Resolves the configured Lifecycle AI provider.
 *
 * Product policy: deterministic mode is selected only by explicit configuration.
 * A budget-limit or provider-failure fallback is applied by the Assistant
 * service and recorded separately. This resolver does not swap providers.
 */
export function resolveLifecycleAiProvider(): LifecycleAiProvider {
  if (activeProvider) {
    return activeProvider;
  }

  const config = resolveLifecycleAiConfig();

  if (config.provider === "gemini") {
    return new GeminiLifecycleAiProvider(config);
  }

  return new DeterministicLifecycleAiProvider();
}

export function setLifecycleAiProviderForTests(provider: LifecycleAiProvider): void {
  activeProvider = provider;
}

export function resetLifecycleAiProviderForTests(): void {
  activeProvider = null;
}
