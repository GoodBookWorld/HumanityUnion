import { createHash, randomUUID } from "node:crypto";
import type { LanguageRegistryRecord, LocalizationActivationReconciliation } from "@hu/types";

import { MONGO_COLLECTIONS } from "../../../infrastructure/mongodb/mongo-collections.js";
import { getMongoCollection } from "../../../infrastructure/mongodb/mongo-database.js";
import { runMongoTransaction } from "../../../infrastructure/mongodb/mongo-transaction.js";
import {
  inspectWebUiCatalogWriteAvailability,
  runWithExpectedWebUiCatalogEpoch,
  withWebUiCatalogWriteAuthority,
} from "../../web-ui-message-packs/web-ui-catalog-write-guard.js";
import { WebUiMessagePackRevisionConflictError } from "../../web-ui-message-packs/web-ui-message-pack.errors.js";
import { getPublishedWebUiMessagePackByLocale } from "../../web-ui-message-packs/web-ui-message-pack.repository.js";
import { loadAdminPersistedLanguageForDiagnostics } from "../language-registry/language-registry.service.js";
import type { LanguageRegistryMongoDocument } from "../language-registry/language-registry.mongo-document.js";
import { hasLocalContentReconciliationWork } from "../localization-reconciliation-driver.js";
import { listPersistedTerminologyConcepts } from "../terminology-glossary/terminology-glossary.repository.js";
import { readActivationCtEvidence } from "./activation-status-ct-evidence.js";
import { readActivationPlpEvidence, type ActivationPlpEvidence } from "./activation-status-plp-evidence.js";
import { activationStatusQueuesAreQuiet } from "./activation-status-queue-observation.js";
import { isActivationStatusReconciliationEnabled } from "./activation-status-reconciliation-config.js";
import { assessControlledVocabularyReadinessForLocale } from "./assess-controlled-vocabulary-readiness.js";
import {
  ACTIVATION_AUTOMATIC_EXHAUSTED_DETAIL,
  isLanguageActivationWebUiReadyForHistoricalEnqueue,
} from "./language-activation-job.domains.js";
import {
  completeActivationStatusOnly,
  readActivationReconciliationTarget,
} from "./language-activation-job.repository.js";
import { hasScheduledActivationExecution } from "./language-activation-job.service.js";

const OFFER_TTL_MS = 120_000;
const MAX_PROOF_READ_MS = 25_000;
const MAX_OFFERS = 64;

type Target = NonNullable<Awaited<ReturnType<typeof readActivationReconciliationTarget>>>;
type Evidence = { state: "complete" | "gap" | "active" | "insufficient"; basis: string; reason: string };
type Proof = {
  target: Target;
  epoch: number;
  basis: string;
  requiredPlp: ActivationPlpEvidence["required"];
  checkedAt: string;
};
type CommitInput = {
  record: LanguageRegistryRecord;
  actorParticipantId: string;
  proof: Proof;
};
type Dependencies = {
  authorize: typeof loadAdminPersistedLanguageForDiagnostics;
  readTarget: typeof readActivationReconciliationTarget;
  inspectCatalog: typeof inspectWebUiCatalogWriteAvailability;
  readVocabulary(locale: string): Promise<boolean>;
  readContent(locale: string): Promise<{ ct: Evidence; plp: ActivationPlpEvidence }>;
  scheduled(jobId: string, locale: string): boolean;
  enabled(): boolean;
  now(): number;
  commit(input: CommitInput): Promise<boolean>;
};

function sameTarget(a: Target, b: Target | null): boolean {
  return b !== null &&
    a.job.jobId === b.job.jobId && a.job.generation === b.job.generation &&
    a.job.updatedAt === b.job.updatedAt && a.job.status === b.job.status && a.revision === b.revision;
}

function nonContentReady({ job }: Target): boolean {
  const { brand, terminology, webUi, controlledVocabulary } = job.domains;
  return brand.status === "ready" && !brand.providerFailure &&
    terminology.status === "ready" && !terminology.providerFailure &&
    controlledVocabulary.status === "ready" && !webUi.providerFailure &&
    isLanguageActivationWebUiReadyForHistoricalEnqueue({
      webUi, publicWebUiDataReady: true, participantWebUiDataReady: true,
    });
}

