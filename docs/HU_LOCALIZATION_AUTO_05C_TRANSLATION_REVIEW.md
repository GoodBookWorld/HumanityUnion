# HU-LOCALIZATION-AUTO-05C: translation candidate review

This is a read-only owner review. The [candidate data](../apps/api/assets/web-ui-translation-review-candidates.json) contains 153 unchanged-text confirmations and six proposed replacements for `ar`, `es`, and `pt`. Here, `confirm` means the proposed target is identical to the captured target; it does not record an owner decision. No catalog, publication state, or source fingerprint was changed.

## Evidence and scope

- Compared the authorized 05B capture with the WEB and API-packaged English catalogs at `e0fa9e828a754aaa982bbc2b9d1298bfda823303`. The two English catalogs match exactly, and their source revision `b6b515c2748a61c7700351d6860695fecf8ad84d367e24155b6e4de1715a7c6b` matches the capture. Captured target revisions: `ar` 22, `es` 22, `pt` 23.
- Each locale has the same 53 stale paths. All 159 captured stale fingerprints reproduce from the exact English strings at `09ff48c867c4a39c90c28699a5b485983488e1f5`. The other 595 unverified paths per locale are out of scope.
- For 51 of those paths, replacing the literal `Humanity Union` with `{siteName}` reproduces current English exactly, including all other words, punctuation, and markup. The other two paths are substantive copy changes. The JSON carries the exact current English, historical English, captured live target, and proposed target for each locale/path; runtime computes fingerprints and validates candidates separately.

## Brand-only batch: 51 paths × 3 locales

Use the complete [`brand-site-name` batch](../apps/api/assets/web-ui-translation-review-candidates.json) as the consolidated review list. In every one of its 153 entries, the proposed target is unchanged from the capture, matches the locale's API-packaged string, and already contains the required `{siteName}` argument. The text was reviewed in context for the source delta: the English change introduces no new instruction, claim, or disclaimer. This is not a request to rewrite existing localized copy.

- **Arabic (`ar`):** Most constructs qualify the name with `منصة` (“platform”), or use it as the second part of a phrase such as `تطبيق {siteName}` (“{siteName} app”) and `مساعد {siteName}` (“{siteName} Assistant”). Bare mentions in install instructions do not require inflecting the brand. `اتحاد الإنسانية` fits these forms. A Latin fallback such as `Humanity Union` still merits visual review in RTL, especially next to punctuation and inside emphasis. `غرض` (“item”) in badge notifications is generic but the shipped/delivered entries describe the item rather than the request.
- **Spanish (`es`):** Forms such as `de la {siteName}`, `en la {siteName}`, and `La {siteName}` work when the inserted name is a feminine proper noun supplied without its own article (for example, `Unión de la Humanidad`). The English fallback `Humanity Union` can sound awkward with an explicit `la`, and an article-bearing configured brand could duplicate the article. The catalog mixes `tú` and `usted` across surfaces. The shipped and delivered badge notifications also describe the *solicitud* (request) as shipped/delivered rather than the physical item; `initiativeExperience.author.archive.document.disclaimer` says “official record” without an explicit equivalent of “governmental.” These are existing wording issues, not changes caused by `{siteName}`.
- **Portuguese (`pt`):** Forms such as `na plataforma {siteName}` and `da plataforma {siteName}` contract the article with the common noun, leaving the brand unchanged. They work with `União da Humanidade` and `Humanity Union`. Bare names in install instructions also work. The existing catalog leans European Portuguese in address and phrasing (`Aceda`, `o seu`, `expedido`) but includes Brazilian vocabulary (`senha`, `aplicativo`, `tela inicial`); the batch preserves that mix. Shipped/delivered badge messages correctly describe the item.

Consumer checks included auth, Preferences, publication controls, PWA install/search, public initiative and archive surfaces, the membership FAQ, and dynamic badge notifications. The volunteer page passes both `siteName` and the `<platform>` rich-text renderer to its three affected strings. All three locales retain the tag, but move which words it emphasizes compared with English. The order and placement are grammatical in the localized sentences; the result need not emphasize the exact same phrase. The resolved brand is supplied independently of the message catalog, so the capture does not establish which name users currently see or how it wraps on screen.

## Reading-language batch: two paths × three locales

“Captured live” below means the exact message in the 05B snapshot. The proposed Arabic values are exact copies from the current packaged Arabic catalog; the Spanish and Portuguese values are new review proposals.

### `preferences.language.preferredReadingHelp`

Current English (all three locales): “Select the language for the platform interface. Content written by participants stays in its original language; your browser can translate it if needed.”

