# Bounded Gemini UI preparation pilot

Localization Center can offer **Prepare with Gemini** only for discovery-classified gaps in active, published catalogs. It never schedules a replacement, a blocked activation, or historical evidence work. The offer binds the exact source, locale, missing path, published pack revision, packaged evidence, glossary context, model, price basis, ceilings, and approval expiry. Status checks do not authorize execution or call a provider.

Preparation takes up to three keys across two sequential locale batches, with at most one missing-key recovery request per batch and four generation attempts total. Mongo uses a single revision-CAS ledger for the lease, exact scope, reservations, attempt evidence, and output cache. In the paid design, each attempt reserves its worst-case allowance before the count. The ledger records the request digest and count evidence before a second CAS reserves generation. A count-only interruption cannot have incurred generation charges; an unacknowledged paid generation reservation is potentially billed. Neither is automatically resent. The main ledger retains up to 128 runs and then stops offering new work without deleting deduplication evidence.

The existing WEB_UI translator restores protected ICU syntax, rich text and placeholders, using the locale-specific published terminology context. Validated output is reused only for the exact current English string and missing key. It is an unsigned candidate; separate administrator review and **Synchronize all languages** still use the existing receipt and atomic publisher. Reserved allowance, provider-reported token usage, and actual billing are distinct; absent provider usage is never reported as zero, and actual billing is unknown.

## Token and pricing gate

The Gemini Developer API `v1beta` [REST discovery document](https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta) accepts `countTokens` with a nested `generateContentRequest`. The adapter wraps the exact immutable generation body, including model, system instructions, locale, source, glossary and UI instructions, native response schema, and generation settings. It uses the same body for generation. Both requests go through the localization provider governor once per dispatch. Admission may wait for pacing; transport requests are never retried. The generation body requests one candidate, `MINIMAL` thinking and `maxOutputTokens: 2048`; this [caps output and thoughts together](https://ai.google.dev/gemini-api/docs/thinking). `MINIMAL` does not mean zero thinking.

The [billing FAQ](https://ai.google.dev/gemini-api/docs/billing) and [Google Developer Forum clarification](https://discuss.ai.google.dev/t/gemini-api-counttokens/188451) describe counting as unbilled. The same clarification states that the native response schema is not included in the count, and Google [does not guarantee an upper bound](https://discuss.ai.google.dev/t/gemini-api-question-about-structured-request-token-limits/205307) for server-added framing. The paid adapter therefore requires a versioned, independently justified bound on **all** omitted input for the exact body. It rejects generation unless `counted input + omitted-input upper bound <= 8,000`. Mock bounds verify enforcement; they are not evidence about Gemini. An empirical margin, plain character estimate, or usage reported after generation does not establish a hard cap. No such bound is available for this request, so the paid resolver remains disabled for both counting and generation. Credentials alone cannot enable it.

The [model card](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite) and [official pricing](https://ai.google.dev/gemini-api/docs/pricing) checked on 2026-12-24 list standard Gemini Developer API paid text rates of USD 0.30 per million input tokens and USD 2.50 per million generated tokens, including thoughts. [Implicit caching](https://ai.google.dev/gemini-api/docs/caching) can discount input on this model without storage fees or write surcharges; the allowance assumes no discount. The local price verification expires at 2027-01-01 00:00 UTC; this is a recheck deadline, not a Google rate guarantee. Consent binds the exact model, price, price deadline, counting policy, scope and allowances. An updated price or accounting version requires fresh consent. Provider usage is not a billing receipt.

## Isolated Free Tier pilot (prepared, not authorized to run)

The [model card and pricing](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite) list `gemini-3.5-flash-lite` text input and output as free for eligible projects. Availability and quota still need to be checked on the actual project. The local command cannot determine a project's billing status from its key: the execution flag attests that the operator verified it separately. The production resolver remains disabled.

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

## Conditional paid pilot (still disabled)

1. Use a disposable API and MongoDB deployment, with isolated catalogs, baseline, governor, ledger and admin identity. Use a non-Production Gemini Developer API project/key (`GEMINI_API_KEY` from its secret store), `TRANSLATION_PROVIDER=gemini`, and `TRANSLATION_GEMINI_MODEL=gemini-3.5-flash-lite`. Disable background translation workers and do not connect to Production. No new environment variable or migration is required.
2. Seed only these gaps in the isolated fixtures: Spanish `navigation.pilotPlain` (`Open list`), Spanish `navigation.pilotPlaceholder` (`Open {page}`), and Arabic `navigation.pilotPlural` (`{count, plural, one {One result} other {# results}}`). Keep both locales active with published catalogs and preserve an unrelated manual translation in each. Process the two locale batches sequentially.
3. Before authorizing dispatch, obtain a defensible omitted-input bound for the exact structured requests and recheck Standard rates. The current authorized outbound limit is zero. The proposed future limit is **eight requests**: at most four unbilled `countTokens` calls and four `generateContent` calls, including any missing-key recovery. The paid ceiling is **32,000 input + 8,192 output/thinking tokens**. At the verified rates the modeled maximum is **$0.00752 per generation, $0.03008 per run**, below the absolute **$0.05 USD** limit. No tools, grounding, explicit caching or paid storage are part of the pilot. Do not substitute models.
4. Expect three unsigned drafts with intact placeholders and valid ICU structure, unchanged published catalogs and manual values, and separate count, reservation, usage and billing evidence. Stop on any missing or oversized token bound, changed price/model/scope, exhausted allowance, invalid structured response, unresolved cooldown, expiry, or uncertain generation outcome. Only explicitly omitted keys in a valid response may use the single reserved recovery per locale; do not resend failed or interrupted requests. Do not approve or publish the drafts as part of this pilot.
