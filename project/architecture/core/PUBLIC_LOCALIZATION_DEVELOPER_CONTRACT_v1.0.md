# Public Localization Developer Contract (Pack 08K)

**Normative one-pager.** Participant-facing semantic text localizes by default.

> **Localization Authority Closure 01–04:** Public presentation uses one typed authority
> ladder — `PUBLIC_PRESENTATION_AUTHORITY` in `@hu/types`
> (`packages/types/src/domain/public-presentation-authority.ts`):
> Protected → Legal → Brand → Manual/Author → Controlled vocabulary → Geography →
> Persisted translation (CT **or** PLP by artifact ownership) → Canonical English fallback.
> **Executable selection:** `resolvePublicPresentationField`
> (`resolve-public-presentation-field.ts`) — normative runtime mechanism.
> Controlled lifecycle labels: Terminology preferredTerm → WEB_UI controlled label →
> Registry English **last** (WEB_UI must win when preferredTerm is missing).
> Controlled terms in prose: `applyControlledPublicVocabularyToProse` (known concepts /
> `{lifecycleStage:*}` tokens only; no provider).
> **Closure 03:** Initiative / Collaborative Analysis public presentation + Pack 03C.5
> CT slot reassembly consume this contract; historical CT English labels are corrected
> at presentation without rewriting stored translations.
> **Closure 04:** Part D Improvement Proposals public result uses WEB_UI
> `author.proposal.fields.*` (same as Draft Preview). Structured
> `initiative-structured-proposal-*` identities are MANUAL_AUTHOR — not Cap02
> `improvement_proposal` CT. Controlled vocabulary applies cache-only at presentation.
> CT and PLP are persistence mechanisms beneath authority — not a merged store.
> Pack 08I.15 `LOCALIZATION_RESOLUTION_PRIORITY` (Brand > Legal) is **legacy** for
> public presentation — do not use it to select winners.
> Further surface migrations land in Closure 06+.
>
> **Closure 05:** Media HU-owned PLP auto-build targets are Language Registry
> `enabled ∩ contentTranslationEnabled` (same rule as CT warm).
> `HU_PLP_AUTO_BUILD_LOCALES` is an optional ops limiter only — never the
> product allowlist. Admin enabling CT for a locale must not require a
> production code change. RSS/`public_news` remains original-language-only.

> **TRANSLATION DELIVERY RESET 01:** Future public delivery reads an atomic
> **PublishedLocalizedPresentation** (publication concern). Ownership wrappers and
> AUTO-by-default remain required when **authoring canonical presentation trees**
> for Localization Build. Web must **not** add new generate-on-miss / overlay paths.
> See `PUBLISHED_LOCALIZATION_DELIVERY_ARCHITECTURE_v1.0.md`. Runtime unchanged until migration packs.

## What you must do

1. Build a **sanitized participant-facing presentation** (`PublicPresentationNode`).
2. Explicitly wrap **identity / technical / private / manual / UI / terminology** values with the typed helpers (`protectedIdentity`, `protectedTechnical`, …).
3. Pass the presentation through the **Public Localization Boundary** (`localizePublicPresentation` / `ensureLocalizedPublicPresentation`).
4. **Never** render canonical semantic domain prose directly in governed participant UI.
5. Treat translation scheduling, persistence, and locale resolution as **infrastructure** — not feature code.

## GOOD

```ts
import {
  protectedIdentity,
  protectedTechnical,
  type PublicPresentationNode,
} from "@hu/types";
import { localizePublicPresentation } from "../language/public-localized-presentation";

const presentation: PublicPresentationNode = {
  id: protectedTechnical(artifact.id),
  authorName: protectedIdentity(artifact.authorName),
  title: artifact.title,
  summary: artifact.summary,
  sections: artifact.sections.map((s) => ({
    heading: s.heading,
    paragraphs: s.paragraphs,
  })),
};

const localized = localizePublicPresentation({
  identity: {
    sourceKind: "future_public_artifact",
    sourceRecordId: artifact.id,
    presentationSchemaVersion: "08K.1",
  },
  sourceLanguage: "en",
  targetLanguage: uiLocale,
  presentation,
  translations: currentPathMap, // from content_translations / ensure*
});

// Render ONLY from localized.presentation — never artifact.title
return <h1>{(localized.presentation as { title: string }).title}</h1>;
```

