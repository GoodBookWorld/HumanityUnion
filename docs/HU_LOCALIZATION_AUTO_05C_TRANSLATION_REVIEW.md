# HU-LOCALIZATION-AUTO-05C: translation candidate review

This is an unsigned owner review. The [candidate manifest](../apps/api/assets/web-ui-translation-review-candidates.json) contains 153 brand-slot confirmations and 18 reading-language candidates across nine locales (six confirmations and twelve replacements). `confirm` means the proposed target is identical to the captured published target. Neither a candidate nor this report records an owner decision. No Production catalog or source fingerprint was changed.

## Evidence and scope

- Compared the authorized 05B capture with the WEB and API-packaged English catalogs at `e0fa9e828a754aaa982bbc2b9d1298bfda823303`. The two English catalogs match exactly, and their source revision `b6b515c2748a61c7700351d6860695fecf8ad84d367e24155b6e4de1715a7c6b` matches the capture. Captured target revisions: `ar` 22, `es` 22, `pt` 23.
- Each locale has the same 53 stale paths. All 159 captured stale fingerprints reproduce from the exact English strings at `09ff48c867c4a39c90c28699a5b485983488e1f5`. The other 595 unverified paths per locale are out of scope.
- For 51 of those paths, replacing the literal `Humanity Union` with `{siteName}` reproduces current English exactly, including all other words, punctuation, and markup. The other two paths are substantive copy changes. The JSON carries the exact current English, historical English, captured live target, and proposed target for each locale/path; runtime computes fingerprints and validates candidates separately.

## Brand-only batch: 51 paths × 3 locales

Use the complete [`brand-site-name` batch](../apps/api/assets/web-ui-translation-review-candidates.json) as the consolidated review list. In every one of its 153 entries, the proposed target is unchanged from the capture, matches the locale's API-packaged string, and already contains the required `{siteName}` argument. The text was reviewed in context for the source delta: the English change introduces no new instruction, claim, or disclaimer. Approval would confirm freshness for the literal-name-to-placeholder change only, not certify overall linguistic quality. The existing batch, including all 153 entries, is unchanged.

- **Arabic (`ar`):** Most constructs qualify the name with `منصة` (“platform”), or use it as the second part of a phrase such as `تطبيق {siteName}` (“{siteName} app”) and `مساعد {siteName}` (“{siteName} Assistant”). Bare mentions in install instructions do not require inflecting the brand. `اتحاد الإنسانية` fits these forms. A Latin fallback such as `Humanity Union` still merits visual review in RTL, especially next to punctuation and inside emphasis. `غرض` (“item”) in badge notifications is generic but the shipped/delivered entries describe the item rather than the request.
- **Spanish (`es`):** Forms such as `de la {siteName}`, `en la {siteName}`, and `La {siteName}` work when the inserted name is a feminine proper noun supplied without its own article (for example, `Unión de la Humanidad`). The English fallback `Humanity Union` can sound awkward with an explicit `la`, and an article-bearing configured brand could duplicate the article. The catalog mixes `tú` and `usted` across surfaces. The shipped and delivered badge notifications also describe the *solicitud* (request) as shipped/delivered rather than the physical item; `initiativeExperience.author.archive.document.disclaimer` says “official record” without an explicit equivalent of “governmental.” These are existing wording issues, not changes caused by `{siteName}`.
- **Portuguese (`pt`):** Forms such as `na plataforma {siteName}` and `da plataforma {siteName}` contract the article with the common noun, leaving the brand unchanged. They work with `União da Humanidade` and `Humanity Union`. Bare names in install instructions also work. The existing catalog leans European Portuguese in address and phrasing (`Aceda`, `o seu`, `expedido`) but includes Brazilian vocabulary (`senha`, `aplicativo`, `tela inicial`); the batch preserves that mix. Shipped/delivered badge messages correctly describe the item.

Consumer checks included auth, Preferences, publication controls, PWA install/search, public initiative and archive surfaces, the membership FAQ, and dynamic badge notifications. The volunteer page passes both `siteName` and the `<platform>` rich-text renderer to its three affected strings. All three locales retain the tag, but move which words it emphasizes compared with English. The order and placement are grammatical in the localized sentences; the result need not emphasize the exact same phrase. The resolved brand is supplied independently of the message catalog, so the capture does not establish which name users currently see or how it wraps on screen.

## Reading-language source correction: two paths × nine locales

The previous six proposals assumed comments always display in their original language. They are superseded by `reading-language-source-correction` and `reading-language-source-correction-followup`. The manifest contains the former English, corrected English, exact published target, and proposed target for all 18 scoped operations.

**`preferences.language.preferredReadingHelp`**: “Choose your preferred reading language. This sets the interface language. When available, content translations may also be shown in that language. Original participant content is preserved.”

