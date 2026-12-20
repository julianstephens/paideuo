import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";

const date = "2026-12-14";
const now = Date.parse(date + "T12:00:00Z");
const calendar = "/api/paideuo/calendar";
const auth = {
  token:
    "fixture." +
    Buffer.from(JSON.stringify({ exp: now / 1000 + 3600 })).toString("base64url") +
    ".fixture",
  record: { id: "test-user", collectionName: "paideuo_users" },
};
const makeSession = (id, title, status = "planned") => ({
  id,
  scheduledDate: date,
  timezone: "UTC",
  revision: id + "-revision",
  status,
  sessionLoad: null,
  prescription: { title, sessionType: status === "rest" ? "rest" : "strength", components: [] },
  completion: null,
  componentResults: [],
});
const planned = makeSession("planned", "Planned strength");
const rest = makeSession("rest", "Recovery day", "rest");
const timing = {
  startedAt: now - 40 * 60000,
  stoppedAt: now,
  activeDurationMs: 32 * 60000,
  sections: [],
};
const android = {
  ...makeSession("synced", "Android strength", "completed"),
  sessionLoad: 224,
  prescription: {
    title: "Android strength",
    sessionType: "strength",
    components: [{ key: "squat", name: "Squat", classification: "strength", instructions: "" }],
  },
  completion: {
    completedDate: date,
    actualDurationMin: 32,
    sessionRpe: 7,
    notes: "Synced from Android",
    timing,
  },
  componentResults: [
    {
      componentKey: "squat",
      sets: 1,
      strengthSets: [
        { setNumber: 1, reps: "5", load: { value: 70, unit: "kg" }, recordedAt: timing.startedAt },
      ],
    },
  ],
};
const legacyKey = (id) => "paideuo-workout-timer:test-user:" + id;
let server;
let browser;
let origin;

before(async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  server = await createServer({ root, server: { host: "127.0.0.1", port: 0, hmr: false } });
  await server.listen();
  origin = "http://127.0.0.1:" + server.httpServer.address().port;
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await server?.close();
});

const openSchedule = async (t, path, { width = 1440, timerDrafts = {}, healthStatus } = {}) => {
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    timezoneId: "UTC",
    locale: "en-US",
    colorScheme: "dark",
  });
  t.after(() => page.close());
  page.setDefaultTimeout(15000);
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(
    ({ auth, timerDrafts }) => {
      localStorage.setItem("pocketbase_auth", JSON.stringify(auth));
      for (const [key, draft] of Object.entries(timerDrafts))
        localStorage.setItem(key, JSON.stringify(draft));
    },
    { auth, timerDrafts },
  );

  const sessions = new Map(
    [planned, android, rest].map((session) => [session.id, structuredClone(session)]),
  );
  const writes = [];
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const method = route.request().method();
      if (pathname.endsWith("/auth-refresh")) return route.fulfill({ json: auth });
      if (healthStatus && pathname === "/api/paideuo/v1/google-health" && method === "GET")
        return route.fulfill({ json: healthStatus });
      // Nutrition category listing uses POST as a read-only API operation.
      if (healthStatus && pathname === "/api/paideuo/v1/nutrition/categories/list" && method === "POST")
        return route.fulfill({ json: { categories: [] } });
      if (pathname.endsWith("/summary_range")) return route.fulfill({ json: { days: [] } });
      if (method !== "GET") {
        const body = route.request().postDataJSON();
        writes.push({ pathname, method, body });
        const endpoint = pathname.match(/^\/api\/paideuo\/calendar\/sessions\/([^/]+)\/execution$/);
        const session = endpoint && sessions.get(endpoint[1]);
        if (!session || method !== "PATCH") return route.fulfill({ status: 404, json: {} });
        const completion = { ...session.completion, ...body.completion };
        if (completion.timing) {
          completion.actualDurationMin = Math.round(
            (completion.timing.activeDurationMs ??
              completion.timing.stoppedAt - completion.timing.startedAt) / 60000,
          );
        }
        const state = {
          status: "completed",
          revision: session.revision + "-saved",
          completion,
          sessionLoad: session.sessionLoad,
          componentResults: body.componentResults.map((result) => ({
            ...session.componentResults.find(
              ({ componentKey }) => componentKey === result.componentKey,
            ),
            ...result,
          })),
        };
        sessions.set(session.id, { ...session, ...state });
        return route.fulfill({ json: state });
      }
      if (pathname === calendar)
        return route.fulfill({
          json: {
            sessions: [...sessions.values()],
            summary: { scheduled: 2, completed: 1, required: { scheduled: 2, completed: 1 } },
            trainingWeeks: [],
          },
        });
      if (healthStatus) return route.fulfill({ status: 404, json: {} });
      return route.fulfill({ json: pathname.endsWith("/check-ins") ? [] : {} });
    },
  );
  await page.goto(origin + path);
  return { page, writes, dialog: page.getByRole("dialog") };
};

