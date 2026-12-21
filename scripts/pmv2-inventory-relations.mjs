const quote = (x) => '"' + x.replaceAll('"', '""') + '"';

/**
 * Evidence associations only. This is NOT a general relation crawler:
 * every association comes from an explicit schema field or documented
 * nutrition data.programId shape.
 */
export const inspectGppRelations = ({ db, tables, fieldsOf, programId, evidence }) => {
  const exists = (table) => tables.includes(table);
  const sessions = db
    .prepare(
      `SELECT s.id FROM paideuo_scheduled_sessions s
     JOIN paideuo_program_schedules p ON p.id = s.schedule
     WHERE p.program = ? ORDER BY s.id`,
    )
    .all(programId)
    .map((r) => r.id);
  const sessionSet = new Set(sessions);
  const allSessions = new Set(
    db
      .prepare("SELECT id FROM paideuo_scheduled_sessions")
      .all()
      .map((r) => r.id),
  );
  const sessionLinked = {},
    orphanedSessionReferences = {};
  for (const table of tables) {
    const columns = fieldsOf(db, table);
    if (
      table === "paideuo_scheduled_sessions" ||
      !columns.includes("id") ||
      !columns.includes("session")
    )
      continue;
    const records = db.prepare(`SELECT * FROM ${quote(table)} ORDER BY id`).iterate();
    const matched = [];
    let orphaned = 0;
    for (const row of records) {
      // PocketBase relation fields for single sessions contain one ID.
      // A malformed/unknown ID is reported as orphaned, not misattributed.
      if (row.session != null && row.session !== "" && !allSessions.has(row.session)) orphaned++;
      if (sessionSet.has(row.session)) matched.push(row);
    }
    sessionLinked[table] = evidence(matched);
    orphanedSessionReferences[table] = orphaned;
  }

  const nutritionProgramAttribution = {};
  for (const table of ["paideuo_nutrition_planned", "paideuo_nutrition_consumed"]) {
    if (!exists(table)) {
      nutritionProgramAttribution[table] = { available: false };
      continue;
    }
    const columns = fieldsOf(db, table);
    if (!columns.includes("id") || !columns.includes("data")) {
      throw Error(`Cannot inspect nutrition linkage in ${table}: missing fields.`);
    }
    const linked = [],
      unlinked = [],
      other = [],
      invalid = [];
    for (const row of db.prepare(`SELECT * FROM ${quote(table)} ORDER BY id`).iterate()) {
      let data;
      try {
        data = typeof row.data === "string" ? JSON.parse(row.data) : null;
      } catch {
        invalid.push(row);
        continue;
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        invalid.push(row);
        continue;
      }
      if (data.programId === programId) linked.push(row);
      else if (data.programId == null || data.programId === "") unlinked.push(row);
      else if (typeof data.programId === "string") other.push(row);
      else invalid.push(row);
    }
    nutritionProgramAttribution[table] = {
      available: true,
      linked: evidence(linked),
      unlinked: evidence(unlinked),
      otherPrograms: evidence(other),
      malformedOrInvalid: evidence(invalid),
    };
  }

  // Target plan and override associations are explicit relations. Reuse
  // their stable IDs, not a textual search of arbitrary JSON snapshots.
  const nutritionPlanTargets = {
    available: exists("paideuo_nutrition_plans") && exists("paideuo_nutrition_targets"),
  };
  if (nutritionPlanTargets.available) {
    const plans = db
      .prepare(`SELECT * FROM paideuo_nutrition_plans WHERE program = ? ORDER BY id`)
      .all(programId);
    const planIds = new Set(plans.map((p) => p.id));
    const allPlanIds = new Set(
      db
        .prepare("SELECT id FROM paideuo_nutrition_plans")
        .all()
        .map((p) => p.id),
    );
    const targets = [],
      missingPlanTargets = [];
    for (const target of db
      .prepare("SELECT * FROM paideuo_nutrition_targets ORDER BY id")
      .iterate()) {
      if (planIds.has(target.plan)) targets.push(target);
      if (target.plan && !allPlanIds.has(target.plan)) missingPlanTargets.push(target);
    }
    nutritionPlanTargets.gppPlans = evidence(plans);
    nutritionPlanTargets.gppTargets = evidence(targets);
    nutritionPlanTargets.orphanedTargets = evidence(missingPlanTargets);
  }

  return {
    gppSessionLinkedTables: sessionLinked,
    orphanedSessionReferences,
    nutritionProgramAttribution,
    nutritionPlanTargets,
    relationCoverage: {
      scannedSessionRelationField: "session",
      nutritionProgramField: "data.programId",
      nutritionTargetRelations: "plans.program -> targets.plan",
      sessionAttribution: "schedule.program -> session.schedule",
      notProofOfCompleteEvidenceGraph: true,
    },
  };
};
