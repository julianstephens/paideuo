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
    const end = require("./program-model-v2-projection.cjs").addCivilDays(date, 6);
    const { sessions, represented } = native.inspect(db, { owner, start: date, end });
    const programs = db.findRecordsByFilter("paideuo_programs", "owner = {:owner}", "id", 0, 0, {
      owner,
    });
    // Even programs outside the visible range can affect lifecycle and reconciliation.
    const nativeIds = new Set(represented.keys());
    const lifecycle = require("./program-model-v2-lifecycle.cjs");
    const activeIds = new Set(
      programs
        .filter(
          (p) =>
            nativeIds.has(p.id) && !["completed", "archived"].includes(lifecycle.status(db, p)),
        )
        .map((p) => p.id),
    );
    const migrated = require("./program-model-v2-calendar-read.cjs")
      .reader(db, owner)
      .planning()
      .filter((entry) => entry.active);
    const occupied = new Set(sessions.map((s) => s.scheduledDate));
    for (const entry of migrated) {
      if (nativeIds.has(entry.programId))
        throw new ApiError(409, "Training context requires reconciliation.");
      activeIds.add(entry.programId);
      for (const day of entry.occupiedDates) occupied.add(day);
    }
    const schedules = db.findRecordsByFilter(
      "paideuo_program_schedules",
      "program.owner = {:owner} && status = 'active'",
      "id",
      0,
      0,
      { owner },
    );
    const nativeDraft = programs.some(
      (p) =>
        p.getString("status") === "draft" &&
        !nativeIds.has(p.id) &&
        require("./program-model-v2-native-create.cjs").isNativeCreated(db, p.id, owner),
    );
    const workouts = [];
    const restDays = [];
    const resolveRecovery = require("./program-model-v2-recovery-snapshot.cjs").resolver(db, owner);
    // Closed native plans are historical context, not active schedule authority.
    for (const id of new Set([...nativeIds, ...activeIds])) {
      const entry = migrated.find((item) => item.programId === id);
      const selected = entry ?? represented.get(id);
      const ws =
        entry?.workspace ??
        require("./program-model-v2-published-workspace.cjs").fromVerifiedSelection(
          db,
          id,
          owner,
          selected,
        );
      for (const c of ws.cycles) {
        c.days.forEach((day, index) => {
          if (
            day.date >= date &&
            day.date <= end &&
            day.kind === "rest" &&
            (activeIds.has(id) ||
              day.date <=
                require("./program-model-v2-successor-revision.cjs").todayFor(
                  ws.anchor.timezone,
                )) &&
            !occupied.has(day.date)
          ) {
            restDays.push({
              date: day.date,
              day: index + 1,
              dayCount: c.days.length,
              cycleName: c.cycleName,
              protectedRest: day.protectedRest,
              recovery: resolveRecovery({
                ...day,
                programId: id,
                cycleKey: c.key,
                day: index + 1,
                timezone: ws.anchor.timezone,
              }).summary,
            });
          }
        });
      }
      if (!selected.plan.items.some((item) => item.plannedLocalDate === date)) continue;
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
    result = {
      date,
      unactivated: nativeDraft && !activeIds.size && !schedules.length,
      workouts,
      // If two overlapping programs disagree on cycle context, don't invent one.
      restDays: restDays.filter(
        (day) => restDays.filter((other) => other.date === day.date).length === 1,
      ),
    };
  });
  return event.json(200, result);
};
module.exports = { read };