New semantic keys (e.g. `completelyNewSemanticProperty`) translate **without** allowlist / resolver / registry edits.

## FORBIDDEN

```tsx
// ❌ Raw canonical domain prose in participant UI
export function ArtifactCard({ artifact }) {
  return (
    <article>
      <h2>{artifact.title}</h2>
      <p>{artifact.description}</p>
      <p>{artifact.completelyNewSemanticProperty}</p>
    </article>
  );
}
```

Also forbidden:

- Per-component translation resolvers / field allowlist enrollment for new prose keys
- Treating a partially translated tree as `COMPLETE`
- Sending domain aggregates / private fields to the provider
- Gemini (or any provider) during SSR
- Re-registering silent English as `INTENTIONAL_LOCALIZATION_DEBT`

## Classification cheat-sheet

| Text kind | Path |
|-----------|------|
| Semantic public prose | `PublicLocalizedPresentation` / CT or PLP by artifact ownership (`PERSISTED_TRANSLATION`) |
| UI chrome / instructional | next-intl / WEB_UI (`ui_system_chrome` — never CT/PLP) |
| Controlled lifecycle labels | Terminology → WEB_UI → Registry English (`resolveControlledLifecycleLabel`) |
| Names, IDs, URLs, secrets, RSS originals | `PROTECTED_CANONICAL` / explicit `protected*` helpers |

See also: `LANGUAGE_TRANSLATION_ARCHITECTURE_v1.0.md` § Pack 08K;
`packages/types/src/domain/public-presentation-authority.ts`.

## Localization V5 development standard

Mandatory for every future change. The enforceable copy for agents is `.cursor/rules.md` under **Localization V5**. This section is the same standard, not a second system.

Classify every new or modified public or participant feature as WEB_UI, Content Translation, PLP, or not applicable before implementation. Public interface strings use the existing catalog. Public dynamic content uses the existing Content Translation path: stable source identity, field registration, source loader, source-version integrity, publication and update triggers, the existing Outbox, the cache-only resolver, localized presentation, and the existing historical recovery operation.

Metadata-only edits must not invalidate unchanged prose. Current and approved translations are preserved, and a version move must not overwrite a translation already stored at the destination version. All public Lifecycle text is localizable, including Decision Session. Canonical originals, identities, signatures, votes, numbers, and procedural status stay intact.

Ordinary publication does not start uncontrolled historical recovery. Public reads, SSR, hydration, and locale switching do not call a provider. All current and future languages share one implementation, with LTR and RTL layout. Do not add language-specific fixes, hardcoded public strings, or a parallel pipeline. Search and SEO contracts stay as they are. Admin-only UI does not add catalog keys and does not replace existing admin translations. A public or participant feature is incomplete until this integration is verified.

English is the WEB_UI catalog source language. It is not the required source language of author-created or AI-generated content. When reliable source-language metadata equals the target locale, the canonical text is valid, no translation row is required, unchanged prose is acceptable, and no provider call or recovery work is scheduled. The interface locale does not prove the language of a text. Blog posts store `originalLanguage`, and that is the reliable source language for equality checks. A hardcoded loader default, including English, is not language evidence. Unreliable source language must not by itself reject a machine translation or schedule recovery when prose matches the canonical text. Missing fields, malformed structured content, required structure, and approved translations still apply. Recording a reliable language on each other artifact is deferred. Do not relabel existing records or infer a language per field.

An incomplete dynamic field displays its canonical value. Other valid translated fields in the same record stay visible. Decision Session `structuredContent` still falls back as one structured value while translated title, purpose, and decision question remain. Source language is not part of `sourceVersion`. A metadata-only language correction must not invalidate current translations.

Discussion, Collaborative Analysis, Improvement Proposals, and Implementation Tracking still include `updatedAt` in the live source version. That limit stays until an explicit decision, because changing the hash would invalidate current rows.
