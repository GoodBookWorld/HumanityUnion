# Assistant Knowledge Synchronization

Every user-facing functionality change reviews the Platform Knowledge Base before the change is complete.

The knowledge catalog lives in `apps/api/src/modules/lifecycle-ai/platform-knowledge/`. Its corpus version is `PLATFORM_KNOWLEDGE_VERSION`. The catalog is provider-independent. Retrieval enforces visibility before related-module expansion and before any provider prompt is assembled.

## Required decision

The change either:

- updates the affected knowledge modules, or
- records in the change summary why no knowledge update is required.

Planned, quarantined, and unavailable functionality stays out of active knowledge. Source code on `main` describes implemented behavior. It does not by itself prove a Production deployment.

## Ownership

The author of the user-facing change owns the knowledge review. There is no separate synchronization service.

## Source references

Every active module has `sourceRefs`. Use the closest authority:

| Kind | Use |
| --- | --- |
| `registry` | Lifecycle profiles, stage registry, Blog seed categories, and other canonical registries |
| `route` | A user-facing path that has a page |
| `catalog_key` | An existing WEB_UI key for a label, legal sentence, or restriction |
| `implementation` | The component or service that performs the procedure |
| `product_doc` | An approved product or architecture document |

When a registry can supply a fact, derive it. `lifecycle_overview` builds the STANDARD and PUBLIC_CHOICE sentences from `getLifecycleStageRouteForProfile`. Do not paste a second hand-maintained stage order.

Institutional identity uses approved catalog wording. Operational behavior uses implementation. If those sources conflict, report the conflict. Do not silently pick one.

## Module revision

`PLATFORM_KNOWLEDGE_VERSION` identifies the corpus. Each module has its own `revision`. The current corpus is `hu-platform-knowledge-1.3.1`. It keeps the authoritative fact schema from `1.3.0` and adds verified public reading workflows for the Blog and the Regional Development Program. Those workflows do not expose authoring or application procedures.

- Bump the module revision when its grounding content, workflows, facts, or source refs change.
- Bump the corpus version when the schema or a user-visible knowledge correction ships.
- Leave both unchanged when the feature change does not affect knowledge.

## Authoritative facts

Facts are nested in the module that owns them. `factCoverage: "authoritative"` is set only after that module's factual coverage and relationships have been checked. A nonempty `facts` array is not proof of migration. Legacy modules keep `factCoverage: "legacy"` and their prose `content`.

A fact id is stable, language-independent, and unique across the corpus. It starts with the parent module id. Workflow steps, results, and restrictions remain the editable source for those sentences. The fact references the clause id and receives the statement when the catalog is bound. A module statement is used only when the sentence is not already a workflow clause. Derived `content` is the module statements in fact order. It is not a second editable copy.

`requiresFactIds` links a fact to restrictions or preconditions in the same module. The required fact must be visible to everyone who can receive the requiring fact. The binder rejects unknown targets, cycles, and links that would widen access. Visibility, audience, authentication, source refs, and revision stay on the module and, for workflow-linked facts, on the workflow. Fact authorization is the narrower of those two.

Changing a canonical statement requires a module revision bump. The bound fact carries `statementDigest`, the SHA-256 of that statement. Published locale packs do not yet contain `platformKnowledge.fact.{factId}` keys. The public-localization `sourceVersion` fingerprint covers public presentation trees and does not scan these keys. HU-AI-07 must store `statementDigest` as the source version when it publishes a fact key, and must treat a different digest as a stale translation. Until then, an unpublished key falls back to the English statement. Do not ask Gemini to translate a fact.

Every user-facing functionality change now also checks the affected fact ids, workflow clauses, restrictions, and unpublished fact keys. External grounded assistance selects fact ids only when `factCoverage` is authoritative. Runtime contract `1.1.0` returns those ids. The server renders the canonical statements. Contract `1.0.0` remains available for historical evaluation replay and is not a runtime fallback.

## New modules

Add a draft in `platform-knowledge/modules/`, a metadata row in `module-metadata.ts`, and at least one language-independent `intentId` from `PLATFORM_KNOWLEDGE_INTENT_IDS`. Procedural modules include a workflow with the start route, authentication, audience, steps, result, restrictions, and existing `labelKeys`.

