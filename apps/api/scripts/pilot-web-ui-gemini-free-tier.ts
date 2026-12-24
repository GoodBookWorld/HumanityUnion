import { pathToFileURL } from "node:url";

import type { WebUiMessagePackRecord } from "@hu/types";

import { getLockedMongoConfigForTests } from "../src/infrastructure/mongodb/mongo-config.js";
import { connectMongoClient, disconnectMongoClient, getMongoClient } from "../src/infrastructure/mongodb/mongo-connection.js";
import { GeminiTranslationProvider } from "../src/modules/language/providers/gemini-translation-provider.js";
import { TranslationProviderError } from "../src/modules/language/translation.config.js";
import { formatProviderTerminologyContext } from "../src/modules/language/terminology-glossary/terminology-glossary.provider-context.js";
import {
  buildTerminologyConceptFromSeed,
  TERMINOLOGY_GLOSSARY_SEED_DEFINITIONS,
} from "../src/modules/language/terminology-glossary/terminology-glossary.seed.js";
import { prepareCatalogSource } from "../src/modules/web-ui-message-packs/observe-web-ui-synchronization.js";
import { translationReviewDigest } from "../src/modules/web-ui-message-packs/plan-translation-review.js";
import { discoverRuntimeTranslationReviews } from "../src/modules/web-ui-message-packs/runtime-translation-discovery.js";
import { buildWebUiDraftTerminologyContext } from "../src/modules/web-ui-message-packs/web-ui-draft-builder.js";
import {
  dispatchWebUiGeminiOnce,
  serializeWebUiGeminiRequest,
  WEB_UI_PREPARATION_GEMINI_MODEL as MODEL,
  WEB_UI_PREPARATION_GENERATED_TOKEN_LIMIT as OUTPUT_LIMIT,
  type WebUiPreparationProvider,
} from "../src/modules/web-ui-message-packs/web-ui-preparation-provider.js";
import {
  executeWebUiPreparation,
  inspectWebUiPreparation,
  reportWebUiPreparation,
  type WebUiPreparationScope,
} from "../src/modules/web-ui-message-packs/web-ui-preparation.js";
import {
  compareAndSetWebUiPreparationLedger,
  readWebUiPreparationLedger,
} from "../src/modules/web-ui-message-packs/web-ui-preparation-store.js";

const CONFIRM = "--run-confirmed-free-tier";
const DATABASE = "hu_test_web_ui_gemini_free_pilot";
const ACTOR = "local-free-tier-pilot-operator";
const messages = { navigation: {
  pilotPlain: "Open list",
  pilotPlaceholder: "Open {page}",
  pilotPlural: "{count, plural, one {One result} other {# results}}",
  manual: "Unrelated label",
} };
const english = prepareCatalogSource(messages, "api_packaged_english");
const catalogs = { source: english, parity: null, englishPackage: { status: "available" as const, messages } };
const fixtures = [
  {
    locale: "ar", englishName: "Arabic", nativeName: "العربية", textDirection: "rtl",
    existing: { pilotPlain: "افتح القائمة", pilotPlaceholder: "افتح {page}", manual: "تعديل يدوي" },
  },
  {
    locale: "es", englishName: "Spanish", nativeName: "Español", textDirection: "ltr",
    existing: { pilotPlural: "{count, plural, one {Un resultado} other {# resultados}}", manual: "Corrección manual" },
  },
] as const;
const stamp = "2026-12-24T00:00:00.000Z";
const shippedGlossary = TERMINOLOGY_GLOSSARY_SEED_DEFINITIONS.map((definition) => buildTerminologyConceptFromSeed(definition));
const locales = fixtures.map(({ existing, ...locale }) => {
  const packaged = { navigation: { ...existing, manual: locale.locale === "ar" ? "صياغة الحزمة" : "Texto empaquetado" } };
  const published: WebUiMessagePackRecord = {
    packId: `free-pilot-${locale.locale}`, locale: locale.locale, revision: 1, status: "published",
    messages: { navigation: existing }, createdAt: stamp, updatedAt: stamp,
  };
  const input = {
    catalogs, locale: locale.locale, languageId: `free-pilot-${locale.locale}`, activation: null, packaged, published,
  };
  const context = buildWebUiDraftTerminologyContext({
    ...locale, glossary: formatProviderTerminologyContext(shippedGlossary, locale.locale),
  });
  return { input, context };
});

