/* oxlint-disable import/no-commonjs */
const dates = require("./calendar-dates.js");
const { forOwner } = require("./google-health.js");
const {
  ownerFilter,
  ownSession,
  sessionSchedule,
  completionCollection,
} = require("./calendar-sessions.js");
const autoSync = require("./google-health-auto-sync.js");

const collection = "paideuo_google_health_exercise_links";
const exerciseCollection = "paideuo_google_health_exercises";
const active = " && (state = 'automatic' || state = 'confirmed')";
const day = 86400000;
const find = (db, filter, params) =>
  db.findRecordsByFilter(collection, "owner = {:owner} && " + filter, "", 1, 0, params)[0];
const activeLink = (db, owner, session) =>
  find(db, "session = {:session}" + active, { owner, session });
const linkedWorkout = (db, owner, exercise) =>
  find(db, "exercise = {:exercise} && session.deleted = false" + active, { owner, exercise });
const pair = (db, owner, session, exercise) =>
  find(db, "session = {:session} && exercise = {:exercise}", { owner, session, exercise });

const presentExercise = (record) => ({
  id: record.id,
  ...JSON.parse(record.getString("exercise")),
});
const ownedExercise = (db, owner, account, id) =>
  db.findRecordsByFilter(
    exerciseCollection,
    "owner = {:owner} && health_account = {:account} && id = {:id}",
    "",
    1,
    0,
    { owner, account, id },
  )[0];

const linkedInterval = (db, owner, session) => {
  const link = activeLink(db, owner, session);
  if (!link) return null;
  const exercise = db.findRecordById(exerciseCollection, link.getString("exercise"));
  const data = presentExercise(exercise);
  return {
    exerciseId: exercise.id,
    linkRevision: link.getString("revision"),
    startedAt: Date.parse(data.startedAt),
    stoppedAt: Date.parse(data.endedAt),
  };
};

const completion = (db, id) =>
  db.findRecordsByFilter(completionCollection, "session = {:id}", "", 1, 0, { id })[0];
const workout = (row, completed) => {
  const { title, sessionType: type } = JSON.parse(row.getString("prescription_snapshot"));
  return {
    id: row.id,
    title,
    type,
    timing: JSON.parse(completed?.getString("timing") || "null"),
    completedDate: completed?.getString("completed_date") || row.getString("scheduled_date"),
  };
};

const interval = ({ startedAt, endedAt }) => [Date.parse(startedAt), Date.parse(endedAt)];
const overlap = (timing, [start, end]) =>
  timing ? Math.max(0, Math.min(timing.stoppedAt, end) - Math.max(timing.startedAt, start)) : 0;
const agrees = (type, exerciseType) =>
  (type === "conditioning" && ["RUNNING", "WALKING"].includes(exerciseType)) ||
  (type === "climbing" && exerciseType === "ROCK_CLIMBING");
const strong = (candidate, exercise) => {
  const bounds = interval(exercise);
  const shared = overlap(candidate.timing, bounds);
  return (
    agrees(candidate.type, exercise.exerciseType) &&
    shared > 0 &&
    shared >= 0.8 * (candidate.timing.stoppedAt - candidate.timing.startedAt) &&
    shared >= 0.8 * (bounds[1] - bounds[0])
  );
};

const exercisesAround = (db, owner, account, start, end) =>
  db
    .findRecordsByFilter(
      exerciseCollection,
      "owner = {:owner} && health_account = {:account} && civil_start_date >= {:first} && civil_start_date <= {:last}",
      "civil_start_date,id",
      0,
      0,
      {
        owner,
        account,
        first: dates.format(new Date(start - 2 * day)),
        last: dates.format(new Date(end + 2 * day)),
      },
    )
    .map(presentExercise);

const overlappingExercises = (db, owner, account, timing) =>
  db
    .findRecordsByFilter(
      exerciseCollection,
      "owner = {:owner} && health_account = {:account} && exercise.startedAt < {:end} && exercise.endedAt > {:start}",
      "",
      0,
      0,
      {
        owner,
        account,
        start: new Date(timing.startedAt).toISOString(),
        end: new Date(timing.stoppedAt).toISOString(),
      },
    )
    .map(presentExercise);

