# Humanity Union Assistant — Project Closure

Status: accepted for Production closure pending owner approval of this record.

Final Production release: `d09a91eebd8130c593c4d2839f0c2986ce184e95`

This document records the completed scope, the Production evidence, and the maintenance rules. It does not replace the canonical policy or the knowledge procedure.

| Subject | Canonical document |
| --- | --- |
| Intelligence Policy 1.0.0 | `docs/HUMANITY_UNION_INTELLIGENCE_POLICY.md` |
| Knowledge catalog and future synchronization | `docs/ASSISTANT_KNOWLEDGE_SYNCHRONIZATION.md` |
| Original analytics requirements | `docs/ASSISTANT_ANALYTICS_REQUIREMENTS.md` |
| Initiative Lifecycle behavior | `docs/INITIATIVE_LIFECYCLE.md` |
| Workspace intelligence | `docs/WORKSPACE_INTELLIGENCE_ENGINE.md` |

The synchronization document still contains phase notes from before publication: anonymous Assistant API access described as disabled, multilingual native answers described as future work, and Admin analytics described as not implemented. Those three statements are superseded by this closure. The synchronization procedure itself remains in force.

## 1. Architecture and functional scope

The Assistant is one product with two audiences.

- Universal Assistant: public pages, native platform knowledge, and educational answers. Anonymous callers receive `explain` and `answer_question` only.
- Contextual Assistant: a signed-in Participant on Workspace, Blog authoring, or an Initiative Lifecycle authoring surface. Suggestions stay under author control.

Native knowledge is the authority for platform facts. The corpus version is `hu-platform-knowledge-1.3.1`. Authoritative facts carry a statement digest. The server renders the canonical statement. An external model is not the source of a platform fact.

Routing chooses native knowledge, clarification, a knowledge gap, a restricted response, grounded supplementary assistance, general supplementary assistance, or an existing generative authoring operation. A sufficient native answer returns before a provider call. Restricted requests, including credentials, private messages, and role spoofing, do not call a provider.

Gemini is the configured Production provider. It is used for:

- Grounded supplementary intelligence, bounded to the relevant modules and Intelligence Policy 1.0.0.
- General intelligence, without platform-knowledge invention.
- Authorized Blog and Initiative authoring, including SEO title, description, keywords, and social preview. The Assistant never publishes.

Authoring suggestions require the author to Apply, Replace, or Dismiss. Nothing is auto-applied or auto-published.

Runtime response contract `1.1.0` is the live external-assistance contract. Historical evaluation replay may still read contract `1.0.0`. Contract `1.0.0` is not a runtime fallback.

## 2. Production release

Production API and Production WEB are live on `d09a91eebd8130c593c4d2839f0c2986ce184e95`.

Verified Production behavior:

- API health is healthy, alive, and ready.
- WEB health is healthy.
- The public homepage returns HTTP 200 with the title Humanity Union.
- Anonymous Home and Regional Development Program sessions return `providerId: gemini`, `providerReady: false`, guest role, and no Apply permission. Workspace without a session returns 401.
- The owner confirmed an authenticated session with `providerId: gemini` and `providerReady: true`.

`providerReady: false` for an anonymous session is intentional. The session context forces that value before it checks the provider key, and anonymous requests cannot invoke Gemini. Authenticated `providerReady: true` is the evidence that the Production key is configured. The key itself is not recorded here.

Public health responses do not include the Git commit. The release SHA above is the commit the owner deployed and the commit this closure was prepared against.

## 3. Localization acceptance

Nine non-English locales are published. Each catalog has 6,861 leaves. Public, Participant, and Full data readiness are Yes. Knowledge classification is Current 763, Missing 0, Stale 0.

| Locale | Published revision | Fingerprint evidence |
| --- | ---: | --- |
| uk | 19 | Downloaded published catalog, verified in this closure |
| ar | 14 | Downloaded published catalog, verified against the live pack |
| he | 14 | Downloaded published catalog, verified against the live pack |
| de | 15 | Downloaded published catalog, verified against the live pack |
| es | 14 | Downloaded published catalog, verified against the live pack |
| fr | 15 | Downloaded published catalog, verified against the live pack |
| pt | 15 | Downloaded published catalog, verified against the live pack |
| ka | 13 | Downloaded published catalog, verified against the live pack |
| zh-Hant | 14 | Downloaded published catalog, verified against the live pack |