// The initial baseline is the identical synthetic source and packaged catalog.
const history = {
  previousSource: (_key: string, current: string) => current,
  previousPackagedFingerprint: (_locale: string, _key: string, current: string | null) => current,
};
const scope: WebUiPreparationScope = {
  catalogIdentity: translationReviewDigest(["gemini-free-pilot-v1", locales.map(({ input }) => input)]),
  batches: locales.map(({ input, context }) => ({
    locale: input.locale, context, glossaryVersion: translationReviewDigest(context),
    items: discoverRuntimeTranslationReviews(input, history, []).missing,
  })),
};
const expectedPaths = ["ar:navigation.pilotPlural", "es:navigation.pilotPlaceholder", "es:navigation.pilotPlain"];

function assertExactFixtures(): void {
  const actual = scope.batches.flatMap(({ items }) => items.map(({ locale, path }) => `${locale}:${path}`)).sort();
  if (actual.join("\n") !== expectedPaths.join("\n")) throw new Error("Pilot discovery does not match the three approved synthetic fixtures.");
}

export function readFreeTierPilotOptions(args: readonly string[], env: NodeJS.ProcessEnv) {
  if (args.length === 0) return null;
  if (args.length !== 1 || args[0] !== CONFIRM) throw new Error(`Use ${CONFIRM} only after confirming the isolated project is Free Tier with no billing.`);
  if (env.NODE_ENV === "production" || env.RENDER === "true") throw new Error("The pilot is local only.");
  const apiKey = env.HU_GEMINI_FREE_PILOT_API_KEY?.trim();
  if (!apiKey || apiKey === env.GEMINI_API_KEY?.trim()) throw new Error("Supply a separate Free Tier key in HU_GEMINI_FREE_PILOT_API_KEY.");
  const port = env.HU_GEMINI_FREE_PILOT_MONGO_PORT?.trim() ?? "27028";
  dedicatedMongoUri(port);
  return { apiKey, port };
}

function dedicatedMongoUri(port: string): string {
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65_535 || port === "27017") {
    throw new Error("Use a dedicated non-default local MongoDB port for the pilot.");
  }
  // Direct connection prevents MongoDB replica discovery from following other hosts.
  return `mongodb://127.0.0.1:${port}/?directConnection=true`;
}

function mongoIsAlreadyConnected(): boolean {
  try {
    getMongoClient();
    return true;
  } catch {
    return false;
  }
}

function makeFreeTierProvider(apiKey: string, observeError: (code: string) => void): WebUiPreparationProvider {
  const transport = new GeminiTranslationProvider({
    provider: "gemini", geminiApiKey: apiKey, geminiModel: MODEL, maxOutputTokens: OUTPUT_LIMIT, timeoutMs: 25_000,
  });
  return {
    policy: {
      model: MODEL,
      inputTokenLimit: 1_048_576, // Model metadata; not a pre-dispatch proof or pilot estimate.
      outputTokenLimit: OUTPUT_LIMIT, thinkingTokenLimit: OUTPUT_LIMIT, countRequestsPerAttempt: 0,
      inputAccountingVersion: "free-pilot-schema-free-observed-only-v1",
      priceBasis: "Gemini Developer API Free Tier text; operator confirmed no billing and no paid fallback",
      priceExpiresAt: Date.now() + 5 * 60_000, maxAttemptCostMicros: 0, estimatedAttemptCostMicros: 0,
    },
    prepare(request) {
      const body = serializeWebUiGeminiRequest(request, "prompt-only");
      let started = false;
      return {
        digest: translationReviewDigest([MODEL, body]),
        async generate(guard) {
          if (started) throw new Error("Pilot generation already attempted.");
          started = true;
          try {
            return await dispatchWebUiGeminiOnce(guard, () => transport.translatePreparedRequest(body));
          } catch (error) {
            if (error instanceof TranslationProviderError) observeError(error.code);
            throw error;
          }
        },
      };
    },
  };
}

