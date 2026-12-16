/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { inspectProjectedAvailability } = require("./program-model-v2-availability-preview.cjs");
const spec = () => ({
  timezone: "America/New_York",
  weekly: [
    {
      weekday: 2,
      windows: [
        { key: "tue", start: "18:00", end: "20:00", capacityMinutes: 90, equipment: ["wall"] },
      ],
    },
    {
      weekday: 6,
      windows: [
        {
          key: "sat",
          start: "10:00",
          end: "13:00",
          capacityMinutes: 150,
          equipment: ["wall", "weights"],
        },
      ],
    },
  ],
  exceptions: [{ date: "2027-01-09", kind: "closed" }],
});
const item = (id, date) => ({ identity: id, plannedLocalDate: date });
const run = (value, occurrences) =>
  inspectProjectedAvailability({
    spec: value,
    timezone: "America/New_York",
    occurrences,
  });
test("unconfigured availability is unknown, not implicitly available", () => {
  const result = run(null, [item("climb", "2027-01-05")]);
  assert.equal(result.status, "unconfigured");
  assert.equal(result.unknown[0].code, "availability_unconfigured");
});
test("a closed holiday is a hard conflict, independent Tuesday remains unresolved", () => {
  const r = run(spec(), [item("saturday", "2027-01-09"), item("tuesday", "2027-01-05")]);
  assert.deepEqual(
    r.conflicts.map((x) => x.code),
    ["availability_closed"],
  );
  assert.equal(r.conflicts[0].occurrenceId, "saturday");
  assert.ok(
    r.unknown.some(
      (x) => x.code === "window_assignment_unverified" && x.occurrenceId === "tuesday",
    ),
  );
  assert.equal(r.days.find((x) => x.date === "2027-01-05").windows[0].capacityMinutes, 90);
});
test("two workouts on one available day do not invent shared capacity", () => {
  const r = run(spec(), [item("climb", "2027-01-05"), item("strength", "2027-01-05")]);
  assert.equal(r.conflicts.length, 0);
  assert.equal(r.unknown.filter((x) => x.code === "capacity_unverified").length, 2);
  assert.equal(r.days.length, 1);
});
test("weekday not configured and dates outside effective horizon stay unknown", () => {
  const s = spec();
  s.effectiveStart = "2027-01-04";
  s.effectiveEnd = "2027-01-08";
  const r = run(s, [item("monday", "2027-01-04"), item("saturday", "2027-01-09")]);
  assert.deepEqual(
    r.unknown.filter((x) => x.code === "availability_unverified").map((x) => x.occurrenceId),
    ["monday", "saturday"],
  );
});
test("timezone mismatch blocks preview rather than adopting client time", () => {
  assert.throws(
    () => run({ ...spec(), timezone: "UTC" }, [item("climb", "2027-01-05")]),
    /timezone differ/,
  );
});
