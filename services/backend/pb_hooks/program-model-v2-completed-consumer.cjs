/* oxlint-disable import/no-commonjs */
// One read-only, owner-scoped source for post-completion V2 consumers.
const sessions = (db, owner, end) => {
  const migrated = require("./program-model-v2-calendar-read.cjs")
    .reader(db, owner)
    .completedSessions();
  const native = require("./program-model-v2-native-calendar.cjs").read(db, { owner, end });
  const completed = [...migrated, ...native].filter(
    (s) => s.status === "completed" && (!end || s.scheduledDate <= end),
  );
  if (new Set(completed.map((s) => s.id)).size !== completed.length)
    throw new ApiError(409, "V2 completion identity requires reconciliation.");
  return completed;
};
const completed = (db, owner, id) => {
  const match = sessions(db, owner).find((s) => s.id === id);
  if (!match) throw new NotFoundError("Completed V2 workout not found.");
  return match;
};
module.exports = { sessions, completed };