const timedWorkouts = (db, owner, start, end) => {
  const rows = db.findRecordsByFilter(
    completionCollection,
    ownerFilter("session.") +
      " && session.deleted = false && session.status = 'completed' && timing.startedAt < {:end} && timing.stoppedAt > {:start}",
    "",
    0,
    0,
    { owner, start, end },
  );
  db.expandRecords(rows, ["session"], null);
  return rows.map((row) => workout(row.expandedOne("session"), row));
};

const setState = (
  db,
  owner,
  session,
  exercise,
  state,
  existing = pair(db, owner, session, exercise),
) => {
  const row = existing ?? new Record(db.findCollectionByNameOrId(collection));
  row.set("owner", owner);
  row.set("session", session);
  row.set("exercise", exercise);
  row.set("state", state);
  row.set("revision", $security.randomString(32));
  db.save(row);
  return row;
};

const clearLink = (db, owner, row) => {
  const session = row.getString("session");
  autoSync.cancelLinked(db, owner, session);
  setState(db, owner, session, row.getString("exercise"), "unlinked", row);
};

const attach = (db, owner, session, exercise, state) => {
  // Soft-deleted workouts can leave associations whose unique slot needs releasing.
  const former = find(db, "exercise = {:exercise} && session.deleted = true" + active, {
    owner,
    exercise: exercise.id,
  });
  if (former) clearLink(db, owner, former);
  const link = setState(db, owner, session.id, exercise.id, state);
  if (session.timing) {
    autoSync.schedule(db, owner, session.id, session.timing, { preservePending: true });
  } else {
    const [startedAt, stoppedAt] = interval(exercise);
    autoSync.schedule(
      db,
      owner,
      session.id,
      { startedAt, stoppedAt },
      {
        linkRevision: link.getString("revision"),
      },
    );
  }
};

const autoMatchExercise = (db, owner, account, exercise) => {
  const bounds = interval(exercise);
  const candidates = timedWorkouts(db, owner, ...bounds).filter(
    (row) => overlap(row.timing, bounds) > 0,
  );
  if (candidates.length !== 1) return;
  const [candidate] = candidates;
  if (
    !strong(candidate, exercise) ||
    activeLink(db, owner, candidate.id) ||
    linkedWorkout(db, owner, exercise.id) ||
    pair(db, owner, candidate.id, exercise.id)
  )
    return;
  const competing = overlappingExercises(db, owner, account, candidate.timing).some(
    (other) => other.id !== exercise.id,
  );
  if (!competing) attach(db, owner, candidate, exercise, "automatic");
};

const onComplete = (db, owner, timing) => {
  const account = forOwner(db, owner)?.getString("health_user_id");
  if (!account || !timing) return;
  for (const exercise of overlappingExercises(db, owner, account, timing)) {
    autoMatchExercise(db, owner, account, exercise);
  }
};

const onImport = (db, owner, account, startDate, endDate) => {
  const rows = db.findRecordsByFilter(
    exerciseCollection,
    "owner = {:owner} && health_account = {:account} && civil_start_date >= {:startDate} && civil_start_date <= {:endDate}",
    "civil_start_date,id",
    0,
    0,
    { owner, account, startDate, endDate },
  );
  for (const row of rows) autoMatchExercise(db, owner, account, presentExercise(row));
};

const describeLink = (db, link) =>
  link
    ? {
        revision: link.getString("revision"),
        method: link.getString("state"),
        exercise: presentExercise(
          db.findRecordById(exerciseCollection, link.getString("exercise")),
        ),
      }
    : null;

