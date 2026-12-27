// Cold-route JavaScript transfer budgets. Count each static dependency once;
// deliberately opened editors, dialogs, and other lazy children are separate.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const dist = new URL("../dist/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL(".vite/manifest.json", dist), "utf8"));
const modules = Object.entries(manifest);
const entry = modules.find(([, value]) => value.isEntry)?.[0];
assert.ok(entry, "Vite build manifest must contain an entry");

const closure = (key, seen = new Set()) => {
  if (seen.has(key)) return seen;
  assert.ok(manifest[key], `Missing dependency in build manifest: ${key}`);
  seen.add(key);
  for (const dependency of manifest[key].imports ?? []) closure(dependency, seen);
  return seen;
};
const sizes = new Map();
const gzipBytes = (keys) => {
  let bytes = 0;
  for (const file of new Set([...keys].map((key) => manifest[key].file))) {
    if (!sizes.has(file)) sizes.set(file, gzipSync(readFileSync(new URL(file, dist))).length);
    bytes += sizes.get(file);
  }
  return bytes;
};
const shell = closure(entry);
const routeModule = (name) => {
  const key = modules.find(([path]) => path.endsWith(`/${name}.tsx`))?.[0];
  assert.ok(key, `Missing dynamically imported route: ${name}`);
  assert.ok(!shell.has(key), `${name} must not load in the common entry bundle`);
  return key;
};
const budgets = [
  ["OverviewPage", 330],
  ["CalendarPage", 425],
  ["ProgramsPage", 320],
  // The direct program URL loads the list shell and the selected editor.
  ["ProgramPage", 500, "ProgramsPage"],
  ["AnnualPlanPage", 355],
  ["MetricsPage", 500],
  ["LibraryPage", 375],
  ["NutritionDashboardPage", 450],
  ["PlannerPage", 340],
  ["FoodBankPage", 320],
  ["MeasurementsPage", 320],
  ["SettingsPage", 335],
  ["ImportsPage", 325],
  ["BlockPage", 350],
  ["WeeklyReviewPage", 480],
  ["RecipePage", 320],
  ["McpConsentPage", 310],
];
const checks = [
  ["Common shell", gzipBytes(shell), 300],
  ...budgets.map(([name, budgetKb, parent]) => {
    const dependencies = new Set([...shell, ...closure(routeModule(name))]);
    if (parent) for (const key of closure(routeModule(parent))) dependencies.add(key);
    return [name, gzipBytes(dependencies), budgetKb];
  }),
];
for (const [name, bytes, budgetKb] of checks) {
  console.log(`${name}: ${(bytes / 1000).toFixed(1)} kB gzip / ${budgetKb} kB budget`);
  assert.ok(bytes <= budgetKb * 1000, `${name} exceeds its cold-route JavaScript budget`);
}
// A parent route must not statically import its expensive, explicit child.
assert.ok(
  !closure(routeModule("ProgramsPage")).has(routeModule("ProgramPage")),
  "Program editor must be lazy",
);
for (const name of ["HeartRateCheck", "WorkoutDialog"]) {
  assert.ok(!closure(routeModule("CalendarPage")).has(routeModule(name)), `${name} must be lazy`);
}