- **Arabic (`ar`)**
  - Captured live: حدد اللغة التي تفضل قراءة المنصة بها. للحصول على أفضل تجربة، طابقها مع لغة ترجمة متصفحك.
  - Proposed: اختر لغة واجهة المنصة. يبقى المحتوى الذي يكتبه المشاركون بلغته الأصلية، ويمكن لمتصفحك ترجمته عند الحاجة.
  - Reason: Clarifies that the setting selects the interface language, replaces the advice to match the browser's translation language, and distinguishes participant content from optional browser translation.
- **Spanish (`es`)**
  - Captured live: Seleccione el idioma en el que prefiere leer la plataforma. Para obtener la mejor experiencia, haga que coincida con el idioma de traducción de su navegador.
  - Proposed: Seleccione el idioma de la interfaz de la plataforma. El contenido que escriben los participantes se mantiene en su idioma original; su navegador puede traducirlo si lo necesita.
  - Reason: Keeps the Preferences `usted` register while naming the interface explicitly and making browser translation optional, without asking users to match settings.
- **Portuguese (`pt`)**
  - Captured live: Selecione o idioma em que prefere ler a plataforma. Para a melhor experiência, corresponda-o ao idioma de tradução do seu navegador.
  - Proposed: Selecione o idioma da interface da plataforma. O conteúdo escrito pelos participantes mantém-se no idioma original; o seu navegador pode traduzi-lo, se necessário.
  - Reason: Uses the existing European Portuguese address and phrasing and separates the interface choice from the viewing of participant content.

Active consumer: the signed-in [`/preferences` page](../apps/web/src/app/preferences/page.tsx) mounts [`PreferencesWorkspace`](../apps/web/src/features/preferences/components/PreferencesWorkspace.tsx). The help paragraph is the `aria-describedby` target of the Preferred Reading Language selector. The selection writes both `readingLanguages[0]` and `interfaceLanguage`; the saved choice is also applied to the interface locale. The current English accurately describes the interface effect but does not describe the preference's role in persisted content reading.

### `initiativeExperience.collaboration.discussion.originalLanguageNote`

Current English (all three locales): “Comments are shown in the language they were written in. Your browser can translate them if needed.”

- **Arabic (`ar`)**
  - Captured live: قد تظهر التعليقات بلغة القراءة الخاصة بك عند توفر الترجمة. النص الأصلي محفوط دائماً.
  - Proposed: تُعرض التعليقات باللغة التي كُتبت بها، ويمكن لمتصفحك ترجمتها عند الحاجة.
  - Reason: Uses the exact packaged Arabic phrasing for the current English. It describes original-language display and explicitly names browser translation; it also removes the old sentence containing the typo `محفوط`.
- **Spanish (`es`)**
  - Captured live: Los comentarios pueden aparecer en tu idioma de lectura cuando hay una traducción disponible. El original se conserva siempre.
  - Proposed: Los comentarios se muestran en el idioma en que se escribieron. Tu navegador puede traducirlos si lo necesitas.
  - Reason: Retains the discussion note's `tú` register, distinguishes actual display from merely retaining the original, and identifies the browser as the optional translator.
- **Portuguese (`pt`)**
  - Captured live: Os comentários podem aparecer no seu idioma de leitura quando houver uma tradução disponível. O original é sempre preservado.
  - Proposed: Os comentários são apresentados no idioma em que foram escritos. O seu navegador pode traduzi-los, se necessário.
  - Reason: Uses natural European Portuguese phrasing and makes the same distinction between original display and optional browser translation.

Active consumer: [`PublicDiscussionPanel`](../apps/web/src/features/public-initiative-experience/components/PublicDiscussionPanel.tsx) renders this `role="note"` paragraph above nonempty filtered comment lists in the initiative discussion, not in the collaboration-participants list. The note is not conditioned on the language actually displayed in each comment.

**Owner decision on the English copy:** Both proposals follow current English, but its original-language claim is not universal at this checkout. `DiscussionCommentBody` can display a cached localized body when [`ordinary-reading ownership`](../apps/web/src/features/language/ordinary-reading-ownership.ts) is `hu-persisted` and a complete localized value is available via [`useHuPersistedOrdinaryFields`](../apps/web/src/features/language/use-hu-persisted-ordinary-fields.ts); otherwise it falls back to the original. This path can run in ordinary Web as well as installed PWA for eligible non-English locales. The reading-language preference affects that selection. The owner should reconcile the source wording with that behavior before treating the replacements as publication-ready. The candidates do not change English or runtime behavior.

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
