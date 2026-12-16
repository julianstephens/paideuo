/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  validateAvailability,
  resolveDay,
  assessCapacity,
} = require("./program-model-v2-availability.cjs");
const window = (key, capacityMinutes, equipment = ["wall"]) => ({
  key,
  start: "18:00",
  end: "21:00",
  capacityMinutes,
  equipment,
});
const example = () => ({
  timezone: "America/New_York",
  weekly: [
    { weekday: 2, windows: [window("tuesday", 90)] },
    { weekday: 4, windows: [window("thursday", 90)] },
    {
      weekday: 6,
      windows: [
        {
          key: "saturday",
          start: "10:00",
          end: "13:00",
          capacityMinutes: 150,
          equipment: ["wall", "weights"],
        },
      ],
    },
  ],
  exceptions: [],
});
const assign = (identity, windowKey, durationMinutes, equipment = ["wall"]) => ({
  identity,
  windowKey,
  durationMinutes,
  equipment,
});
test("weekday capacity stays anchored while nine-day training days drift", () => {
  const spec = example();
  const dates = ["2027-01-02", "2027-01-11", "2027-01-20", "2027-01-29"];
  const states = dates.map((date) => resolveDay(spec, date).status);
  assert.deepEqual(states, ["recurring", "unspecified", "unspecified", "unspecified"]);
  assert.equal(resolveDay(spec, "2027-01-05").windows[0].capacityMinutes, 90);
  assert.equal(resolveDay(spec, "2027-01-07").windows[0].capacityMinutes, 90);
  assert.equal(resolveDay(spec, "2027-01-09").windows[0].capacityMinutes, 150);
});
test("holiday closure and replacement are resolved without shifting other dates", () => {
  const spec = example();
  spec.exceptions = [
    { date: "2027-01-09", kind: "closed" },
    { date: "2027-01-12", kind: "replace", windows: [window("holiday-gym", 45)] },
  ];
  assert.equal(resolveDay(spec, "2027-01-09").status, "closed");
  assert.equal(resolveDay(spec, "2027-01-12").windows[0].capacityMinutes, 45);
  assert.equal(resolveDay(spec, "2027-01-19").windows[0].capacityMinutes, 90);
  assert.ok(
    assessCapacity(spec, "2027-01-09", [assign("climb", "saturday", 60)]).conflicts.some(
      (x) => x.code === "availability_closed",
    ),
  );
});
test("duration limits account for multiple explicit assignments in the same window", () => {
  const spec = example();
  const a = assessCapacity(spec, "2027-01-05", [
    assign("climb", "tuesday", 60),
    assign("strength", "tuesday", 45),
  ]);
  assert.equal(a.conflicts[0].code, "capacity_exceeded");
  assert.deepEqual(a.utilization, [
    { windowKey: "tuesday", demandMinutes: 105, capacityMinutes: 90 },
  ]);
  const b = assessCapacity(spec, "2027-01-05", [assign("climb", "tuesday", 60)]);
  assert.deepEqual(b.conflicts, []);
  assert.equal(b.utilization[0].demandMinutes, 60);
});
test("unknown input is not treated as empty capacity or no equipment demand", () => {
  const spec = example();
  const result = assessCapacity(spec, "2027-01-05", [assign("climb", "tuesday", null, null)]);
  assert.ok(result.unknown.some((x) => x.code === "capacity_unverified"));
  assert.ok(result.unknown.some((x) => x.code === "equipment_unverified"));
  assert.equal(result.conflicts.length, 0);
  const noAllocation = assessCapacity(spec, "2027-01-11", [assign("climb", null, 60)]);
  assert.ok(noAllocation.unknown.some((x) => x.code === "availability_unverified"));
  assert.ok(noAllocation.unknown.some((x) => x.code === "window_assignment_unverified"));
});
test("equipment conflicts, soft preferences and protected rest are distinct", () => {
  const spec = example();
  const mismatch = assessCapacity(spec, "2027-01-05", [
    assign("climb", "tuesday", 60, ["hangboard"]),
  ]);
  assert.equal(mismatch.conflicts[0].code, "equipment_mismatch");
  spec.weekly[0].windows[0].hardness = "soft";
  const preferred = assessCapacity(
    spec,
    "2027-01-05",
    [assign("climb", "tuesday", 60, ["hangboard"])],
    true,
  );
  assert.ok(preferred.warnings.some((x) => x.code === "equipment_mismatch"));
  assert.ok(preferred.conflicts.some((x) => x.code === "protected_rest"));
});
test("DST and effective bounds apply to civil dates, not elapsed hours", () => {
  const spec = example();
  spec.effectiveStart = "2027-03-13";
  spec.effectiveEnd = "2027-03-17";
  assert.equal(resolveDay(spec, "2027-03-12").status, "outside_effective_range");
  assert.equal(resolveDay(spec, "2027-03-16").status, "recurring");
  assert.equal(resolveDay(spec, "2027-03-18").status, "outside_effective_range");
});
test("reject invalid time windows, dates, duplicate rules and timezone", () => {
  assert.throws(() => validateAvailability({ ...example(), timezone: "Not/AZone" }), /timezone/);
  const bad = example();
  bad.weekly.push(bad.weekly[0]);
  assert.throws(() => validateAvailability(bad), /repeated weekday/);
  const dup = example();
  dup.exceptions = [
    { date: "2027-01-09", kind: "closed" },
    { date: "2027-01-09", kind: "closed" },
  ];
  assert.throws(() => validateAvailability(dup), /repeated dated exception/);
  const overlapping = example();
  overlapping.weekly[0].windows.push({
    key: "second",
    start: "19:00",
    end: "20:00",
    capacityMinutes: 30,
    equipment: ["wall"],
  });
  assert.throws(() => validateAvailability(overlapping), /Overlapping availability windows/);
  const overnight = example();
  overnight.weekly[0].windows[0].end = "02:00";
  assert.throws(() => validateAvailability(overnight), /Invalid availability window/);
  const oversized = example();
  oversized.weekly[0].windows[0].capacityMinutes = 500;
  assert.throws(() => validateAvailability(oversized), /Invalid window capacity/);
});