const review = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const owner = event.auth.id;
  const id = event.request.pathValue("id");
  const row = ownSession(event.app, id, owner);
  const current = workout(row, completion(event.app, id));
  const timezone = sessionSchedule(event.app, row).getString("timezone");
  const account = forOwner(event.app, owner)?.getString("health_user_id");
  const link = activeLink(event.app, owner, id);
  if (!account || row.getString("status") !== "completed")
    return event.json(200, { link: describeLink(event.app, link), candidates: [], timezone });
  const reference = current.timing?.startedAt ?? dates.parse(current.completedDate).getTime();
  const nearby = new Map(
    exercisesAround(
      event.app,
      owner,
      account,
      reference,
      current.timing?.stoppedAt ?? reference,
    ).map((exercise) => [exercise.id, exercise]),
  );
  if (current.timing) {
    for (const exercise of overlappingExercises(event.app, owner, account, current.timing)) {
      nearby.set(exercise.id, exercise);
    }
  }
  const candidates = [...nearby.values()]
    .filter((exercise) => {
      if (link?.getString("exercise") === exercise.id) return false;
      const decision = pair(event.app, owner, id, exercise.id);
      if (decision?.getString("state") === "rejected") return false;
      if (current.timing && overlap(current.timing, interval(exercise)) > 0) return true;
      const localDate = new DateTime(exercise.startedAt)
        .time()
        .in(new Timezone(timezone))
        .format("2006-01-02");
      return Math.abs(dates.parse(localDate) - dates.parse(current.completedDate)) <= day;
    })
    .map((exercise) => {
      const other = linkedWorkout(event.app, owner, exercise.id);
      return {
        ...exercise,
        overlapMs: overlap(current.timing, interval(exercise)),
        typeAgrees: agrees(current.type, exercise.exerciseType),
        distance: Math.abs(Date.parse(exercise.startedAt) - reference),
        linkedSession: other?.getString("session") || null,
        linkedRevision: other?.getString("revision") || null,
        linkedTitle: other
          ? workout(ownSession(event.app, other.getString("session"), owner)).title
          : null,
      };
    })
    .sort(
      (a, b) =>
        b.overlapMs - a.overlapMs ||
        Number(b.typeAgrees) - Number(a.typeAgrees) ||
        a.distance - b.distance ||
        a.id.localeCompare(b.id),
    );
  return event.json(200, {
    link: describeLink(event.app, link),
    candidates,
    timezone,
    hasTiming: Boolean(current.timing),
  });
};

const change = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const owner = event.auth.id;
  const id = event.request.pathValue("id");
  const { action, exerciseId, expectedRevision, moveRevision } = event.requestInfo().body;
  if (
    !["link", "unlink", "reject"].includes(action) ||
    (expectedRevision !== null && typeof expectedRevision !== "string") ||
    (action !== "unlink" && typeof exerciseId !== "string")
  ) {
    throw new BadRequestError("Choose a valid exercise link action.");
  }
  event.app.runInTransaction((db) => {
    const row = ownSession(db, id, owner);
    if (row.getString("status") !== "completed")
      throw new BadRequestError("Complete the workout before linking an exercise.");
    const existing = activeLink(db, owner, id);
    const conflict = () => new ApiError(409, "The exercise link changed. Reload and try again.");
    if ((existing?.getString("revision") || null) !== expectedRevision) throw conflict();
    if (action === "unlink") {
      if (existing) clearLink(db, owner, existing);
      return;
    }
    const account = forOwner(db, owner)?.getString("health_user_id");
    const exercise = account && ownedExercise(db, owner, account, exerciseId);
    if (!exercise) throw new NotFoundError("Google Health exercise not found.");
    if (existing?.getString("exercise") === exerciseId) return;
    if (action === "reject") {
      setState(db, owner, id, exerciseId, "rejected");
      return;
    }
    const other = linkedWorkout(db, owner, exerciseId);
    if ((other?.getString("revision") || null) !== (moveRevision ?? null)) throw conflict();
    if (other) clearLink(db, owner, other);
    if (existing) clearLink(db, owner, existing);
    attach(db, owner, workout(row, completion(db, id)), presentExercise(exercise), "confirmed");
  });
  return event.noContent(204);
};

module.exports = { onComplete, onImport, linkedInterval, review, change };