For every locale, all 944 Assistant publication keys match the approved packaged values, and their stored source fingerprints match the current English-source contract. Spanish revision 14 also contains the approved structural correction:

`initiativeExperience.author.sidebar.advisories.decisionSession.clarityQuestionUnclear`

`La pregunta de decisión debe ser una pregunta cívica clara y neutral, con respuesta de sí o no o con varias opciones de respuesta.`

Its fingerprint matches the current English sentence.

Ukrainian revision 19 contains the six canonical knowledge corrections. Compared with the retained live revision 19 payload captured during the preceding audit, the downloaded revision 19 messages are identical. While the revision 18 download was still on disk, that same live payload differed from revision 18 in exactly those six keys. Every other value was unchanged.

German, French, and Portuguese match all 6,861 packaged release values. The other locales keep earlier published wording outside the 944 Assistant keys. Those unrelated values match their pre-publication snapshots. Selected publication preserved them on purpose.

A published knowledge sentence is used only when its stored fingerprint matches the current English source. A missing or stale fingerprint falls back to canonical English. Arabic and Hebrew resolve as right-to-left. The other published locales resolve as left-to-right.

## 4. Operational configuration

Do not store provider credentials in the repository, in this document, or in Admin screens.

Production provider mode is Gemini. The process reads `LIFECYCLE_AI_PROVIDER=gemini` and `GEMINI_API_KEY`. The default authoring model in code is `gemini-2.0-flash` through `LIFECYCLE_AI_GEMINI_MODEL`. Production may set a different model id. This closure does not record the live model id.

Code defaults, which Production environment values may override:

| Control | Default |
| --- | ---: |
| Request timeout | 25 seconds |
| Max output tokens | 2,048 |
| Provider retries | 2 |
| Max prompt characters | 24,000 |
| Conversation history | 8 turns, 800 characters each |
| Draft excerpt | 4,000 characters |
| Source context | 6,000 characters |
| Assistant requests | 10 per minute, 200 per day |
| Duplicate window | 4 seconds |
| Shared external attempts | 500 per UTC day |
| Shared external estimated ceiling | USD 2 per UTC day |
| External attempts per participant | 30 per UTC day |
| Anonymous Assistant requests | 2,000 per UTC day |

The anonymous limit does not enable anonymous Gemini.

Supplementary grounded and general assistance stays off unless `LIFECYCLE_AI_ESCALATION` is `on`, `true`, or `1`. The default is off. Enabling it does not change translation and does not change `LIFECYCLE_AI_PROVIDER`. Supplementary calls use `LIFECYCLE_AI_ESCALATION_MODEL`, default `gemini-3.5-flash-lite`, and the same provider key. Their separate counters default to 20 attempts per participant per UTC day and 100 attempts per UTC day. Grounded questions are limited to 1,200 characters and general questions to 1,500. Oversized text is withheld. This closure does not record whether the Production escalation switch is on.

The shared estimated ceiling is not an invoice and not a Gemini token count. Reported provider usage is stored when the provider returns it. Translation spend is accounted separately from Assistant spend even when both use the same key.

## 5. Publication and maintenance

English in `apps/web/src/features/i18n/messages/en.json` is the canonical catalog. The matching file in `apps/api/assets/packaged-web-ui-catalogs/` must be byte-identical. Knowledge sentences in the platform-knowledge modules are the source for `platformKnowledge.` keys. The English catalog follows the module. Do not change a module to match a drifted catalog.

A selected publication copies packaged values, advances the locale revision, and stamps the current English-source fingerprint on the selected keys only. It does not rewrite unrelated values or unrelated fingerprints. A value that copies the current English sentence requires a language-neutral source review. A genuine translation does not.

When a published knowledge fingerprint does not match the module, restore the English catalog from the module, translate that key, and publish only the affected keys. Do not mark the old value current.