const changed = "Activation or content evidence changed. Run a fresh check.";
const inProgress = "Activation or required translation work is scheduled or active.";

export function createActivationStatusReconciliation(deps: Dependencies) {
  // Preview tokens are short-lived and scoped to the Administrator and locale.
  // An API restart or routing to a different API instance requires a fresh check.
  const offers = new Map<string, {
    actorUserId: string; locale: string; registryRevision: string; expiresAt: number; proof: Proof;
  }>();

  const outcome = (locale: string, state: LocalizationActivationReconciliation["state"], reason: string) =>
    ({ locale, state, reason, checkedAt: new Date(deps.now()).toISOString() });

  async function measure(record: LanguageRegistryRecord): Promise<
    { proof: Proof } | { result: LocalizationActivationReconciliation }
  > {
    const { locale } = record;
    const start = deps.now();
    const result = (state: LocalizationActivationReconciliation["state"], reason: string) =>
      ({ result: outcome(locale, state, reason) });
    try {
      const target = await deps.readTarget(locale);
      if (!target || target.job.languageId !== record.languageId) {
        return result("insufficient", "No persisted activation generation could be verified.");
      }
      if (target.job.status === "completed" && !target.active) {
        return result("completed", "This activation is already complete.");
      }
      if (!deps.enabled() || !record.enabled || !record.contentTranslationEnabled || locale.toLowerCase() === "en") {
        return result("insufficient", "Status reconciliation is not enabled for this locale and API configuration.");
      }
      if (target.active || target.job.status === "queued" || deps.scheduled(target.job.jobId, locale)) {
        return result("active", inProgress);
      }
      if (!Number.isSafeInteger(target.revision) || target.revision < 0 ||
          !nonContentReady(target) ||
          (target.job.status === "failed" && target.job.lastError !== ACTIVATION_AUTOMATIC_EXHAUSTED_DETAIL)) {
        return result("insufficient", "The generation has unresolved or unverified non-content activation requirements.");
      }
      const catalog = await deps.inspectCatalog(locale);
      if (catalog.state === "activation_owned") return result("active", inProgress);
      if (catalog.state !== "available" || !(await deps.readVocabulary(locale))) {
        return result("insufficient", "Current WEB_UI ownership, checkpoint, or controlled vocabulary evidence is incomplete.");
      }

      const { ct, plp } = await deps.readContent(locale);
      const latest = await deps.readTarget(locale);
      const catalogAfter = await deps.inspectCatalog(locale);
      if (!sameTarget(target, latest) || catalogAfter.state !== "available" || catalogAfter.epoch !== catalog.epoch) {
        return result("concurrent", changed);
      }
      if (latest?.active || deps.scheduled(target.job.jobId, locale)) return result("active", inProgress);
      for (const state of ["active", "gap", "insufficient"] as const) {
        if (ct.state === state) return result(state, ct.reason);
        if (plp.state === state) return result(state, plp.reason);
      }
      if (!ct.basis || !plp.basis || deps.now() - start > MAX_PROOF_READ_MS) {
        return result("insufficient", "A fresh and complete CT/PLP measurement could not be established.");
      }
      return { proof: {
        target, epoch: catalog.epoch, checkedAt: new Date(start).toISOString(),
        basis: createHash("sha256").update(JSON.stringify([ct.basis, plp.basis])).digest("hex"),
        requiredPlp: plp.required,
      } };
    } catch {
      return result("insufficient", "Required activation evidence could not be verified.");
    }
  }

  return {
    async preview(input: { actorUserId: string; languageId: string }): Promise<LocalizationActivationReconciliation> {
      const { record } = await deps.authorize(input.actorUserId, input.languageId);
      const measured = await measure(record);
      if ("result" in measured) return measured.result;
      const token = randomUUID();
      if (offers.size >= MAX_OFFERS) offers.delete(offers.keys().next().value!);
      offers.set(token, {
        actorUserId: input.actorUserId, locale: record.locale, registryRevision: record.updatedAt,
        proof: measured.proof, expiresAt: deps.now() + OFFER_TTL_MS,
      });
      return {
        ...outcome(record.locale, "ready", "Current CT and PLP requirements are satisfied. Historical failures will be preserved."),
        checkedAt: measured.proof.checkedAt,
        token,
      };
    },
    async apply(input: { actorUserId: string; languageId: string; token: unknown }): Promise<LocalizationActivationReconciliation> {
      const { record, participantId } = await deps.authorize(input.actorUserId, input.languageId);
      const { locale } = record;
      const token = typeof input.token === "string" && input.token.length === 36 ? input.token : "";
      const offer = offers.get(token);
      if (!offer || offer.actorUserId !== input.actorUserId || offer.locale !== locale ||
          offer.proof.target.job.languageId !== record.languageId) {
        return outcome(locale, "concurrent", changed);
      }
      offers.delete(token);
      if (offer.expiresAt <= deps.now() || offer.registryRevision !== record.updatedAt) {
        return outcome(locale, "concurrent", changed);
      }
      const measured = await measure(record);
      if ("result" in measured) return measured.result;
      const { proof } = measured;
      if (offer.expiresAt <= deps.now() || !sameTarget(offer.proof.target, proof.target) ||
          offer.proof.epoch !== proof.epoch || offer.proof.basis !== proof.basis) {
        return outcome(locale, "concurrent", changed);
      }
      try {
        if (await deps.commit({ record, actorParticipantId: participantId, proof })) {
          return outcome(locale, "completed", "Activation status reconciled. No translation work was started.");
        }
        return outcome(locale, "concurrent", changed);
      } catch (error) {
        return error instanceof WebUiMessagePackRevisionConflictError
          ? outcome(locale, "concurrent", changed)
          : outcome(locale, "insufficient", "Could not confirm the status update. Check the activation again.");
      }
    },
  };
}

