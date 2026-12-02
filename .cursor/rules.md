# Humanity Union AI Development Rules

## General Rules

- Always preserve project architecture.
- Never rename folders without explicit permission.
- Never delete existing files unless requested.
- Never generate placeholder code when documentation is requested.
- Always produce production-quality code.
- Always use semantic naming.
- Prefer reusable components.
- Follow responsive-first design.
- Keep code modular.
- Document important decisions.

## File Creation Rules

The AI assistant must create only the files explicitly requested by the user. Do not add unrequested source files, configuration, tests, or documentation. When a task specifies a single file or a defined set of files, limit all output and filesystem changes to that scope. If additional files appear necessary, describe the need and wait for explicit approval before creating them.

## Documentation Rules

Documentation takes priority over implementation. When the user requests specifications, architecture notes, or other written artifacts, produce complete documentation first and do not substitute stubs, sample code, or partial implementations. Align all documentation with the master project specification and existing project conventions. Keep documentation accurate, concise, and updated when decisions change.

## Coding Rules

All code must be clean, readable, documented, and scalable. Use clear structure, consistent naming, and appropriate comments for non-obvious logic. Design for maintainability and growth without unnecessary complexity. Match existing patterns in the codebase and follow established conventions for the relevant language and layer of the stack.

These rules apply to every future task inside the Humanity Union project.

## BARREL EXPORT RULES

- Never automatically export every file from an `index.ts`.
- Never regenerate `packages/types` barrels without auditing duplicate public symbols.
- Source barrel files in `packages/types` use **extensionless** relative specifiers (for example `./domain`, `./auth-user`). Do not use `.js` suffixes in barrel `from` paths.
- When adding, moving, or deleting a shared type module, update the relevant barrel deliberately.
- Run `npm run verify:barrels` after modifying `packages/types`.
- Run `npm run typecheck` and `npm run build` after barrel changes.
- Do not copy shared types into `apps/web` or `apps/api` to bypass an export problem.
- Do not hide barrel errors with aliases or duplicated constants.
- Never replace a carefully curated barrel with generated wildcard exports.

See `docs/BARREL_EXPORT_POLICY.md` for the full policy.

## Assistant Knowledge Synchronization

Every user-facing functionality change reviews `apps/api/src/modules/lifecycle-ai/platform-knowledge/`.

The change updates the affected knowledge modules, including authoritative facts, workflow clauses, restrictions, and fact localization keys, or the change summary records why no knowledge update is required. Follow `docs/ASSISTANT_KNOWLEDGE_SYNCHRONIZATION.md` for ownership, source references, module revision, fact coverage, deprecation, localization keys, and validation.

Do not describe planned or quarantined functionality as available. Do not add administrator procedures, credentials, or private records to the catalog.

Future Assistant features must comply with `docs/HUMANITY_UNION_INTELLIGENCE_POLICY.md`. The policy is provider-independent. Policy changes require explicit approval, a version increment, review, and regression validation.

## Chat Agent Continuity

AI recovery entry: `architecture/recovery/chat-agent/README.md`
Canonical live handoff: `project/NEXT_SESSION.md`

### Documentation Gate (before any Pack may report COMPLETE)

A Pack/Epic is **not CLOSED** until this gate is evaluated:

1. Update `project/NEXT_SESSION.md` whenever the live objective changed.
2. Update current-focus / last-completed in `project/PROJECT_STATE.md`.
3. Update `project/PROJECT_DASHBOARD.md` when capability/Pack status actually changed.
4. Add a `project/WORK_LOG.md` entry when useful for historical traceability.
5. Update ADR / change register when architectural decisions changed.
6. Update `architecture/recovery/chat-agent/README.md` only when recovery paths, authority structure, environment topology, or major current focus changed.
7. Do **not** paste full Pack reports into `architecture/recovery/chat-agent/`.
8. The completion report MUST list which canonical documents were updated or why no update was required.

Do not require meaningless edits when a document is unaffected. See also `architecture/DEVELOPMENT_BASELINE.md` § Documentation Gate.

Every Bash/operator instruction must explicitly label the execution location: **CURSOR AGENT**, **LOCAL MAC TERMINAL**, **RENDER API WEB SHELL**, or **RENDER WEB WEB SHELL**.

A stale live-state document must not override a normative ADR. Superseded ADR-002 (Activity-root) must not override `ADR-INITIATIVE-CANONICAL-CIVIC-ROOT-v1.0`. Repository evidence wins over stale narrative documentation. Never commit secrets or `production-admin-source.json`.

## Localization V5

This standard is mandatory for every future agent and human change. The repository copy is `project/architecture/core/PUBLIC_LOCALIZATION_DEVELOPER_CONTRACT_v1.0.md`. Keep that section aligned with this one. Do not create a parallel translation pipeline or another instruction system.

Before implementation, classify every new or modified public or participant feature as WEB_UI, Content Translation, PLP, or not applicable.

- Public interface strings use the existing localization catalog workflow.
- New or changed public dynamic content uses the existing Content Translation infrastructure: a stable canonical source identity, translatable field registration, a source loader, source-version integrity, publication and update triggers, the existing Translation Outbox, the existing cache-only resolver, a localized public presentation, and compatibility with the existing historical recovery operation.
- A metadata-only change must not invalidate a translation whose public prose is unchanged.
- Existing current translations, human-approved translations, and author-approved translations stay in place. A version move never overwrites a translation that already exists at the destination version.
- Every public textual Lifecycle stage supports localization, including Decision Session. Canonical originals, document identities, signatures, votes, numerical values, and procedural status stay intact.
- Ordinary publication does not start an uncontrolled historical corpus recovery.
- Public reads, SSR, hydration, and locale switching do not call a translation provider.
- Every supported language, including languages added later, uses this same implementation. Layout supports LTR and RTL.
- Do not add a language-specific fix, a hardcoded public string, or another translation store, worker, or provider path.
- Search and SEO keep their existing contracts.
- Admin-only interface text does not require new catalog keys. Existing admin translations stay as they are.
- A public or participant feature is not complete until its localization classification and integration have been verified.
- English is the WEB_UI catalog source language. It is not the required source language of author-created or AI-generated content. When reliable source-language metadata equals the target locale, the canonical text is valid, no translation row is required, unchanged prose is acceptable, and no provider call or recovery work is scheduled. The interface locale does not prove the language of a text. Blog posts store `originalLanguage`, and that is the reliable source language for equality checks. A hardcoded loader default, including English, is not language evidence. Unreliable source language must not by itself reject a machine translation or schedule recovery when prose matches the canonical text. Missing fields, malformed structured content, required structure, and approved translations still apply. Recording a reliable language on each other artifact is deferred. Do not relabel existing records or infer a language per field.
- An incomplete dynamic field displays its canonical value. Other valid translated fields in the same record stay visible. Decision Session `structuredContent` still falls back as one structured value while translated title, purpose, and decision question remain.
- Source language is not part of `sourceVersion`. A metadata-only language correction must not invalidate current translations.

Accepted source-version limits, left in place because changing the hash would invalidate current translations: Discussion, Collaborative Analysis, Improvement Proposals, and Implementation Tracking still include `updatedAt` in the live version. Do not broaden that formula without an explicit decision.