After a catalog correction, deploy both Production API and Production WEB from the same commit before publication. The API carries the packaged source. The WEB catalog must match it. Deployment alone does not change a published pack.

Future platform changes that affect what a person can do follow `docs/ASSISTANT_KNOWLEDGE_SYNCHRONIZATION.md`: update the module or record why no knowledge change is required, bump the module revision when its content changes, and bump `PLATFORM_KNOWLEDGE_VERSION` when the schema or a user-visible knowledge correction ships. Then update the English catalog, keep WEB and API catalogs identical, translate the changed keys, and publish those keys with the existing selected-publication mechanism.

## 6. Policy governance

`docs/HUMANITY_UNION_INTELLIGENCE_POLICY.md` version 1.0.0 is the approved policy. The API build packages that file. External assistance sends the full document as the system instruction. Native navigation answers comply without appending the policy essay.

A policy change requires explicit approval, a version increment, review, and regression validation. The Admin interface does not edit this version.

Four layers stay separate: Intelligence Policy, Platform Knowledge Base, Operational Instructions, and Intelligence Validation. Validator acceptance is not proof of factual or ethical correctness.

## 7. Administration

Admin → Diagnostics reads published knowledge localization for an explicit locale: registered keys, current, missing, and stale. Admin → Languages reads Public, Participant, and Full catalog readiness and performs selected publication. Admin → Views → AI Assistant reads usage, cost, and quality counts. It does not edit policy, knowledge, or provider settings.

Analytics must not store question text. Geography from ordinary traffic must not be reused as precise Assistant location tracking.

## 8. Security and privacy

Anonymous callers cannot open Workspace or authoring, cannot Apply a suggestion, and cannot send a draft excerpt. Public knowledge may explain registration, recovery, authorship, and membership. That explanation is not permission to perform the action.

Private drafts, messages, account records, credentials, and administrator procedures stay out of native answers and out of provider prompts. Pattern redaction of emails, phone numbers, credentials, and token-shaped strings does not guarantee complete personal-data detection.

Authorization remains on the server. Visibility labels in the knowledge catalog are not an authorization check.

## 9. Known limitations

- The Ukrainian revision 18 fingerprint map was not retained. The owner downloaded revision 19 over the same file. Unrelated fingerprint bytes therefore cannot be re-compared with revision 18. The value comparison was completed while revision 18 was still present: only the six approved keys changed. Revision 19 has 5,059 stored fingerprints, one more than revision 18, which matches the added membership alias. The six corrected fingerprints match the current contract.
- Public health does not expose the deployed Git SHA.
- This closure did not read the Production escalation switch or the live model id.
- No paid Gemini request was made during final verification. Authenticated provider readiness was confirmed by the owner without sending a question.
- Pre-existing published wording outside the 944 Assistant keys remains in Arabic, Hebrew, Spanish, Georgian, Traditional Chinese, and Ukrainian. Those differences are preserved history, not failed publication.
- Response validation does not prove that an external answer is true.
- The prompt-length heuristic used for cost reservation is not a provider token count.

Accepted baseline test failures from the localization release. They were not treated as release blockers and were not re-run for this closure:

- `public-reader-web-ui-readiness.unit.test.ts`: the required-count case for a locale with no pack.
- `public-web-ui-message-pack-evidence.unit.test.ts`: the staging-route legacy body case.
- `web-ui-message-packs.unit.test.ts`: arbitrary locale with no remote pack falls back.
- `ui-i18n-chrome-parity-pack02d-task03.test.ts`: Language Selector loading and error follow the active locale.

## 10. Maintenance recommendations

Prefer a small correction to the catalog or the knowledge module over a new synchronization system. Keep one publication mechanism, one fingerprint rule, and one policy file.

Before changing a user-facing flow, review the knowledge module. Before publishing, confirm WEB and API catalogs match and the selected keys are the only intended changes. After deploying, publish the selected keys and confirm Diagnostics shows Current 763, Missing 0, Stale 0 for that locale.

Do not activate a locale from a documentation change. Locale activation remains an owner action. Do not widen anonymous access to Gemini, authoring, or private data to make `providerReady` true for guests.
