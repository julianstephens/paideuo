/*
 * One-way, non-destructive reconciliation of MOB-08 measurements with PLAN-MEAS-01.
 * Do not delete legacy collections in this migration: rollback, auditing and
 * pre-migration mobile clients still depend on their original records.
 */
migrate(
  (app) => require(__hooks + "/performance-measurement-reconcile.js").reconcile(app),
  () => {
    // Preserve both original and canonical records on rollback.
  },
);
