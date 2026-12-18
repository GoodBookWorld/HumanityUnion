# HU-PUBLIC-CHOICE-02C release and recovery

## What persists

Single Choice remains the default. Older candidate ballots continue to use
`candidateId`; legacy support/oppose ballots retain their existing fields and
behavior. Multiple Choice uses `candidateIds` on the same unique decision/voter
row. An explicit abstention is a row with no candidate selections. Removing the
last selection deletes the effective row, but does not erase its audit history.
There is no ballot backfill or geographic data migration.

The API writes ballots, history, and outbox changes transactionally. A small
decision-keyed MongoDB write marker orders candidate ballot writes against the
terminal cutoff; it contains no voter identity or selections. The existing
retention scheduler and frozen-results policy remain in use. Previously
accepted support for a subsequently blocked candidate remains counted as before;
no new support may be added while a candidate is blocked.

The cutoff is shared by Single Choice and Multiple Choice. New candidate
support and candidate deletion also serialize on the candidate document.
Concurrent writes to the same election contend on its cutoff marker; use
Staging to observe vote latency before operating an unusually busy election.
Election-wide Admin/Editor soft blocks still use the existing process-local
initiative state. Validate with the documented single API instance; do not
assume those soft blocks are serialized across replicas. The ballot, candidate
eligibility, and terminal cutoff safeguards use MongoDB across processes.

## Deploy and activate

1. Deploy the API first. Confirm readiness, replica-set transaction support, and
   ordinary Single Choice and legacy behavior. Do not select or publish the new
   mode through the API yet.
2. Deploy WEB from the same commit, then review and publish only the Phase 02C
   translation keys for each published catalog as described below. Keep the new
   mode unactivated until API, WEB, and the intended catalogs are verified.
3. Validate a Multiple Choice election on Staging, including changes to draft
   settings, the first-publication mode lock, signed-in and visitor voting,
   independent withdrawal, Abstain, ranking, and percentages. Check an existing
   Single Choice election and legacy support/oppose. Validate the settings and
   public UI in English LTR and Arabic RTL, at desktop and mobile widths.
4. Repeat the API → WEB order in Production only after owner approval. Do not
   create or publish a Multiple Choice election as part of routine Production
   health checks. First real use is an explicit author/editor choice, not a bulk
   activation or permanent feature flag.

The older WEB is compatible during the API-first interval for existing modes;
it must not be used to configure or vote on newly activated Multiple Choice
elections. Drain old API instances before enabling that mode so no request can
land on code that does not understand the ballot.

## Rollback boundary

Before any initiative is configured with the new mode, the previous release can
be restored by reverting WEB first, then API. If Multiple Choice is configured
only in unpublished drafts and no Multiple Choice ballots exist, clear that
configuration through an authorized draft edit on the compatible API before
considering a downgrade.

Once a Multiple Choice election has been published, do not roll back either
service to a release that cannot interpret the mode. After ballots exist, the
old API cannot safely read, write, count, or freeze them. Use a forward fix or
restore a known-good **02C-compatible** API and WEB. Preserve the Mongo ballot,
history, and result records; do not strip arrays, coerce modes, or restore only
one collection. If voting must pause during recovery, follow the existing
authorized election moderation workflow rather than modifying ballot data.

## Localization

WEB and API package the same source catalogs. Run
`pnpm --filter @hu/api sync:packaged-web-ui-catalogs` after updating WEB source
messages, then check `pnpm --filter @hu/api check:web-ui-candidate-catalogs`.
For already published languages, prepare and review the selected keys under:

- `initiativeExperience.publicChoice.votingMode`
- `initiativeExperience.publicChoice.candidateBallot`

Select only the new leaf keys under those paths in the existing WEB_UI
localization workflow. Verify coverage and review translations in published
locales; do not replace unrelated keys or publish a full catalog. Future
languages should get the same keys through the normal source-catalog and
fallback pipeline. Production publication requires separate owner approval.

## Local verification

The API test `public-choice-multiple-voting.mongo.test.ts` uses a process-owned,
loopback MongoDB replica set. Run it independently of suites that preload an
external Mongo test client. The Chromium suite
`public-choice-multiple-voting.playwright.e2e.ts` exercises the real WEB results
page with an in-process fixture API. Start WEB with
`NEXT_PUBLIC_API_BASE_URL` pointing to the fixture's loopback origin, and supply
the WEB and fixture origins through `PUBLIC_CHOICE_E2E_WEB_ORIGIN` and
`PUBLIC_CHOICE_E2E_FIXTURE_ORIGIN`.
