# Measurement evaluator parity — stage A (#112)

Shared fixture corpus: `packages/contracts/fixtures/measurement-completeness-v1.json`. Version 1 stores a calendar-session-shaped input and expected reached opportunities, unresolved missing references, indeterminate component keys, and completeness state. Identities are compared as sets; order and human-facing labels are not semantic. Fixtures are authored independently of evaluator output.

## Baseline and policy

- Backend currently validates reached cue dispositions, not full completeness; its fixture test asserts opportunity identities.
- Web evaluates full missing/indeterminate state; its fixture test asserts that projection.
- Kotlin fixture test exercises the existing WorkoutCues generator and reference construction. It does not yet exercise live review projection or persisted disposition reconciliation. That requires an adapter around the actual completion payload in stage C.
- A repeated component timer currently means one protocol position across attempts, with the longest section determining reached opportunities. Do not sum separate attempts. Per-attempt identity would require a new reference version and explicit decision.
- No required cue for manual run/walk. Unknown duration is indeterminate, zero is known, unavailable never means measured, recorded evidence wins.

## Audit findings (source inspection, not executed parity results)

| Area                    | Discrepancy / risk                                                                                                                             | Resolution stage                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Full completeness       | Backend validates only references; web derives missing/unknown; Android only lists missing and does not expose indeterminate state             | B/C                                                              |
| Zero repetitions        | Web interval timeline uses logical OR default, backend/Kotlin use nullish default                                                              | B/C                                                              |
| Zero-length segments    | Android skips them; web/backend can increment bout identity for zero work                                                                      | B/C                                                              |
| Paused time             | Android review uses elapsedAt; completion payload sends wall-clock timestamps, backend/web calculate their difference                          | B/C: establish one persisted time basis, fixture paused sections |
| Protocol identity       | Web matches stored log protocol kind/interval; local Android observation grouping only uses component key                                      | C                                                                |
| Actual value validation | Android local evaluator tests non-null values; web requires finite nonnegative and RPE range; strength count zero / aggregate behavior differs | C                                                                |
| Recovered disposition   | Actual values override acknowledgements in web; review/sync need consistent stale-disposition handling                                         | B/C                                                              |
| Duration                | Android always sends session timing; web looks at actualDurationMin; ensure normalized persisted projection and local preview agree            | B/C                                                              |
| Repeated sections       | Current longest-position policy, distinct attempts not modeled                                                                                 | B/C: preserve explicitly                                         |

## Next work

B: introduce backend pure evaluator producing eligible references, recorded/missing/unavailable, indeterminate and summary counts; use it for persisted attention projection and disposition validation, with generated contract. C: adopt persisted projection in web; evaluate draft independently against same fixture corpus; adapt Android local completion payload to equivalent evaluation and verify offline sync/edit/undo. Extend fixtures for component/session outcomes and all identified divergences as each becomes executable. Do not close #112 with only the baseline cue tests.

## Stage B

Canonical backend projection is returned on calendar and execution responses as optional additive measurementCompleteness (always emitted by the updated backend). Each eligible reference has recorded, missing or unavailable state; reasons appear only for unavailable evidence. Unknown component cue eligibility is separate; eligible = recorded + missing + unavailable. No percentage is invented when the denominator is zero. Disposition validation uses the same eligible identity set. Existing stored acknowledgements are not deleted just because evidence is recovered; the projection gives recorded evidence precedence. Client adoption and pruning/reconciliation remain stage C.

Timers can carry optional activeDurationMs at workout and section scope, bounded by wall time. Android emits its active elapsed duration and known closed section elapsed durations. Backend actual session minutes and cue horizon prefer active duration; legacy records fall back to wall-clock timestamps, which cannot reconstruct historical pauses. Wall timestamps remain for HR correlation. Web draft cue evaluation honors active section durations. Repeated attempts retain the longest-section policy. Explicit zero repetitions and zero-length interval phases now align across generators. Added fixtures for active time, zero repetitions and session/strength evidence. Android still exercises cue opportunities rather than all outcome states in this stage.

## Stage C

Web attention consumes the server projection when present; old servers fall back to the local evaluator. The web editor remains a draft evaluator and does not reuse a stale persisted projection. Android offline review evaluates the actual completion payload shape (including timer and protocol identity) using the production evaluator exercised by the shared corpus. The UI displays unknown eligibility separately and filters stale acknowledgements on save. Existing revision conflict behavior remains explicit local replacement, not field-level merging. Sync acknowledgement/undo retry regression uses Room and MockWebServer; PocketBase integration from #111 covers persisted decision clearing. Historical pause data is not reconstructed. No change to repeated-attempt identity.
