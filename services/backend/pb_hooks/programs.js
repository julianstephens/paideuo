const handlePrograms = (event) => {
  const path = event.request.pathValue("path");
  const [id, action, blockId, blockAction, slotId, slotAction, ...remaining] = path.split("/");
  const method = event.request.method;
  const owner = event.auth.id;
  const body = event.requestInfo().body;
  const app = event.app;
  const { isEditable, requireEditable } = require(__hooks + "/program-editability.js");

  const find = (db, collection, filter, params, sort = "") =>
    db.findRecordsByFilter(collection, filter, sort, 0, 0, params);

  const ownProgram = (db, id) => {
    const [program] = find(db, "paideuo_programs", "id = {:id} && owner = {:owner}", { id, owner });
    if (!program) throw new NotFoundError("Program not found.");
    return program;
  };

  const editableProgram = (db, programId = id) => requireEditable(ownProgram(db, programId));

  // Native-created drafts use the relative-day authoring path, not the
  // legacy weekly mutation endpoints. Leave older/migrated programs unchanged.
  if (id && method !== "GET") {
    const program = ownProgram(app, id);
    const lifecycle = require(__hooks + "/program-model-v2-lifecycle.cjs");
    if (lifecycle.managed(app, id) && blockId === undefined) {
      if (method === "PATCH" && action === undefined) return lifecycle.handle(event, id, "edit");
      if (
        (method === "POST" && action === "delete") ||
        (method === "DELETE" && action === undefined)
      )
        return lifecycle.handle(event, id, "delete");
    }
    if (
      require(__hooks + "/program-model-v2-native-create.cjs").isNativeCreated(
        app,
        program.id,
        owner,
      )
    )
      throw new ApiError(409, "Native V2 programs must be edited through the V2 workspace.");
  }

  const children = (db, collection, relation, parent, sort = "") =>
    find(db, collection, `${relation} = {:parent}`, { parent }, sort);

  const save = (db, collection, fields) => {
    const record = new Record(db.findCollectionByNameOrId(collection), fields);
    db.save(record);
    return record;
  };

  const text = (key, max, required = false, input = body) => {
    const value = input[key] === undefined ? "" : input[key];
    if (typeof value !== "string" || value.trim().length > max || (required && !value.trim())) {
      throw new BadRequestError(`Enter a valid ${key}.`);
    }
    return value.trim();
  };

  const fields = () => ({
    name: text("name", 200, true),
    objective: text("objective", 10000),
    description: text("description", 10000),
  });

  const blockData = (block) => ({
    id: block.id,
    name: block.getString("name"),
    objective: block.getString("objective"),
    position: block.getInt("position"),
    durationWeeks: block.getInt("duration_weeks"),
  });

  const scheduleFor = (db, program) =>
    find(db, "paideuo_program_schedules", "program = {:program}", { program })[0];

  const scheduleData = (record) => ({
    id: record.id,
    startDate: record.getString("start_date"),
    timezone: record.getString("timezone"),
    status: record.getString("status"),
  });

  const programData = (program, blocks, schedule) => ({
    id: program.id,
    ...require(__hooks + "/program-model-v2-lifecycle.cjs").metadata(app, program),
    status: require(__hooks + "/program-model-v2-lifecycle.cjs").status(app, program),
    ...(require(__hooks + "/program-model-v2-lifecycle.cjs").endedEarly(app, program)
      ? { endedEarly: true, nativeRuntime: true }
      : {}),
    blockCount: blocks.length,
    weekCount: blocks.reduce((total, block) => total + block.getInt("duration_weeks"), 0),
    scheduled: Boolean(schedule),
  });

  const copyFields = (record, keys) =>
    Object.fromEntries(keys.map((key) => [key, record.get(key)]));
  const slotsFor = (db, blockId) =>
    children(db, "paideuo_session_slots", "block", blockId, "weekday,position,id");

  const ownBlock = (db, blockId, programId) => {
    const [block] = find(db, "paideuo_blocks", "id = {:blockId} && program.owner = {:owner}", {
      blockId,
      owner,
    });
    if (!block || (programId !== undefined && block.getString("program") !== programId)) {
      throw new NotFoundError("Block not found.");
    }
    return block;
  };

  const editableBlock = (db) => {
    editableProgram(db);
    return ownBlock(db, blockId, id);
  };

  const nextBlockPosition = (db, programId) => {
    const [last] = db.findRecordsByFilter(
      "paideuo_blocks",
      "program = {:programId}",
      "-position",
      1,
      0,
      { programId },
    );
    return last ? last.getInt("position") + 1 : 1;
  };

  const durationWeeks = () => {
    const duration = body.durationWeeks;
    if (!Number.isInteger(duration) || duration < 1 || duration > 520) {
      throw new BadRequestError("Enter a duration from 1 to 520 whole weeks.");
    }
    return duration;
  };

  const addWeeks = (db, blockId, first, last) => {
    for (let position = first; position <= last; position++) {
      save(db, "paideuo_program_weeks", { block: blockId, position, week_type: "normal" });
    }
  };

  const baselineOf = (slot) => JSON.parse(slot.getString("baseline") || "null");

  const snapshotBaseline = (slot) => {
    const baseline = baselineOf(slot);
    if (baseline) delete baseline.templateId;
    return baseline;
  };

  const copySlots = (db, sourceId, targetId, includeBaseline = false) =>
    new Map(
      slotsFor(db, sourceId).map((slot) => {
        const copy = save(db, "paideuo_session_slots", {
          ...copyFields(slot, ["weekday", "position", "label"]),
          ...(includeBaseline ? { baseline: snapshotBaseline(slot) } : {}),
          block: targetId,
        });
        return [slot.id, copy.id];
      }),
    );

  const { sessionFields, presentComponent, templateSnapshot } = require(
    __hooks + "/prescription-fields.cjs",
  );

  const ownTemplate = (db, templateId) => {
    const [template] = find(
      db,
      "paideuo_session_templates",
      "id = {:templateId} && owner = {:owner}",
      { templateId, owner },
    );
    if (!template) throw new NotFoundError("Template not found.");
    return template;
  };

  const prescriptionFields = (record) =>
    copyFields(record, [
      "title",
      "description",
      "planned_duration_min",
      "planned_duration_max",
      "duration_max_specified",
      "planned_rpe_min",
      "planned_rpe_max",
      "duration_specified",
      "planned_intensity",
      "notes",
      "session_type",
      "optional",
      "required_measurements",
    ]);

  const prescriptionComponents = (db, id) =>
    children(db, "paideuo_training_components", "prescription", id, "position,id");

  const { componentKey, reconcileTrainingComponents } = require(
    __hooks + "/training-components.cjs",
  );

  const componentFields = (component) => ({
    key: componentKey(component),
    ...copyFields(component, [
      "position",
      "name",
      "exercise_id",
      "instructions",
      "duration_min",
      "duration_specified",
      "duration_max",
      "duration_max_specified",
      "external_key",
      "classification",
    ]),
    optional: component.getBool("optional"),
    targets: JSON.parse(component.getString("targets") || "null"),
    sampling_protocol: JSON.parse(component.getString("sampling_protocol") || "null"),
    routine: JSON.parse(component.getString("routine") || "null"),
  });

  const componentValues = require(__hooks + "/prescription-components.js");
  const storedComponent = ({ key, ...component }) => ({
    ...component,
    ...(key ? { external_key: key } : {}),
  });

  const copyPrescription = (db, fields, components, weekId, slotId, templateId = "") => {
    require(__hooks + "/exercise-library.js").assertOwnedReferences(db, owner, components);
    const prescription = save(db, "paideuo_session_prescriptions", {
      ...fields,
      program_week: weekId,
      slot: slotId,
      source_template_id: templateId,
    });
    for (const component of components) {
      save(db, "paideuo_training_components", {
        ...storedComponent(component),
        prescription: prescription.id,
      });
    }
  };

  const sessionSummary = (record) => ({
    weekId: record.getString("program_week"),
    slotId: record.getString("slot"),
    title: record.getString("title"),
    sessionType: record.getString("session_type"),
    optional: record.getBool("optional"),
    requiredMeasurements: JSON.parse(record.getString("required_measurements") || "null") ?? [],
    plannedDurationMin:
      record.getBool("duration_specified") || record.getInt("planned_duration_min") > 0
        ? record.getInt("planned_duration_min")
        : null,
    plannedDurationMax: record.getBool("duration_max_specified")
      ? record.getInt("planned_duration_max")
      : null,
    plannedRpeMin: record.getFloat("planned_rpe_min") || null,
    plannedRpeMax: record.getFloat("planned_rpe_max") || null,
    plannedIntensity: record.getString("planned_intensity") || null,
  });

  const presentPrescription = (record, components) => ({
    ...sessionSummary(record),
    description: record.getString("description"),
    notes: record.getString("notes"),
    components: components.map((component) => ({
      position: component.position,
      ...presentComponent(component),
    })),
  });

  const buildSchedule = (db, programId, blocks, startDate, projection = {}) => {
    const dates = require(__hooks + "/calendar-dates.js");
    const start = dates.parse(startDate);
    const components = new Map();
    for (const row of find(
      db,
      "paideuo_training_components",
      "prescription.program_week.block.program = {:programId}",
      { programId },
      "position,id",
    )) {
      const prescription = row.getString("prescription");
      if (!components.has(prescription)) components.set(prescription, []);
      components.get(prescription).push(presentComponent(componentFields(row)));
    }
    const prescriptions = new Map();
    for (const row of find(
      db,
      "paideuo_session_prescriptions",
      "program_week.block.program = {:programId}",
      { programId },
      "id",
    )) {
      const weekId = row.getString("program_week");
      if (!prescriptions.has(weekId)) prescriptions.set(weekId, []);
      prescriptions.get(weekId).push(row);
    }
    const sessions = [];
    let blockOffset = 0;
    for (const block of blocks) {
      if (block.id === projection.removeBlock) continue;
      const duration =
        projection.blockId === block.id ? projection.duration : block.getInt("duration_weeks");
      const slots = new Map(slotsFor(db, block.id).map((slot) => [slot.id, slot]));
      for (const week of children(db, "paideuo_program_weeks", "block", block.id, "position")) {
        if (week.getInt("position") > duration) continue;
        const weekOffset = blockOffset + (week.getInt("position") - 1) * 7;
        for (const row of prescriptions.get(week.id) || []) {
          if (row.getString("slot") === projection.removeSlot) continue;
          const slot = slots.get(row.getString("slot"));
          if (!slot)
            throw new BadRequestError("A prescription references a slot outside its block.");
          const day = new Date(start.getTime());
          day.setUTCDate(day.getUTCDate() + weekOffset + slot.getInt("weekday") - 1);
          const {
            title,
            optional,
            requiredMeasurements,
            plannedDurationMin,
            plannedDurationMax,
            plannedRpeMin,
            plannedRpeMax,
            plannedIntensity,
          } = sessionSummary(row);
          if (day.getUTCFullYear() > 9999) {
            throw new BadRequestError("This program extends beyond the supported calendar dates.");
          }
          sessions.push({
            sourcePrescriptionId: row.id,
            sourceAttribution: {
              blockId: block.id,
              blockName: block.getString("name"),
              weekId: week.id,
              weekPosition: week.getInt("position"),
              weekLabel: week.getString("label"),
            },
            scheduledDate: dates.format(day),
            slotPosition: slot.getInt("position"),
            prescription: {
              title,
              sessionType: row.getString("session_type"),
              ...(optional ? { optional: true } : {}),
              ...(requiredMeasurements.length ? { requiredMeasurements } : {}),
              description: row.getString("description"),
              notes: row.getString("notes"),
              plannedDurationMin,
              plannedDurationMax,
              plannedRpeMin,
              plannedRpeMax,
              plannedIntensity,
              components: components.get(row.id) || [],
            },
          });
        }
      }
      blockOffset += duration * 7;
    }
    return sessions.sort(
      (a, b) =>
        a.scheduledDate.localeCompare(b.scheduledDate) ||
        a.slotPosition - b.slotPosition ||
        a.sourcePrescriptionId.localeCompare(b.sourcePrescriptionId),
    );
  };

  const sourceRevision = (sessions) => $security.sha256(JSON.stringify(sessions));

  const scheduledRows = (db, schedule, includeDeleted = false) =>
    find(
      db,
      "paideuo_scheduled_sessions",
      "schedule = {:schedule}" + (includeDeleted ? "" : " && deleted = false"),
      { schedule: schedule.id },
      "id",
    );

  const desiredSessions = (db, schedule, projection) =>
    buildSchedule(
      db,
      id,
      children(db, "paideuo_blocks", "program", id, "position,id"),
      schedule.getString("start_date"),
      projection,
    );

  const reviewSchedule = (db, schedule) => {
    const revisions = require(__hooks + "/schedule-revisions.js");
    return revisions.compare(
      scheduledRows(db, schedule, true),
      desiredSessions(db, schedule),
      revisions.todayFor(schedule),
    );
  };

  const createScheduledSession = (db, schedule, session) =>
    save(db, "paideuo_scheduled_sessions", {
      schedule: schedule.id,
      source_prescription_id: session.sourcePrescriptionId,
      source_attribution: session.sourceAttribution,
      scheduled_date: session.scheduledDate,
      original_date: session.scheduledDate,
      program_date: session.scheduledDate,
      slot_position: session.slotPosition,
      prescription_snapshot: session.prescription,
      status: "planned",
    });

  const unscheduleProgram = (tx) => {
    const schedule = scheduleFor(tx, id);
    if (!schedule) throw new BadRequestError("This program has no scheduled workouts.");
    for (const row of scheduledRows(tx, schedule, true)) tx.delete(row);
    for (const receipt of children(
      tx,
      "paideuo_schedule_revision_receipts",
      "schedule",
      schedule.id,
    )) {
      tx.delete(receipt);
    }
    tx.delete(schedule);
  };

  const weekDates = (db, schedule) => {
    const dates = require(__hooks + "/calendar-dates.js");
    const start = dates.parse(schedule.getString("start_date"));
    const result = new Map();
    let blockOffset = 0;
    for (const block of children(db, "paideuo_blocks", "program", id, "position,id")) {
      for (const week of children(db, "paideuo_program_weeks", "block", block.id, "position,id")) {
        const day = new Date(start.getTime());
        day.setUTCDate(day.getUTCDate() + blockOffset + (week.getInt("position") - 1) * 7);
        result.set(week.id, day);
      }
      blockOffset += block.getInt("duration_weeks") * 7;
    }
    return result;
  };

  const preserveStructure = (tx, change) => {
    const schedule = scheduleFor(tx, id);
    if (!schedule) return change();
    const revisions = require(__hooks + "/schedule-revisions.js");
    const today = revisions.todayFor(schedule);
    const cutoff = require(__hooks + "/calendar-dates.js").parse(today);
    const priorWeeks = weekDates(tx, schedule);
    const prior = new Map(
      desiredSessions(tx, schedule).map((session) => [
        session.sourcePrescriptionId,
        session.scheduledDate,
      ]),
    );
    change();
    const revisedWeeks = weekDates(tx, schedule);
    for (const [weekId, start] of priorWeeks) {
      if (start < cutoff && +revisedWeeks.get(weekId) !== +start) {
        throw new BadRequestError(
          "Training weeks that began before today cannot be moved or removed.",
        );
      }
    }
    for (const [weekId, start] of revisedWeeks) {
      if (start < cutoff && +priorWeeks.get(weekId) !== +start) {
        throw new BadRequestError("Training weeks cannot be added or moved into the past.");
      }
    }
    const next = new Map(
      desiredSessions(tx, schedule).map((session) => [
        session.sourcePrescriptionId,
        session.scheduledDate,
      ]),
    );
    for (const row of scheduledRows(tx, schedule)) {
      const source = row.getString("source_prescription_id");
      if (revisions.isProtected(row, today) && prior.get(source) !== next.get(source)) {
        throw new BadRequestError(
          "This change would remove or move the source of a protected calendar session.",
        );
      }
    }
  };

  const structureImpact = (db, projection) => {
    const schedule = scheduleFor(db, id);
    if (!schedule) return [];
    const prior = new Map(
      desiredSessions(db, schedule).map((session) => [session.sourcePrescriptionId, session]),
    );
    const next = new Map(
      desiredSessions(db, schedule, projection).map((session) => [
        session.sourcePrescriptionId,
        session,
      ]),
    );
    return scheduledRows(db, schedule).flatMap((row) => {
      const source = row.getString("source_prescription_id");
      const before = prior.get(source);
      const after = next.get(source);
      if (
        !before ||
        (after?.scheduledDate === before.scheduledDate &&
          after.slotPosition === before.slotPosition)
      )
        return [];
      return [
        {
          id: row.id,
          title: JSON.parse(row.getString("prescription_snapshot")).title,
          scheduledDate: row.getString("scheduled_date"),
          revisedProgramDate: after?.scheduledDate ?? null,
          status: row.getString("status"),
          manuallyMoved: row.getBool("manually_moved"),
        },
      ];
    });
  };

  const copyBlock = (tx, block, programId, position, name) => {
    const newBlock = save(tx, "paideuo_blocks", {
      ...copyFields(block, ["objective", "duration_weeks"]),
      name,
      position,
      program: programId,
    });
    const slots = copySlots(tx, block.id, newBlock.id, true);
    for (const week of children(tx, "paideuo_program_weeks", "block", block.id, "position")) {
      const newWeek = save(tx, "paideuo_program_weeks", {
        ...copyFields(week, ["position", "label", "focus", "week_type"]),
        block: newBlock.id,
      });
      for (const prescription of children(
        tx,
        "paideuo_session_prescriptions",
        "program_week",
        week.id,
      )) {
        const slot = slots.get(prescription.getString("slot"));
        if (!slot) throw new BadRequestError("A prescription references a slot outside its block.");
        copyPrescription(
          tx,
          prescriptionFields(prescription),
          prescriptionComponents(tx, prescription.id).map(componentFields),
          newWeek.id,
          slot,
        );
      }
    }
    return newBlock;
  };

  const slotData = (slot) => ({
    id: slot.id,
    label: slot.getString("label"),
    baselineName: baselineOf(slot)?.name ?? null,
    templateId: baselineOf(slot)?.templateId ?? null,
    weekday: slot.getInt("weekday"),
    position: slot.getInt("position"),
  });

  const blockPrescriptions = (db, blockId) =>
    find(db, "paideuo_session_prescriptions", "program_week.block = {:blockId}", { blockId }, "id");

  const deletePrescriptions = (tx, records) => {
    for (const prescription of records) {
      for (const component of prescriptionComponents(tx, prescription.id)) tx.delete(component);
      tx.delete(prescription);
    }
  };

  const deleteBlock = (tx, block, weeks, prescriptions) => {
    deletePrescriptions(tx, prescriptions);
    for (const week of weeks) tx.delete(week);
    for (const slot of slotsFor(tx, block.id)) tx.delete(slot);
    tx.delete(block);
  };

  const deleteImportReceipts = (tx, programId) => {
    const collection = "paideuo_import_operations";
    try {
      tx.findCollectionByNameOrId(collection);
    } catch (error) {
      // Installations provisioned from a collections export may lack import receipt storage.
      if (String(error) === "GoError: sql: no rows in result set") return;
      throw error;
    }
    const receipts = find(
      tx,
      collection,
      "owner = {:owner} && (result_json.rows.programId = {:id} || result_json.rows.0.programId = {:id})",
      { owner, id: programId },
    );
    for (const receipt of receipts) tx.delete(receipt);
  };

  const previewData = (weeks, prescriptions) => ({
    weekIds: weeks.map((week) => week.id),
    prescriptionIds: prescriptions.map((prescription) => prescription.id),
  });

  const confirmPreview = (weeks, prescriptions, impact) => {
    const expected = previewData(weeks, prescriptions);
    for (const key of ["weekIds", "prescriptionIds"]) {
      const supplied = body.confirmation && body.confirmation[key];
      if (
        !Array.isArray(supplied) ||
        supplied.length !== expected[key].length ||
        supplied.some((value, index) => value !== expected[key][index])
      ) {
        throw new BadRequestError("The affected records have changed. Review a fresh preview.");
      }
    }
    const suppliedImpact = body.confirmation?.scheduledSessions ?? [];
    if (
      !Array.isArray(suppliedImpact) ||
      suppliedImpact.length !== impact.length ||
      impact.some((session, index) =>
        Object.keys(session).some((key) => suppliedImpact[index]?.[key] !== session[key]),
      )
    ) {
      throw new BadRequestError("The affected calendar sessions changed. Review a fresh preview.");
    }
  };

  if (method === "GET" && id === "block-sources" && action === undefined) {
    const programs = find(app, "paideuo_programs", "owner = {:owner}", { owner }, "name,id");
    const byId = new Map(programs.map((program) => [program.id, program.getString("name")]));
    const blocks = find(app, "paideuo_blocks", "program.owner = {:owner}", { owner }, "name,id");
    return event.json(
      200,
      blocks.map((block) => ({
        id: block.id,
        name: block.getString("name"),
        programName: byId.get(block.getString("program")),
      })),
    );
  }

  const isCellRoute =
    blockAction === "weeks" &&
    slotAction === "cells" &&
    remaining[0] &&
    (remaining.length === 1 || (remaining.length === 2 && remaining[1] === "template"));
  if (id && action === "blocks" && blockId && (!remaining.length || isCellRoute)) {
    if (method === "GET" && blockAction === undefined) {
      const block = ownBlock(app, blockId, id);
      const weeks = children(app, "paideuo_program_weeks", "block", blockId, "position");
      return event.json(200, {
        ...blockData(block),
        editable: isEditable(ownProgram(app, id)),
        scheduled: Boolean(scheduleFor(app, id)),
        weeks: weeks.map((week) => ({
          id: week.id,
          position: week.getInt("position"),
          label: week.getString("label"),
          focus: week.getString("focus"),
          weekType: week.getString("week_type"),
        })),
        slots: slotsFor(app, blockId).map(slotData),
        prescriptions: blockPrescriptions(app, blockId).map(sessionSummary),
      });
    }

    if (method === "GET" && blockAction === "compare-weeks" && slotId === undefined) {
      const query = event.request.url.query();
      const left = query.get("left");
      const right = query.get("right");
      if (!left || !right || left === right) {
        throw new BadRequestError("Choose two distinct weeks.");
      }
      let prescriptions;
      app.runInTransaction((tx) => {
        ownBlock(tx, blockId, id);
        const params = { blockId, left, right };
        const pair = "(id = {:left} || id = {:right})";
        const weeks = find(tx, "paideuo_program_weeks", `block = {:blockId} && ${pair}`, params);
        if (weeks.length !== 2) throw new NotFoundError("Week not found.");
        const records = find(
          tx,
          "paideuo_session_prescriptions",
          "program_week.block = {:blockId} && (program_week = {:left} || program_week = {:right})",
          params,
        );
        const components = new Map();
        for (const row of find(
          tx,
          "paideuo_training_components",
          "prescription.program_week.block = {:blockId} && (prescription.program_week = {:left} || prescription.program_week = {:right})",
          params,
          "position,id",
        )) {
          const key = row.getString("prescription");
          if (!components.has(key)) components.set(key, []);
          components.get(key).push(componentFields(row));
        }
        prescriptions = records.map((record) =>
          presentPrescription(record, components.get(record.id) ?? []),
        );
      });
      return event.json(200, prescriptions);
    }

    if (blockAction === "weeks" && slotId) {
      const weekId = slotId;
      const ownWeek = (db, requestedId) => {
        const [week] = find(
          db,
          "paideuo_program_weeks",
          "id = {:requestedId} && block = {:blockId}",
          {
            requestedId,
            blockId,
          },
        );
        if (!week) throw new NotFoundError("Week not found.");
        return week;
      };
      const requireSlot = (db, requestedId) => {
        const [slot] = find(
          db,
          "paideuo_session_slots",
          "id = {:requestedId} && block = {:blockId}",
          {
            requestedId,
            blockId,
          },
        );
        if (!slot) throw new NotFoundError("Slot not found.");
      };

      if (method === "PATCH" && slotAction === undefined) {
        if (body.weekType !== undefined && !["normal", "recovery"].includes(body.weekType))
          throw new BadRequestError("Choose a week type.");
        app.runInTransaction((tx) => {
          editableBlock(tx);
          const week = ownWeek(tx, weekId);
          if (body.label !== undefined) week.set("label", text("label", 10000));
          if (body.focus !== undefined) week.set("focus", text("focus", 10000));
          if (body.weekType !== undefined) week.set("week_type", body.weekType);
          tx.save(week);
        });
        return event.json(200, { id: weekId });
      }

      const weekRecords = (db, requestedId) =>
        children(db, "paideuo_session_prescriptions", "program_week", requestedId, "id");
      const snapshot = (db, record) => ({
        id: record.id,
        templateId: record.getString("source_template_id"),
        slot: record.getString("slot"),
        fields: prescriptionFields(record),
        components: prescriptionComponents(db, record.id).map(componentFields),
      });
      const revision = (value) => $security.sha256(JSON.stringify(value));

      if (isCellRoute) {
        const cellSlot = remaining[0];
        const readCell = (db) => {
          ownBlock(db, blockId, id);
          ownWeek(db, weekId);
          requireSlot(db, cellSlot);
          return weekRecords(db, weekId).find((record) => record.getString("slot") === cellSlot);
        };

        const requireCurrent = (tx) => {
          const record = readCell(tx);
          if (body.revision !== revision(record ? snapshot(tx, record) : null)) {
            throw new BadRequestError("This session changed. Reopen it before saving.");
          }
          return record;
        };

        if (remaining[1] === "template") {
          if (method === "PATCH") {
            const templateId = text("templateId", 15, true);
            app.runInTransaction((tx) => {
              editableProgram(tx);
              const record = requireCurrent(tx);
              const baseline = templateSnapshot(ownTemplate(tx, templateId));
              const fields = sessionFields({
                ...baseline,
                title: baseline.name,
                notes: record?.getString("notes"),
              });
              const components = componentValues(baseline.components);
              if (record) {
                for (const [key, value] of Object.entries(fields)) record.set(key, value);
                record.set("source_template_id", templateId);
                tx.save(record);
                require(__hooks + "/exercise-library.js").assertOwnedReferences(
                  tx,
                  owner,
                  components,
                );
                reconcileTrainingComponents(tx, record.id, components);
              } else {
                copyPrescription(tx, fields, components, weekId, cellSlot, templateId);
              }
            });
            return event.json(200, { weekId, slotId: cellSlot });
          }
          if (method !== "POST") throw new NotFoundError();
          const name = text("name", 200, true);
          let templateId;
          app.runInTransaction((tx) => {
            const record = requireCurrent(tx);
            if (!record) throw new NotFoundError("Prescription not found.");
            const data = sessionSummary(record);
            const template = save(tx, "paideuo_session_templates", {
              owner,
              name,
              description: record.getString("description"),
              session_type: record.getString("session_type"),
              planned_duration_min: data.plannedDurationMin,
              planned_duration_max: data.plannedDurationMax,
              planned_rpe_min: data.plannedRpeMin,
              planned_rpe_max: data.plannedRpeMax,
              planned_intensity: data.plannedIntensity ?? "",
              optional: data.optional,
              required_measurements: data.requiredMeasurements,
              components: prescriptionComponents(tx, record.id)
                .map(componentFields)
                .map(presentComponent),
            });
            templateId = template.id;
          });
          return event.json(201, { id: templateId });
        }

        if (method === "DELETE") {
          app.runInTransaction((tx) => {
            editableProgram(tx);
            const record = requireCurrent(tx);
            if (!record) throw new NotFoundError("Prescription not found.");
            deletePrescriptions(tx, [record]);
          });
          return event.json(200, { weekId, slotId: cellSlot });
        }

        if (method === "GET") {
          const record = readCell(app);
          if (!record) return event.json(200, { prescription: null, revision: revision(null) });
          const data = snapshot(app, record);
          return event.json(200, {
            revision: revision(data),
            prescription: presentPrescription(record, data.components),
            templateId: data.templateId || null,
          });
        }

        if (method === "PATCH") {
          let saved;
          app.runInTransaction((tx) => {
            editableProgram(tx);
            let record = requireCurrent(tx);
            const prior = record ? sessionSummary(record) : {};
            const input = {
              description: record?.getString("description") ?? "",
              notes: record?.getString("notes") ?? "",
              plannedDurationMin: null,
              plannedIntensity: null,
              optional: false,
              ...prior,
              ...body,
              plannedRpeMin:
                body.plannedRpeMin !== undefined
                  ? body.plannedRpeMin
                  : (body.plannedRpe?.min ?? prior.plannedRpeMin),
              plannedRpeMax:
                body.plannedRpeMax !== undefined
                  ? body.plannedRpeMax
                  : (body.plannedRpe?.max ?? prior.plannedRpeMax),
            };
            const duration = input.plannedDurationMin;
            const durationMax = input.plannedDurationMax ?? null;
            const rpeMin = input.plannedRpeMin ?? null;
            const rpeMax = input.plannedRpeMax ?? null;
            const intensity = input.plannedIntensity;
            if (duration !== null && (!Number.isSafeInteger(duration) || duration < 0)) {
              throw new BadRequestError(
                "Enter a nonnegative whole number of minutes or clear the duration.",
              );
            }
            if (durationMax !== null && (!Number.isSafeInteger(durationMax) || durationMax < 0)) {
              throw new BadRequestError("Enter a nonnegative whole maximum duration or clear it.");
            }
            if (duration !== null && durationMax !== null && durationMax < duration) {
              throw new BadRequestError(
                "Maximum duration must be greater than or equal to minimum duration.",
              );
            }
            for (const rpe of [rpeMin, rpeMax]) {
              if (rpe !== null && (!Number.isFinite(rpe) || rpe < 1 || rpe > 10)) {
                throw new BadRequestError("Enter a session RPE from 1 to 10 or clear it.");
              }
            }
            if (rpeMin !== null && rpeMax !== null && rpeMax < rpeMin) {
              throw new BadRequestError(
                "Maximum RPE must be greater than or equal to minimum RPE.",
              );
            }
            if (
              intensity !== null &&
              !["easy", "moderate", "hard", "maximal"].includes(intensity)
            ) {
              throw new BadRequestError("Choose a planned intensity.");
            }
            const { sessionTypes } = require(__hooks + "/training-prescription.cjs");
            if (!sessionTypes.includes(input.sessionType)) {
              throw new BadRequestError("Choose a session type.");
            }
            if (typeof input.optional !== "boolean") {
              throw new BadRequestError("Choose a valid optional setting for the session.");
            }
            const values = sessionFields({
              title: text("title", 200, true, input),
              description: text("description", 10000, false, input),
              notes: text("notes", 10000, false, input),
              sessionType: input.sessionType,
              optional: input.optional,
              requiredMeasurements: input.requiredMeasurements,
              plannedDurationMin: duration,
              plannedDurationMax: durationMax,
              plannedRpeMin: rpeMin,
              plannedRpeMax: rpeMax,
              plannedIntensity: intensity,
            });
            const components =
              input.components === undefined
                ? undefined
                : componentValues(
                    input.components,
                    record ? snapshot(tx, record).components.map(presentComponent) : [],
                  );

            if (record) {
              record.set("source_template_id", "");
              for (const [key, value] of Object.entries(values)) record.set(key, value);
              tx.save(record);
            } else {
              record = save(tx, "paideuo_session_prescriptions", {
                ...values,
                program_week: weekId,
                slot: cellSlot,
              });
            }
            if (components) {
              require(__hooks + "/exercise-library.js").assertOwnedReferences(
                tx,
                owner,
                components,
              );
              reconcileTrainingComponents(tx, record.id, components);
            }
            const storedRecord = tx.findRecordById("paideuo_session_prescriptions", record.id);
            const data = snapshot(tx, storedRecord);
            if (components) {
              const storedByKey = new Map(
                data.components.map((component) => [component.key, component]),
              );
              for (const expected of components) {
                const stored = storedByKey.get(expected.key);
                if (
                  (expected.classification ?? "") !== (stored?.classification ?? "") ||
                  expected.sampling_protocol?.kind !== stored?.sampling_protocol?.kind ||
                  expected.sampling_protocol?.intervalMinutes !==
                    stored?.sampling_protocol?.intervalMinutes
                ) {
                  throw new ApiError(
                    409,
                    "The database did not retain the component classification or sampling protocol. Check the PocketBase training component fields classification and sampling_protocol before retrying.",
                  );
                }
              }
            }
            saved = {
              weekId,
              slotId: cellSlot,
              revision: revision(data),
              prescription: presentPrescription(storedRecord, data.components),
              templateId: data.templateId || null,
            };
          });
          return event.json(200, saved);
        }
      }

      if (method === "POST" && ["copy-preview", "copy"].includes(slotAction)) {
        const destinationId = text("destinationWeekId", 100, true);
        const chosenSlot = text("slotId", 100);
        const destinationSlot = text("destinationSlotId", 100) || chosenSlot;
        if (
          (!chosenSlot && body.destinationSlotId !== undefined) ||
          (destinationId === weekId && destinationSlot === chosenSlot)
        ) {
          throw new BadRequestError("Choose a different destination.");
        }
        const prepare = (db) => {
          ownBlock(db, blockId, id);
          ownWeek(db, weekId);
          ownWeek(db, destinationId);
          if (chosenSlot) {
            requireSlot(db, chosenSlot);
            if (destinationSlot !== chosenSlot) requireSlot(db, destinationSlot);
          }
          const matching = (requestedId, requestedSlot) =>
            weekRecords(db, requestedId).filter(
              (record) => !requestedSlot || record.getString("slot") === requestedSlot,
            );
          const source = matching(weekId, chosenSlot).map((record) => snapshot(db, record));
          if (chosenSlot && !source.length)
            throw new BadRequestError("The source cell has no prescription.");
          const destination = matching(destinationId, destinationSlot);
          const before = destination.map((record) => snapshot(db, record));
          const sourceSlots = new Set(source.map(({ slot }) => destinationSlot || slot));
          return {
            source,
            destination,
            preview: {
              revision: revision([
                weekId,
                destinationId,
                chosenSlot,
                destinationSlot,
                source,
                before,
              ]),
              copied: source.length,
              replaced: before.filter(({ slot }) => sourceSlots.has(slot)).length,
              removed: before.filter(({ slot }) => !sourceSlots.has(slot)).length,
            },
          };
        };
        if (slotAction === "copy-preview") {
          let preview;
          app.runInTransaction((tx) => {
            preview = prepare(tx).preview;
          });
          return event.json(200, preview);
        }
        let summary;
        app.runInTransaction((tx) => {
          editableProgram(tx);
          const { source, destination, preview } = prepare(tx);
          if (body.revision !== preview.revision) {
            throw new BadRequestError(
              "The affected prescriptions changed. Review a fresh preview.",
            );
          }
          deletePrescriptions(tx, destination);
          for (const { slot, fields, components } of source) {
            copyPrescription(tx, fields, components, destinationId, destinationSlot || slot);
          }
          summary = preview;
        });
        return event.json(200, summary);
      }
      throw new NotFoundError();
    }

    if (method === "POST" && blockAction === "initialize-weeks" && slotId === undefined) {
      let created = 0;
      app.runInTransaction((tx) => {
        editableBlock(tx);
        const slots = slotsFor(tx, blockId)
          .map((slot) => ({ id: slot.id, baseline: baselineOf(slot) }))
          .filter(({ baseline }) => baseline !== null);
        const weeks = children(tx, "paideuo_program_weeks", "block", blockId, "position");
        const existing = new Set(
          blockPrescriptions(tx, blockId).map(
            (record) => `${record.getString("program_week")}/${record.getString("slot")}`,
          ),
        );
        for (const week of weeks) {
          for (const { id: slot, baseline } of slots) {
            if (existing.has(`${week.id}/${slot}`)) continue;
            copyPrescription(
              tx,
              sessionFields({ ...baseline, title: baseline.name }),
              componentValues(baseline.components),
              week.id,
              slot,
              baseline.templateId,
            );
            created++;
          }
        }
      });
      return event.json(200, { created });
    }

    if (method === "PATCH" && blockAction === undefined) {
      app.runInTransaction((tx) => {
        const block = editableBlock(tx);
        if (body.name !== undefined) block.set("name", text("name", 200, true));
        if (body.objective !== undefined) block.set("objective", text("objective", 10000));
        tx.save(block);
      });
      return event.json(200, { id: blockId });
    }

    if (
      method === "POST" &&
      slotId === undefined &&
      ["resize-preview", "resize"].includes(blockAction)
    ) {
      const duration = durationWeeks();
      const affected = (db) => {
        const weeks = find(
          db,
          "paideuo_program_weeks",
          "block = {:blockId} && position > {:duration}",
          { blockId, duration },
          "position",
        );
        const prescriptions = find(
          db,
          "paideuo_session_prescriptions",
          "program_week.block = {:blockId} && program_week.position > {:duration}",
          { blockId, duration },
          "id",
        );
        return { weeks, prescriptions };
      };
      const projection = { blockId, duration };
      if (blockAction === "resize-preview") {
        ownBlock(app, blockId, id);
        const { weeks, prescriptions } = affected(app);
        return event.json(200, {
          ...previewData(weeks, prescriptions),
          scheduledSessions: structureImpact(app, projection),
        });
      }
      app.runInTransaction((tx) => {
        const block = editableBlock(tx);
        const current = block.getInt("duration_weeks");
        const { weeks, prescriptions } = affected(tx);
        const impact = structureImpact(tx, projection);
        if (current > duration || body.confirmation !== undefined || impact.length) {
          confirmPreview(weeks, prescriptions, impact);
        }
        preserveStructure(tx, () => {
          deletePrescriptions(tx, prescriptions);
          weeks.forEach((week) => tx.delete(week));
          addWeeks(tx, blockId, current + 1, duration);
          block.set("duration_weeks", duration);
          tx.save(block);
        });
      });
      return event.json(200, { id: blockId });
    }

    if (
      method === "POST" &&
      slotId === undefined &&
      ["delete-preview", "delete"].includes(blockAction)
    ) {
      const affected = (db) => ({
        weeks: children(db, "paideuo_program_weeks", "block", blockId, "position"),
        prescriptions: blockPrescriptions(db, blockId),
        impact: structureImpact(db, { removeBlock: blockId }),
      });
      if (blockAction === "delete-preview") {
        ownBlock(app, blockId, id);
        const { weeks, prescriptions, impact } = affected(app);
        return event.json(200, {
          ...previewData(weeks, prescriptions),
          scheduledSessions: impact,
        });
      }
      app.runInTransaction((tx) => {
        const block = editableBlock(tx);
        const { weeks, prescriptions, impact } = affected(tx);
        confirmPreview(weeks, prescriptions, impact);
        preserveStructure(tx, () => {
          deleteBlock(tx, block, weeks, prescriptions);
          const remaining = children(tx, "paideuo_blocks", "program", id, "position");
          remaining.forEach((item, index) => {
            if (item.getInt("position") === index + 1) return;
            item.set("position", index + 1);
            tx.save(item);
          });
        });
      });
      return event.json(200, { id: blockId, deleted: true });
    }

    if (method === "POST" && blockAction === "duplicate" && slotId === undefined) {
      const destinationId = text("destinationProgramId", 100, true);
      let copyId;
      app.runInTransaction((tx) => {
        const source = ownBlock(tx, blockId, id);
        editableProgram(tx, destinationId);
        const name = Array.from(source.getString("name")).slice(0, 193).join("") + " (copy)";
        copyId = copyBlock(
          tx,
          source,
          destinationId,
          nextBlockPosition(tx, destinationId),
          name,
        ).id;
      });
      return event.json(201, { id: copyId, programId: destinationId });
    }

    if (blockAction !== "slots") throw new NotFoundError();

    const weekdayValue = () => {
      const weekday = body.weekday;
      if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) {
        throw new BadRequestError("Choose a day of the week.");
      }
      return weekday;
    };
    const ownSlot = (db) => {
      const [slot] = find(db, "paideuo_session_slots", "id = {:slotId} && block = {:blockId}", {
        slotId,
        blockId,
      });
      if (!slot) throw new NotFoundError("Slot not found.");
      return slot;
    };
    const daySlots = (db, weekday) =>
      find(
        db,
        "paideuo_session_slots",
        "block = {:blockId} && weekday = {:weekday}",
        { blockId, weekday },
        "position,id",
      );
    const nextSlotPosition = (db, weekday) => {
      const slots = daySlots(db, weekday);
      return slots.length ? slots[slots.length - 1].getInt("position") + 1 : 1;
    };
    const slotPrescriptions = (db) =>
      children(db, "paideuo_session_prescriptions", "slot", slotId, "id");

    if (method === "POST" && slotId === undefined) {
      const weekday = weekdayValue();
      const label = text("label", 200, true);
      let newSlotId;
      app.runInTransaction((tx) => {
        editableBlock(tx);
        newSlotId = save(tx, "paideuo_session_slots", {
          block: blockId,
          weekday,
          label,
          position: nextSlotPosition(tx, weekday),
        }).id;
      });
      return event.json(201, { id: newSlotId });
    }

    if (method === "PATCH" && slotId && slotAction === undefined) {
      app.runInTransaction((tx) => {
        editableBlock(tx);
        const slot = ownSlot(tx);
        const weekday = body.weekday === undefined ? slot.getInt("weekday") : weekdayValue();
        const weekdayChanged = slot.getInt("weekday") !== weekday;
        const update = () => {
          if (weekdayChanged) {
            slot.set("position", nextSlotPosition(tx, weekday));
            slot.set("weekday", weekday);
          }
          if (body.label !== undefined) slot.set("label", text("label", 200, true));
          tx.save(slot);
        };
        if (weekdayChanged) preserveStructure(tx, update);
        else update();
      });
      return event.json(200, { id: slotId });
    }

    if (method === "PATCH" && slotId && slotAction === "baseline") {
      const templateId = body.templateId;
      if (templateId !== null && (typeof templateId !== "string" || !templateId)) {
        throw new BadRequestError("Choose a session template or clear the baseline.");
      }
      app.runInTransaction((tx) => {
        editableBlock(tx);
        const slot = ownSlot(tx);
        const baseline =
          templateId === null
            ? null
            : { ...templateSnapshot(ownTemplate(tx, templateId)), templateId };
        slot.set("baseline", baseline);
        tx.save(slot);
      });
      return event.json(200, { id: slotId });
    }

    if (method === "POST" && slotId && slotAction === "move") {
      if (body.offset !== -1 && body.offset !== 1) throw new BadRequestError("Choose a direction.");
      app.runInTransaction((tx) => {
        editableBlock(tx);
        const slot = ownSlot(tx);
        const slots = Array.from(daySlots(tx, slot.getInt("weekday")));
        const index = slots.findIndex((candidate) => candidate.id === slot.id);
        const destination = index + body.offset;
        if (destination < 0 || destination >= slots.length) {
          throw new BadRequestError("The slot cannot move farther in that direction.");
        }
        [slots[index], slots[destination]] = [slots[destination], slots[index]];
        slots.forEach((record, position) => {
          record.set("position", position + 1);
          tx.save(record);
        });
      });
      return event.json(200, { id: slotId });
    }

    if (method === "POST" && slotId && slotAction === "remove-preview") {
      ownBlock(app, blockId, id);
      ownSlot(app);
      return event.json(200, {
        ...previewData([], slotPrescriptions(app)),
        scheduledSessions: structureImpact(app, { removeSlot: slotId }),
      });
    }

    if (method === "POST" && slotId && slotAction === "remove") {
      app.runInTransaction((tx) => {
        editableBlock(tx);
        const slot = ownSlot(tx);
        const prescriptions = slotPrescriptions(tx);
        confirmPreview([], prescriptions, structureImpact(tx, { removeSlot: slotId }));
        preserveStructure(tx, () => {
          deletePrescriptions(tx, prescriptions);
          tx.delete(slot);
        });
      });
      return event.json(200, { id: slotId });
    }

    throw new NotFoundError();
  }

  if (method === "GET" && id && action === "training-load" && blockId === undefined) {
    const { rollup } = require(__hooks + "/training-load.js");
    const { completionCollection, completionData } = require(__hooks + "/calendar-sessions.js");
    let report;
    app.runInTransaction((tx) => {
      ownProgram(tx, id);
      const schedule = scheduleFor(tx, id);
      if (!schedule) throw new NotFoundError("Program schedule not found.");
      const completions = new Map(
        find(tx, completionCollection, "session.schedule = {:schedule}", {
          schedule: schedule.id,
        }).map((row) => [row.getString("session"), completionData(row)]),
      );
      const v2 = require(__hooks + "/program-model-v2-calendar-read.cjs").reader(tx, owner);
      const sessions = scheduledRows(tx, schedule).map((row) => {
        const projected = v2.project(row, {
          scheduledDate: row.getString("scheduled_date"),
          status: row.getString("status"),
          prescription: JSON.parse(row.getString("prescription_snapshot")),
          completion: completions.get(row.id),
        });
        return {
          scheduledDate: projected.scheduledDate,
          completed: projected.status === "completed",
          plannedMinutes: projected.prescription.plannedDurationMin ?? null,
          sessionType: projected.prescription.sessionType,
          prescription: projected.prescription,
          plannedIntensity: projected.prescription.plannedIntensity,
          completion: projected.completion,
        };
      });
      const weekCount = children(tx, "paideuo_blocks", "program", id).reduce(
        (count, block) => count + block.getInt("duration_weeks"),
        0,
      );
      report = rollup(sessions, schedule.getString("start_date"), weekCount);
    });
    return event.json(200, report);
  }

  if (method === "GET" && id && action === "compliance" && blockId === undefined) {
    const { rollup } = require(__hooks + "/compliance.js");
    const { todayFor } = require(__hooks + "/schedule-revisions.js");
    const { completionCollection, completionData, statusFor } = require(
      __hooks + "/calendar-sessions.js",
    );
    let report;
    app.runInTransaction((tx) => {
      ownProgram(tx, id);
      const schedule = scheduleFor(tx, id);
      if (!schedule) throw new NotFoundError("Program schedule not found.");
      const measured = new Map(
        find(tx, completionCollection, "session.schedule = {:schedule}", {
          schedule: schedule.id,
        }).map((row) => [row.getString("session"), completionData(row)]),
      );
      const today = todayFor(schedule);
      const v2 = require(__hooks + "/program-model-v2-calendar-read.cjs").reader(tx, owner);
      const sessions = scheduledRows(tx, schedule).map((row) => {
        const projected = v2.project(row, {
          source: JSON.parse(row.getString("source_attribution") || "null"),
          scheduledDate: row.getString("scheduled_date"),
          status: statusFor(row, today),
          prescription: JSON.parse(row.getString("prescription_snapshot")),
          completion: measured.get(row.id),
        });
        return {
          ...projected,
          planned: projected.prescription.plannedDurationMin ?? null,
          plannedIntensity: projected.prescription.plannedIntensity ?? null,
          actual: projected.completion?.actualDurationMin ?? null,
        };
      });
      const weeksByBlock = new Map();
      for (const week of find(
        tx,
        "paideuo_program_weeks",
        "block.program = {:id}",
        { id },
        "position,id",
      )) {
        const blockId = week.getString("block");
        if (!weeksByBlock.has(blockId)) weeksByBlock.set(blockId, []);
        weeksByBlock.get(blockId).push({
          id: week.id,
          position: week.getInt("position"),
          label: week.getString("label"),
          historical: false,
        });
      }
      const blocks = children(tx, "paideuo_blocks", "program", id, "position,id").map((block) => ({
        id: block.id,
        name: block.getString("name"),
        weeks: weeksByBlock.get(block.id) ?? [],
      }));
      report = rollup(sessions, blocks, today);
    });
    return event.json(200, report);
  }

  if (method === "GET" && action === undefined) {
    if (!id) {
      const programs = find(app, "paideuo_programs", "owner = {:owner}", { owner }, "-updated,id");
      const blocks = find(app, "paideuo_blocks", "program.owner = {:owner}", { owner });
      const byProgram = new Map();
      for (const block of blocks) {
        const programId = block.getString("program");
        if (!byProgram.has(programId)) byProgram.set(programId, []);
        byProgram.get(programId).push(block);
      }
      const schedules = find(app, "paideuo_program_schedules", "program.owner = {:owner}", {
        owner,
      });
      const byScheduleProgram = new Map(
        schedules.map((schedule) => [schedule.getString("program"), schedule]),
      );
      // Native date-range discovery is not a V1 schedule. Expose readiness
      // separately so legacy block/review consumers do not infer one.
      let nativeIds;
      app.runInTransaction((tx) => {
        const native = require(__hooks + "/program-model-v2-native-calendar.cjs");
        nativeIds = new Set(
          native.inspect(tx, { owner, includeSessions: false }).represented.keys(),
        );
      });
      return event.json(
        200,
        programs.map((program) => ({
          ...programData(
            program,
            byProgram.get(program.id) || [],
            byScheduleProgram.get(program.id),
          ),
          ...(nativeIds.has(program.id) ? { nativeRuntime: true } : {}),
        })),
      );
    }
    const program = ownProgram(app, id);
    const blocks = children(app, "paideuo_blocks", "program", id, "position");
    const schedule = scheduleFor(app, id);
    let pendingScheduleChanges = false;
    if (schedule && isEditable(program)) {
      try {
        pendingScheduleChanges = reviewSchedule(app, schedule).changes.some(
          (change) => !change.blockedReason,
        );
      } catch (error) {
        if (!(error instanceof BadRequestError)) throw error;
        pendingScheduleChanges = true;
      }
    }
    return event.json(200, {
      ...programData(program, blocks, schedule),
      blocks: blocks.map(blockData),
      schedule: schedule ? scheduleData(schedule) : null,
      pendingScheduleChanges,
    });
  }

  if (method === "POST" && !id && action === undefined) {
    const program = save(app, "paideuo_programs", { ...fields(), owner, status: "draft" });
    return event.json(201, { id: program.id });
  }

  if (
    method === "POST" &&
    id &&
    action === "schedule" &&
    blockId === "revisions" &&
    ["preview", "apply"].includes(blockAction) &&
    slotId === undefined
  ) {
    let response;
    app.runInTransaction((tx) => {
      ownProgram(tx, id);
      const schedule = scheduleFor(tx, id);
      if (!schedule) throw new NotFoundError("Program schedule not found.");
      if (blockAction === "preview") {
        response = reviewSchedule(tx, schedule);
        return;
      }
      const { operationId, revision, changeIds } = body;
      if (
        typeof operationId !== "string" ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(operationId) ||
        typeof revision !== "string" ||
        !Array.isArray(changeIds) ||
        !changeIds.length ||
        changeIds.some((key) => typeof key !== "string") ||
        new Set(changeIds).size !== changeIds.length
      ) {
        throw new BadRequestError("Select calendar changes to apply.");
      }
      const requestHash = sourceRevision([revision, [...changeIds].sort()]);
      const [receipt] = find(
        tx,
        "paideuo_schedule_revision_receipts",
        "schedule = {:schedule} && operation_id = {:operationId}",
        { schedule: schedule.id, operationId },
      );
      if (receipt) {
        if (receipt.getString("request_hash") !== requestHash) {
          throw new BadRequestError("This operation ID was already used for another selection.");
        }
        response = { applied: receipt.getInt("applied") };
        return;
      }
      editableProgram(tx);
      const review = reviewSchedule(tx, schedule);
      if (revision !== review.revision) {
        throw new BadRequestError("The calendar changed. Review a fresh preview.");
      }
      const eligible = new Map(
        review.changes
          .filter((change) => !change.blockedReason)
          .map((change) => [change.id, change]),
      );
      if (changeIds.some((key) => !eligible.has(key))) {
        throw new BadRequestError("Some selected changes are unavailable. Review a fresh preview.");
      }
      const rows = new Map(
        scheduledRows(tx, schedule).map((row) => [row.getString("source_prescription_id"), row]),
      );
      for (const key of changeIds) {
        const change = eligible.get(key);
        if (change.kind === "add") {
          createScheduledSession(tx, schedule, change.after);
          continue;
        }
        const row = rows.get(key);
        if (change.kind === "remove") {
          tx.delete(row);
          continue;
        }
        if (change.kind === "keep-moved") {
          row.set("source_removal_acknowledged", true);
        } else {
          row.set("source_removal_acknowledged", false);
          row.set("source_attribution", change.after.sourceAttribution);
          row.set("program_date", change.programDate);
          row.set("scheduled_date", change.after.scheduledDate);
          row.set("slot_position", change.after.slotPosition);
          row.set("prescription_snapshot", change.after.prescription);
        }
        tx.save(row);
      }
      save(tx, "paideuo_schedule_revision_receipts", {
        schedule: schedule.id,
        operation_id: operationId,
        request_hash: requestHash,
        applied: changeIds.length,
      });
      response = { applied: changeIds.length };
    });
    return event.json(200, response);
  }

  if (
    method === "POST" &&
    id &&
    action === "schedule" &&
    (blockId === undefined || blockId === "preview") &&
    blockAction === undefined
  ) {
    const preview = blockId === "preview";
    let response;
    let status = 200;
    app.runInTransaction((tx) => {
      const program = ownProgram(tx, id);
      const existing = scheduleFor(tx, id);
      if (existing) {
        if (preview) throw new BadRequestError("This program already has a schedule.");
        response = scheduleData(existing);
        return;
      }
      requireEditable(program);
      const dates = require(__hooks + "/calendar-dates.js");
      const { startDate, timezone } = body;
      const date = dates.parse(startDate);
      if (!date || date.getUTCDay() !== 1) {
        throw new BadRequestError("Choose a valid Monday start date.");
      }
      if (!dates.validTimezone(timezone)) {
        throw new BadRequestError("Choose a valid IANA timezone.");
      }
      const blocks = children(tx, "paideuo_blocks", "program", id, "position");
      const sessions = buildSchedule(tx, id, blocks, startDate);
      if (!sessions.length) throw new BadRequestError("Add a prescription before scheduling.");
      const revision = sourceRevision(sessions);
      const confirmation = $security.sha256(JSON.stringify([startDate, timezone, revision]));
      if (preview) {
        response = { sessions, revision: confirmation };
        return;
      }
      if (body.revision !== confirmation) {
        throw new BadRequestError("The schedule preview changed. Review a fresh preview.");
      }
      const schedule = save(tx, "paideuo_program_schedules", {
        program: id,
        start_date: startDate,
        timezone,
        source_revision: revision,
        status: "active",
      });
      for (const session of sessions) createScheduledSession(tx, schedule, session);
      if (program.getString("status") === "draft") {
        program.set("status", "active");
        tx.save(program);
      }
      response = scheduleData(schedule);
      status = 201;
    });
    return event.json(status, response);
  }

  if (blockId !== undefined || !id) throw new NotFoundError();
  if ((method === "POST" && action === "delete") || (method === "DELETE" && action === undefined)) {
    let stage = "program lookup";
    try {
      app.runInTransaction((tx) => {
        const program = ownProgram(tx, id);
        stage = "schedule cleanup";
        if (scheduleFor(tx, id)) unscheduleProgram(tx);
        stage = "training plan cleanup";
        for (const block of children(tx, "paideuo_blocks", "program", id)) {
          deleteBlock(
            tx,
            block,
            children(tx, "paideuo_program_weeks", "block", block.id),
            blockPrescriptions(tx, block.id),
          );
        }
        stage = "duplication receipt cleanup";
        const duplications = find(
          tx,
          "paideuo_program_duplications",
          "source = {:id} || copy = {:id}",
          { id },
        );
        for (const duplication of duplications) tx.delete(duplication);
        stage = "import receipt cleanup";
        deleteImportReceipts(tx, id);
        stage = "program record deletion";
        tx.delete(program);
        stage = "transaction commit";
      });
    } catch (error) {
      if (stage !== "program lookup" || !(error instanceof NotFoundError)) {
        app
          .logger()
          .error(
            "Program deletion failed",
            "programId",
            id,
            "stage",
            stage,
            "error",
            String(error),
          );
      }
      throw error;
    }
    return event.json(200, { id });
  }
  if (method === "PATCH" && action === undefined) {
    app.runInTransaction((tx) => {
      const program = editableProgram(tx);
      for (const [field, limit] of [
        ["name", 200],
        ["objective", 10000],
        ["description", 10000],
      ]) {
        if (body[field] !== undefined) program.set(field, text(field, limit, field === "name"));
      }
      tx.save(program);
    });
    return event.json(200, { id });
  }
  if (method !== "POST") throw new NotFoundError();

  if (action === "complete") {
    app.runInTransaction((tx) => {
      const program = ownProgram(tx, id);
      const schedule = scheduleFor(tx, id);
      const status = program.getString("status");
      if (!schedule || !["active", "completed"].includes(status)) {
        throw new BadRequestError("Only an active scheduled program can be marked complete.");
      }
      if (schedule.getString("status") !== "completed") {
        schedule.set("status", "completed");
        tx.save(schedule);
      }
      if (status !== "completed") {
        program.set("status", "completed");
        tx.save(program);
      }
    });
    return event.json(200, { id });
  }

  if (action === "archive") {
    const unscheduleWorkouts = body.unscheduleWorkouts;
    if (unscheduleWorkouts !== undefined && typeof unscheduleWorkouts !== "boolean") {
      throw new BadRequestError("Choose whether to unschedule workouts.");
    }
    app.runInTransaction((tx) => {
      const program = ownProgram(tx, id);
      if (unscheduleWorkouts) unscheduleProgram(tx);
      program.set("status", "archived");
      tx.save(program);
    });
    return event.json(200, { id });
  }

  if (action === "unschedule") {
    app.runInTransaction((tx) => {
      ownProgram(tx, id);
      unscheduleProgram(tx);
    });
    return event.json(200, { id });
  }

  if (action === "blocks") {
    const name = text("name", 200, true);
    const objective = text("objective", 10000);
    const duration = durationWeeks();
    const sourceId = text("sourceBlockId", 100);
    let newBlockId;
    app.runInTransaction((tx) => {
      editableProgram(tx);
      if (sourceId) ownBlock(tx, sourceId);
      preserveStructure(tx, () => {
        const block = save(tx, "paideuo_blocks", {
          program: id,
          name,
          objective,
          position: nextBlockPosition(tx, id),
          duration_weeks: duration,
        });
        addWeeks(tx, block.id, 1, duration);
        if (sourceId) copySlots(tx, sourceId, block.id);
        newBlockId = block.id;
      });
    });
    return event.json(201, { id: newBlockId });
  }

  if (action === "reorder") {
    app.runInTransaction((tx) => {
      editableProgram(tx);
      const blocks = children(tx, "paideuo_blocks", "program", id, "position");
      const byId = new Map(blocks.map((block) => [block.id, block]));
      const ids = body.blockIds;
      if (
        !Array.isArray(ids) ||
        ids.length !== blocks.length ||
        new Set(ids).size !== ids.length ||
        ids.some((key) => !byId.has(key))
      ) {
        throw new BadRequestError("The order must include each current block exactly once.");
      }
      if (ids.every((key, index) => key === blocks[index].id)) return;
      preserveStructure(tx, () => {
        const highest = blocks[blocks.length - 1].getInt("position");
        blocks.forEach((block, index) => {
          block.set("position", highest + index + 1);
          tx.save(block);
        });
        ids.forEach((key, index) => {
          const block = byId.get(key);
          block.set("position", index + 1);
          tx.save(block);
        });
      });
    });
    return event.json(200, { id });
  }

  if (action !== "duplicate") throw new NotFoundError();
  const operationId = body.operationId;
  if (
    typeof operationId !== "string" ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(operationId)
  ) {
    throw new BadRequestError("A valid duplication operation ID is required.");
  }
  let copyId;
  app.runInTransaction((tx) => {
    const source = ownProgram(tx, id);
    const [existing] = find(
      tx,
      "paideuo_program_duplications",
      "owner = {:owner} && operation_id = {:operationId}",
      { owner, operationId },
    );
    if (existing) {
      if (existing.getString("source") !== id) {
        throw new BadRequestError("This operation ID belongs to another program.");
      }
      copyId = existing.getString("copy");
      return;
    }
    const copy = save(tx, "paideuo_programs", {
      ...copyFields(source, ["description", "objective"]),
      name: Array.from(source.getString("name")).slice(0, 193).join("") + " (copy)",
      status: "draft",
      owner,
    });
    for (const block of children(tx, "paideuo_blocks", "program", id, "position")) {
      copyBlock(tx, block, copy.id, block.getInt("position"), block.getString("name"));
    }
    save(tx, "paideuo_program_duplications", {
      owner,
      source: id,
      copy: copy.id,
      operation_id: operationId,
    });
    copyId = copy.id;
  });
  return event.json(200, { id: copyId });
};

// oxlint-disable-next-line import/no-commonjs
module.exports = handlePrograms;