Preserve existing module ids. Do not consolidate two ids until intent retrieval is validated.

## Correction and deprecation

Correct the module in place when the behavior changed and the id still names the topic. `lifecycle_revision` remains the id for version history. It is not a navigable stage.

Set `status` to `deprecated` and `replacedByModuleId` only when a replacement module exists. Do not leave a deprecated module without a replacement id.

## Visibility

`public` and `participant` describe the intended audience. They are not an authorization check. Do not add administrator procedures, credentials, tokens, or private integration data.

## Localization references

Workflow `labelKeys` must already exist in `apps/web/src/features/i18n/messages/en.json`.

Additional English answer sentences belong in `localization-answer-key-manifest.ts` until a localization phase publishes them. Do not edit published locale packs as part of a knowledge correction while the localization freeze is in force. Do not claim that multilingual native answers work.

## Validation

Run the platform-knowledge unit tests. They check unique ids, related ids, replacement ids, visibility, source refs, intents, lifecycle profile alignment, workflow routes, existing catalog keys, and retrieval of author, account, and participation modules.

The same review applies when a tool is added, navigation or permission changes, or a user-facing function is removed. Removal deprecates or corrects the module. A new tool adds or expands a module. A permission change updates the workflow audience and restrictions.

## Localization

Keep one English corpus. Proposed answer keys, workflow steps, restrictions, and intent aliases share key ids across every published locale pack. The native renderer resolves the active locale and falls back to the English sentence. It does not send the sentence to Gemini for translation. Existing WEB_UI label keys stay the source for buttons and Lifecycle stage names. Intent aliases are maintained by translating those key ids in the locale packs, then matching the active locale's strings during a future retrieval change.

## Routing

The Assistant router decides native knowledge, clarification, a withheld grounded or general escalation, an existing generative operation, a knowledge gap, or a restricted request. A sufficient native answer returns before the configured provider is called. New escalation categories prepare a bounded contract and do not call Gemini. Existing draft and dialogue operations still use the configured provider. Anonymous Assistant API access remains disabled.

Routing uses positive verified knowledge. Module-label length is not a deciding criterion, and a fixed list of nonexistent features is not the knowledge-gap detector. Comparison and synthesis requests are recognized without one exact phrase. A mention of Humanity Union does not by itself produce a platform identity answer or a knowledge gap. A verified procedure such as becoming an author stays native when its module matches. An explicit request to use an unverified capability stays a knowledge gap. Institutional criticism and ethical questions stay general assistance. Criticism of a verified mechanism, such as Public Choice, is grounded in that module. Near-tie matches between two verified topics ask for clarification. Follow-up questions continue one revalidated visible workflow and do not assume the user completed a step. Client-supplied workflow claims are not authorization.

## Intelligence Policy

`docs/HUMANITY_UNION_INTELLIGENCE_POLICY.md` version 1.0.0 is the canonical, provider-independent policy. The server loads that file, and the API build packages the same file into `apps/api/assets/intelligence-policy/` for the runtime image. External assistance sends the full document as the system instruction. A short title list is not the execution prompt. Native navigation answers comply without an external model and do not append the policy essay. Future Assistant features must comply with the policy. Changes require explicit approval, a version increment, review, and regression validation.

Four layers stay separate: Intelligence Policy, Platform Knowledge Base, Operational Instructions, and Intelligence Validation.

Prepared external assistance is off unless `LIFECYCLE_AI_ESCALATION` is `on`, `true`, or `1`. The default is off. Enabling it does not change `LIFECYCLE_AI_PROVIDER` and does not change translation. Supplementary requests use `LIFECYCLE_AI_ESCALATION_MODEL`, proposed default `gemini-3.5-flash-lite`, so authoring can keep `LIFECYCLE_AI_GEMINI_MODEL`. They reuse `GEMINI_API_KEY` and the existing Gemini Developer API transport. A dedicated model setting is required because translation falls back to `LIFECYCLE_AI_GEMINI_MODEL`; changing that shared default would couple translation, authoring, and supplementary assistance.

Future Render values, none of which are set by this phase:

