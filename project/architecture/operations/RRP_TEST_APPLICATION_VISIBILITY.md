# Hide a confirmed RRP test application from participant access

The API accepts an optional comma-separated `RRP_PARTICIPANT_HIDDEN_APPLICATION_IDS` setting. It matches exact application IDs on owner lists, direct reads, application actions, and the RRP conversation resolver. It does not match the application text or the user, and does not change the stored record, authorized admin access, or audit history. Leave the setting unset unless the exclusions have been verified and approved.

Before enabling an exclusion in Production, use an authorized read-only view of the Production database:

1. Match the exact `applicationId` in `rrp_applications` to its controlled smoke-test creation record. Review its current status, revision, and decision history to verify that it is still test-only and has no subsequent legitimate application activity.
2. Check `rrp_appointments.sourceApplicationId`, `rrp_appointment_message_intents.applicationId`, submission events for aggregate `RrpApplication`, and administration audit entries for that application ID. Confirm that there is no real appointment, pending or delivered applicant feedback, or other legitimate work that relies on the application. This setting does not remove existing messages or appointments.
3. If the record is still active, check whether the applicant needs to start a real application for the same country. The active application uniqueness constraint continues to count the stored test row. Visibility alone does not release that slot. If it is needed, resolve the conflict through a separately approved application lifecycle operation before hiding the record.

After verification and approval, set the exact ID in the Production API environment at deployment. Verify that only that ID is absent from the participant list and returns not-found for participant detail, while the authorized admin list and detail still include it. No data migration is needed for visibility alone.
