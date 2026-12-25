/* oxlint-disable import/no-commonjs */
// Early ending is a terminal successor publication. It withdraws only future
// uncompleted assignments. Original seals, results, reviews and historical
// calendar identities remain untouched; downloaded future authority blocks.
const { serialize } = require("./program-model-v2-domain.cjs");
const lifecycle = require("./program-model-v2-lifecycle.cjs");
const native = require("./program-model-v2-native-read.cjs");
const successor = require("./program-model-v2-successor-revision.cjs");
const { inspectExecution } = require("./program-model-v2-download-authority.cjs");
const hash = (value) => $security.sha256(serialize(value));
const assess = (db, programId, owner, todayOverride) => {
  lifecycle.assertOpen(db, programId, owner);
  const access = require("./program-model-v2-runtime.cjs").access(db, programId, owner);
  if (!access.enabled || !access.native)
    throw new ApiError(409, "Only a verified native active program can end early.");
  const selection = native.read(db, programId, owner);
  if (!selection || !native.ready(selection, null))
    throw new ApiError(409, "Only a verified native active program can end early.");
  const events = successor.downloadEvents(db, programId, owner);
  const canceled = [],
    retained = [],
    conflicts = [],
    changes = [];
  for (const item of selection.plan.items) {
    const today = todayOverride ?? successor.todayFor(item.timezone);
    if (item.plannedLocalDate <= today || selection.completed.has(item.executionId)) {
      retained.push(item);
      continue;
    }
    canceled.push(item);
    if (inspectExecution(events, item.executionId).protected)
      conflicts.push({
        code: "downloaded_unreconciled",
        severity: "hard",
        executionId: item.executionId,
        message: "Reconcile or release this downloaded future session before ending the program.",
      });
    for (const member of item.members)
      changes.push({
        commandId: "end-program",
        identity: member.contributionIdentity,
        trackKey: member.trackKey,
        occurrenceId: item.executionId,
        kind: "skip",
        before: { plannedLocalDate: item.plannedLocalDate, state: "published" },
        after: { plannedLocalDate: item.plannedLocalDate, state: "skipped" },
      });
  }
  // Also verify the independent historical recording ledger, including
  // identical identities which must never be confused with a reservation.
  require("./program-model-v2-recorded-workouts.cjs").read(
    db,
    programId,
    owner,
    null,
    new Set(selection.plan.items.map((item) => item.executionId)),
  );
  if (!canceled.length)
    conflicts.push({
      code: "no_future_sessions",
      severity: "hard",
      message: "Use Complete program when no future uncompleted sessions remain.",
    });
  const previewHash = hash({
    kind: "end-program",
    selection: selection.selectionId,
    basis: selection.basis.basisHash,
    canceled: canceled.map((i) => i.executionId),
    completed: [...selection.completed.keys()].sort(),
    downloads: hash(events),
    conflicts,
  });
  return {
    programId,
    ready: conflicts.length === 0,
    previewId: "termination-preview:" + previewHash,
    previewHash,
    publicationVersion: selection.authorityVersion,
    proposedPublicationVersion: selection.authorityVersion + 1,
    canceledCount: canceled.length,
    retainedCount: retained.length,
    completedCount: selection.completed.size,
    conflicts,
    changes,
    selection,
    candidateItems: retained,
    changed: new Map(),
    additions: new Map(),
    removed: new Set(canceled.map((i) => i.executionId)),
    termination: true,
  };
};
const preview = (event, todayOverride) => {
  let result;
  event.app.runInTransaction((db) => {
    const {
      programId,
      ready,
      previewHash,
      publicationVersion,
      canceledCount,
      retainedCount,
      completedCount,
      conflicts,
    } = assess(db, event.request.pathValue("programId"), event.auth.id, todayOverride);
    result = {
      programId,
      ready,
      previewHash,
      publicationVersion,
      canceledCount,
      retainedCount,
      completedCount,
      conflicts,
    };
  });
  return event.json(200, result);
};
const terminate = (event, todayOverride) => {
  const body = event.requestInfo().body;
  if (
    !body ||
    Object.keys(body).sort().join(",") !== "confirm,operationId,previewHash" ||
    body.confirm !== true ||
    !/^[a-f0-9]{64}$/.test(body.previewHash ?? "") ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.operationId ?? "")
  )
    throw new BadRequestError("Confirm a current early termination preview.");
  const programId = event.request.pathValue("programId");
  // Reuse the existing atomic publication and idempotency path; no external
  // caller can supply a candidate, skip date, or set the terminal flag.
  return successor.commitAssessed(
    event,
    {
      operationId: "end-program:" + body.operationId,
      previewHash: body.previewHash,
      previewId: "termination-preview:" + body.previewHash,
      commands: [{ kind: "skip", reason: "End program early" }],
    },
    (db, id, owner) => assess(db, id, owner, todayOverride),
    (result) => ({
      ...result,
      id: programId,
      lifecycleStatus: "completed",
    }),
  );
};
module.exports = { preview, terminate };
