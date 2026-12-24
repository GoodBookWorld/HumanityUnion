# Bounded Gemini UI preparation pilot

Localization Center can offer **Prepare with Gemini** only for discovery-classified gaps in active, published catalogs. It never schedules a replacement, a blocked activation, or historical evidence work. The offer binds the exact source, locale, missing path, published pack revision, packaged evidence, glossary context, model, price basis, ceilings, and approval expiry. Status checks do not authorize execution or call a provider.

Preparation takes up to three keys across two sequential locale batches, with at most one missing-key recovery request per batch and four generation attempts total. Mongo uses a single revision-CAS ledger for the lease, exact scope, reservations, attempt evidence, and output cache. Each paid-mode attempt reserves its policy allowance before the count. The ledger records the request digest and count evidence before a second CAS reserves generation. A count-only interruption cannot have incurred generation charges; an unacknowledged paid generation reservation is potentially billed. Neither is automatically resent. The main ledger retains up to 128 runs and then stops offering new work without deleting deduplication evidence.

The existing WEB_UI translator restores protected ICU syntax, rich text and placeholders, using the locale-specific published terminology context. Validated output is reused only for the exact current English string and missing key. It is an unsigned candidate; separate administrator review and **Synchronize all languages** still use the existing receipt and atomic publisher. Reserved allowance, provider-reported token usage, and actual billing are distinct; absent provider usage is never reported as zero, and actual billing is unknown.

## Strict token and pricing gate

