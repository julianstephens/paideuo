import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";

const now = Date.parse("2026-12-14T12:00:00Z");
const auth = {
  token:
    "fixture." +
    Buffer.from(JSON.stringify({ exp: now / 1000 + 3600 })).toString("base64url") +
    ".fixture",
  record: { id: "test-user", collectionName: "paideuo_users" },
};
let browser, server, origin;
before(async () => {
  server = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    server: { host: "127.0.0.1", port: 0, hmr: false },
  });
  await server.listen();
  origin = "http://127.0.0.1:" + server.httpServer.address().port;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const exercises = Array.from({ length: 30 }, (_, i) => ({
  id: "exercise-" + i,
  name: i === 12 ? "Bench pull" : "Exercise " + i,
  isLoaded: false,
  equipment: null,
  instructions: i === 12 ? "Keep the torso stable." : "",
}));
const programs = [
  {
    id: "completed-program",
    name: "Completed training",
    status: "completed",
    nativeRuntime: true,
    scheduled: false,
  },
  {
    id: "active-program",
    name: "Current training",
    status: "active",
    nativeRuntime: true,
    scheduled: false,
  },
];
const componentCounts = {
  scheduled: 4,
  due: 4,
  notDue: 0,
  completedAsPrescribed: 1,
  modified: 1,
  skipped: 0,
  unresolved: 1,
  unknown: 1,
  resolved: 2,
  declared: 3,
  participation: 1,
  adherence: 0.5,
  statusCoverage: 0.75,
};
const periodTotals = {
  componentAdherence: {
    ...componentCounts,
    groups: [{ name: "strength", ...componentCounts }],
    sources: [
      {
        sessionId: "v2-runtime:source-workout",
        date: "2026-12-07",
        title: "Strength",
        components: [
          {
            componentKey: "a",
            position: 0,
            name: "Pull up",
            category: "strength",
            status: "completed_as_prescribed",
          },
          { componentKey: "b", position: 1, name: "Row", category: "strength", status: "modified" },
          {
            componentKey: "c",
            position: 2,
            name: "Squat",
            category: "strength",
            status: "unresolved",
          },
          {
            componentKey: "d",
            position: 3,
            name: "Press",
            category: "strength",
            status: "unknown",
          },
        ],
      },
    ],
  },
  compliance: {
    scheduled: 2,
    required: { scheduled: 2, completed: 1, skipped: 0 },
    completed: 1,
    skipped: 0,
    pending: 0,
    unresolved: 1,
    shortened: 0,
    adherence: 0.5,
    plannedMinutes: 120,
    actualMinutes: 55,
    resolvedPlannedMinutes: 60,
    durationAttainment: 55 / 60,
    measuredCompletions: 1,
    specifiedDurations: 2,
    intensity: {},
    aerobicMinutes: null,
    plannedAerobicMinutes: null,
    plannedRunningMinutes: null,
    plannedWalkingMinutes: null,
    plannedContinuousBoutMinutes: null,
    actualRunningMinutes: null,
    actualWalkingMinutes: null,
    actualContinuousBoutMinutes: null,
    aerobicByModality: {},
    aerobicCoverage: { measured: 0, specified: 0 },
  },
  load: 330,
  measuredLoad: 1,
  averageRpe: 6,
  measuredRpe: 1,
  recovery: Object.fromEntries(
    ["sleepHours", "fatigue", "soreness"].map((key) => [key, { mean: null, count: 0 }]),
  ),
  nutritionMeasurements: {},
  nutrition: { adequate: 0, likely_insufficient: 0, unsure: 0 },
};
const window = { start: "2026-12-07", end: "2026-12-14" };
const report = {
  window,
  blockId: null,
  blocks: [],
  unassigned: 0,
  total: periodTotals,
  periods: [{ ...periodTotals, id: "cycle-1", label: "Cycle 1", window }],
  days: [],
  analysis: {
    counts: {
      eligible: 2,
      recorded: 1,
      missing: 1,
      unavailable: 0,
      indeterminate: 0,
      notReached: 0,
    },
    rows: [],
    groups: [],
    restDays: 1,
    completed: 1,
    strengthVolumeKg: null,
    measuredSets: 0,
    adherenceGroups: [{ name: "strength", due: 2, completed: 1, scheduled: 2, adherence: 0.5 }],
  },
};
const metricKeys = [
  "duration",
  "load",
  "completion",
  "sleep",
  "fatigue",
  "soreness",
  "nutrition",
  "intensity",
  "calories",
  "proteinGrams",
  "mealTiming",
  "skippedMeals",
  "morningWeightKg",
  "hunger",
  "digestion",
  "energy",
  "trainingRecovery",
];

