# PMV2 migration observation rehearsal

This is an evidence-only development path for a migrated program that still has its V1 calendar. It does not grant execution, completion, offline sync authority, or cutover readiness.

Prerequisites:

- A successful stopped-copy candidate history rehearsal and semantic parity audit, with no blockers.
- A separate disposable copy of that candidate (including storage). Preserve the audited original unchanged.
- An isolated development instance. Do not configure this on production; isolate network access and disable external integrations/background sync so copied credentials cannot contact production services. Use a separate test device/app installation and account credentials.

Set these server-process environment variables to the reviewed values from the candidate audit:

```sh
export PAIDEUO_PMV2_OBSERVATION_PUBLICATION_HASH='<migrationPublicationHash>'
export PAIDEUO_PMV2_OBSERVATION_HISTORY_HASH='<reviewedLegacyHistoryHash>'
```

Absent both variables, the existing V1-schedule rejection remains. Incorrect or partial configuration fails closed. With both configured, device declaration and queue observation contexts can operate only on the scoped, complete, rederived migration publication and history/claim partition. The guard compares dated legacy workout fields and snapshots to archived source rows and rejects unexpected V2 execution results. It does not replace the stopped-copy semantic audit or detect every change to arbitrary legacy evidence.

Use existing device diagnostic routes on the isolated copy to declare the test device, retrieve the publication fingerprint, and report its observed queue. Verify replay and stale fingerprint rejection, and verify that all relevant readiness/execution/completion flags remain false and offline authority remains unverified. The queue fingerprint is the existing device inventory fingerprint, not the migration publication hash configured above. Do not fabricate device evidence to clear the queue. Remove the environment variables and restart the instance to restore the default V1-schedule rejection; discard the observation copy when finished.

No database migration, new execution attempt, result, or legacy calendar mutation is introduced by the guard. Device observations themselves persist on the disposable copy. Consumer parity, arbitrary JSON/cue semantics, real Android offline reconciliation, and cutover/rollback remain separate gates.
