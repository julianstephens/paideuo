# PMV2 Android execution identity boundary (draft)

## Staged is not executable

`GET /api/paideuo/programs/{programId}/v2/execution-staging` is an authenticated, owner-scoped, **read-only** V2 staging inventory. It does **not** replace `GET /api/paideuo/calendar`, and its entries must not enter Room's executable schedule cache.

Response contract (`schemaVersion: 2`):

- Envelope: `kind: "v2_execution_staging_collection"`, `programId`, `executionEnabled: false`, `offlineSyncAuthority: "unverified"`, `items`.
- Item: `kind: "v2_execution_staging"`, `state: "staged"`, `stagingId` (durable V2 staging record ID), `logicalKey` (program-scoped stable host key), `hostIdentity`, `plannedLocalDate`, `timezone`, `revision`, `members`, `executionEnabled: false`, `completionEnabled: false`, `offlineSyncAuthority: "unverified"`.
- Each member carries its original `contributionIdentity`, `trackKey`, `sourceRuleKey`, `recurrenceOrdinal`, `prescriptionVersion`, full `prescriptionSnapshot`, explicit `order`, `required`, and optional `durationMinutes`/`equipment`.

The staging ID is **not** a `sessionId` or `scheduledSessionId`. Neither staging ID nor logical key may be passed to `PATCH /api/paideuo/calendar/sessions/{id}/execution` or treated as a Health Connect workout ID. The Android `V2StagingEnvelope` / `V2StagedWorkout` DTOs are separate from existing V1 execution objects and reject values that claim executable or completed/offline-synced authority.

## Identity and synchronization invariants

1. **V1 remains authoritative for existing sessions.** A program containing a V1 schedule cannot stage or publish V2 identities. No dual-publication or silent translation.
2. **Logical host identity, staging record identity, and eventual executable session identity are distinct.** Publication must persist an explicit, audit-backed mapping; never derive it from a title, date, array position, or source prescription.
3. **Source snapshots and component keys are immutable evidence.** After publication, Android must preserve historical local attempts even when the underlying track, composition, or planned date is revised.
4. **Offline evidence is not currently authoritative to the backend.** `offlineSyncAuthority: "unverified"` prevents concluding that a session has no outstanding local attempts. A future published-session mutation requires an acknowledgement/watermark contract with Android and fail-closed conflict handling.
5. **Read-only inventory is not publication approval.** Staging exists only for preparing an atomic V2 publication; no execution, completion, HR import, deletion, or publication status mutation is available through this endpoint.

## Consumer cutover prerequisites (#131/#135/#139)

Before exposing V2 records in the live Android schedule: define a versioned executable V2 session DTO; preserve a durable 1:1 mapping from V2 host to execution ID and component/contribution IDs; version the offline sync requests and reconciliation responses; test completed and pending offline attempts across reschedules, cancellation, and recomposition; verify historical Health Connect and strength result references; and perform GPP dry-run parity/recovery checks. Any unsupported transition must be rejected, not flattened to a seven-day schedule.