const open = async (t, route, width = 1440) => {
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    timezoneId: "UTC",
    locale: "en-US",
    colorScheme: "dark",
  });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(pageErrors, [], "Application runtime errors");
  });
  page.setDefaultTimeout(15000);
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(
    (auth) => localStorage.setItem("pocketbase_auth", JSON.stringify(auth)),
    auth,
  );
  const requests = [];
  const modules = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === origin && url.pathname.startsWith("/src/")) modules.push(url.pathname);
  });
  // Only intercept API endpoints. A broad **/api/** glob also matches
  // Vite source module requests such as /src/lib/api/request.ts.
  await page.route(
    (url) => url.origin === origin && url.pathname.startsWith("/api/"),
    async (intercept) => {
      const req = intercept.request();
      const url = new URL(req.url());
      requests.push({ path: url.pathname, method: req.method(), query: url.search });
      if (url.pathname.endsWith("/auth-refresh")) return intercept.fulfill({ json: auth });
      if (req.method() !== "GET")
        return intercept.fulfill({ status: 400, json: { message: "Unexpected change" } });
      if (url.pathname === "/api/paideuo/library-images")
        return intercept.fulfill({ json: { items: [] } });
      if (url.pathname === "/api/paideuo/exercises") return intercept.fulfill({ json: exercises });
      if (url.pathname === "/api/paideuo/programs") return intercept.fulfill({ json: programs });
      if (url.pathname === "/api/paideuo/v1/metrics") return intercept.fulfill({ json: report });
      if (url.pathname === "/api/paideuo/annual-plan")
        return intercept.fulfill({
          json: {
            programs: [],
            workload: [],
            v2Programs: [
              {
                id: "active-program",
                name: "Current training",
                start: "2026-12-14",
                end: "2026-12-22",
                cycles: [
                  {
                    id: "cycle-1",
                    phaseId: "phase",
                    phaseName: "Build",
                    start: "2026-12-14",
                    end: "2026-12-22",
                    ordinal: 1,
                    dayCount: 9,
                    protectedRestDays: 1,
                    trackNames: ["Strength"],
                    executionCount: 1,
                  },
                ],
              },
            ],
          },
        });
      if (url.pathname === "/api/paideuo/calendar/overview")
        return intercept.fulfill({
          json: {
            start: url.searchParams.get("start"),
            end: url.searchParams.get("end"),
            cycles: [],
            restDays: [{ programId: "active-program", date: "2026-12-16" }],
            sessions: [
              {
                id: "v2-runtime:morning",
                revision: "test-revision",
                programId: "active-program",
                programName: "Current training",
                scheduledDate: "2026-12-14",
                originalDate: "2026-12-14",
                timezone: "UTC",
                status: "planned",
                title: "Morning strength",
                sessionType: "strength",
                optional: false,
                trainingPeriod: "am",
                plannedDurationMin: 55,
                plannedDurationMax: 65,
                cycleKey: "cycle-1",
                tracks: [],
              },
            ],
            trainingWeeks: [],
            unactivated: false,
            summary: { scheduled: 1, completed: 0, required: { scheduled: 1, completed: 0 } },
          },
        });
      if (url.pathname === "/api/paideuo/check-in-preferences")
        return intercept.fulfill({
          json: {
            disabled: [],
            hiddenCharts: metricKeys,
            hiddenSummary: [],
            durationUnit: "hours",
          },
        });
      return intercept.fulfill({ json: [] });
    },
  );
  await page.goto(origin + route);
  return { page, requests, modules };
};