const sessionQuery = (id) => "?view=week&date=" + date + "&session=" + id;
const noLiveControls = async (scope) => {
  assert.equal(
    await scope
      .getByRole("button", {
        name: /start workout|log workout|resume log|start section|end section|log set|finish component|log sample|skip cue/i,
      })
      .count(),
    0,
  );
};

test("Schedule keeps planning, daily check-ins and manual backfill without starting a workout", async (t) => {
  const { page, dialog, writes } = await openSchedule(t, "/schedule?view=week&date=" + date);
  await page.getByRole("heading", { name: "Schedule", exact: true }).waitFor();
  await page.getByText("Daily check-ins and workout records", { exact: true }).click();
  await page.getByRole("button", { name: "View workout", exact: true }).click();
  await dialog
    .getByText("Use the Paideuo Android app for live timing and workout logging.")
    .waitFor();
  await noLiveControls(page);
  await dialog.getByRole("button", { name: "Record completed workout" }).click();
  await dialog.getByLabel("Training duration (minutes)").fill("45");
  await dialog.getByLabel("Session RPE (1–10)").fill("6");
  await dialog.getByLabel("Completion notes").fill("Entered from training notes");
  await noLiveControls(dialog);
  assert.deepEqual(writes, []);
  await dialog.getByRole("button", { name: "Save completion", exact: true }).click();
  await dialog.getByText("Entered from training notes", { exact: true }).waitFor();
  assert.deepEqual(writes, [
    {
      pathname: calendar + "/sessions/planned/execution",
      method: "PATCH",
      body: {
        action: "complete",
        revision: planned.revision,
        completion: {
          completedDate: date,
          actualDurationMin: 45,
          sessionRpe: 6,
          notes: "Entered from training notes",
          unavailableMeasurements: [],
          aerobicMeasurements: [],
        },
        componentResults: [],
      },
    },
  ]);
});

