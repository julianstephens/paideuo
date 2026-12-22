/* oxlint-disable import/no-commonjs */
// Presentation context is not execution authority. Obtain it from the same
// audited selected publication as calendar reads, never from a draft.
const read = (event) => {
  const owner = event.auth.id;
  const date = event.request.url.query().get("date");
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date || "") ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw new BadRequestError("Choose a valid training date.");
  let result;
  event.app.runInTransaction((db) => {
    const native = require("./program-model-v2-native-calendar.cjs");
    const sessions = native.read(db, { owner });
    const activeIds = new Set(sessions.map((s) => s.programId));
    const schedules = db.findRecordsByFilter(
      "paideuo_program_schedules",
      "program.owner = {:owner} && status = 'active'",
      "id",
      0,
      0,
      { owner },
    );
    const programs = db.findRecordsByFilter("paideuo_programs", "owner = {:owner}", "id", 0, 0, {
      owner,
    });
    const nativeDraft = programs.some(
      (p) =>
        p.getString("status") === "draft" &&
        !activeIds.has(p.id) &&
        require("./program-model-v2-native-create.cjs").isNativeCreated(db, p.id, owner),
    );
    const workouts = [];
    for (const id of new Set(
      sessions.filter((s) => s.scheduledDate === date).map((s) => s.programId),
    )) {
      const selected = require("./program-model-v2-native-read.cjs").read(db, id, owner);
      const ws = require("./program-model-v2-published-workspace.cjs").workspace(
        db,
        id,
        owner,
        selected.plan,
      );
      const cycle = ws.cycles.find((c) => c.startLocalDate <= date && c.endLocalDate >= date);
      if (!cycle) throw new ApiError(409, "Training context requires reconciliation.");
      for (const execution of selected.plan.items.filter((e) => e.plannedLocalDate === date)) {
        const assignments = cycle.assignments.filter(
          (a) => a.executionId === execution.executionId,
        );
        if (assignments.length !== execution.members.length)
          throw new ApiError(409, "Training context requires reconciliation.");
        workouts.push({
          sessionId: "v2-runtime:" + execution.executionId,
          day: cycle.days.findIndex((d) => d.date === date) + 1,
          dayCount: cycle.days.length,
          cycleName: cycle.cycleName,
          tracks: [...new Set(assignments.map((a) => a.trackName))],
        });
      }
    }
    result = { date, unactivated: nativeDraft && !activeIds.size && !schedules.length, workouts };
  });
  return event.json(200, result);
};
module.exports = { read };
