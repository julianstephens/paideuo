/* oxlint-disable import/no-commonjs */
const { ownSession } = require("./calendar-sessions.js");
const { workoutWindow } = require("./google-health-workout-check.js");
const recordings = require("./google-health-recordings.js");
const local = require("./health-connect-recordings.js");
const { select } = require("./health-recording-selection.js");

const collection = "paideuo_heart_rate_component_ranges";

const sameBasis = (a, b) =>
  a?.startedAt === b.startedAt && a?.stoppedAt === b.stoppedAt && a?.exerciseId === b.exerciseId;

const find = (db, owner, session) =>
  db.findRecordsByFilter(collection, "owner = {:owner} && session = {:session}", "", 1, 0, {
    owner,
    session,
  })[0];

const context = (db, owner, id) => {
  const session = ownSession(db, id, owner);
  if (session.getString("status") !== "completed") {
    throw new BadRequestError("Complete the workout before editing heart-rate ranges.");
  }
  const window = workoutWindow(db, id, owner, false);
  // Range basis must describe the same recording selected by the workout recording GET.
  // Never silently attribute local samples to the cloud provider's timing.
  const selected = select(
    local.read(db, owner, id),
    recordings.read(db, owner, id, window?.exerciseId),
    window,
  );
  if (!selected) throw new NotFoundError("No heart-rate recording is saved for this workout.");
  const recording = selected.recording;
  const basis = {
    startedAt: recording.startedAt,
    stoppedAt: recording.stoppedAt,
    exerciseId: recording.exerciseId ?? null,
  };
  // A Health Connect recording is window-matched by its timestamps, even when
  // the independent Google Health account has linked an exercise ID.
  const current = !selected.stale;
  const snapshot = JSON.parse(session.getString("prescription_snapshot"));
  const components = (snapshot.components ?? [])
    .filter(({ key }) => typeof key === "string" && key)
    .map(({ key, name, routine }) => ({
      key,
      name: routine ? `${name} · ${routine.name}, round ${routine.round}` : name,
    }));
  return { basis, current, components };
};

const response = (context, row) => {
  const savedBasis = row ? JSON.parse(row.getString("basis")) : null;
  return {
    ...context,
    saved: row
      ? {
          revision: row.getString("revision"),
          basis: savedBasis,
          ranges: JSON.parse(row.getString("ranges") || "[]"),
          stale: !context.current || !sameBasis(savedBasis, context.basis),
        }
      : null,
  };
};

const validate = (ranges, components, duration) => {
  if (!Array.isArray(ranges) || ranges.length > 1000) {
    throw new BadRequestError("Enter a list of up to 1,000 component ranges.");
  }
  const keys = new Set(components.map(({ key }) => key));
  let previousEnd = 0;
  return ranges.map((range, index) => {
    const { componentKey, startOffsetMs, endOffsetMs } = range ?? {};
    if (!keys.has(componentKey)) {
      throw new BadRequestError(`Choose a workout component for range ${index + 1}.`);
    }
    if (
      !Number.isSafeInteger(startOffsetMs) ||
      !Number.isSafeInteger(endOffsetMs) ||
      startOffsetMs < previousEnd ||
      endOffsetMs <= startOffsetMs ||
      endOffsetMs > duration
    ) {
      throw new BadRequestError(
        `Range ${index + 1} must follow the preceding range and fit inside the recording without overlapping.`,
      );
    }
    previousEnd = endOffsetMs;
    return { componentKey, startOffsetMs, endOffsetMs };
  });
};

const get = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const owner = event.auth.id;
  const id = event.request.pathValue("id");
  return event.json(200, response(context(event.app, owner, id), find(event.app, owner, id)));
};

const change = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const owner = event.auth.id;
  const id = event.request.pathValue("id");
  const { action, basis, revision, ranges } = event.requestInfo().body;
  if (
    !["save", "reset"].includes(action) ||
    (revision !== null && typeof revision !== "string") ||
    !basis ||
    typeof basis !== "object" ||
    Array.isArray(basis)
  ) {
    throw new BadRequestError("Choose a valid component range action.");
  }
  let result;
  event.app.runInTransaction((tx) => {
    const info = context(tx, owner, id);
    const existing = find(tx, owner, id);
    if ((existing?.getString("revision") ?? null) !== revision || !sameBasis(basis, info.basis)) {
      throw new ApiError(409, "The recording or component ranges changed. Reload and try again.");
    }
    if (action === "reset") {
      if (existing) tx.delete(existing);
      result = response(info, null);
      return;
    }
    if (!info.current)
      throw new ApiError(409, "Sync heart rate again before saving component ranges.");
    const values = validate(ranges, info.components, info.basis.stoppedAt - info.basis.startedAt);
    const row = existing ?? new Record(tx.findCollectionByNameOrId(collection));
    row.set("owner", owner);
    row.set("session", id);
    row.set("basis", info.basis);
    row.set("ranges", values);
    row.set("revision", $security.randomString(32));
    tx.save(row);
    result = response(info, row);
  });
  return event.json(200, result);
};

const currentRanges = (db, owner, id, window) => {
  const stored = find(db, owner, id);
  if (!stored) return [];
  const basis = JSON.parse(stored.getString("basis") || "null");
  const selected = select(
    local.read(db, owner, id),
    recordings.read(db, owner, id, window?.exerciseId),
    window,
  );
  if (
    !selected ||
    selected.stale ||
    !sameBasis(basis, {
      startedAt: selected.recording.startedAt,
      stoppedAt: selected.recording.stoppedAt,
      exerciseId: selected.recording.exerciseId ?? null,
    })
  )
    return [];
  return JSON.parse(stored.getString("ranges") || "[]");
};

module.exports = { get, change, currentRanges };
