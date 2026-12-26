import test from "node:test";
import assert from "node:assert/strict";
import { analysisPeriodParams, analysisSectionSearch } from "../analysis/periodFilters.ts";
const programs = [
  { id: "old", status: "completed" },
  { id: "active", status: "active" },
];
const today = new Date("2026-12-13T00:00:00Z");
const apply = (params, changes) => {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) next.delete(key);
    else next.set(key, value);
  }
  return next;
};
test("last six weeks can return to current active block without stale range or block", () => {
  const original = new URLSearchParams("view=block&program=active&block=old-block&focus=aerobic");
  const recent = apply(
    original,
    analysisPeriodParams("recent", programs, original.get("program"), today),
  );
  assert.equal(recent.get("view"), "custom");
  assert.equal(recent.get("start"), "2026-11-02");
  assert.equal(recent.get("end"), "2026-12-13");
  assert.equal(recent.has("block"), false);
  const current = apply(
    recent,
    analysisPeriodParams("current", programs, recent.get("program"), today),
  );
  assert.equal(current.get("view"), "block");
  assert.equal(current.get("period"), "block");
  assert.equal(current.get("program"), "active");
  assert.equal(current.get("focus"), "aerobic");
  for (const key of ["start", "end", "week", "date", "block"])
    assert.equal(current.has(key), false);
});
test("current block resolves active program even from all-program or historical report", () => {
  for (const program of ["all", "old", "deleted", null]) {
    assert.equal(analysisPeriodParams("current", programs, program, today).program, "active");
  }
  assert.equal(analysisPeriodParams("recent", programs, "all", today).program, null);
  assert.equal(analysisPeriodParams("current", [programs[0]], "all", today).program, "old");
});

test("switching period preserves the selected active native program among active programs", () => {
  const active = [...programs, { id: "native", status: "active" }];
  assert.equal(analysisPeriodParams("recent", active, "native", today).program, "native");
  assert.equal(analysisPeriodParams("current", active, "native", today).program, "native");
});

test("secondary analysis routes restore the current report and program", () => {
  const current = new URLSearchParams("view=block&program=native&block=cycle-2&focus=strength");
  const settings = analysisSectionSearch(current, "settings", "block");
  assert.equal(settings.get("view"), "settings");
  assert.equal(settings.get("period"), "block");
  const overview = analysisSectionSearch(settings, "overview", settings.get("period"));
  assert.equal(overview.get("view"), "block");
  for (const key of ["program", "block", "focus"])
    assert.equal(overview.get(key), current.get(key));
  assert.equal(current.get("view"), "block");
});

test("switching between secondary views keeps a custom date range and removes the legacy tab alias", () => {
  const current = new URLSearchParams("view=custom&start=2026-12-01&end=2026-12-14&tab=compliance");
  const compare = analysisSectionSearch(current, "compare", "custom");
  const settings = analysisSectionSearch(compare, "settings", compare.get("period"));
  const overview = analysisSectionSearch(settings, "overview", settings.get("period"));
  assert.equal(overview.get("view"), "custom");
  assert.equal(overview.get("start"), "2026-12-01");
  assert.equal(overview.get("end"), "2026-12-14");
  assert.equal(overview.has("tab"), false);
});