The signed-in [`PreferencesWorkspace`](../apps/web/src/features/preferences/components/PreferencesWorkspace.tsx) uses a single control. Saving writes `readingLanguages[0]` and `interfaceLanguage` together. The former takes precedence for presentation; the latter is an aligned fallback, not an independent choice in this flow. Available translations may be shown on eligible surfaces, not generated on demand by the setting. The interface catalog is separate from participant content.

**`initiativeExperience.collaboration.discussion.originalLanguageNote`**: “Comments may be displayed in your preferred reading language when a translation is available. The original text is always preserved.”

[`PublicDiscussionPanel`](../apps/web/src/features/public-initiative-experience/components/PublicDiscussionPanel.tsx) renders the note above nonempty filtered comment lists. The comment body uses [`ordinary-reading ownership`](../apps/web/src/features/language/ordinary-reading-ownership.ts) and [`useHuPersistedOrdinaryFields`](../apps/web/src/features/language/use-hu-persisted-ordinary-fields.ts) in both ordinary Web and installed PWA. An eligible reader can see a complete, current persisted translation. Otherwise the canonical body is shown. Display does not replace the authored original.

### Exact published evidence and disposition

The read-only Admin export returned both scoped values for every locale. Revisions at capture: `ar` 22, `de` 23, `es` 22, `fr` 23, `he` 22, `ka` 21, `pt` 23, `uk` 28, `zh-Hant` 22. These revisions identify the observed packs, not semantic approval. Candidate eligibility is checked again against current source and published wording.

- Replace all nine Preferences descriptions. Each now describes the reading preference, the interface effect, optional translated display, and preservation of original content. The wording retains existing locale terms such as German *Lesesprache*, Hebrew *שפת הקריאה*, and Georgian *საკითხავი ენა*, as well as formal Spanish Preferences and European Portuguese usage.
- Replace discussion notices in Arabic, Ukrainian, and Traditional Chinese. Arabic retains the conditional meaning and corrects the typo in its published preservation statement. Ukrainian and Traditional Chinese replace promises of original-language-only display with conditional display of available translations.
- Confirm discussion notices in German, Spanish, French, Hebrew, Georgian, and Portuguese as they already convey the corrected source meaning. Their values remain byte-for-byte unchanged in both the packaged and proposed published wording.
- No inserts. Overall: 159 confirmations (153 brand, six reading-language) and 12 replacements. None of the batches is approved here. The other 1,785 unverified values are out of scope.

The read-only Production planner reported completed activation for Arabic, Spanish, and Portuguese, and `running` for the other six locales. An unresolved activation blocks review and publication for that locale; a blocked entry also prevents approval of its whole batch. The three completed locales therefore have a group with two confirmations and four replacements. The other six have a separate group with four confirmations and eight replacements; it cannot be approved while any of those activation blockers remain. These statuses are point-in-time observations. No activation was started or resumed.

The discovery CLI used the exact pre-change Git baseline and a projection of the two published leaves per locale. `previousSource` describes that Git diff; it does not assert which fingerprint is stored on the deployed pack. Local catalog changes do not update a published override. After a separately authorized deployment and review, the administrator must explicitly approve the exact group, then separately run synchronization. If the source or a target has changed, refresh the evidence instead of overwriting newer wording.

## Future releases

1. Make catalog changes in WEB and use `pnpm --filter @hu/api sync:packaged-web-ui-catalogs`. Run `pnpm check:web-ui-catalog-parity`; matching files are release validation, not translation approval.
2. Obtain the published Admin exports for the affected locales. Compare against the exact pre-change catalog commit:

   ```sh
   node --import tsx scripts/discover-web-ui-translation-review.ts \
     --base <full-pre-change-commit> --id <unique-review-id> --title "Review title" \
     --published ar-published.json --published es-published.json
   ```

   The command prints unsigned candidates for changed source or target paths, and sends skipped-path diagnostics to stderr. Review the output and add its batches to `apps/api/assets/web-ui-translation-review-candidates.json`. An optional `reviewNote` travels with the group and is covered by approval. Manually prepared candidates (such as proposed wording not yet in the package) use the same schema; no application change is needed. Retire completed batches from the active asset before proposing the same locale and key in a new batch. Keep the historical Git record.
3. In Localization Center, expand the review group and check the exact wording and source. Approve only when the entire group is ready. This records the administrator, approval time, and versioned evidence digest. It does not publish or mark anything current.
4. **Synchronize all languages** rechecks the approved artifact, current English, exact expected published wording, and catalog revision. It uses the existing per-locale atomic selected-key update for inserts, confirmations, and approved replacements. Confirmation advances the revision and changes the source stamp, not the target text. Applied operations are recorded in that same write, so a later manual edit cannot replay an old approval even if it restores the original wording. A stale/conflicting candidate needs a new review; unrelated published values and unstamped keys are not rewritten.

The already-approved 03B insert-only evidence remains supported. The generic review path adds no translation calls and does not attest cross-deployment parity; the release gate still validates WEB/API artifact inputs.