for (const width of [1440, 390]) {
  test("library focuses selection and edits in place at " + width + "px", async (t) => {
    const { page, requests } = await open(t, "/library", width);
    const list = page.getByRole("region", { name: "exercises list" });
    const detail = page.getByRole("region", { name: "exercises detail" });
    await list.getByRole("button", { name: /Exercise 0/ }).waitFor();
    const preview = "/api/paideuo/exercises/conversion/preview";
    assert.equal(
      requests.some((req) => req.path === preview),
      false,
    );
    await list.getByRole("searchbox", { name: "Search exercises" }).fill("Bench");
    await list.getByRole("button", { name: /Bench pull/ }).click();
    await detail.getByRole("heading", { name: "Bench pull" }).waitFor();
    await detail.getByText("Keep the torso stable.").waitFor();
    assert.equal(await detail.getByText("Stable exercise ID: exercise-12").isVisible(), false);
    await detail.getByText("Exercise identity", { exact: true }).click();
    await detail.getByText("Stable exercise ID: exercise-12").waitFor();
    await detail.getByRole("button", { name: "Edit definition" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit exercise" });
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Unsaved name");
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await detail.getByRole("heading", { name: "Bench pull" }).waitFor();
    assert.equal(
      requests.some((req) => req.method !== "GET" && !req.path.endsWith("/auth-refresh")),
      false,
    );
    // Conversion preview loads only when the secondary workflow is opened.
    await Promise.all([
      page.waitForResponse((response) => response.url().includes(preview)),
      page.getByText("Convert past components", { exact: true }).click(),
    ]);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  });
}

test("analysis prioritizes an active native program and retains secondary views", async (t) => {
  const { page, requests } = await open(t, "/analysis");
  await page.getByRole("heading", { name: "Insights for next cycle" }).waitFor();
  const componentPanel = page.getByRole("region", {
    name: "Component adherence and participation",
  });
  await componentPanel.getByText("Status coverage", { exact: true }).waitFor();
  await componentPanel.getByText("75%", { exact: true }).waitFor();
  await componentPanel
    .getByText("2 resolved · 1 explicitly unresolved · 1 unknown · 0 not due", { exact: true })
    .waitFor();
  await componentPanel.getByText("Source workouts (1)", { exact: true }).click();
  const source = componentPanel.getByRole("link", { name: "Strength · 2026-12-07" });
  await source.waitFor();
  const sourceUrl = new URL(await source.getAttribute("href"), page.url());
  assert.equal(sourceUrl.searchParams.get("session"), "v2-runtime:source-workout");
  assert.equal(sourceUrl.searchParams.get("date"), "2026-12-07");
  await componentPanel.getByText("Unknown", { exact: true }).waitFor();
  const initialReports = requests.filter((req) => req.path === "/api/paideuo/v1/metrics");
  assert.equal(initialReports.length, 1);
  assert.equal(new URLSearchParams(initialReports[0].query).get("view"), "block");
  assert.equal(new URLSearchParams(initialReports[0].query).get("program"), "active-program");
  const current = page.getByRole("button", { name: "Current cycle" });
  await current.waitFor();
  await page.getByRole("button", { name: "Last 6 weeks" }).click();
  await page.waitForURL((url) => url.searchParams.get("view") === "custom");
  await current.click();
  await page.waitForURL(
    (url) =>
      url.searchParams.get("view") === "block" &&
      url.searchParams.get("program") === "active-program",
  );
  const evidence = page
    .locator("details")
    .filter({ has: page.getByText("Required measurement evidence", { exact: true }) });
  await evidence.waitFor();
  assert.equal(await evidence.getAttribute("open"), null);
  await evidence.locator("summary").click();
  assert.notEqual(await evidence.getAttribute("open"), null);
  await page.getByLabel("Additional analysis views").selectOption("settings");
  await page.waitForURL((url) => url.searchParams.get("view") === "settings");
  await page.getByRole("tab", { name: "Settings", exact: true, selected: true }).waitFor();
  const overview = page.getByRole("tab", { name: "Overview", exact: true, selected: false });
  const target = new URL(await overview.getAttribute("href"), page.url());
  assert.equal(target.searchParams.get("view"), "block");
  assert.equal(target.searchParams.get("program"), "active-program");
  await overview.click();
  const isCurrentReport = (url) =>
    url.searchParams.get("view") === "block" &&
    url.searchParams.get("program") === "active-program";
  await page.waitForURL(isCurrentReport);
  await page.getByRole("tab", { name: "Overview", exact: true, selected: true }).waitFor();
  await page.getByRole("button", { name: "Current cycle", pressed: true }).waitFor();
  await page.getByRole("heading", { name: "Insights for next cycle" }).waitFor();

  // Keyboard activation must follow the same route after an externally selected tab.
  await page.getByLabel("Additional analysis views").selectOption("settings");
  await page.getByRole("tab", { name: "Settings", exact: true, selected: true }).waitFor();
  await overview.press("Enter");
  await page.waitForURL(isCurrentReport);
  await page.getByRole("button", { name: "Current cycle", pressed: true }).waitFor();
});

test("cold overview only loads its route and shares bounded program reads across navigation", async (t) => {
  const { page, requests, modules } = await open(t, "/");
  await page.getByRole("heading", { name: "Planning overview" }).waitFor();
  await page
    .getByText(/Morning strength/)
    .first()
    .waitFor();
  await page.getByText(/Sessions completed · Cycle 1 of 1/).waitFor();
  const count = (path) => requests.filter((request) => request.path === path).length;
  assert.equal(count("/api/paideuo/calendar/overview"), 1); // current cycle fits the initial two weeks
  assert.equal(count("/api/paideuo/calendar"), 0);
  assert.equal(count("/api/paideuo/programs/active-program"), 0); // no legacy revision computation
  assert.equal(count("/api/paideuo/programs"), 1);
  assert.equal(count("/api/paideuo/annual-plan"), 1);
  for (const route of [
    "MetricsPage.tsx",
    "LibraryPage.tsx",
    "CalendarPage.tsx",
    "AnnualPlanPage.tsx",
    "ProgramsPage.tsx",
    "NutritionDashboardPage.tsx",
    "ImportsPage.tsx",
    "SettingsPage.tsx",
  ]) {
    assert.equal(
      modules.some((path) => path.endsWith("/" + route)),
      false,
      route,
    );
  }

  await page.getByRole("link", { name: "Programs", exact: true }).click();
  await page.getByRole("heading", { name: "Programs", exact: true }).waitFor();
  await page.getByRole("link", { name: "Current training", exact: true }).waitFor();
  assert.equal(
    modules.some((path) => path.endsWith("/ProgramPage.tsx")),
    false,
  );
  assert.equal(
    modules.some((path) => path.endsWith("/NativeProgramForm.tsx")),
    false,
  );
  assert.equal(count("/api/paideuo/programs"), 1);
  await page.getByRole("link", { name: "Analysis", exact: true }).click();
  await page.getByRole("heading", { name: "Insights for next cycle" }).waitFor();
  assert.equal(count("/api/paideuo/programs"), 1);
  assert.equal(count("/api/paideuo/v1/metrics"), 1);
  assert.ok(modules.some((path) => path.endsWith("/MetricsPage.tsx")));
  await page.getByRole("link", { name: "Overview", exact: true }).click();
  await page
    .getByText(/Morning strength/)
    .first()
    .waitFor();
  assert.equal(count("/api/paideuo/calendar/overview"), 1);
  assert.equal(count("/api/paideuo/annual-plan"), 1);
});