- `LIFECYCLE_AI_ESCALATION`: `on`, `true`, or `1` enables supplementary assistance. Any other value, including absence, leaves it off.
- `LIFECYCLE_AI_ESCALATION_MODEL`: model id. Absent means `gemini-3.5-flash-lite`.
- `LIFECYCLE_AI_ESCALATION_MAX_PER_PARTICIPANT_PER_DAY`: default 20.
- `LIFECYCLE_AI_ESCALATION_MAX_PER_DAY`: default 100.
- Existing `LIFECYCLE_AI_TIMEOUT_MS`, `LIFECYCLE_AI_MAX_OUTPUT_TOKENS`, `LIFECYCLE_AI_MAX_RETRIES`, and `LIFECYCLE_AI_MAX_PROMPT_CHARS` still bound the call. The provider may retry up to two times. Google quota is not a financial budget.

When the switch is off, grounded and general requests keep the existing limitation response and do not call Gemini. Native, clarification, knowledge-gap, and restricted requests never call Gemini. A missing or invalid policy blocks external assistance and leaves native answers available. The full policy text is the system instruction. It is not truncated. User content stays in the user turn.

External response text is validated before it is returned. Invalid text is replaced by the safe limitation message and is not rewritten or sent back to the model. These checks do not prove semantic or factual correctness. Pattern redaction of emails, phone numbers, credentials, and token-shaped strings does not guarantee complete personal-data detection.

Grounded questions stay within 1,200 characters, general questions within 1,500, and authorized generative excerpts within the existing 4,000. Oversized text is withheld rather than sliced. Grounded context stays at four directly relevant modules. General assistance receives no platform knowledge.

Follow-up continuity still uses one revalidated `Start:` route. Language-independent continuation metadata would change the conversation contract and is deferred to HU-AI-04.

HU-AI-03C.4 prepares a 26-case live evaluation and does not run it. The runner uses the same routing, policy, privacy, grounding, validation, and Gemini transport as supplementary assistance. Opt-in alone stays deferred. A live run also requires `LIFECYCLE_AI_EVALUATION_EXECUTE=I_AUTHORIZE_LIVE_EXECUTION`, the local `GEMINI_API_KEY`, `LIFECYCLE_AI_ESCALATION` on, and `LIFECYCLE_AI_ESCALATION_MODEL=gemini-3.5-flash-lite`. Those values are for one local process. They are not Production Render changes. The evaluation reserves cost before each HTTP attempt, allows one retry, caps the run at 40 attempts and USD 2, and does not enable Google Search grounding. Validator acceptance is not a qualitative pass.

## Future administration

Not implemented. The Product Owner requires a later Admin → Views → AI Assistant subsection. The requirements are recorded in `docs/ASSISTANT_ANALYTICS_REQUIREMENTS.md`. That work is split into HU-AI-06A persistent telemetry and cost accounting, HU-AI-06B the analytics view, and HU-AI-06C knowledge and intelligence administration. Analytics stays separate from configuration and knowledge editing. None of those surfaces is implemented in this phase.

The character heuristic used by the live-evaluation reservation, prompt length divided by three, is not a Gemini token count and is not a guaranteed financial ceiling. The evaluation still keeps the proposed limits of 26 cases, 40 transport attempts, and USD 2. A prompt whose heuristic exceeds 8,000 input tokens is not sent. Reported usage, when the provider returns it, can stop the run. Output remains capped at 2,048 tokens, which the provider documents as including thinking tokens for `gemini-3.5-flash-lite`. Failed attempts and the one allowed retry count toward the 40.

## Before Native Assistant or Gemini routing

Visibility and audience fields are not an authorization check. Retrieval currently returns matching public and participant modules to any signed-in Assistant caller.

Before a native renderer or an external model is allowed to answer from this catalog, the server must:

- Drop modules whose visibility or audience the caller does not have.
- Keep public instructions about registration, recovery, authorship, and membership available as explanations, without treating that text as permission to perform the action.
- Omit private drafts, messages, account records, credentials, and any future administrator module from both the native answer and the external prompt.
- Treat a missing module as a knowledge gap. Do not send that gap to an external model as an invitation to invent platform behavior.

That enforcement is implemented in retrieval and applies to native answers and to knowledge placed in an existing provider prompt. Anonymous Assistant API access remains disabled.