export async function commitActivationStatusReconciliation({ record, proof, actorParticipantId }: CommitInput) {
  return runWithExpectedWebUiCatalogEpoch(proof.epoch, () =>
    withWebUiCatalogWriteAuthority(record.locale, async (session) => {
      // Throw on a failed check so the ownership fence is rolled back too.
      if (!session) throw new WebUiMessagePackRevisionConflictError(changed);
      const current = await readActivationReconciliationTarget(record.locale, session);
      const registry = await getMongoCollection<LanguageRegistryMongoDocument>(
        MONGO_COLLECTIONS.languageRegistry,
      ).findOne({
        languageId: record.languageId, locale: record.locale, updatedAt: record.updatedAt,
        enabled: true, contentTranslationEnabled: true,
      }, { session, projection: { _id: 1 }, maxTimeMS: 3000 });
      if (!registry || !current || current.active || !sameTarget(proof.target, current) ||
          hasScheduledActivationExecution(current.job.jobId) || hasLocalContentReconciliationWork(record.locale) ||
          !(await activationStatusQueuesAreQuiet(record.locale, proof.requiredPlp, session)) ||
          Date.now() - Date.parse(proof.checkedAt) > MAX_PROOF_READ_MS ||
          !(await completeActivationStatusOnly({
            session, job: current.job, revision: current.revision, actorParticipantId,
            checkedAt: proof.checkedAt, completedAt: new Date().toISOString(), evidenceBasis: proof.basis,
          }))) {
        throw new WebUiMessagePackRevisionConflictError(changed);
      }
      return true;
    }, { statusOnly: true }),
  );
}

export const activationStatusReconciliation = createActivationStatusReconciliation({
  authorize: loadAdminPersistedLanguageForDiagnostics,
  readTarget: readActivationReconciliationTarget,
  inspectCatalog: inspectWebUiCatalogWriteAvailability,
  async readVocabulary(locale) {
    const [pack, concepts] = await Promise.all([
      getPublishedWebUiMessagePackByLocale(locale),
      listPersistedTerminologyConcepts(),
    ]);
    return pack !== null && (await assessControlledVocabularyReadinessForLocale({
      locale, persistedEvidence: { messages: pack.messages, concepts },
    })).presentationReady;
  },
  readContent: (locale) => runMongoTransaction(async (session) => ({
    ct: await readActivationCtEvidence(locale, session),
    plp: await readActivationPlpEvidence(locale, session),
  }), { readPreference: "primary", readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } }),
  scheduled: (jobId, locale) => hasScheduledActivationExecution(jobId) || hasLocalContentReconciliationWork(locale),
  enabled: isActivationStatusReconciliationEnabled,
  now: Date.now,
  commit: commitActivationStatusReconciliation,
});