test("legacy logging links open results on narrow screens and preserve results when closed", async (t) => {
  const { page, dialog, writes } = await openSchedule(
    t,
    "/calendar" + sessionQuery(android.id) + "&log=true#workout",
    { width: 390 },
  );
  await dialog.getByRole("heading", { name: "Edit completion details" }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/schedule");
  assert.equal(new URL(page.url()).hash, "#workout");
  assert.equal(await dialog.getByLabel("Completion notes").inputValue(), android.completion.notes);
  await noLiveControls(dialog);
  await dialog.getByRole("button", { name: "Workout details", exact: true }).click();
  await dialog.getByText(android.completion.notes, { exact: true }).waitFor();
  await dialog.getByText("Component results (1)", { exact: true }).click();
  await dialog.getByText("Set 1 · 70 kg · 5 reps", { exact: true }).waitFor();
  assert.deepEqual(writes, []);

  await page.goto(origin + "/" + sessionQuery(rest.id) + "&log=true");
  await dialog.getByRole("heading", { name: rest.prescription.title }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/schedule");
  assert.equal(await dialog.getByRole("button", { name: "Save completion" }).count(), 0);
  assert.deepEqual(writes, []);
});

test("web correction preserves Android timing and strength sets even if a browser timer draft remains", async (t) => {
  const { dialog, writes } = await openSchedule(t, "/schedule" + sessionQuery(android.id), {
    timerDrafts: {
      [legacyKey(android.id)]: { startedAt: now - 30000, stoppedAt: null, sections: [] },
    },
  });
  await dialog.getByText("Component results (1)", { exact: true }).click();
  await dialog.getByText("Set 1 · 70 kg · 5 reps", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Edit completion details" }).click();
  assert.equal(await dialog.getByLabel("Training duration (minutes)").inputValue(), "32");
  assert.equal(await dialog.getByText("Existing browser timing draft").count(), 0);
  await dialog.getByLabel("Completion notes").fill("Corrected on web");
  await dialog.getByRole("button", { name: "Save completion details" }).click();
  await dialog.getByText("Corrected on web", { exact: true }).waitFor();
  await dialog.getByText("Component results (1)", { exact: true }).click();
  await dialog.getByText("Set 1 · 70 kg · 5 reps", { exact: true }).waitFor();
  assert.equal(writes.length, 1);
  const [{ pathname, method, body }] = writes;
  assert.equal(pathname, calendar + "/sessions/synced/execution");
  assert.equal(method, "PATCH");
  assert.equal(body.action, "edit-completion");
  assert.equal(body.revision, android.revision);
  assert.equal(body.completion.notes, "Corrected on web");
  assert.equal(Object.hasOwn(body.completion, "timing"), false);
  assert.equal(Object.hasOwn(body.componentResults[0], "strengthSets"), false);
});

test("a planned legacy link can recover an open browser timing draft and save it explicitly", async (t) => {
  const startedAt = now - 5 * 60000;
  const { page, dialog, writes } = await openSchedule(
    t,
    "/calendar" + sessionQuery(planned.id) + "&log=true",
    {
      timerDrafts: { [legacyKey(planned.id)]: { startedAt, stoppedAt: null, sections: [] } },
    },
  );
  await dialog.getByRole("heading", { name: "Record completed workout" }).waitFor();
  const save = dialog.getByRole("button", { name: "Save completion", exact: true });
  assert.equal(await save.isDisabled(), true);
  await noLiveControls(dialog);
  await dialog.getByRole("button", { name: "End old timer" }).click();
  await dialog.getByText("Saved workout timing · 00:05:00", { exact: true }).waitFor();
  assert.deepEqual(writes, []);
  await save.click();
  await dialog.getByRole("heading", { name: planned.prescription.title }).waitFor();
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].body.completion.timing, { startedAt, stoppedAt: now, sections: [] });
  assert.equal(
    await page.evaluate((key) => localStorage.getItem(key), legacyKey(planned.id)),
    null,
  );
});

const recoveryStatus = {
  timezone: "America/New_York",
  categories: Object.fromEntries(
    ["sleep", "restingHeartRate", "hrv", "weightImport", "weightExport"].map((category) => [
      category,
      { enabled: true, granted: true, available: true, state: "success", lastSuccess: null },
    ]),
  ),
};
const connectedHealth = {
  connected: true,
  autoSync: { enabled: true, delayMinutes: 5 },
  recovery: recoveryStatus,
};

test("connected Google Health keeps daily recovery preferences visible when server sync is unavailable", async (t) => {
  const { page, writes } = await openSchedule(t, "/settings", {
    healthStatus: { ...connectedHealth, available: false },
  });
  await page.getByText("Connected (sync unavailable)", { exact: true }).waitFor();
  await page.getByText(/Restore the server configuration before syncing or reconnecting/).waitFor();
  await page.getByRole("heading", { name: "Recovery and weight" }).waitFor();
  assert.equal(await page.getByLabel("Sync timezone").inputValue(), "America/New_York");
  assert.equal(await page.getByLabel("Sync timezone").isDisabled(), true);
  for (const name of ["sleep", "resting heart rate", "heart rate variability", "import weight", "export weight"]) {
    assert.equal(await page.getByRole("button", { name: "Turn off " + name, exact: true }).isDisabled(), true);
  }
  assert.equal(await page.getByRole("button", { name: "Sync now", exact: true }).isDisabled(), true);
  assert.equal(await page.getByRole("button", { name: "Save auto-sync settings" }).isDisabled(), true);
  assert.equal(await page.getByRole("button", { name: "Reconnect Google Health" }).count(), 0);
  assert.deepEqual(writes, []);
});

test("configured Google Health shows actionable recovery settings", async (t) => {
  const { page, writes } = await openSchedule(t, "/settings", {
    healthStatus: { ...connectedHealth, available: true },
  });
  await page.getByRole("heading", { name: "Recovery and weight" }).waitFor();
  assert.equal(await page.getByLabel("Sync timezone").isEnabled(), true);
  assert.equal(await page.getByRole("button", { name: "Turn off sleep" }).isEnabled(), true);
  assert.equal(await page.getByRole("button", { name: "Sync now", exact: true }).isEnabled(), true);
  assert.equal(await page.getByRole("button", { name: "Reconnect Google Health" }).isEnabled(), true);
  assert.deepEqual(writes, []);
});

test("connected Google Health explains missing recovery payload instead of silently hiding settings", async (t) => {
  const { page } = await openSchedule(t, "/settings", {
    healthStatus: { connected: true, available: true, autoSync: connectedHealth.autoSync },
  });
  await page.getByText(/Recovery and weight settings were not returned by the server/).waitFor();
  assert.equal(await page.getByRole("heading", { name: "Recovery and weight" }).count(), 0);
});