The Gemini Developer API `v1beta` [REST discovery document](https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta) accepts `countTokens` with a nested `generateContentRequest`. The adapter wraps the exact immutable generation body, including model, system instructions, locale, source, glossary and UI instructions, native response schema, and generation settings. It uses the same body for generation. Both requests go through the localization provider governor once per dispatch. Admission may wait for pacing; transport requests are never retried. The generation body requests one candidate, `MINIMAL` thinking and `maxOutputTokens: 2048`; this [caps output and thoughts together](https://ai.google.dev/gemini-api/docs/thinking). `MINIMAL` does not mean zero thinking.

The [billing FAQ](https://ai.google.dev/gemini-api/docs/billing) and [Google Developer Forum clarification](https://discuss.ai.google.dev/t/gemini-api-counttokens/188451) describe counting as unbilled. The same clarification states that the native response schema is not included in the count, and Google [does not guarantee an upper bound](https://discuss.ai.google.dev/t/gemini-api-question-about-structured-request-token-limits/205307) for server-added framing. The strict paid adapter therefore requires a versioned, independently justified bound on **all** omitted input for the exact body. It rejects generation unless `counted input + omitted-input upper bound <= 8,000`. Mock bounds verify enforcement; they are not evidence about Gemini. An empirical margin, plain character estimate, or usage reported after generation does not establish a hard cap. No such bound is available for this request, so strict live counting and generation remain disabled. Credentials alone cannot enable either mode.

The [model card](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite) and [official pricing](https://ai.google.dev/gemini-api/docs/pricing) checked on 2026-12-24 list standard Gemini Developer API paid text rates of USD 0.30 per million input tokens and USD 2.50 per million generated tokens, including thoughts. [Implicit caching](https://ai.google.dev/gemini-api/docs/caching) can discount input on this model without storage fees or write surcharges; the allowance assumes no discount. The local price verification expires at 2027-01-01 00:00 UTC; this is a recheck deadline, not a Google rate guarantee. Consent binds the exact model, price, price deadline, counting policy, scope and allowances. An updated price or accounting version requires fresh consent. Provider usage is not a billing receipt.

## Isolated Free Tier pilot setup (completed; do not replay)

The [model card and pricing](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite) list `gemini-3.5-flash-lite` text input and output as free for eligible projects. Availability and quota still need to be checked on the actual project. The local command cannot determine a project's billing status from its key: the execution flag attests that the operator verified it separately. This pilot does not use or enable the production resolver.

1. In Google AI Studio, create a **new** project and verify it is on Free Tier, has **no linked Cloud Billing account**, and has available Free Tier quota for `gemini-3.5-flash-lite`. Create a key for that project only. Do not select **Set up billing**, reuse an application key, or enable any paid fallback. If the project or model is unavailable on Free Tier, stop and report that limitation. Only synthetic strings and shipped terminology are sent; Free Tier data can be used to improve Google's products.
2. Use a disposable local MongoDB instance, bound to loopback on a non-default port. For example, with Docker:

   ```sh
   docker run -d --name hu-gemini-free-mongo \
     -p 127.0.0.1:27028:27017 \
     -v hu-gemini-free-pilot-data:/data/db mongo:8
   ```

   Keep that volume through restarts and failures; it holds the durable reservation and prevents another pilot run. The script starts no API listener or background workers. It ignores inherited application endpoints and uses only `127.0.0.1` with a direct MongoDB connection to `hu_test_web_ui_gemini_free_pilot`. Set `HU_GEMINI_FREE_PILOT_MONGO_PORT` only if you chose a different dedicated port.
3. From the repository root, `node --import tsx apps/api/scripts/pilot-web-ui-gemini-free-tier.ts` previews the fixture paths and attempt limit without a key, database connection, or Gemini request. **Only after the owner confirms the isolated configuration and explicitly authorizes live requests**, run the following in a local Bash or Zsh terminal. Paste the isolated key at the hidden prompt, never in chat, the command line, or an application `.env`:

   ```sh
   (
     printf 'Isolated Free Tier Gemini API key: '
     IFS= read -rs HU_GEMINI_FREE_PILOT_API_KEY || exit 1
     printf '\n'
     export HU_GEMINI_FREE_PILOT_API_KEY
     node --import tsx apps/api/scripts/pilot-web-ui-gemini-free-tier.ts --run-confirmed-free-tier
   )
   ```

The command reuses runtime discovery, the WEB_UI span translator and shipped glossary, the provider governor, durable reservations, and the unsigned review format. The generation body asks for JSON and uses the existing prompt contract for exact keys and span counts. It omits native `responseSchema`, does not call `countTokens`, and records the digest of the exact one-use generation body before dispatch. One candidate, `MINIMAL` thinking, and the existing 2,048 combined output/thinking cap apply. The two batches are sequential, with at most four generation requests including recovery for omitted keys. Any existing pilot ledger stops new dispatches even after failure or interruption. Do not replace the database to retry a failed pilot.

The result reports per-attempt provider-observed usage separately from the **$0 estimated Gemini charge on the attested Free Tier**. Missing usage stays unknown. No billing receipt is inferred, and observed usage is not a pre-dispatch token bound or validation of the proposed paid $0.05 ceiling. Output is unsigned review evidence only. No approval or catalog publication is performed.

## Live Free Tier verification — 2026-12-24

The owner ran `gemini-3.5-flash-lite` on the isolated Free Tier project. A read-only majority read of the loopback MongoDB ledger confirmed a completed run, two responded generation reservations with request digests, no token-counting entries, and three persisted drafts. The only collections were the preparation ledger and the provider governor; no approval receipts or published catalog records existed. The isolated MongoDB instance was stopped cleanly with its data retained. The run was not replayed.

- Arabic: `navigation.pilotPlural` — `"{count, plural, one {One result} other {# results}}"` → `"{count, plural, one {نتيجة واحدة} other {# نتائج}}"`.
- Spanish: `navigation.pilotPlain` — `"Open list"` → `"Abrir lista"`; `navigation.pilotPlaceholder` — `"Open {page}"` → `"Abrir {page}"`. The owner accepted both Spanish translations.
- Observed input/output tokens were 984/13 for Arabic and 1,035/19 for Spanish: 2,019 input and 32 output total. Thinking-token usage was unknown for both. The owner reported no provider errors. Estimated Free Tier charge was USD 0; actual billing was not independently verified. These observations do not establish an input ceiling or a paid-use cost bound.

### Plurals: structural checks and linguistic review

The WEB_UI translator restores the original English ICU branch skeleton, so this generated Arabic draft keeps `one` and `other`. The separate review validator allows compatible named categories such as `two`, `few`, and `many`, while protecting the argument, plural kind, offset, explicit numeric selectors, and the existing placeholder/markup contract. A local `next-intl` render confirmed that `2` (`two`) renders `2 نتائج` and `11` (`many`) renders `11 نتائج` through `other`. That is valid ICU fallback, not proof of idiomatic Arabic. The draft stays unsigned.

Use the existing exact-value semantic review. For plural messages, have a reviewer fluent in the target locale render representative counts and withhold approval when fallback wording is unnatural. Supply corrected wording through the existing catalog/review path. A short admin-only review hint for generated ICU plurals is sufficient; do not automatically add branches or require every locale category when `other` is appropriate.

## Production estimated allowance — implemented, off by default

**Keep this mode off if USD 0.05 must be a hard billing ceiling.** Gemini Developer API does not expose a caller-settable full-input cap. Even a schema-free request submitted unchanged to `countTokens` has no documented upper bound on billed input. Unknown thinking usage and delayed project spend reporting also cannot certify an invoice. The live Free Tier run verifies the translation path, not financial enforcement.

This mode uses the existing Localization Center flow and Gemini transport:

1. Offer only genuinely missing public/participant UI strings in active, unblocked locales. Bind consent to the exact candidate group, model, pricing and expiry. The administrator must affirm estimated-allowance terms; a token by itself is insufficient. At the verified Standard rates, a counted-input threshold of 8,000 and a cap of 2,048 combined generated/thinking tokens model USD 0.00752 per generation, or USD 0.03008 across four. USD 0.05 is a ceiling on modeled reservations only, not a provider charge cap.
2. Keep the tested schema-free text request, one candidate, and sequential locale batches. After consent, permit at most four generation requests including recovery and one unbilled count per exact body (at most eight requests total). Recovery can request an omitted subset but cannot resend an identical body. Reserve each attempt durably and stop before generation on missing count, stale pricing/consent, excessive counted input, or exhausted modeled allowance. Do not retry an uncertain dispatch or automatically request a higher allowance. If reported input exceeds the threshold or reported generation usage exceeds the cap, stop further work and do not accept that response; this post-dispatch check cannot undo any charges.
3. Keep provider-reported usage, estimated cost, and actual billing separate. Reuse an existing valid output for the same live gap and exact source; do not reschedule completed or uncertain work. Keep unsigned evidence, exact-value approval, and publication as separate steps. No changes to activation or historical evidence handling are needed.

Before Production enablement, release both API and WEB from the same commit, reverify the pricing and deployed model, and get explicit owner authorization to accept the residual billing risk. The owner opts in on the **API only** with `WEB_UI_GEMINI_PREPARATION_MODE=estimated-allowance`, `TRANSLATION_PROVIDER=gemini`, and explicit `TRANSLATION_GEMINI_MODEL=gemini-3.5-flash-lite`. Reuse the existing Production `GEMINI_API_KEY` from its secret store; no WEB variable, new database, manual migration, or key rotation is required. Unset the mode to disable new dispatches; this does not reverse an in-flight call or clear reservations. Strict paid mode is unchanged.

### Refresh verified pricing without a deploy

On first Production startup, the API can install the existing `gemini-3.5-flash-lite` baseline in MongoDB: USD 0.30 input and USD 2.50 combined output and thinking per million tokens, verified 2026-12-24 and expiring 2027-01-01 at 00:00 UTC. Startup does not extend an expired baseline or overwrite a stored policy. Once an operator has saved pricing, startup does not reinstall the baseline if the policy goes missing.

1. Check the [official pricing](https://ai.google.dev/gemini-api/docs/pricing) or the [model card](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite) for standard Gemini Developer API text pricing for the listed model.
2. In **Localization Center → Advanced localization settings → Load Gemini pricing**, enter both rates in USD per million tokens, the official source, the date you verified it, and the next verification deadline (expires at 00:00 UTC). Renewing an expired policy requires a newer verification date. Confirm verification and save.
3. This saves the versioned policy and its before/after record in **Admin Audit** in the same MongoDB transaction. If a concurrent administrator saves first, reload before editing again. Saving does not enable generation, call Gemini, or modify catalogs. Old offers and consent are invalid; check synchronization status and approve a fresh offer if eligible work exists.

Expired, missing, invalid, or unreadable pricing blocks new preparation dispatches without removing prepared drafts. In-progress attempts recheck pricing before both counting and generation. A change does not cancel requests that have already started or clear their reservations. If pricing increases enough that the offered scope cannot fit the modeled USD 0.05 allowance, no offer is issued for that scope. The estimate remains distinct from actual billing.

## Strict paid pilot plan (still disabled)

1. Use a disposable API and MongoDB deployment, with isolated catalogs, baseline, governor, ledger and admin identity. Use a non-Production Gemini Developer API project/key (`GEMINI_API_KEY` from its secret store), `TRANSLATION_PROVIDER=gemini`, and `TRANSLATION_GEMINI_MODEL=gemini-3.5-flash-lite`. Disable background translation workers and do not connect to Production. No new environment variable or migration is required.
2. Seed only these gaps in the isolated fixtures: Spanish `navigation.pilotPlain` (`Open list`), Spanish `navigation.pilotPlaceholder` (`Open {page}`), and Arabic `navigation.pilotPlural` (`{count, plural, one {One result} other {# results}}`). Keep both locales active with published catalogs and preserve an unrelated manual translation in each. Process the two locale batches sequentially.
3. Before authorizing dispatch, obtain a defensible omitted-input bound for the exact structured requests and recheck Standard rates. The current authorized outbound limit is zero. The proposed future limit is **eight requests**: at most four unbilled `countTokens` calls and four `generateContent` calls, including any missing-key recovery. This plan needs an enforceable ceiling of **32,000 input + 8,192 output/thinking tokens**. With that ceiling and the verified rates, the modeled maximum is **$0.00752 per generation, $0.03008 per run**, below the absolute **$0.05 USD** limit. No tools, grounding, explicit caching or paid storage are part of the pilot. Do not substitute models.
4. Expect three unsigned drafts with intact placeholders and valid ICU structure, unchanged published catalogs and manual values, and separate count, reservation, usage and billing evidence. Stop on any missing or oversized token bound, changed price/model/scope, exhausted allowance, invalid structured response, unresolved cooldown, expiry, or uncertain generation outcome. Only explicitly omitted keys in a valid response may use the single reserved recovery per locale; do not resend failed or interrupted requests. Do not approve or publish the drafts as part of this pilot.
