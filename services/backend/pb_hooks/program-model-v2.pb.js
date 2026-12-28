// V2 draft endpoints do not publish or mutate existing scheduled sessions.
// A separate revision API (#127) is required for subsequent edits.
routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2",
  (event) => require(__hooks + "/program-model-v2.cjs").read(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/draft",
  (event) => require(__hooks + "/program-model-v2.cjs").draft(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/preview",
  (event) => require(__hooks + "/program-model-v2.cjs").preview(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/anchor",
  (event) => require(__hooks + "/program-model-v2-anchor.cjs").create(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/anchor",
  (event) => require(__hooks + "/program-model-v2-anchor.cjs").read(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/revisions/preview",
  (event) => require(__hooks + "/program-model-v2-revision-api.cjs").readOnlyPreview(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/revisions/confirm-draft",
  (event) => require(__hooks + "/program-model-v2-revision-confirm.cjs").confirmDraft(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/revisions",
  (event) => require(__hooks + "/program-model-v2-successor-revision.cjs").list(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/revisions/drafts",
  (event) => require(__hooks + "/program-model-v2-schedule-drafts.cjs").list(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/revisions/drafts",
  (event) => require(__hooks + "/program-model-v2-schedule-drafts.cjs").save(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/revisions/preview-successor",
  (event) => require(__hooks + "/program-model-v2-successor-revision.cjs").preview(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/revisions/commit-successor",
  (event) => require(__hooks + "/program-model-v2-successor-revision.cjs").commit(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/availability",
  (event) => require(__hooks + "/program-model-v2-availability-api.cjs").read(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "PUT",
  "/api/paideuo/programs/{programId}/v2/availability",
  (event) => require(__hooks + "/program-model-v2-availability-api.cjs").save(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/composition-bindings",
  (event) => require(__hooks + "/program-model-v2-composition-api.cjs").read(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "PUT",
  "/api/paideuo/programs/{programId}/v2/composition-bindings",
  (event) => require(__hooks + "/program-model-v2-composition-api.cjs").save(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/publication/stage-draft",
  (event) => require(__hooks + "/program-model-v2-publication-stage.cjs").stageDraft(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/execution-staging",
  (event) => require(__hooks + "/program-model-v2-consumer.cjs").read(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/execution-reservations/preview",
  (event) => require(__hooks + "/program-model-v2-execution-reservation.cjs").preview(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/execution-reservations/reserve",
  (event) => require(__hooks + "/program-model-v2-execution-reservation.cjs").reserve(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/publication/preview-commit",
  (event) => require(__hooks + "/program-model-v2-publication-commit.cjs").preview(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/publication/commit",
  (event) => require(__hooks + "/program-model-v2-publication-commit.cjs").publish(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/termination-preview",
  (event) => require(__hooks + "/program-model-v2-program-termination.cjs").preview(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/terminate",
  (event) => require(__hooks + "/program-model-v2-program-termination.cjs").terminate(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/reuse-preview",
  (event) => require(__hooks + "/program-model-v2-program-reuse.cjs").preview(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/reuse",
  (event) => require(__hooks + "/program-model-v2-program-reuse.cjs").reuse(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/completion-preview",
  (event) => require(__hooks + "/program-model-v2-lifecycle.cjs").previewCompletion(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/complete",
  (event) => require(__hooks + "/program-model-v2-lifecycle.cjs").completeNative(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/published-workspace",
  (event) => require(__hooks + "/program-model-v2-published-workspace.cjs").read(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/published-executions",
  (event) => require(__hooks + "/program-model-v2-published-consumer.cjs").read(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/executions/{executionId}/completion",
  (event) => require(__hooks + "/program-model-v2-execution-results.cjs").submit(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/download-authority/download",
  (event) => require(__hooks + "/program-model-v2-download-authority.cjs").download(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/download-authority/release",
  (event) => require(__hooks + "/program-model-v2-download-authority.cjs").release(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/device-sync/preflight",
  (event) => {
    require(__hooks + "/program-model-v2-observation-storage.cjs").requireStorage(event.app);
    return require(__hooks + "/program-model-v2-device-sync-api.cjs").preview(event);
  },
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/device-sync/observations",
  (event) => {
    require(__hooks + "/program-model-v2-observation-storage.cjs").requireStorage(event.app);
    return require(__hooks + "/program-model-v2-device-sync-api.cjs").report(event);
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/devices/declared",
  (event) => {
    require(__hooks + "/program-model-v2-observation-storage.cjs").requireStorage(event.app);
    return require(__hooks + "/program-model-v2-device-registry.cjs").list(event);
  },
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/devices/declare",
  (event) => {
    require(__hooks + "/program-model-v2-observation-storage.cjs").requireStorage(event.app);
    return require(__hooks + "/program-model-v2-device-registry.cjs").declare(event);
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/devices/reconciliation",
  (event) => {
    require(__hooks + "/program-model-v2-observation-storage.cjs").requireStorage(event.app);
    return require(__hooks + "/program-model-v2-device-reconciliation-api.cjs").diagnostics(event);
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/devices/lifecycle",
  (event) => {
    require(__hooks + "/program-model-v2-observation-storage.cjs").requireStorage(event.app);
    return require(__hooks + "/program-model-v2-device-lifecycle.cjs").list(event);
  },
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/devices/lifecycle",
  (event) => {
    require(__hooks + "/program-model-v2-observation-storage.cjs").requireStorage(event.app);
    return require(__hooks + "/program-model-v2-device-lifecycle.cjs").declare(event);
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/devices/reconciliation/snapshot",
  (event) => {
    require(__hooks + "/program-model-v2-observation-storage.cjs").requireStorage(event.app);
    return require(__hooks + "/program-model-v2-device-reconciliation-api.cjs").snapshot(event);
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/interchange",
  (event) => require(__hooks + "/program-model-v2-interchange.cjs").exportDraft(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/interchange/import",
  (event) => require(__hooks + "/program-model-v2-interchange.cjs").importDraft(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/interchange/revision-state",
  (event) => require(__hooks + "/program-model-v2-revision-export.cjs").read(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/interchange/canonical-draft",
  (event) => require(__hooks + "/program-model-v2-canonical-transfer.cjs").exportTransfer(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/v2/programs/import-canonical-draft",
  (event) => require(__hooks + "/program-model-v2-canonical-transfer.cjs").importTransfer(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/interchange/revision-transfer",
  (event) => require(__hooks + "/program-model-v2-revision-transfer.cjs").exportTransfer(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/interchange/revision-transfer",
  (event) => require(__hooks + "/program-model-v2-revision-transfer.cjs").importTransfer(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/devices/credentials/enroll",
  (event) => {
    require(__hooks + "/program-model-v2-observation-storage.cjs").requireStorage(event.app);
    return require(__hooks + "/program-model-v2-device-credentials.cjs").enroll(event);
  },
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/devices/credentials/prove",
  (event) => {
    require(__hooks + "/program-model-v2-observation-storage.cjs").requireStorage(event.app);
    return require(__hooks + "/program-model-v2-device-credentials.cjs").prove(event);
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/devices/roster/preview",
  (event) => {
    require(__hooks + "/program-model-v2-observation-storage.cjs").requireStorage(event.app);
    return require(__hooks + "/program-model-v2-device-roster.cjs").preview(event);
  },
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/devices/roster/assert",
  (event) => {
    require(__hooks + "/program-model-v2-observation-storage.cjs").requireStorage(event.app);
    return require(__hooks + "/program-model-v2-device-roster.cjs").assertRoster(event);
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/v2/devices/account-inventory",
  (event) => {
    require(__hooks + "/program-model-v2-observation-storage.cjs").requireStorage(event.app);
    return require(__hooks + "/program-model-v2-device-account.cjs").read(event);
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/receipt-parity/preview",
  (event) => {
    require(__hooks + "/program-model-v2-observation-storage.cjs").requireStorage(event.app);
    return require(__hooks + "/program-model-v2-receipt-parity.cjs").compare(event);
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/v2/published-programs",
  (event) => require(__hooks + "/program-model-v2-published-consumer.cjs").index(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/v2/training-context",
  (event) => require(__hooks + "/program-model-v2-training-context.cjs").read(event),
  $apis.requireAuth("paideuo_users"),
);

// Dedicated disposable rehearsal routes; normal completion never selects these.
routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/completion-rehearsal/plan",
  (event) => require(__hooks + "/program-model-v2-completion-rehearsal.cjs").plan(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/completion-rehearsal/executions/{executionId}",
  (event) => require(__hooks + "/program-model-v2-execution-results.cjs").submitRehearsal(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/completion-rehearsal/receipt-parity",
  (event) => require(__hooks + "/program-model-v2-receipt-parity.cjs").compareRehearsal(event),
  $apis.requireAuth("paideuo_users"),
);

// Explicitly activated V2-only programs; does not change sealed snapshots.
routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/runtime",
  (event) => require(__hooks + "/program-model-v2-runtime.cjs").get(event),
  $apis.requireAuth("paideuo_users"),
);

// User-facing activation verifies runtime compatibility in the selection transaction.
routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/runtime-activation/preview",
  (event) => require(__hooks + "/program-model-v2-native-activation.cjs").previewRuntime(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/runtime-activation/confirm",
  (event) => require(__hooks + "/program-model-v2-native-activation.cjs").confirmRuntime(event),
  $apis.requireAuth("paideuo_users"),
);

// Initial native selection is explicit; selecting a publication does not enable execution.
routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/activation/preview",
  (event) => require(__hooks + "/program-model-v2-native-activation.cjs").preview(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/activation/confirm",
  (event) => require(__hooks + "/program-model-v2-native-activation.cjs").confirm(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/v2/programs",
  (event) => require(__hooks + "/program-model-v2-native-create.cjs").create(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/cycle-structure/preview",
  (event) => require(__hooks + "/program-model-v2-cycle-structure.cjs").preview(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/cycle-structure/confirm",
  (event) => require(__hooks + "/program-model-v2-cycle-structure.cjs").confirm(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/relative-days/preview",
  (event) => require(__hooks + "/program-model-v2-relative-day-authoring.cjs").preview(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/relative-days/confirm",
  (event) => require(__hooks + "/program-model-v2-relative-day-authoring.cjs").confirm(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/workouts/preview",
  (event) => require(__hooks + "/program-model-v2-workout-authoring.cjs").preview(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/workouts/confirm",
  (event) => require(__hooks + "/program-model-v2-workout-authoring.cjs").confirm(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/tracks/preview",
  (event) => require(__hooks + "/program-model-v2-track-authoring.cjs").preview(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/tracks/confirm",
  (event) => require(__hooks + "/program-model-v2-track-authoring.cjs").confirm(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/v2/programs/details",
  (event) => require(__hooks + "/program-model-v2-phase-plan.cjs").create(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/phase-plan",
  (event) => require(__hooks + "/program-model-v2-phase-plan.cjs").read(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/mesocycles/preview",
  (event) => require(__hooks + "/program-model-v2-phase-plan.cjs").preview(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/mesocycles/confirm",
  (event) => require(__hooks + "/program-model-v2-phase-plan.cjs").confirm(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/phase-pattern/preview",
  (event) => require(__hooks + "/program-model-v2-phase-plan.cjs").previewPattern(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/phase-pattern/confirm",
  (event) => require(__hooks + "/program-model-v2-phase-plan.cjs").confirmPattern(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/phase-schedule/preview",
  (event) => require(__hooks + "/program-model-v2-phase-plan.cjs").previewSchedule(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/phase-publication/confirm",
  (event) => require(__hooks + "/program-model-v2-phase-publication.cjs").confirm(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/structural-revision",
  (event) => require(__hooks + "/program-model-v2-structural-revision.cjs").get(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/structural-revision/save",
  (event) => require(__hooks + "/program-model-v2-structural-revision.cjs").save(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/structural-revision/preview",
  (event) => require(__hooks + "/program-model-v2-structural-revision.cjs").preview(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/structural-revision/commit",
  (event) => require(__hooks + "/program-model-v2-structural-revision.cjs").commit(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/v2/planning-workspace",
  (event) => require(__hooks + "/program-model-v2-planning-library.cjs").get(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/v2/planning-workspace/save",
  (event) => require(__hooks + "/program-model-v2-planning-library.cjs").save(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/programs/{programId}/v2/period-reviews",
  (event) => require(__hooks + "/program-model-v2-period-reviews.cjs").list(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/period-reviews/preview",
  (event) => require(__hooks + "/program-model-v2-period-reviews.cjs").preview(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/period-reviews/save",
  (event) => require(__hooks + "/program-model-v2-period-reviews.cjs").save(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/review-decisions/propose",
  (event) => require(__hooks + "/program-model-v2-period-reviews.cjs").propose(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/review-decisions/apply",
  (event) => require(__hooks + "/program-model-v2-period-reviews.cjs").apply(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/programs/{programId}/v2/review-decisions/dismiss",
  (event) => require(__hooks + "/program-model-v2-period-reviews.cjs").dismiss(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "GET",
  "/api/paideuo/v2/goal-assessments",
  (event) => require(__hooks + "/program-model-v2-goal-assessments.cjs").list(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/v2/goal-assessments/preview",
  (event) => require(__hooks + "/program-model-v2-goal-assessments.cjs").preview(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/v2/goal-assessments/save",
  (event) => require(__hooks + "/program-model-v2-goal-assessments.cjs").save(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/v2/legacy-retirement",
  (event) => require(__hooks + "/program-model-v2-legacy-retirement.cjs").read(event),
  $apis.requireAuth("paideuo_users"),
);
