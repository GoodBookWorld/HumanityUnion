# Assistant Analytics Requirements

Status: recorded for later implementation. HU-AI-03C.4D does not add a dashboard, a database collection, or a metric writer.

The Product Owner requires a dedicated subsection:

**Admin → Views → AI Assistant**

## Workstreams

- **HU-AI-06A — Persistent Assistant Telemetry & Cost Accounting.** Durable counts that survive a process restart and combine results from more than one API instance.
- **HU-AI-06B — Admin AI Assistant Analytics.** The Views subsection that reads those counts. It does not edit policy, knowledge, or provider settings.
- **HU-AI-06C — Assistant Knowledge & Intelligence Administration.** Separate from analytics. Policy, corpus, routing, and provider administration stay on their own surface, with approval, version history, and rollback.

## What exists today

Admin navigation already has a Views section at `/admin/views`. Its subsections are Traffic, Insights, and Subscribers (`ADMIN_VIEWS_SECTIONS` in `apps/web/src/features/administration/admin-panel-sections.ts`). There is no AI Assistant subsection.

Traffic reports already aggregate by country code and label (`TrafficGeographyRow`). That geography comes from the existing traffic ingest. IP geolocation for the public navigator is approximate, is not stored as a member location, and must not be reused as precise Assistant location tracking.

Assistant operations currently keep two in-memory records:

- `assistant-usage-metrics.ts` counts provider, operation, surface, success, duration, an estimated prompt size, retries, safety rejections, and rate limits. It keeps 100 recent events in the process. It does not store question text.
- `assistant-routing-metrics.ts` counts routing category, reason, corpus version, policy version, locale, and surface. It keeps 100 recent events in the process. It does not store question text.

Both disappear on restart and are not shared across API instances. Neither one is a billing record.

Translation quota handling is separate. Published-localization work records quota class, metric, limit id, and retry delay without storing source prose. It can defer a job when Google quota is exhausted. It does not produce an Assistant cost total. Assistant and translation may share `GEMINI_API_KEY` and project `humanity-union-8773d`, but their spend must be accounted separately.

Administrator access already exists on Admin services through actor checks such as `assertAdminDiagnosticsActor` and the admin checks used by localization administration. A future analytics reader must use that authorization. It must not add a public route.

## Proposed tabs

1. **Overview.** Period totals, native resolution, external-assistance volume, and the latest policy and corpus versions.
2. **Usage.** Logical requests by surface, operation, language, and routing category.
3. **Knowledge.** Module usage and knowledge-gap counts. No module text dumps.
4. **Costs.** Assistant transport attempts, token totals, estimated spend, and the pricing version. Translation spend is a separate figure.
5. **Quality & Safety.** Validation failures, privacy rejections, provider errors, and synthetic evaluation summaries. Validator acceptance is not factual or ethical compliance.

The view must use the existing localization catalogs, including later languages and both LTR and RTL layout. No new published translation is part of this requirement.

## Metric definitions

A **logical request** is one Assistant invocation that passes authentication and is accepted for routing. A retry does not create another logical request.

An **external transport attempt** is one `generateContent` HTTP call, including a failed call and a retry. One logical Gemini request may produce more than one transport attempt.

**Native Resolution Rate** = native knowledge responses / (native knowledge + native clarification + knowledge gap + grounded assistance + general assistance). Restricted requests and safety rejections stay outside that denominator and are reported beside it.

| Metric | Denominator | Notes |
| --- | --- | --- |
| Total logical Assistant requests | Selected period | One count per accepted invocation |
| Unique users | Selected period | Count of privacy-preserving aggregates, not a list of people |
| Native knowledge responses | Logical requests | Category `NATIVE_KNOWLEDGE` |
| Native clarifications | Logical requests | Category `NATIVE_CLARIFICATION` |
| Native Resolution Rate | Question categories above | Excludes restricted and safety rejections |
| Gemini general, grounded, and generative | Logical requests | Three separate counters |
| Knowledge gaps | Logical requests | Category `KNOWLEDGE_GAP` |
| Restricted requests | Logical requests | Includes behavior-guard refusals |
| Requests by surface, operation, and language | Logical requests | Language is the requested response language |
| Knowledge module usage | Grounded logical requests | Module id only, at most the modules actually supplied |
| Provider and model | Transport attempts | Model id from the request, not inferred later |
| Transport attempts and retries | Transport attempts | Retry count is attempts minus one when a retry happens |
| Input, output, and thinking tokens | Transport attempts with usage metadata | Absent usage stays unknown, not zero |
| Estimated expenditure | Token totals × the recorded price version | Not an invoice |
| Verified billing | Provider billing export, when a later task authorizes one | Never copied from the estimate |
| Provider errors and quota failures | Transport attempts | Separate from a successful validation failure |
| Response latency | Logical requests | Required future metric. Server duration from acceptance to the user-visible reply, not client rendering. The completed HU-AI-03C.4B evaluation did not record latency. |
| Response-contract version | External responses | `1.0.0` for the language-neutral assistance contract |
| Validation result and failure category | External responses | Pass, fail, or not applicable, plus the machine-readable failure id. Not a measure of truth. |
| Reserved expenditure | Evaluation runs and later budget guards | A pre-request reservation. Not an invoice and not the token estimate. |
| Privacy rejections | Logical requests withheld before transport | |
| Response validation failures | External responses | Not a measure of truth |
| Policy and corpus versions | Logical requests | Version strings only |
| Synthetic evaluation | Evaluation runs only | Kept out of participant totals |

Estimated expenditure and verified billing stay on different fields. Google API quota is not a financial budget.

## Privacy, retention, and access

Do not store raw questions, answers, private messages, unpublished drafts, credentials, or account identifiers in analytics documents.

Unique users, when implemented, must be an aggregate count. A storage key may be a one-way hash that cannot be reversed from the admin view. The admin payload returns counts, not hashes that an operator can match to a person.

Country figures, if an Assistant report ever shows them, may use only a country already stored by an authorized existing source such as traffic geography or an explicit participant country field. They must be counts. They must not add precise coordinates, city tracking, or a new IP log.

Retention is a later product decision. The requirement is a bounded period, a documented deletion point, and no use of analytics storage as a transcript archive.

Access is limited to the existing administrator authorization. Configuration and knowledge administration remain separate screens so a reader of costs cannot publish a policy change from the same control.

HU-AI-06A must write totals that survive a restart and can be summed across API instances. This phase does not choose a collection or change a schema.

## Confirmed reusable provider metadata

The completed local evaluation stored these provider fields per external response: input tokens (`promptTokenCount`), candidate output tokens (`candidatesTokenCount`), and thinking tokens (`thoughtsTokenCount`). Future HU-AI-06A records should keep those fields together with transport attempts, retries, model, response-contract version, validation result, validation failure category, policy version, corpus version, estimated expenditure, and reserved expenditure.

Estimated expenditure is token totals multiplied by the recorded price version. Reserved expenditure is the pre-request ceiling held before usage arrives. Neither figure is a verified invoice. Absent usage stays unknown rather than zero.

Server-side response latency is required and was not present in that evaluation file.

Synthetic evaluation records stay outside participant statistics. The Admin → Views → AI Assistant surface may summarize an evaluation run, but it must not mix those synthetic questions or responses into participant totals. Do not store participant questions, private messages, unpublished drafts, credentials, or raw model responses in operational telemetry.