export async function runFreeTierPilot(options: NonNullable<ReturnType<typeof readFreeTierPilotOptions>>) {
  assertExactFixtures();
  const uri = dedicatedMongoUri(options.port);
  if (getLockedMongoConfigForTests() || mongoIsAlreadyConnected()) {
    throw new Error("Start the pilot in a fresh local API process.");
  }
  // Do not call dotenv, bootstrap the API server, or accept inherited DB endpoints.
  const previous = [process.env.MONGODB_URI, process.env.MONGODB_DATABASE] as const;
  process.env.MONGODB_URI = uri;
  process.env.MONGODB_DATABASE = DATABASE;
  try {
    await connectMongoClient();
    let providerErrorCode: string | null = null;
    const provider = makeFreeTierProvider(options.apiKey, (code) => { providerErrorCode = code; });
    const deps = {
      provider: () => provider,
      read: readWebUiPreparationLedger, cas: compareAndSetWebUiPreparationLedger, now: Date.now,
    };
    let { ledger } = await inspectWebUiPreparation(deps);
    if (!ledger) throw new Error("The isolated pilot ledger could not be read.");
    // One pilot per durable database, even after a failure or interruption.
    // The existing executor CAS also prevents two initially empty readers from starting.
    const alreadyStarted = Boolean(ledger.active || ledger.history.length || ledger.outputs.length);
    if (!alreadyStarted) {
      const offer = reportWebUiPreparation(scope, ledger, provider, deps.now())?.offer;
      if (!offer || offer.maxAttempts !== 4 || offer.maxCostMicros !== 0 || offer.maxCountRequests) {
        throw new Error("The local Free Tier pilot offer does not match its approved scope.");
      }
      await executeWebUiPreparation({ token: offer.token, approvedBy: ACTOR, readScope: async () => scope }, deps);
      ledger = await deps.read();
    }
    const report = reportWebUiPreparation(scope, ledger, provider, deps.now());
    const reviewEvidence = locales.flatMap(({ input }) =>
      discoverRuntimeTranslationReviews(input, history, [], new Set(), ledger?.outputs).batches,
    );
    return {
      model: MODEL,
      status: report?.status ?? "unavailable",
      alreadyStarted,
      generationAttemptsReserved: report?.result?.attempts ?? 0,
      observedUsageByAttempt: ledger?.active?.attempts.map(({ usage }) => usage) ?? [],
      estimatedGeminiCostUsd: 0,
      costBasis: "Operator-attested Free Tier project without billing. Not a paid-use bound.",
      actualBillingVerified: false,
      providerErrorCode,
      approvalCreated: false,
      published: false,
      reviewEvidence,
    };
  } finally {
    try {
      await disconnectMongoClient();
    } finally {
      for (const [index, key] of (["MONGODB_URI", "MONGODB_DATABASE"] as const).entries()) {
        const value = previous[index];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }
}

async function main() {
  const options = readFreeTierPilotOptions(process.argv.slice(2), process.env);
  if (!options) {
    assertExactFixtures();
    console.log(JSON.stringify({ model: MODEL, fixtures: expectedPaths, maxGenerationAttempts: 4, confirmWith: CONFIRM }, null, 2));
    return;
  }
  let result;
  try {
    result = await runFreeTierPilot(options);
  } catch {
    // Transport, Mongo and credential errors must not print connection details.
    throw new Error("The isolated pilot could not complete. Check the local MongoDB, Free Tier eligibility and retained pilot ledger. No automatic retry.");
  }
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== "complete") process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
