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
const overviewFixture = (params, sessions, cycles = [], restDays = [], summary) => {
  const start = params.get("start"),
    end = params.get("end");
  const inRange = (date) => date >= start && date <= end;
  return {
    start,
    end,
    sessions: sessions
      .filter((session) => inRange(session.scheduledDate))
      .map((session) => ({
        id: session.id,
        revision: session.revision,
        scheduledDate: session.scheduledDate,
        originalDate: session.originalDate ?? session.scheduledDate,
        timezone: session.timezone,
        programId: session.programId ?? null,
        programName: session.programName ?? null,
        manuallyMoved: session.manuallyMoved ?? false,
        status: session.status,
        title: session.prescription.title,
        sessionType: session.prescription.sessionType,
        optional: session.prescription.optional ?? false,
        trainingPeriod: session.prescription.trainingPeriod ?? null,
        plannedDurationMin: session.prescription.plannedDurationMin ?? null,
        plannedDurationMax: session.prescription.plannedDurationMax ?? null,
        plannedRpeMin: session.prescription.plannedRpeMin ?? null,
        plannedRpeMax: session.prescription.plannedRpeMax ?? null,
        plannedIntensity: session.prescription.plannedIntensity ?? null,
        completedDate: session.completion?.completedDate ?? null,
        actualDurationMin: session.completion?.actualDurationMin ?? null,
        sessionRpe: session.completion?.sessionRpe ?? null,
        sessionLoad: session.sessionLoad ?? null,
        measurementState: null,
        cycleKey:
          cycles.find(
            (c) =>
              c.programId === session.programId &&
              c.days.some((d) => d.date === session.scheduledDate),
          )?.cycleKey ?? null,
        tracks: session.programId
          ? [{ key: "track-program", name: "Strength", color: "indigo" }]
          : [],
      })),
    cycles: cycles
      .filter((c) => c.startDate <= end && c.endDate >= start)
      .map((c) => ({
        ...c,
        days: c.days.filter((d) => inRange(d.date)),
      })),
    restDays: restDays.filter((d) => inRange(d.date)),
    unactivated: false,
    summary: summary ?? { scheduled: 2, completed: 1, required: { scheduled: 2, completed: 1 } },
    trainingWeeks: [],
  };
};
const detailFixture = (pathname, params, sessions) => {
  const prefix = calendar + "/sessions/";
  if (!pathname.startsWith(prefix)) return undefined;
  const id = decodeURIComponent(pathname.slice(prefix.length));
  return (
    sessions.find((session) => session.id === id && session.scheduledDate === params.get("date")) ??
    null
  );
};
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

const openSchedule = async (
  t,
  path,
  { width = 1440, timerDrafts = {}, healthStatus, workoutHealth = false } = {},
) => {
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
  const requests = [];
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const { pathname, searchParams } = new URL(route.request().url());
      requests.push(pathname);
      const method = route.request().method();
      if (pathname.endsWith("/auth-refresh")) return route.fulfill({ json: auth });
      if (healthStatus && pathname === "/api/paideuo/v1/google-health" && method === "GET")
        return route.fulfill({ json: healthStatus });
      // Nutrition category listing uses POST as a read-only API operation.
      if (
        healthStatus &&
        pathname === "/api/paideuo/v1/nutrition/categories/list" &&
        method === "POST"
      )
        return route.fulfill({ json: { categories: [] } });
      if (workoutHealth && method === "GET") {
        const check = pathname.match(
          /^\/api\/paideuo\/v1\/google-health\/workouts\/([^/]+)\/check$/,
        );
        if (check)
          return route.fulfill({
            json: {
              available: true,
              connected: true,
              eligible: Boolean(sessions.get(check[1])?.completion?.timing),
              nextSyncAt: null,
              summary: null,
              recording: null,
            },
          });
      }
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
      if (pathname === calendar + "/overview")
        return route.fulfill({ json: overviewFixture(searchParams, [...sessions.values()]) });
      const detail = detailFixture(pathname, searchParams, [...sessions.values()]);
      if (detail !== undefined)
        return route.fulfill(detail ? { json: detail } : { status: 404, json: {} });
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
  return { page, writes, requests, dialog: page.getByRole("dialog") };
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

// Long phase titles must fit their controls rather than overlap the next
// cycle label or spill outside the scrollable matrix header on mobile.
const verifyPublishedMatrixHeader = async (programMatrix) => {
  const header = await programMatrix.locator("thead").evaluate((thead) => {
    const rows = Array.from(thead.rows);
    const phaseCells = Array.from(rows[0].cells).slice(1);
    const cycleCells = Array.from(rows[1]?.cells ?? []);
    const boundsOK = (el, container) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = range.getBoundingClientRect();
      const box = container.getBoundingClientRect();
      return (
        text.top >= box.top - 1 &&
        text.bottom <= box.bottom + 1 &&
        text.left >= box.left - 1 &&
        text.right <= box.right + 1
      );
    };
    return {
      rows: rows.length,
      span: phaseCells.reduce((n, cell) => n + cell.colSpan, 0),
      cycles: cycleCells.length,
      phasesFit: phaseCells.every((cell) =>
        boundsOK(cell.querySelector("button") ?? cell, cell.querySelector("button") ?? cell),
      ),
      cyclesFit: cycleCells.every((cell) => {
        const button = cell.querySelector("button");
        const title = cell.querySelector("[data-cycle-title]");
        const date = cell.querySelector("[data-cycle-date]");
        return (
          button &&
          title &&
          date &&
          boundsOK(button, cell) &&
          boundsOK(title, button) &&
          boundsOK(date, button) &&
          title.getBoundingClientRect().bottom <= date.getBoundingClientRect().top + 1
        );
      }),
      ordered:
        rows.length === 2 &&
        rows[0].getBoundingClientRect().bottom <= rows[1].getBoundingClientRect().top + 1,
    };
  });
  assert.equal(header.rows, 2);
  assert.ok(header.cycles > 0 && header.span === header.cycles);
  assert.ok(header.phasesFit && header.cyclesFit && header.ordered);
};

// A seeded, published V2 program may contain a full season of executions.
for (const width of [1440, 390]) {
  test(`published program workspace stays bounded at ${width}px and retains history details`, async (t) => {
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
      (auth) => localStorage.setItem("pocketbase_auth", JSON.stringify(auth)),
      auth,
    );
    const id = "native-seeded";
    const program = {
      id,
      name: "Season training",
      description: "",
      objective: "",
      status: "draft",
      weekCount: 0,
      blockCount: 0,
      scheduled: false,
      nativeRuntime: true,
    };
    const root = "/api/paideuo/programs";
    const disabled = {
      executionEnabled: false,
      completionEnabled: false,
      offlineSyncAuthority: "unverified",
    };
    const items = Array.from({ length: 75 }, (_, i) => ({
      ...disabled,
      schemaVersion: 2,
      kind: "v2_published_execution",
      programId: id,
      state: "published",
      executionId: "execution-" + i,
      stagingId: "stage-" + i,
      logicalKey: "logical-" + i,
      hostIdentity: "host-" + i,
      revision: 1,
      plannedLocalDate: new Date(Date.UTC(2026, 11, i + 1)).toISOString().slice(0, 10),
      timezone: "UTC",
      members: [
        {
          contributionIdentity: "contribution-" + i,
          componentKey: "member-" + i,
          trackKey: "strength",
          sourceRuleKey: "strength-rule",
          recurrenceOrdinal: i + 1,
          prescriptionVersion: 1,
          order: 0,
          required: true,
          prescriptionSnapshot: { title: "Strength " + i, sessionType: "strength" },
        },
      ],
    }));
    const published = {
      ...disabled,
      schemaVersion: 2,
      kind: "v2_published_execution_collection",
      programId: id,
      items,
      seals: items.map(({ executionId }) => ({ executionId, snapshotHash: "a".repeat(64) })),
    };
    const matrix = {
      kind: "published_program_workspace",
      programId: id,
      anchor: {
        startLocalDate: items[0].plannedLocalDate,
        endLocalDate: items.at(-1).plannedLocalDate,
        timezone: "UTC",
      },
      cycles: Array.from({ length: 10 }, (_, i) => {
        const chunk = items.slice(i * 8, (i + 1) * 8);
        return {
          key: "cycle-" + i,
          phaseKey: i < 4 ? "phase-1" : "phase-2",
          phaseName: i < 4 ? "Movement and Work Capacity" : "Project Specificity and Performance",
          startLocalDate: chunk[0].plannedLocalDate,
          endLocalDate: chunk.at(-1).plannedLocalDate,
          days: chunk.map((w) => ({
            date: w.plannedLocalDate,
            kind: "training",
            protectedRest: false,
          })),
          assignments: chunk.map((w) => ({
            executionId: w.executionId,
            contributionIdentity: w.members[0].contributionIdentity,
            trackKey: "strength",
            trackName: "Strength",
            date: w.plannedLocalDate,
          })),
        };
      }),
    };
    const requests = [];
    const workspacePath = root + "/" + id + "/v2/published-workspace";
    const planPath = root + "/" + id + "/v2/published-executions";
    let workspaceGate;
    let completionFuture = 62;
    const basisHash = "c".repeat(64);
    let completionWrites = 0;

    await page.route(
      (url) => url.pathname.startsWith("/api/"),
      async (route) => {
        const { pathname } = new URL(route.request().url());
        requests.push(pathname);
        if (pathname.endsWith("/auth-refresh")) return route.fulfill({ json: auth });
        if (pathname === root)
          return route.fulfill({
            json: [
              program,
              { ...program, id: "other-draft", name: "Another draft", nativeRuntime: false },
            ],
          });
        if (pathname === root + "/" + id && route.request().method() === "PATCH") {
          Object.assign(program, route.request().postDataJSON());
          return route.fulfill({ json: { id } });
        }
        if (pathname === root + "/" + id + "/v2/completion-preview")
          return route.fulfill({
            json: {
              programId: id,
              status: program.status === "completed" ? "completed" : "active",
              authorityVersion: 1,
              basisHash,
              completed: 13,
              skipped: 0,
              outstanding: 62,
              future: completionFuture,
              canComplete: completionFuture === 0 && program.status !== "completed",
            },
          });
        if (pathname === root + "/" + id + "/v2/complete" && route.request().method() === "POST") {
          assert.deepEqual(route.request().postDataJSON(), {
            confirm: true,
            expectedAuthorityVersion: 1,
            expectedBasisHash: basisHash,
          });
          completionWrites++;
          program.status = "completed";
          return route.fulfill({ json: { id, status: "completed" } });
        }
        if (pathname === workspacePath) {
          if (workspaceGate) await workspaceGate;
          return route.fulfill({ json: matrix });
        }
        if (pathname === root + "/" + id)
          return route.fulfill({
            json: {
              ...program,
              blocks: [],
              schedule: null,
              pendingScheduleChanges: false,
            },
          });
        if (pathname === root + "/" + id + "/v2/runtime")
          return route.fulfill({
            json: {
              programId: id,
              enabled: true,
              authorityVersion: 1,
              basisHash,
              completedExecutionIds: items.slice(0, 13).map((w) => w.executionId),
            },
          });
        if (pathname === planPath) return route.fulfill({ json: published });
        return route.fulfill({ status: 404, json: {} });
      },
    );
    await page.goto(origin + "/programs");
    const cards = page.getByRole("navigation", { name: "Programs", exact: true });
    const card = cards.getByRole("link", { name: program.name, exact: true });
    await card.waitFor();
    assert.equal(await cards.getByRole("link").count(), 2);
    assert.equal(await page.getByRole("group", { name: "Authoring views" }).count(), 0);
    assert.equal(requests.includes(root + "/" + id), false);
    const first = await card.boundingBox(),
      second = await cards.getByRole("link", { name: "Another draft" }).boundingBox();
    assert.ok(second.x >= first.x + first.width + 8 || second.y >= first.y + first.height + 8);
    await card.click({ position: { x: 5, y: 5 } });
    await page.waitForURL("**/programs/" + id);
    const workspace = page.getByRole("group", { name: "Authoring views" });
    await workspace.getByRole("button", { name: "Program", exact: true }).waitFor();
    await page.getByRole("heading", { name: "Program timeline" }).waitFor();
    const programMatrix = page.getByRole("table", { name: "Program matrix" });
    await programMatrix.waitFor();
    const phaseLabel = programMatrix.getByText("Movement and Work Capacity", { exact: true });
    await phaseLabel.waitFor();
    await verifyPublishedMatrixHeader(programMatrix);
    assert.equal(await phaseLabel.count(), 1);
    // The compact compatibility view must still disclose degraded structural authority.
    await page.getByRole("alert").filter({ hasText: "Structural workspace unavailable" }).waitFor();
    await page.getByRole("button", { name: "Retry structure", exact: true }).waitFor();
    assert.equal(
      await phaseLabel.evaluate((el) => getComputedStyle(el).color),
      "rgb(255, 255, 255)",
    );
    if (width === 1440) {
      // The program workspace should give the matrix, not whitespace, the first viewport.
      const geometry = await programMatrix.evaluate((table) => ({
        top:
          table.getBoundingClientRect().top -
          document.querySelector("#main-content").getBoundingClientRect().top,
        header: table.tHead.getBoundingClientRect().height,
        row: table.querySelector("tbody button").closest("tr").getBoundingClientRect().height,
      }));
      assert.ok(geometry.top <= 215, JSON.stringify(geometry));
      assert.ok(geometry.header <= 96, JSON.stringify(geometry));
      assert.ok(geometry.row <= 38, JSON.stringify(geometry));
    }
    // At narrow widths the phase band must also survive a page boundary.
    const nextCycles = page.getByRole("button", { name: "Next cycles", exact: true });
    if (await nextCycles.isVisible()) {
      await nextCycles.click();
      await programMatrix
        .getByRole("button", { name: "Cycle 1", exact: true })
        .waitFor({ state: "hidden" });
      await verifyPublishedMatrixHeader(programMatrix);
      await page.getByRole("button", { name: "Previous cycles", exact: true }).click();
      await phaseLabel.waitFor();
    }
    // A real background refetch must not replace the table with the fallback
    // summary, even while the workspace response is delayed.
    const sameTable = programMatrix.and(page.locator('[data-refresh-test="original"]'));
    await programMatrix.evaluate((table) => table.setAttribute("data-refresh-test", "original"));
    const refresh = async (time, verify) => {
      let release;
      workspaceGate = new Promise((resolve) => {
        release = resolve;
      });
      try {
        const planRefetched = page.waitForResponse((r) => new URL(r.url()).pathname === planPath);
        const workspaceRequested = page.waitForRequest(
          (r) => new URL(r.url()).pathname === workspacePath,
        );
        await page.clock.setFixedTime(new Date(time));
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: "hidden",
          });
          window.dispatchEvent(new Event("visibilitychange"));
        });
        await page.evaluate(() => {
          delete document.visibilityState;
          window.dispatchEvent(new Event("visibilitychange"));
        });
        await planRefetched;
        await workspaceRequested;
        // Allow the query observers and React to commit the refetched plan.
        await page.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        await verify();
      } finally {
        const workspaceRefetched = page.waitForResponse(
          (r) => new URL(r.url()).pathname === workspacePath && r.ok(),
        );
        release();
        workspaceGate = undefined;
        await workspaceRefetched;
      }
      await programMatrix.waitFor();
    };
    await refresh(now + 1000, async () => {
      assert.equal(await sameTable.count(), 1);
      assert.equal(await page.getByText(/Loading verified cycle boundaries/).count(), 0);
      await verifyPublishedMatrixHeader(programMatrix);
    });
    assert.equal(await sameTable.count(), 1);
    // Genuine publication changes still require verification instead of
    // reusing a workspace from a different sealed snapshot.
    if (width === 1440) {
      published.seals[0].snapshotHash = "b".repeat(64);
      await refresh(now + 2000, async () => {
        await page.getByText(/Loading verified cycle boundaries/).waitFor();
        assert.equal(await sameTable.count(), 0);
        assert.equal(
          await page.getByText("Published assignments by session name", { exact: false }).count(),
          0,
        );
      });
      assert.equal(await sameTable.count(), 0);
    }
    await programMatrix.getByRole("button", { name: "Cycle 1", exact: true }).click();
    await page.getByRole("table", { name: "Published microcycle day grid" }).waitFor();
    await page.getByRole("button", { name: "Program settings", exact: true }).click();
    const settings = page.getByRole("dialog");
    assert.equal(
      await settings.getByRole("button", { name: "Delete program", exact: true }).count(),
      0,
    );
    await settings.getByLabel("Name", { exact: true }).fill("Renamed season");
    await settings.getByRole("button", { name: "Save changes" }).click();
    await settings.waitFor({ state: "hidden" });
    await page.getByRole("heading", { name: "Renamed season", exact: true }).waitFor();
    await workspace.getByRole("button", { name: "Calendar", exact: true }).click();
    const list = page.getByRole("list", { name: "Published sessions" });
    await list.getByText("Strength 13", { exact: true }).waitFor();
    assert.equal(await list.getByRole("listitem").count(), 8);
    assert.equal(await page.getByText("Showing 1–8 of 62", { exact: true }).count(), 1);
    // A published date opens a focused day with verified cycle context and a targeted
    // placement editor. Opening, inspecting and cancelling never writes.
    await list.getByRole("button", { name: "Open published day 2026-12-14", exact: true }).click();
    await page.getByRole("heading", { name: "Monday, December 14", exact: true }).waitFor();
    await page.getByRole("heading", { name: "Day context", exact: true }).waitFor();
    await page.getByRole("button", { name: "View prescription", exact: true }).click();
    await page.getByText(/Execution: execution-13/).waitFor();
    await page.getByRole("button", { name: "Adjust schedule", exact: true }).click();
    const placement = page.getByRole("dialog", { name: "Adjust Strength 13", exact: true });
    await placement.waitFor();
    assert.equal(await placement.getByLabel("Revision target").inputValue(), "contribution-13");
    assert.equal(await placement.getByLabel("Destination date").getAttribute("min"), date);
    await placement.getByRole("button", { name: "Close", exact: true }).click();
    await placement.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "‹ Published plan", exact: true }).click();
    await list.getByText("Strength 13", { exact: true }).waitFor();
    assert.equal(await page.getByText("0 weeks · 0 blocks", { exact: true }).count(), 0);
    assert.equal(await page.getByRole("navigation", { name: "Programs", exact: true }).count(), 0);
    await page.getByRole("button", { name: "Browse programs" }).click();
    await page.getByRole("button", { name: "Active", exact: true }).click();
    assert.equal(
      await page
        .getByRole("navigation", { name: "Programs", exact: true })
        .getByText("Active", { exact: true })
        .count(),
      1,
    );
    assert.equal(await page.getByRole("button", { name: /legacy weekly/i }).count(), 0);
    await page.getByRole("button", { name: "Focus on program" }).click();
    assert.equal(await page.getByText(/\bV2\b/i).count(), 0);
    await page.getByRole("button", { name: "History (13)", exact: true }).click();
    await list.getByText("Strength 12", { exact: true }).waitFor();
    await list.getByRole("button", { name: "Open published day 2026-12-13", exact: true }).click();
    await page.getByRole("heading", { name: "Sunday, December 13", exact: true }).waitFor();
    assert.equal(
      await page.getByRole("button", { name: "Adjust schedule", exact: true }).count(),
      0,
    );
    assert.equal(
      await page.getByRole("link", { name: "Review execution", exact: true }).count(),
      1,
    );
    await page.getByRole("button", { name: "‹ Published plan", exact: true }).click();
    await list.getByText("Strength 12", { exact: true }).waitFor();
    assert.equal(await list.getByRole("listitem").count(), 8);
    assert.equal(await list.getByText(/Execution:/).count(), 0);
    await list.getByRole("button", { name: "Show details for Strength 12 on 2026-12-13" }).click();
    await list.getByText(/Execution: execution-12/).waitFor();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await list.getByText("Strength 0", { exact: true }).waitFor();
    assert.equal(await list.getByRole("listitem").count(), 5);
    assert.equal(await list.getByText(/Execution:/).count(), 0);
    await page.getByText("Program analysis and nutrition", { exact: true }).click();
    await page.getByRole("heading", { name: "Nutrition targets" }).waitFor();
    await page.getByRole("heading", { name: "Saved reviews" }).waitFor();
    assert.equal(
      requests.some((path) => path.endsWith("/interchange/revision-state")),
      false,
    );
    // Native completion requires a verified preview, blocks future sessions,
    // preserves the historical matrix and no longer offers revision actions.
    await page.getByRole("button", { name: "Program settings", exact: true }).click();
    await settings.getByRole("button", { name: "Complete program", exact: true }).click();
    await settings.getByText(/future sessions remain/).waitFor();
    assert.equal(
      await settings.getByRole("button", { name: "Complete program", exact: true }).isDisabled(),
      true,
    );
    assert.equal(completionWrites, 0);
    await settings.getByRole("button", { name: "Back", exact: true }).click();
    completionFuture = 0;
    await settings.getByRole("button", { name: "Complete program", exact: true }).click();
    await settings.getByText(/Outstanding sessions retain their status/).waitFor();
    await settings.getByRole("button", { name: "Complete program", exact: true }).click();
    await settings.waitFor({ state: "hidden" });
    assert.equal(completionWrites, 1);
    await workspace.getByRole("button", { name: "Program", exact: true }).click();
    await programMatrix.waitFor();
    assert.equal(await page.getByRole("button", { name: "Edit schedule", exact: true }).count(), 0);
    await page.getByRole("button", { name: "Program settings", exact: true }).click();
    await settings.getByText("Completed", { exact: true }).waitFor();
    assert.equal(
      await settings.getByRole("button", { name: "Complete program", exact: true }).count(),
      0,
    );
    await settings.getByRole("button", { name: "Close program settings" }).click();
    await page.getByRole("button", { name: "Browse programs" }).click();
    await page.getByRole("button", { name: "Completed", exact: true }).click();
    await page
      .getByRole("navigation", { name: "Programs", exact: true })
      .getByRole("link", { name: "Renamed season", exact: true })
      .waitFor();
  });
}

// Dedicated creation view follows the desktop/tablet/narrow Figma layout.
// Invalid details must not create a draft; a valid submission creates no cycle.
for (const width of [1440, 768, 390, 320]) {
  test(`program creation saves details without a synthetic microcycle at ${width}px`, async (t) => {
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
      (auth) => localStorage.setItem("pocketbase_auth", JSON.stringify(auth)),
      auth,
    );
    const requests = [];
    let created = false;
    const programId = "created-draft";
    await page.route(
      (url) => url.pathname.startsWith("/api/"),
      async (route) => {
        const { pathname } = new URL(route.request().url());
        if (pathname.endsWith("/auth-refresh")) return route.fulfill({ json: auth });
        if (pathname === "/api/paideuo/programs") return route.fulfill({ json: [] });
        if (
          pathname === "/api/paideuo/v2/programs/details" &&
          route.request().method() === "POST"
        ) {
          const request = route.request().postDataJSON();
          requests.push(request);
          if (requests.length === 1)
            return route.fulfill({ status: 503, json: { message: "Temporary failure" } });
          created = true;
          return route.fulfill({
            json: {
              id: programId,
              modelVersion: 2,
              status: "draft",
              replayed: true,
              startLocalDate: "2027-01-04",
              timezone: "America/New_York",
            },
          });
        }
        return route.fulfill({ status: 404, json: {} });
      },
    );
    await page.goto(origin + "/programs");
    await page.getByRole("button", { name: "+ New program", exact: true }).click();
    await page.getByRole("heading", { name: "Create a training program", exact: true }).waitFor();
    assert.equal(await page.getByRole("group", { name: "Filter programs" }).count(), 0);
    assert.equal(await page.getByRole("heading", { name: "Programs", exact: true }).count(), 0);
    assert.equal(await page.getByLabel(/Microcycle length/).count(), 0);
    const next = page.getByRole("button", { name: "Create draft →", exact: true });
    await next.click();
    await page.getByText("1 field needs attention", { exact: true }).waitFor();
    assert.equal(
      await page.locator('input[name="name"]').evaluate((el) => document.activeElement === el),
      true,
    );
    assert.deepEqual(requests, []);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("group", { name: "Filter programs" }).waitFor();
    await page.getByRole("button", { name: "+ New program", exact: true }).click();
    await page.locator('input[name="name"]').fill("Winter Capacity");
    await page.locator('textarea[name="objective"]').fill("Build strength and technique");
    await page.locator('input[name="startLocalDate"]').fill("2027-01-04");
    await page.locator('input[name="timezone"]').fill("America/New_York");
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    );
    await next.click();
    await page.getByRole("button", { name: "Retry creation", exact: true }).waitFor();
    assert.equal(
      await page.getByRole("button", { name: "Cancel", exact: true }).isDisabled(),
      true,
    );
    assert.equal(await page.locator('input[name="name"]').isDisabled(), true);
    assert.equal(created, false);
    await page.getByRole("button", { name: "Retry creation", exact: true }).click();
    await page.waitForURL("**/programs/" + programId);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0], requests[1]);
    assert.deepEqual(
      { ...requests[0], operationId: undefined },
      {
        name: "Winter Capacity",
        objective: "Build strength and technique",
        startLocalDate: "2027-01-04",
        timezone: "America/New_York",
        operationId: undefined,
      },
    );
    assert.equal(created, true);
  });
}

test("details-first workspace appends independent phases and authors a session inside the selected phase", async (t) => {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    timezoneId: "UTC",
    locale: "en-US",
    colorScheme: "dark",
  });
  t.after(() => page.close());
  page.setDefaultTimeout(15000);
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(
    (auth) => localStorage.setItem("pocketbase_auth", JSON.stringify(auth)),
    auth,
  );
  const id = "phase-draft",
    root = "/api/paideuo/programs",
    program = {
      id,
      name: "Climbing Performance",
      description: "",
      objective: "",
      status: "draft",
      weekCount: 0,
      blockCount: 0,
      scheduled: false,
    };
  const plan = {
    programId: id,
    startLocalDate: "2027-01-04",
    endLocalDate: null,
    timezone: "UTC",
    phases: [],
    patterns: {},
    revision: 1,
    stateHash: "a".repeat(64),
  };
  const commands = [];
  const savedTemplates = [];
  let deleted = false;
  let publishReady = false,
    publicationRequest = null,
    publicationCount = 0;
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.endsWith("/auth-refresh")) return route.fulfill({ json: auth });
      if (pathname === root) return route.fulfill({ json: deleted ? [] : [program] });
      if (pathname === root + "/" + id && route.request().method() === "PATCH") {
        Object.assign(program, route.request().postDataJSON());
        return route.fulfill({ json: { id } });
      }
      if (pathname === root + "/" + id + "/delete" && route.request().method() === "POST") {
        deleted = true;
        return route.fulfill({ json: { id } });
      }
      if (pathname === root + "/" + id)
        return route.fulfill({
          json: { ...program, blocks: [], schedule: null, pendingScheduleChanges: false },
        });
      if (pathname.endsWith("/v2/runtime"))
        return route.fulfill({
          json: { programId: id, enabled: false, completedExecutionIds: [] },
        });
      if (pathname.endsWith("/v2/published-executions"))
        return route.fulfill({
          json: {
            executionEnabled: false,
            completionEnabled: false,
            offlineSyncAuthority: "unverified",
            schemaVersion: 2,
            kind: "v2_published_execution_collection",
            programId: id,
            items: [],
            seals: [],
          },
        });
      if (pathname.endsWith("/v2/structural-revision")) {
        // Compatibility programs may not have structural authority. Keep the
        // background check pending long enough to exercise the save boundary.
        await new Promise((resolve) => setTimeout(resolve, 150));
        return route.fulfill({ status: 404, json: {} });
      }
      if (pathname.endsWith("/v2/phase-plan")) return route.fulfill({ json: plan });
      if (pathname === "/api/paideuo/templates")
        return route.fulfill({
          json: [
            {
              id: "template1234567",
              name: "Technique template",
              sessionType: "strength",
              components: [{ name: "Warm-up", key: "source-component" }],
            },
          ],
        });
      if (pathname === "/api/paideuo/templates/from-native-session") {
        assert.equal(route.request().method(), "POST");
        const body = route.request().postDataJSON();
        savedTemplates.push(body);
        return route.fulfill({ status: 201, json: { id: "newtemplate1234", name: body.name } });
      }
      if (pathname === "/api/paideuo/routines")
        return route.fulfill({
          json: [
            {
              id: "routine12345678",
              name: "Shoulder warm-up",
              components: [{ name: "Scapular pulls" }, { name: "External rotation" }],
            },
          ],
        });
      if (pathname === "/api/paideuo/routines/routine12345678/native-components")
        return route.fulfill({
          json: {
            name: "Shoulder warm-up",
            components: [{ title: "Scapular pulls" }, { title: "External rotation" }],
          },
        });
      if (pathname === "/api/paideuo/templates/template1234567/native-session")
        return route.fulfill({
          json: {
            session: {
              title: "Technique",
              notes: "",
              sessionType: "strength",
              priority: "optional",
              durationMinutes: 60,
              components: [{ title: "Warm-up", classification: "strength", durationMinutes: 15 }],
            },
          },
        });
      if (pathname === "/api/paideuo/exercises")
        return route.fulfill({
          json: [
            {
              id: "abc123456789012",
              name: "Warm-up",
              isLoaded: true,
              instructions: "Controlled movement",
            },
          ],
        });
      if (pathname.endsWith("/v2/phase-publication/confirm")) {
        publicationRequest = route.request().postDataJSON();
        return route.fulfill({
          json: {
            kind: "v2_publication",
            status: "published",
            programId: id,
            publishedCount: publicationCount,
            executionEnabled: false,
            completionEnabled: false,
          },
        });
      }
      if (pathname.endsWith("/v2/phase-schedule/preview")) {
        const { cycleIndex } = route.request().postDataJSON();
        const cycles = plan.phases.flatMap((p) =>
          Array.from({ length: p.repeatCount }, (_, i) => ({ p, ordinal: i + 1 })),
        );
        let assignments = 0,
          unassigned = 0,
          protectedRestDays = 0;
        const projected = cycles.map(({ p, ordinal }, i) => {
          const pattern = plan.patterns[p.key] ?? { days: [], tracks: [] };
          const days = Array.from({ length: p.microcycleDays }, (_, j) => {
            const d = pattern.days.find((d) => d.dayIndex === j + 1),
              date = new Date(
                Date.parse(p.startLocalDate + "T00:00:00Z") +
                  ((ordinal - 1) * p.microcycleDays + j) * 86400000,
              )
                .toISOString()
                .slice(0, 10);
            if (d?.protectedRest) protectedRestDays++;
            const sessions = (d?.workouts ?? []).flatMap((w) => {
              const track = pattern.tracks.find((t) => t.workoutKeys.includes(w.key)),
                repeats = track?.repeatAssignments?.find((r) => r.workoutKey === w.key)?.ordinals;
              if (repeats && !repeats.includes(ordinal)) return [];
              if (track) assignments++;
              else unassigned++;
              return [
                {
                  key: w.key,
                  title: w.title,
                  track: track?.name ?? null,
                  priority: w.priority ?? "required",
                  durationMinutes: w.durationMinutes ?? null,
                },
              ];
            });
            return {
              date,
              dayIndex: j + 1,
              kind: d?.kind ?? "unplanned",
              protectedRest: d?.protectedRest ?? false,
              sessions,
            };
          });
          return {
            index: i + 1,
            phaseKey: p.key,
            phaseName: p.name,
            ordinal,
            days,
            startLocalDate: days[0].date,
            endLocalDate: days.at(-1).date,
          };
        });
        publicationCount = assignments;
        return route.fulfill({
          json: {
            kind: "phase_schedule_review",
            programId: id,
            stateHash: plan.stateHash,
            revision: plan.revision,
            previewHash: "d".repeat(64),
            timezone: plan.timezone,
            startLocalDate: plan.startLocalDate,
            endLocalDate: plan.endLocalDate,
            counts: {
              microcycles: cycles.length,
              assignments,
              days: plan.phases.reduce((n, p) => n + p.durationDays, 0),
              unassigned,
              protectedRestDays,
            },
            cycle: projected[cycleIndex - 1] ?? null,
            draftSaved: true,
            published: false,
            publicationReady: publishReady,
            publicationPreviewHash: "e".repeat(64),
            placementPolicy: "fixed_day_independent_v1",
            blockers: publishReady
              ? []
              : [
                  {
                    code: "missing_components",
                    message: "Session needs at least one component before publication.",
                  },
                ],
          },
        });
      }
      if (pathname.includes("/v2/mesocycles/")) {
        const body = route.request().postDataJSON(),
          index = plan.phases.length + 1,
          elapsed = plan.phases.reduce((n, p) => n + p.durationDays, 0);
        const date = (n) =>
          new Date(Date.parse(plan.startLocalDate + "T00:00:00Z") + n * 86400000)
            .toISOString()
            .slice(0, 10);
        const { name, microcycleDays, repeatCount, startingPattern } = body,
          durationDays = microcycleDays * repeatCount;
        const startingDays =
          startingPattern === "two-on-v1"
            ? [
                "training",
                "training",
                "rest",
                "training",
                "training",
                "rest",
                "training",
                "rest",
              ].map((kind, i) => ({ dayIndex: i + 1, kind, protectedRest: false, workouts: [] }))
            : [];
        const phase = {
          key: "phase-" + index,
          index,
          name,
          microcycleDays,
          repeatCount,
          startingPattern,
          durationDays,
          startRelativeDay: elapsed + 1,
          startLocalDate: date(elapsed),
          endLocalDate: date(elapsed + durationDays - 1),
        };
        if (pathname.endsWith("/preview"))
          return route.fulfill({
            json: {
              phase,
              command: { name, microcycleDays, repeatCount, startingPattern },
              startingDays,
              previewHash: "b".repeat(64),
            },
          });
        assert.match(body.operationId, /^phase-append:/);
        commands.push(body);
        plan.phases.push(phase);
        if (startingDays.length) plan.patterns[phase.key] = { days: startingDays, tracks: [] };
        plan.endLocalDate = phase.endLocalDate;
        plan.revision++;
        return route.fulfill({ json: { ...plan, replayed: false } });
      }
      if (pathname.includes("/v2/phase-pattern/")) {
        const body = route.request().postDataJSON(),
          command = {
            phaseKey: body.phaseKey,
            days: body.days,
            tracks: body.tracks,
            ...(body.trackOrder ? { trackOrder: body.trackOrder } : {}),
          };
        if (pathname.endsWith("/preview"))
          return route.fulfill({ json: { command, previewHash: "c".repeat(64), repeatCount: 2 } });
        assert.match(body.operationId, /^phase-pattern:/);
        plan.patterns[body.phaseKey] = {
          days: body.days,
          tracks: body.tracks,
          ...(body.trackOrder ? { trackOrder: body.trackOrder } : {}),
        };
        plan.revision++;
        return route.fulfill({ json: plan });
      }
      return route.fulfill({ status: 404, json: {} });
    },
  );
  await page.goto(origin + "/programs/" + id);
  const workspaceTabs = page.getByRole("group", { name: "Authoring views" });
  await workspaceTabs.getByRole("button", { name: "Program", exact: true }).waitFor();
  assert.equal(
    await workspaceTabs.getByRole("button", { name: "Microcycle", exact: true }).isDisabled(),
    true,
  );
  await page.getByRole("button", { name: "Program settings" }).click();
  const settings = page.getByRole("dialog");
  await settings.getByRole("button", { name: "Delete program", exact: true }).click();
  await settings.getByRole("heading", { name: "Delete program?", exact: true }).waitFor();
  await settings.getByRole("button", { name: "Back", exact: true }).click();
  await settings.getByRole("heading", { name: "Program settings", exact: true }).waitFor();
  assert.equal(deleted, false);
  await settings.getByLabel("Name", { exact: true }).fill("Climbing Performance Renamed");
  await settings.getByRole("button", { name: "Save changes" }).click();
  await settings.waitFor({ state: "hidden" });
  await page.getByRole("heading", { name: "Climbing Performance Renamed", exact: true }).waitFor();
  assert.equal(deleted, false);
  await page.getByRole("button", { name: "Add first mesocycle" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Phase name").fill("Base");
  await dialog.getByLabel("Microcycle length (days)").fill("8");
  await dialog.getByLabel("Number of repeats").fill("2");
  const preset = dialog.getByLabel("Starting pattern");
  assert.equal(await preset.locator("option").count(), 4);
  await preset.selectOption("two-on-v1");
  await dialog.getByLabel("Microcycle length (days)").fill("1");
  assert.equal(await preset.inputValue(), "empty");
  assert.equal(await preset.locator("option").count(), 3);
  await dialog.getByLabel("Microcycle length (days)").fill("8");
  await preset.selectOption("two-on-v1");
  await dialog.getByRole("button", { name: "Add mesocycle", exact: true }).click();
  await page.getByRole("columnheader", { name: "Base", exact: true }).waitFor();
  // Short timelines must occupy the workspace, not shrink to their content.
  const firstTimeline = page.locator("[data-program-timeline]");
  const firstMatrix = page.getByRole("table", { name: "Program matrix" });
  assert.ok(
    (await firstMatrix.boundingBox()).width >= (await firstTimeline.boundingBox()).width - 3,
  );

  assert.equal(commands[0].startingPattern, "two-on-v1");
  assert.equal(plan.patterns["phase-1"].days.length, 8);
  await page.getByRole("button", { name: "Cycle 1", exact: true }).click();
  await page.getByRole("button", { name: "+ Add training track", exact: true }).click();
  await dialog.getByLabel("Track name").fill("Climbing");
  await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
  await page.getByRole("button", { name: "Climbing", exact: true }).waitFor();
  assert.equal(
    await workspaceTabs
      .getByRole("button", { name: "Microcycle", exact: true })
      .getAttribute("aria-pressed"),
    "true",
    "a compatibility authority refetch must preserve the selected microcycle",
  );
  await page
    .getByRole("row")
    .filter({ has: page.getByRole("button", { name: "Climbing", exact: true }) })
    .getByRole("button", { name: "+ Add session", exact: true })
    .first()
    .click();
  await dialog.getByLabel("Session name").fill("Technique");
  await page.locator("[data-session-drawer]").waitFor();
  const drawerBounds = await page.locator("[data-session-drawer]").boundingBox();
  assert.ok(
    drawerBounds && drawerBounds.width <= 470 && drawerBounds.x > page.viewportSize().width / 2,
    "session drawer must use the right edge rather than a centered modal",
  );
  const sessionDrawer = page.locator("[data-session-drawer]");
  assert.equal(
    await sessionDrawer.evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(17, 18, 20)",
    "dark authoring drawer uses the revised Figma panel color",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  // Resizing an open drawer changes its responsive styles while the entrance
  // animation may still be settling. Wait for the final geometry, not a frame
  // captured immediately after the resize. Keep coverage for both edges.
  await page.waitForFunction(() => {
    const drawer = document.querySelector("[data-session-drawer]");
    if (!drawer || window.innerWidth !== 390) return false;
    const rect = drawer.getBoundingClientRect();
    return rect.width >= 370 && rect.width <= 391 && rect.left >= -1 && rect.right <= 391;
  });
  const mobileDrawerBounds = await sessionDrawer.boundingBox();
  assert.ok(
    mobileDrawerBounds &&
      mobileDrawerBounds.width >= 370 &&
      mobileDrawerBounds.width <= 391 &&
      mobileDrawerBounds.x >= -1 &&
      mobileDrawerBounds.x + mobileDrawerBounds.width <= 391,
    "390px drawer must fill the available viewport without horizontal overflow",
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForFunction(() => {
    const drawer = document.querySelector("[data-session-drawer]");
    if (!drawer || window.innerWidth !== 1440) return false;
    const rect = drawer.getBoundingClientRect();
    return Math.abs(rect.width - 440) <= 1 && rect.right >= 1420 && rect.right <= 1441;
  });
  const revisionBeforeReuse = plan.revision;
  await dialog.getByRole("button", { name: "Use workout template" }).click();
  await page.locator('[data-session-drawer][data-editor-view="template"]').waitFor();
  await dialog.getByLabel("Search templates").fill("Technique");
  await dialog.getByRole("button", { name: /Technique template/ }).click();
  await dialog.getByRole("heading", { name: "Session preview" }).waitFor();
  await dialog.getByRole("button", { name: "Back", exact: true }).click();
  assert.equal(await dialog.getByLabel("Session name").inputValue(), "Technique");
  assert.equal(plan.revision, revisionBeforeReuse);
  await dialog.getByRole("button", { name: "Use workout template" }).click();
  await dialog.getByRole("button", { name: /Technique template/ }).click();
  await dialog.getByRole("button", { name: "Replace prescription" }).click();
  await page.locator('[data-session-drawer][data-editor-view="session"]').waitFor();
  assert.equal(await dialog.getByLabel("Duration (min)", { exact: true }).inputValue(), "60");
  assert.equal(plan.revision, revisionBeforeReuse);
  await dialog.getByLabel("Priority").selectOption("optional");
  await dialog.getByLabel("Duration (min)", { exact: true }).fill("60");
  await dialog.getByText("Session settings", { exact: true }).click();
  await dialog.getByLabel("Session type").selectOption("strength");
  await dialog.getByText("Session settings", { exact: true }).click();
  await dialog.getByRole("button", { name: "Edit Warm-up", exact: true }).click();
  await page.locator('[data-session-drawer][data-editor-view="component"]').waitFor();
  assert.equal(await dialog.getByLabel("Session name").count(), 0);
  assert.equal(await dialog.getByRole("button", { name: "Save session", exact: true }).count(), 0);
  await dialog.getByLabel("Library exercise").selectOption("abc123456789012");
  await dialog.getByLabel("Component name").fill("Warm-up");
  await dialog.getByLabel("Component type").selectOption("strength");
  await dialog.getByLabel("Sets", { exact: true }).fill("3");
  await dialog.getByLabel("Reps", { exact: true }).fill("5");
  await dialog.getByLabel("Load", { exact: true }).fill("20");
  await dialog.getByLabel("Rest (sec)", { exact: true }).fill("60");
  await dialog.getByLabel("Component duration (min)").fill("15");
  await dialog.getByLabel("RPE target / minimum", { exact: true }).fill("7");
  await dialog.getByLabel("RPE maximum", { exact: true }).fill("9");
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await page.locator('[data-session-drawer][data-editor-view="session"]').waitFor();
  assert.equal(await dialog.getByLabel("RPE maximum").count(), 0);
  await dialog.getByRole("button", { name: "Edit Warm-up", exact: true }).click();
  assert.equal(await dialog.getByLabel("RPE maximum").inputValue(), "9");
  await dialog.getByLabel("RPE maximum").fill("10");
  await dialog.getByRole("button", { name: "Cancel component", exact: true }).click();
  await dialog.getByRole("button", { name: "Edit Warm-up", exact: true }).click();
  assert.equal(await dialog.getByLabel("RPE maximum").inputValue(), "9");
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await dialog.getByRole("button", { name: "+ Add component", exact: true }).click();
  await dialog.getByLabel("Component name").fill("Board practice");
  await dialog.getByLabel("Component type").selectOption("movement");
  await dialog.getByLabel("Minimum grade").fill("V5");
  await dialog.getByLabel("Maximum grade").fill("V7");
  await dialog.getByLabel("Wall angle (degrees)").fill("45");
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await dialog.getByRole("button", { name: "+ Add component", exact: true }).click();
  await dialog.getByLabel("Component name").fill("Bike intervals");
  await dialog.getByLabel("Component type").selectOption("aerobic");
  await dialog.getByLabel("Aerobic sampling protocol").selectOption("cycling_4x4");
  await dialog.getByLabel("Require power at each applicable reached cue").check();
  await dialog.getByRole("button", { name: "+ Add segment", exact: true }).click();
  await dialog.getByLabel("Segment duration (sec)").fill("240");
  await dialog.getByRole("button", { name: "+ Add segment", exact: true }).click();
  await dialog.getByLabel("Segment 2 type", { exact: true }).selectOption("recovery");
  await dialog.getByLabel("Segment duration (sec)").last().fill("180");
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await dialog.getByRole("button", { name: "+ Add component", exact: true }).click();
  await dialog.getByLabel("Component name").fill("Discarded component");
  await dialog.getByRole("button", { name: "Cancel component", exact: true }).click();
  assert.equal(await dialog.getByRole("button", { name: "Edit Discarded component" }).count(), 0);
  const secondHandle = dialog.getByRole("button", { name: "Reorder component 2 (use arrow keys)" });
  await secondHandle.press("ArrowUp");
  assert.equal(
    await dialog
      .getByRole("button", { name: /^Edit / })
      .first()
      .getAttribute("aria-label"),
    "Edit Board practice",
  );
  await dialog
    .getByRole("button", { name: "Reorder component 1 (use arrow keys)" })
    .press("ArrowDown");
  assert.equal(
    await dialog
      .getByRole("button", { name: /^Edit / })
      .first()
      .getAttribute("aria-label"),
    "Edit Warm-up",
  );
  await dialog.getByRole("button", { name: "Save session", exact: true }).click();
  await page.getByRole("button", { name: "Technique", exact: true }).waitFor();
  assert.match(
    plan.patterns["phase-1"].days.find((d) => d.dayIndex === 1).workouts[0].components[0].key,
    /^component-[0-9a-f-]{36}$/,
  );
  const cell = (day) => page.getByRole("gridcell", { name: "Climbing · Day " + day, exact: true });
  const savedRevision = plan.revision;
  const savedWorkout = plan.patterns["phase-1"].days.find((d) => d.dayIndex === 1).workouts[0];
  await cell(1).getByRole("button", { name: "Technique", exact: true }).click();
  await dialog.getByRole("button", { name: "Save as template", exact: true }).click();
  await page.locator('[data-session-drawer][data-editor-view="save-template"]').waitFor();
  await dialog.getByLabel("Template name").fill("Technique reusable");
  await dialog.getByRole("button", { name: "Create template", exact: true }).click();
  await dialog
    .getByRole("status")
    .filter({ hasText: "Technique reusable saved to Library." })
    .waitFor();
  assert.deepEqual(savedTemplates, [
    {
      programId: id,
      phaseKey: "phase-1",
      sessionKey: savedWorkout.key,
      stateHash: plan.stateHash,
      name: "Technique reusable",
    },
  ]);
  assert.equal(plan.revision, savedRevision);
  await dialog.getByRole("button", { name: "+ Add routine", exact: true }).click();
  await page.locator('[data-session-drawer][data-editor-view="routine"]').waitFor();
  await dialog.getByLabel("Search routines").fill("Shoulder");
  await dialog.getByRole("button", { name: /Shoulder warm-up/ }).click();
  await dialog.getByLabel("Rounds", { exact: true }).fill("20");
  assert.equal(
    await dialog.getByRole("button", { name: "Add routine", exact: true }).isDisabled(),
    true,
  );
  await dialog.getByLabel("Rounds", { exact: true }).fill("2");
  await dialog.getByRole("button", { name: "Add routine", exact: true }).click();
  await dialog.getByRole("button", { name: "Edit Scapular pulls", exact: true }).first().waitFor();
  await dialog
    .getByRole("button", { name: "Edit External rotation", exact: true })
    .first()
    .waitFor();
  assert.equal(
    await dialog.getByRole("button", { name: "Edit Scapular pulls", exact: true }).count(),
    2,
  );
  assert.equal(await dialog.getByText("Shoulder warm-up · Round 2", { exact: true }).count(), 2);
  assert.equal(
    await dialog.getByRole("button", { name: "Save as template", exact: true }).isDisabled(),
    true,
  );
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(plan.revision, savedRevision);
  assert.equal(savedWorkout.components.length, 3);
  // Consistent widths and stacked day labels, independent of session title length.
  const grid = page.getByRole("grid", { name: "Microcycle matrix" });
  const h1 = grid
    .getByRole("columnheader")
    .filter({ has: page.getByRole("button", { name: "Day 1", exact: true }) });
  const h2 = grid
    .getByRole("columnheader")
    .filter({ has: page.getByRole("button", { name: "Day 2", exact: true }) });
  assert.ok(Math.abs((await h1.boundingBox()).width - (await h2.boundingBox()).width) < 2);
  assert.ok(
    (await h1.getByText("Training", { exact: true }).boundingBox()).y >
      (await h1.getByRole("button").boundingBox()).y,
  );
  // Normal background click, then shift range. Modifier clicks on buttons select
  // cells rather than opening session dialogs.
  await cell(1)
    .getByRole("button", { name: "Technique", exact: true })
    .click({ modifiers: ["Control"] });
  await cell(2).click({ modifiers: ["Shift"] });
  assert.equal(await cell(1).getAttribute("aria-selected"), "true");
  assert.equal(await cell(2).getAttribute("aria-selected"), "true");
  await cell(2).click({ modifiers: ["Control"] });
  assert.equal(await cell(2).getAttribute("aria-selected"), "false");
  await cell(1).press("Control+c");
  await page.getByRole("status").filter({ hasText: "1 session copied" }).waitFor();
  await cell(2).locator('[data-matrix-tile="empty"]').click();
  assert.equal(await cell(2).getAttribute("aria-selected"), "true");
  await dialog.waitFor({ state: "hidden" });
  await cell(3).click({ modifiers: ["Control"] });
  await cell(3).press("Control+v");
  await page
    .getByRole("status")
    .filter({ hasText: "Cannot paste sessions onto rest days" })
    .waitFor();
  await dialog.waitFor({ state: "hidden" });
  await cell(3).click({ modifiers: ["Control"] });
  await cell(4).click({ modifiers: ["Control"] });
  await cell(4).press("Control+v");
  await dialog
    .getByText(
      "Add 2 copied sessions to the selected destinations. Existing sessions remain unchanged.",
    )
    .waitFor();
  await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
  await cell(4).getByRole("button", { name: "Technique", exact: true }).waitFor();
  const pasted = plan.patterns["phase-1"].days.flatMap((d) => d.workouts);
  assert.equal(pasted.length, 3);
  assert.equal(new Set(pasted.map((w) => w.key)).size, 3);
  assert.ok(
    pasted.every(
      (w) =>
        w.priority === "optional" &&
        w.durationMinutes === 60 &&
        w.components[0].title === "Warm-up" &&
        w.components[0].durationMinutes === 15,
    ),
  );
  assert.equal(new Set(pasted.map((w) => w.components[0].key)).size, 3);
  assert.ok(
    pasted.every(
      (w) =>
        w.sessionType === "strength" &&
        w.components[0].exerciseId === "abc123456789012" &&
        w.components[0].classification === "strength" &&
        w.components[0].instructions === "Controlled movement",
    ),
  );
  assert.ok(
    pasted.every(
      (w) =>
        w.components[0].targets.sets === 3 &&
        w.components[0].targets.reps === "5" &&
        w.components[0].targets.load.value === 20 &&
        w.components[0].targets.rest_seconds === 60,
    ),
  );
  for (const workout of pasted) {
    assert.deepEqual(workout.components[0].targets.intensity, { scale: "RPE", min: 7, max: 9 });
    assert.deepEqual(workout.components[1].targets, {
      grade: { min: "V5", max: "V7" },
      angle_degrees: 45,
    });
    assert.deepEqual(workout.components[2].samplingProtocol, {
      kind: "cycling_4x4",
      requiredCueMeasurements: ["watts"],
    });
    assert.deepEqual(workout.components[2].targets, {
      segments: [
        { type: "work", duration_seconds: 240 },
        { type: "recovery", duration_seconds: 180 },
      ],
    });
  }
  assert.equal(new Set(pasted.flatMap((w) => w.components.map((c) => c.key))).size, 9);
  // Single session, empty and protected rest tiles have the same footprint.
  const sessionTile = cell(1).locator('[data-matrix-tile="session"]');
  const emptyTile = cell(5).locator('[data-matrix-tile="empty"]');
  const restTile = cell(3).locator('[data-matrix-tile="rest"]');
  const tileSize = await sessionTile.boundingBox();
  for (const tile of [emptyTile, restTile]) {
    const bounds = await tile.boundingBox();
    assert.ok(Math.abs(bounds.height - tileSize.height) < 2);
    assert.ok(Math.abs(bounds.width - tileSize.width) < 2);
  }
  assert.equal(await sessionTile.getAttribute("data-track-color"), "teal");
  await page.getByRole("button", { name: "+ Add training track", exact: true }).click();
  await dialog.getByLabel("Track name").fill("Strength & Conditioning");
  await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
  const strengthCell = page.getByRole("gridcell", {
    name: "Strength & Conditioning · Day 1",
    exact: true,
  });
  await strengthCell.getByRole("button", { name: "+ Add session", exact: true }).click();
  await dialog.getByLabel("Session name").fill("Compression and Extended Positions");
  await dialog.getByRole("button", { name: "Save session", exact: true }).click();
  const strengthTile = strengthCell.locator('[data-matrix-tile="session"]');
  await strengthTile.waitFor();
  assert.equal(await strengthTile.getAttribute("data-track-color"), "indigo");
  assert.notEqual(
    await strengthTile.evaluate((el) => getComputedStyle(el).backgroundColor),
    await sessionTile.evaluate((el) => getComputedStyle(el).backgroundColor),
  );
  assert.ok(
    Math.abs((await strengthTile.boundingBox()).height - (await sessionTile.boundingBox()).height) <
      2,
  );
  const strengthLabel = page.getByRole("button", { name: "Strength & Conditioning", exact: true });
  assert.equal(await strengthLabel.locator('[aria-hidden="true"]').count(), 0);
  const labelBounds = await strengthLabel.boundingBox();
  const labelCell = await page
    .getByRole("row")
    .filter({ has: strengthLabel })
    .locator("td")
    .first()
    .boundingBox();
  assert.ok(labelBounds.x + labelBounds.width <= labelCell.x + labelCell.width);

  const beforeReorder = JSON.stringify(plan.patterns["phase-1"].days);
  const rowFor = (name) =>
    page.getByRole("row").filter({ has: page.getByRole("button", { name, exact: true }) });
  await page
    .getByRole("button", { name: "Reorder Strength & Conditioning", exact: true })
    .dragTo(rowFor("Climbing"), { targetPosition: { x: 30, y: 4 } });
  const strengthKey = plan.patterns["phase-1"].tracks.find(
    (t) => t.name === "Strength & Conditioning",
  ).key;
  const climbingKey = plan.patterns["phase-1"].tracks.find((t) => t.name === "Climbing").key;
  await page.waitForFunction(
    () =>
      document
        .querySelector("[data-track-key]")
        ?.querySelector('button[aria-label="Reorder Strength & Conditioning"]') !== null &&
      document
        .querySelector("[data-track-key]")
        ?.querySelector('button[aria-label="Reorder Strength & Conditioning"]') !== undefined,
  );
  assert.deepEqual(plan.patterns["phase-1"].trackOrder, [strengthKey, climbingKey]);
  assert.equal(JSON.stringify(plan.patterns["phase-1"].days), beforeReorder);
  await page.reload();
  await page.getByRole("button", { name: "Cycle 1", exact: true }).click();
  assert.equal(
    await page.locator("[data-track-key]").first().getAttribute("data-track-key"),
    strengthKey,
  );
  await page
    .getByRole("button", { name: "Reorder Strength & Conditioning", exact: true })
    .press("ArrowDown");
  await page.waitForFunction(
    (key) => document.querySelector("[data-track-key]")?.getAttribute("data-track-key") === key,
    climbingKey,
  );
  assert.deepEqual(plan.patterns["phase-1"].trackOrder, [climbingKey, strengthKey]);

  await page.getByRole("button", { name: "Program timeline", exact: true }).click();
  await page.getByRole("button", { name: "+ Add mesocycle", exact: true }).click();
  await dialog.getByLabel("Phase name").fill("Performance");
  await dialog.getByLabel("Microcycle length (days)").fill("9");
  await dialog.getByLabel("Number of repeats").fill("1");
  assert.equal(
    await dialog.getByLabel("Start", { exact: true }).inputValue(),
    "After Base · 2027-01-20",
  );
  await dialog.getByRole("button", { name: "Add mesocycle", exact: true }).click();
  await page.getByRole("columnheader", { name: "Performance", exact: true }).waitFor();
  assert.equal(commands.length, 2);
  assert.equal(commands[1].startingPattern, "empty");
  assert.equal(plan.endLocalDate, "2027-01-28");
  assert.equal(plan.patterns["phase-1"].days[0].workouts[0].title, "Technique");
  assert.equal(plan.patterns["phase-2"], undefined);
  const savedBeforeCalendar = JSON.stringify(plan);
  await page.getByRole("button", { name: "Preview schedule", exact: true }).click();
  await page.getByRole("heading", { name: "Review schedule", exact: true }).waitFor();
  await page.getByRole("heading", { name: "Base · Cycle 1", exact: true }).waitFor();
  await page.getByText("60 min", { exact: true }).first().waitFor();
  assert.equal(
    await page.getByRole("button", { name: "Publish program", exact: true }).isDisabled(),
    true,
  );
  await page.getByRole("button", { name: "Next cycle", exact: true }).click();
  await page.getByRole("heading", { name: "Base · Cycle 2", exact: true }).waitFor();
  await page.getByRole("button", { name: "Next cycle", exact: true }).click();
  await page.getByRole("heading", { name: "Performance · Cycle 3", exact: true }).waitFor();
  await page.getByText("Unplanned", { exact: true }).first().waitFor();
  await page.getByRole("button", { name: "Back to builder", exact: true }).click();
  await page.getByRole("heading", { name: "Program timeline", exact: true }).waitFor();
  assert.equal(JSON.stringify(plan), savedBeforeCalendar);
  // A full program window fits the actual workspace width; narrow windows
  // paginate without horizontal scrolling or dropping cycle identities.
  await page.getByRole("button", { name: "+ Add mesocycle", exact: true }).click();
  await dialog.getByLabel("Phase name").fill("Final");
  await dialog.getByLabel("Microcycle length (days)").fill("7");
  await dialog.getByLabel("Number of repeats").fill("7");
  await dialog.getByRole("button", { name: "Add mesocycle", exact: true }).click();
  await page.getByRole("columnheader", { name: "Final", exact: true }).waitFor();
  const timeline = page.locator("[data-program-timeline]");
  const matrix = page.getByRole("table", { name: "Program matrix" });
  const noOverflow = () => timeline.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
  assert.equal(await noOverflow(), true);
  await matrix.getByRole("button", { name: "Cycle 8", exact: true }).waitFor();
  assert.equal(await matrix.getByRole("button", { name: /^Cycle \d+$/ }).count(), 8);
  await page.getByRole("button", { name: "Next cycles", exact: true }).click();
  await matrix.getByRole("button", { name: "Cycle 10", exact: true }).waitFor();
  assert.equal(await noOverflow(), true);
  await page.getByRole("button", { name: "Previous cycles", exact: true }).click();
  await matrix.getByRole("button", { name: "Cycle 1", exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 900 });
  await page.waitForFunction(
    () => document.querySelector("[data-program-timeline]")?.clientWidth < 390,
  );
  await page.waitForFunction(
    () => document.querySelectorAll("[data-program-timeline] thead button").length <= 3,
  );
  assert.equal(await noOverflow(), true);
  const narrowCount = await matrix.getByRole("button", { name: /^Cycle \d+$/ }).count();
  assert.ok(narrowCount >= 1 && narrowCount < 8);
  await page.getByRole("button", { name: "Next cycles", exact: true }).click();
  await matrix.getByRole("button", { name: "Cycle " + (narrowCount + 1), exact: true }).waitFor();
  assert.equal(await noOverflow(), true);
  // Reopen a disposable single-cycle fixture at desktop width: the exact
  // reported regression was a 370px-wide table in a full-width workspace.
  plan.phases = [
    { ...plan.phases[0], repeatCount: 1, durationDays: 8, endLocalDate: "2027-01-11" },
  ];
  plan.endLocalDate = "2027-01-11";
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await matrix.getByRole("button", { name: "Cycle 1", exact: true }).waitFor();
  assert.equal(await matrix.getByRole("button", { name: /^Cycle \d+$/ }).count(), 1);
  const desktopWidth = (await timeline.boundingBox()).width;
  const matrixBounds = await matrix.boundingBox();
  assert.ok(matrixBounds.width >= desktopWidth - 3);
  assert.equal(await noOverflow(), true);
  await page.waitForFunction(
    () => document.querySelector("[data-program-timeline] th")?.getBoundingClientRect().width > 150,
  );
  assert.ok(
    (
      await matrix
        .getByRole("columnheader", { name: "Training sessions", exact: true })
        .boundingBox()
    ).width <
      desktopWidth * 0.35,
  );
  publishReady = true;
  await page.getByRole("button", { name: "Preview schedule", exact: true }).click();
  await page.getByText("Preview ready", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Publish program", exact: true }).click();
  await page.getByRole("dialog", { name: "Publish program?" }).waitFor();
  assert.equal(publicationRequest, null);
  await page.getByRole("button", { name: "Confirm publication", exact: true }).click();
  await page.getByText("Published · Activation is separate", { exact: true }).waitFor();
  assert.equal(publicationRequest.expectedPreviewHash, "e".repeat(64));
  assert.match(publicationRequest.operationId, /^phase-publish:/);
});
for (const width of [1440, 390]) {
  test(`native draft authoring views retain local inputs at ${width}px`, async (t) => {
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
      (auth) => localStorage.setItem("pocketbase_auth", JSON.stringify(auth)),
      auth,
    );
    const id = "native-draft";
    const root = "/api/paideuo/programs";
    const program = {
      id,
      name: "Eight-day draft",
      description: "",
      objective: "",
      status: "draft",
      weekCount: 0,
      blockCount: 0,
      scheduled: false,
    };
    const disabled = {
      executionEnabled: false,
      completionEnabled: false,
      offlineSyncAuthority: "unverified",
    };
    const writes = [];
    let failPlan = false;
    let mismatchDates = false;
    let grouped = false;
    let withWorkouts = false,
      distributed = false;
    let visualAuthoring = false,
      savedDays = [],
      savedWorkouts = [],
      savedTracks = [];
    const workout = {
      key: "session-00000000-0000-4000-8000-000000000001",
      type: "workout",
      title: "Climbing",
      notes: "",
    };
    const track = {
      key: "track-00000000-0000-4000-8000-000000000001",
      name: "Climbing track",
      workoutKeys: [workout.key],
    };
    const selectedTrack = {
      ...track,
      repeatAssignments: [{ workoutKey: workout.key, ordinals: [1] }],
    };
    const trackCommand = { cycleKey: "initial-microcycle", tracks: [selectedTrack] };
    const hierarchyCommand = {
      mesocycleKey: "capacity",
      macrocycleKey: null,
      microcyclesPerMesocycle: 1,
    };
    await page.route(
      (url) => url.pathname.startsWith("/api/"),
      async (route) => {
        const { pathname } = new URL(route.request().url());
        if (pathname.endsWith("/auth-refresh")) return route.fulfill({ json: auth });
        if (route.request().method() !== "GET") writes.push(pathname);
        if (pathname === root) return route.fulfill({ json: [program] });
        if (pathname === root + "/" + id)
          return route.fulfill({
            json: {
              ...program,
              blocks: [],
              schedule: null,
              pendingScheduleChanges: false,
            },
          });
        if (pathname.endsWith("/v2/runtime"))
          return route.fulfill({
            json: {
              programId: id,
              enabled: false,
              completedExecutionIds: [],
            },
          });
        if (pathname.endsWith("/v2/published-executions"))
          return route.fulfill({
            json: {
              ...disabled,
              schemaVersion: 2,
              kind: "v2_published_execution_collection",
              programId: id,
              items: [],
              seals: [],
            },
          });
        if (pathname.endsWith("/v2/anchor"))
          return route.fulfill({
            json: {
              programId: id,
              startLocalDate: "2027-01-04",
              endLocalDate: mismatchDates ? "2027-01-20" : "2027-01-19",
              timezone: "UTC",
              revision: 1,
            },
          });
        if (pathname.includes("/v2/cycle-structure/")) {
          const body = route.request().postDataJSON();
          const preview = {
            programId: id,
            command: hierarchyCommand,
            previewHash: "b".repeat(64),
            durationDays: 16,
            microcycleCount: 2,
            mesocycleCount: 2,
            microcyclesPerMesocycle: 1,
            cycles: [
              { key: "initial-microcycle", kind: "micro", durationDays: 8 },
              { key: "capacity", kind: "meso", durationDays: 8 },
            ],
          };
          if (pathname.endsWith("/preview")) assert.deepEqual(body, hierarchyCommand);
          else {
            assert.deepEqual(
              { ...body, operationId: undefined },
              { ...hierarchyCommand, previewHash: preview.previewHash, operationId: undefined },
            );
            assert.match(body.operationId, /^hierarchy:/);
            grouped = true;
          }
          return route.fulfill({ json: preview });
        }
        if (pathname.includes("/v2/relative-days/")) {
          assert.equal(visualAuthoring, true);
          const body = route.request().postDataJSON(),
            command = {
              cycleKey: "initial-microcycle",
              days: [
                { dayIndex: 1, kind: "training", protectedRest: false },
                { dayIndex: 2, kind: "rest", protectedRest: true },
              ],
            };
          const preview = {
            programId: id,
            cycleKey: command.cycleKey,
            durationDays: 8,
            instanceCount: 2,
            command,
            previewHash: "1".repeat(64),
            affectedOccurrences: 4,
            changes: command.days.map((d) => ({
              dayIndex: d.dayIndex,
              before: null,
              after: d,
              firstDate: d.dayIndex === 1 ? "2027-01-04" : "2027-01-05",
              lastDate: d.dayIndex === 1 ? "2027-01-12" : "2027-01-13",
            })),
          };
          if (pathname.endsWith("/preview")) assert.deepEqual(body, command);
          else {
            assert.deepEqual(
              { ...body, operationId: undefined },
              { ...command, previewHash: preview.previewHash, operationId: undefined },
            );
            assert.match(body.operationId, /^relative-days:/);
            savedDays = command.days;
          }
          return route.fulfill({ json: preview });
        }
        if (pathname.includes("/v2/workouts/")) {
          assert.equal(visualAuthoring, true);
          const body = route.request().postDataJSON();
          assert.equal(body.cycleKey, "initial-microcycle");
          assert.equal(body.dayIndex, 1);
          assert.equal(body.workouts.length, 1);
          assert.equal(body.workouts[0].title, "Board practice");
          assert.match(body.workouts[0].key, /^session-/);
          const command = {
            cycleKey: body.cycleKey,
            dayIndex: body.dayIndex,
            workouts: body.workouts,
          };
          const preview = {
            programId: id,
            command,
            previewHash: "2".repeat(64),
            before: [],
            after: command.workouts,
            repeatCount: 2,
            firstDate: "2027-01-04",
            lastDate: "2027-01-12",
          };
          if (pathname.endsWith("/confirm")) {
            assert.equal(body.previewHash, preview.previewHash);
            assert.match(body.operationId, /^workouts:/);
            savedWorkouts = command.workouts;
          }
          return route.fulfill({ json: preview });
        }
        if (pathname.includes("/v2/tracks/")) {
          const body = route.request().postDataJSON();
          if (visualAuthoring) {
            const { operationId, previewHash, ...command } = body;
            const nextWorkouts = command.dayEdit?.workouts ?? savedWorkouts;
            const preview = {
              programId: id,
              command,
              previewHash: "6".repeat(64),
              before: savedTracks,
              after: command.tracks,
              boundWorkouts: command.tracks.flatMap((t) => t.workoutKeys).length,
              unboundWorkouts:
                nextWorkouts.length - command.tracks.flatMap((t) => t.workoutKeys).length,
              repeatCount: 2,
              ...(command.dayEdit
                ? { beforeWorkouts: savedWorkouts, afterWorkouts: nextWorkouts }
                : {}),
            };
            if (pathname.endsWith("/confirm")) {
              assert.match(operationId, /^tracks:/);
              assert.equal(previewHash, preview.previewHash);
              savedTracks = command.tracks;
              savedWorkouts = nextWorkouts;
            }
            return route.fulfill({ json: preview });
          }
          const preview = {
            programId: id,
            command: trackCommand,
            previewHash: "d".repeat(64),
            before: [track],
            after: [selectedTrack],
            boundWorkouts: 1,
            unboundWorkouts: 0,
            repeatCount: 2,
          };
          if (pathname.endsWith("/preview")) assert.deepEqual(body, trackCommand);
          else {
            assert.deepEqual(
              { ...body, operationId: undefined },
              { ...trackCommand, previewHash: preview.previewHash, operationId: undefined },
            );
            assert.match(body.operationId, /^tracks:/);
            distributed = true;
          }
          return route.fulfill({ json: preview });
        }
        if (pathname.endsWith("/interchange/revision-state")) {
          if (failPlan) return route.fulfill({ status: 404, json: {} });
          return route.fulfill({
            json: {
              ...disabled,
              schemaVersion: 2,
              kind: "v2_program_revision_state",
              programId: id,
              importable: false,
              revisionCount: grouped ? 2 : 1,
              receipts: grouped ? [{}] : [],
              stateHash: (visualAuthoring
                ? savedWorkouts.length
                  ? savedWorkouts[0].title === "Board practice"
                    ? "3"
                    : "7"
                  : savedTracks.length
                    ? "8"
                    : savedDays.length
                      ? "4"
                      : "5"
                : distributed
                  ? "e"
                  : withWorkouts
                    ? "f"
                    : grouped
                      ? "c"
                      : "a"
              ).repeat(64),
              hierarchyEditable: !grouped,
              relativeDaysEditable: visualAuthoring
                ? !savedTracks.length && !savedWorkouts.length
                : !withWorkouts,
              tracksEditable: visualAuthoring ? !!savedDays.length : withWorkouts,
              workoutsEditable: visualAuthoring && !!savedDays.length,
              model: {
                modelVersion: 2,
                programKey: id,
                cycles: [
                  {
                    key: "initial-microcycle",
                    kind: "micro",
                    durationDays: 8,
                    position: 1,
                    ...(grouped ? { parentKey: "capacity" } : {}),
                  },
                  ...(grouped ? [{ key: "capacity", kind: "meso", durationDays: 8 }] : []),
                ],
                instances: [
                  {
                    key: "repeat-1",
                    cycleKey: "initial-microcycle",
                    ordinal: 1,
                    startRelativeDay: 1,
                    endRelativeDayExclusive: 9,
                    ...(grouped ? { parentKey: "capacity-1" } : {}),
                  },
                  {
                    key: "repeat-2",
                    cycleKey: "initial-microcycle",
                    ordinal: 2,
                    startRelativeDay: 9,
                    endRelativeDayExclusive: 17,
                    ...(grouped ? { parentKey: "capacity-2" } : {}),
                  },
                  ...(grouped
                    ? [
                        {
                          key: "capacity-1",
                          cycleKey: "capacity",
                          ordinal: 1,
                          startRelativeDay: 1,
                          endRelativeDayExclusive: 9,
                        },
                        {
                          key: "capacity-2",
                          cycleKey: "capacity",
                          ordinal: 2,
                          startRelativeDay: 9,
                          endRelativeDayExclusive: 17,
                        },
                      ]
                    : []),
                ],
                tracks: visualAuthoring
                  ? savedTracks.map((t) => ({
                      key: t.key,
                      name: t.name,
                      temporalBasis: "cycle_relative",
                      scopeCycleKey: "initial-microcycle",
                      range: { mode: "inherit" },
                      recurrence: {
                        kind: "each_cycle_instance",
                        dayIndices: t.workoutKeys.length ? [1] : [],
                      },
                      prescriptionRules: savedWorkouts
                        .filter((w) => t.workoutKeys.includes(w.key))
                        .map((w) => ({
                          key: w.key,
                          version: 1,
                          when: { dayIndex: 1 },
                          snapshot: { title: w.title, notes: w.notes },
                        })),
                    }))
                  : withWorkouts
                    ? [
                        {
                          key: track.key,
                          name: track.name,
                          temporalBasis: "cycle_relative",
                          scopeCycleKey: "initial-microcycle",
                          range: { mode: "inherit" },
                          recurrence: { kind: "each_cycle_instance", dayIndices: [1] },
                          prescriptionRules: [
                            {
                              key: workout.key,
                              version: 1,
                              when: { dayIndex: 1, ...(distributed ? { ordinals: [1] } : {}) },
                              snapshot: { title: workout.title, notes: "" },
                            },
                          ],
                          exceptions: distributed ? [{ kind: "omit", date: "2027-01-12" }] : [],
                        },
                      ]
                    : [],
                relativeDays: visualAuthoring
                  ? savedDays.map((d) => ({
                      ...d,
                      cycleKey: "initial-microcycle",
                      prescriptions:
                        d.dayIndex === 1
                          ? savedWorkouts.map((w) => {
                              const t = savedTracks.find((t) => t.workoutKeys.includes(w.key));
                              return t ? { ...w, binding: { trackKey: t.key, ruleKey: w.key } } : w;
                            })
                          : [],
                    }))
                  : withWorkouts
                    ? [
                        {
                          cycleKey: "initial-microcycle",
                          dayIndex: 1,
                          kind: "training",
                          prescriptions: [
                            {
                              ...workout,
                              binding: {
                                trackKey: track.key,
                                ruleKey: workout.key,
                                ...(distributed ? { activeOrdinals: [1] } : {}),
                              },
                            },
                          ],
                        },
                      ]
                    : [],
                contributions: [],
              },
            },
          });
        }
        return route.fulfill({ status: 404, json: {} });
      },
    );
    await page.goto(origin + "/programs/" + id);
    const views = page.getByRole("group", { name: "Authoring views" });
    await views.getByRole("button", { name: "Program", exact: true }).waitFor();
    assert.equal(await page.getByRole("navigation", { name: "Programs", exact: true }).count(), 0);
    await page.getByRole("heading", { name: "Program timeline" }).waitFor();
    assert.equal(await page.getByRole("heading", { name: "Training plan" }).count(), 0);
    const matrix = page.getByRole("table", { name: "Program matrix" });
    await matrix
      .getByText("No training sessions yet. Open a cycle to build the training pattern.")
      .waitFor();
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    );
    await page.getByRole("button", { name: "+ Add mesocycle" }).click();
    await page.getByRole("heading", { name: "Add cycle hierarchy" }).waitFor();
    await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
    await matrix
      .getByRole("button", { name: "Open microcycle 2, 2027-01-12 to 2027-01-19" })
      .click();
    await page.getByRole("heading", { name: "Microcycle 2", exact: true }).waitFor();
    await page.getByRole("button", { name: "Save pattern", exact: true }).waitFor();
    if (width < 768) await page.getByRole("group", { name: "Focused day planner" }).waitFor();
    else await page.getByRole("table", { name: "Microcycle day grid" }).waitFor();
    await page.getByRole("button", { name: "Edit day 1", exact: true }).click();
    const day = page.getByRole("button", { name: "Protected rest", exact: true });
    await day.click();
    await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
    await views.getByRole("button", { name: "Calendar", exact: true }).click();
    await page.getByText("No dated sessions yet.").waitFor();
    await views.getByRole("button", { name: "Microcycle", exact: true }).click();
    await page.getByRole("button", { name: "Edit day 1", exact: true }).click();
    assert.equal(await day.getAttribute("aria-pressed"), "true");
    await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "Browse programs" }).click();
    assert.equal(new URL(page.url()).pathname, "/programs/" + id);
    assert.equal(
      await page.getByRole("button", { name: "Focus on program" }).getAttribute("aria-expanded"),
      "true",
    );
    await page.getByRole("button", { name: "Drafts", exact: true }).click();
    await page
      .getByRole("navigation", { name: "Programs", exact: true })
      .getByText("Eight-day draft")
      .waitFor();
    await page.getByRole("button", { name: "Focus on program" }).click();
    await page.getByRole("button", { name: "Edit day 1", exact: true }).click();
    assert.equal(await day.getAttribute("aria-pressed"), "true");
    await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
    assert.deepEqual(writes, []);
    await page.getByRole("button", { name: "Discard changes" }).click();
    // The hierarchy form belongs to the Program tab and uses the same reviewed
    // command as MCP. Confirm only after checking navigation itself wrote nothing.
    await views.getByRole("button", { name: "Program", exact: true }).click();
    await page.getByRole("button", { name: "+ Add mesocycle" }).click();
    await page.getByPlaceholder("capacity", { exact: true }).fill("capacity");
    await page.getByRole("dialog").locator("select").selectOption("1");
    await page.getByRole("button", { name: "Preview hierarchy" }).click();
    await page.getByText("16 days · 2 existing microcycles · 2 mesocycle instances").waitFor();
    await page.getByRole("button", { name: "Confirm hierarchy" }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await matrix.getByRole("columnheader", { name: "capacity · 1", exact: true }).waitFor();
    await matrix.getByRole("columnheader", { name: "capacity · 2", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "+ Add mesocycle" }).count(), 0);
    assert.deepEqual(writes, [
      root + "/" + id + "/v2/cycle-structure/preview",
      root + "/" + id + "/v2/cycle-structure/confirm",
    ]);
    program.status = "archived";
    await page.reload();
    await page.getByText("This training plan is read-only.").waitFor();
    await page
      .getByRole("group", { name: "Authoring views" })
      .getByRole("button", { name: "Microcycle", exact: true })
      .click();
    if (width < 768) await page.getByRole("group", { name: "Focused day planner" }).waitFor();
    else await page.getByRole("table", { name: "Microcycle day grid" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Review day changes" }).count(), 0);
    program.status = "draft";
    mismatchDates = true;
    await page.reload();
    await page.getByText("The program matrix could not be verified", { exact: false }).waitFor();
    assert.equal(await page.getByRole("group", { name: "Authoring views" }).count(), 0);
    mismatchDates = false;
    failPlan = true;
    await page.reload();
    await page.getByText("The training plan could not be verified.", { exact: false }).waitFor();
    assert.equal(await page.getByRole("group", { name: "Authoring views" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Review day changes" }).count(), 0);
    // Author a partial repeat assignment through the matrix, not a second transaction.
    failPlan = false;
    withWorkouts = true;
    await page.reload();
    await page.getByRole("button", { name: "Edit distribution", exact: true }).click();
    await matrix.getByRole("button", { name: "Climbing, day 1, cycle 2, 1 assignment" }).click();
    const omitted = matrix.getByRole("button", { name: "Climbing, day 1, cycle 2, omitted" });
    await omitted.waitFor();
    assert.equal(
      await matrix
        .getByRole("button", { name: "Climbing, day 1, cycle 1, 1 assignment" })
        .isDisabled(),
      true,
    );
    assert.equal(writes.length, 2);
    await views.getByRole("button", { name: "Microcycle", exact: true }).click();
    await views.getByRole("button", { name: "Program", exact: true }).click();
    await omitted.waitFor();
    await page.getByRole("button", { name: "Preview impact", exact: true }).click();
    await page.getByText("Workout assignments across all cycles: 2 → 1").waitFor();
    await page.getByRole("button", { name: "Save changes", exact: true }).click();
    await page.getByRole("button", { name: "Edit distribution", exact: true }).waitFor();
    await omitted.waitFor();
    assert.deepEqual(writes.slice(2), [
      root + "/" + id + "/v2/tracks/preview",
      root + "/" + id + "/v2/tracks/confirm",
    ]);
    visualAuthoring = true;
    withWorkouts = false;
    distributed = false;
    await page.reload();
    await page.getByRole("button", { name: "Build training pattern" }).click();
    await page.getByRole("button", { name: "Edit day 1", exact: true }).click();
    await page.getByRole("button", { name: "Training", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
    if (width < 768) await page.getByRole("button", { name: "Select day 2", exact: true }).click();
    await page.getByRole("button", { name: "Edit day 2", exact: true }).click();
    await page.getByRole("button", { name: "Protected rest", exact: true }).click();
    await page.getByRole("button", { name: "Review day changes" }).click();
    await page.getByText("4 affected dates across 2 repeats").waitFor();
    await page.getByRole("button", { name: "Save day pattern" }).click();
    if (width < 768) await page.getByRole("button", { name: "Select day 1", exact: true }).click();
    await page.getByRole("button", { name: "+ Add training track", exact: true }).click();
    const trackDialog = page.getByRole("dialog");
    await trackDialog.getByRole("button", { name: "Add track", exact: true }).click();
    await trackDialog.getByLabel("Track name").fill("Climbing");
    await trackDialog.getByRole("button", { name: "Review changes", exact: true }).click();
    await trackDialog.getByRole("button", { name: "Save changes", exact: true }).click();
    await page
      .getByRole("button", { name: "Add session to Climbing on day 1", exact: true })
      .click();
    await page.getByLabel("Session name").fill("Board practice");
    await page.getByRole("button", { name: "Review workout changes" }).click();
    await page.getByText("After: Board practice").waitFor();
    await page.getByRole("button", { name: "Save sessions", exact: true }).click();
    await views.getByRole("button", { name: "Program", exact: true }).click();
    await matrix
      .getByRole("button", { name: "Board practice, day 1, cycle 1, 1 assignment" })
      .click();
    await page.getByRole("button", { name: "Edit Board practice on day 1", exact: true }).click();
    await page.getByLabel("Session name").fill("Limit board practice");
    await page.getByRole("button", { name: "Review workout changes" }).click();
    await page.getByRole("button", { name: "Save sessions", exact: true }).click();
    await views.getByRole("button", { name: "Program", exact: true }).click();
    await matrix
      .getByRole("button", { name: "Limit board practice, day 1, cycle 1, 1 assignment" })
      .waitFor();
    assert.deepEqual(
      writes.slice(4),
      [
        "relative-days/preview",
        "relative-days/confirm",
        "tracks/preview",
        "tracks/confirm",
        "tracks/preview",
        "tracks/confirm",
        "tracks/preview",
        "tracks/confirm",
      ].map((path) => root + "/" + id + "/v2/" + path),
    );
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    );
  });
}

// Global schedule stays date-oriented, with verified arbitrary-cycle context and
// a native revision preview rather than a legacy calendar-session PATCH.
for (const width of [1440, 390]) {
  test(`global schedule aligns week/month and focused day at ${width}px`, async (t) => {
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
      (auth) => localStorage.setItem("pocketbase_auth", JSON.stringify(auth)),
      auth,
    );
    const id = "schedule-native";
    const savedDrafts = [];
    const root = "/api/paideuo/programs";
    const path = root + "/" + id;
    const basis = "b".repeat(64);
    const program = {
      id,
      name: "Project cycle",
      nativeRuntime: true,
      status: "active",
      scheduled: false,
      blockCount: 0,
      weekCount: 0,
      description: "",
      objective: "",
    };
    const disabled = {
      executionEnabled: false,
      completionEnabled: false,
      offlineSyncAuthority: "unverified",
    };
    const fixture = [
      // API order is deliberately PM before AM; the schedule must not mirror it.
      ["evening", "Evening mobility", date, "pm", "planned", 20],
      ["morning", "Morning strength", date, "am", "completed", 45],
      ["tomorrow", "Board practice", "2026-12-15", "am", "planned", 80],
    ];
    const items = fixture.map(([key, title, scheduledDate, trainingPeriod, , minutes], i) => ({
      ...disabled,
      schemaVersion: 2,
      kind: "v2_published_execution",
      programId: id,
      state: "published",
      executionId: key,
      stagingId: "stage-" + key,
      logicalKey: "logical-" + key,
      hostIdentity: "host-" + key,
      revision: 1,
      plannedLocalDate: scheduledDate,
      timezone: "UTC",
      members: [
        {
          contributionIdentity: "member-" + key,
          componentKey: "component-" + key,
          trackKey: "track",
          sourceRuleKey: "rule",
          recurrenceOrdinal: i + 1,
          prescriptionVersion: 1,
          order: 0,
          required: true,
          prescriptionSnapshot: {
            title,
            sessionType: key === "evening" ? "mobility" : "strength",
            trainingPeriod,
            plannedDurationMin: minutes,
            components: [],
          },
        },
      ],
    }));
    const seals = items.map((item, i) => ({
      executionId: item.executionId,
      snapshotHash: String(i + 1).repeat(64),
    }));
    const published = {
      ...disabled,
      schemaVersion: 2,
      kind: "v2_published_execution_collection",
      programId: id,
      items,
      seals,
    };
    const workspace = {
      kind: "published_program_workspace",
      programId: id,
      anchor: { startLocalDate: date, endLocalDate: "2026-12-17", timezone: "UTC" },
      planning: { trainingTracks: [{ key: "track-program", name: "Strength", color: "indigo" }] },
      cycles: [
        {
          key: "cycle-1",
          phaseKey: "phase-1",
          phaseName: "Build",
          startLocalDate: date,
          endLocalDate: "2026-12-17",
          days: [
            { date, kind: "training", protectedRest: false },
            { date: "2026-12-15", kind: "training", protectedRest: false },
            { date: "2026-12-16", kind: "rest", protectedRest: true },
            { date: "2026-12-17", kind: "unspecified", protectedRest: false },
          ],
          assignments: items.map((w) => ({
            executionId: w.executionId,
            contributionIdentity: w.members[0].contributionIdentity,
            trackKey: "track",
            trackName: "Strength",
            trainingTrackKey: "track-program",
            date: w.plannedLocalDate,
          })),
        },
      ],
    };
    const calendarSessions = fixture.map(([key, title, scheduledDate, , status], i) => ({
      ...makeSession("v2-runtime:" + key, title, status),
      programId: id,
      programName: program.name,
      scheduledDate,
      originalDate: scheduledDate,
      manuallyMoved: false,
      revision: "v2-runtime:" + id + ":" + seals[i].snapshotHash,
      prescription: { ...items[i].members[0].prescriptionSnapshot },
      completion: status === "completed" ? android.completion : null,
    }));
    const cycles = workspace.cycles.map((cycle, i) => ({
      programId: id,
      programName: program.name,
      programStatus: program.status,
      source: "native",
      timezone: workspace.anchor.timezone,
      cycleKey: cycle.key,
      cycleName: "Cycle " + (i + 1),
      phaseKey: cycle.phaseKey,
      phaseName: cycle.phaseName,
      cycleIndex: i + 1,
      dayCount: cycle.days.length,
      startDate: cycle.startLocalDate,
      endDate: cycle.endLocalDate,
      days: cycle.days.map((day, j) => ({ ...day, day: j + 1 })),
    }));
    const restDays = cycles.flatMap((cycle) =>
      cycle.days
        .filter((day) => day.kind === "rest")
        .map((day) => ({
          programId: id,
          cycleKey: cycle.cycleKey,
          cycleName: cycle.cycleName,
          date: day.date,
          day: day.day,
          dayCount: cycle.dayCount,
          protectedRest: day.protectedRest,
        })),
    );
    const requests = [];
    const writes = [];
    await page.route(
      (url) => url.pathname.startsWith("/api/"),
      async (route) => {
        const { pathname, searchParams } = new URL(route.request().url());
        const method = route.request().method();
        if (pathname.endsWith("/auth-refresh")) return route.fulfill({ json: auth });
        if (pathname.endsWith("/summary_range")) return route.fulfill({ json: { days: [] } });
        requests.push(pathname);
        if (pathname === calendar + "/overview")
          return route.fulfill({
            json: overviewFixture(searchParams, calendarSessions, cycles, restDays, {
              scheduled: 3,
              completed: 1,
              required: { scheduled: 3, completed: 1 },
            }),
          });
        if (method === "GET") {
          const detail = detailFixture(pathname, searchParams, calendarSessions);
          if (detail !== undefined)
            return route.fulfill(detail ? { json: detail } : { status: 404, json: {} });
        }
        if (pathname === calendar)
          return route.fulfill({
            json: {
              sessions: calendarSessions.filter(
                (s) =>
                  s.scheduledDate >= searchParams.get("start") &&
                  s.scheduledDate <= searchParams.get("end"),
              ),
              summary: { scheduled: 3, completed: 1, required: { scheduled: 3, completed: 1 } },
              trainingWeeks: [],
            },
          });
        if (pathname === root) return route.fulfill({ json: [program] });
        if (pathname === path)
          return route.fulfill({
            json: { ...program, pendingScheduleChanges: false, schedule: null, blocks: [] },
          });
        if (pathname === path + "/v2/runtime")
          return route.fulfill({
            json: {
              programId: id,
              enabled: true,
              authorityVersion: 1,
              basisHash: basis,
              completedExecutionIds: ["morning"],
            },
          });
        if (pathname === path + "/v2/published-executions")
          return route.fulfill({ json: published });
        if (pathname === path + "/v2/published-workspace")
          return route.fulfill({ json: workspace });
        if (pathname === path + "/v2/revisions") return route.fulfill({ json: [] });
        if (pathname === path + "/v2/revisions/drafts") {
          if (method === "GET") return route.fulfill({ json: savedDrafts });
          const body = route.request().postDataJSON();
          writes.push({ pathname, body });
          const saved = { ...body, draftId: "saved-draft", state: "current", created: now };
          savedDrafts.push(saved);
          return route.fulfill({ json: saved });
        }
        if (pathname === path + "/v2/revisions/preview-successor" && method === "POST") {
          const body = route.request().postDataJSON();
          writes.push({ pathname, body });
          return route.fulfill({
            json: {
              previewId: "preview",
              previewHash: "hash",
              publicationVersion: 1,
              proposedPublicationVersion: 2,
              commands: body.commands,
              changes: [],
              conflicts: [
                {
                  severity: "hard",
                  code: "protected_rest",
                  message: "Protected rest blocks this move",
                  commandId: body.commands[0].commandId,
                },
              ],
              selectedPublicationIds: [],
              commitEnabled: false,
              requiresExplicitConfirmation: true,
            },
          });
        }
        if (method !== "GET") writes.push({ pathname, body: route.request().postDataJSON() });
        return route.fulfill({
          json: pathname.endsWith("/check-ins") || pathname.endsWith("/templates") ? [] : {},
        });
      },
    );
    await page.goto(origin + "/schedule?date=" + date);
    await page.getByRole("heading", { name: "Schedule", exact: true }).waitFor();
    const calendarView = page.getByRole("group", { name: "Calendar view" });
    assert.equal(
      await calendarView
        .getByRole("button", { name: "Week", exact: true })
        .getAttribute("aria-pressed"),
      "true",
    );
    const scheduled = page.getByRole("region", { name: "Scheduled sessions", exact: true });
    const dailyCardTitles = () =>
      scheduled
        .getByRole("button", { name: /Morning strength|Evening mobility/ })
        .evaluateAll((buttons) =>
          buttons.map((button) => button.getAttribute("aria-label").split(" · ")[0]),
        );
    await scheduled.getByRole("button", { name: /Morning strength/ }).waitFor();
    assert.deepEqual(await dailyCardTitles(), ["Morning strength", "Evening mobility"]);
    // Passive week view: exactly one compact scheduling request and no full
    // calendar, per-program authority fan-out or workout detail.
    assert.equal(requests.filter((r) => r === calendar + "/overview").length, 1);
    assert.equal(
      requests.filter(
        (r) =>
          r === calendar ||
          r.startsWith(calendar + "/sessions/") ||
          r === root ||
          r.startsWith(path),
      ).length,
      0,
    );

    if (width === 390) {
      assert.equal(await scheduled.getByRole("button", { name: /Board practice/ }).count(), 0);
      await scheduled
        .getByRole("button", { name: "Tuesday, December 15, 2026", exact: true })
        .click();
      await scheduled.getByRole("button", { name: /Board practice/ }).waitFor();
      assert.equal(await scheduled.getByRole("button", { name: /Morning strength/ }).count(), 0);
      await scheduled
        .getByRole("button", { name: "Monday, December 14, 2026", exact: true })
        .click();
      // Date selection updates the router asynchronously. Open day is present
      // for both dates, so wait for the Monday selection and restored cards
      // rather than clicking the still-rendered Tuesday action.
      await scheduled
        .getByRole("button", { name: "Monday, December 14, 2026", exact: true, pressed: true })
        .waitFor();
      await scheduled.getByRole("button", { name: /Morning strength/ }).waitFor();
      assert.deepEqual(await dailyCardTitles(), ["Morning strength", "Evening mobility"]);
      await scheduled.getByRole("button", { name: "Open day", exact: true }).click();
    } else {
      await scheduled.getByText("Protected rest", { exact: true }).waitFor();
      assert.equal(await scheduled.getByRole("button", { name: /Board practice/ }).count(), 1);
      await scheduled
        .getByRole("button", { name: "Open day Monday, December 14, 2026", exact: true })
        .click();
    }
    await page.getByRole("heading", { name: "Monday, December 14", exact: true }).waitFor();
    const training = page.getByRole("region", { name: "Selected day training plan" });
    await training.getByRole("heading", { name: "Morning strength" }).waitFor();
    await training.getByRole("heading", { name: "Evening mobility" }).waitFor();
    assert.deepEqual(
      await training
        .getByRole("heading", { name: /Morning strength|Evening mobility/ })
        .allTextContents(),
      ["Morning strength", "Evening mobility"],
    );
    assert.equal(await training.getByText("AM", { exact: true }).count(), 1);
    assert.equal(await training.getByText("PM", { exact: true }).count(), 1);
    await page
      .getByRole("region", { name: "Day context", exact: true })
      .getByText(/Day 1 of 4/)
      .waitFor();
    assert.equal(requests.filter((r) => r.startsWith(calendar + "/sessions/")).length, 0);
    assert.equal(requests.filter((r) => r.startsWith(path)).length, 0);
    await training.getByRole("button", { name: "Review execution", exact: true }).click();
    const details = page.getByRole("dialog", { name: "Morning strength", exact: true });
    await details.getByText("Recorded completion (read only).").waitFor();
    assert.equal(requests.filter((r) => r.startsWith(calendar + "/sessions/")).length, 1);
    await details.getByRole("button", { name: "Close", exact: true }).click();
    await details.waitFor({ state: "hidden" });
    assert.equal(requests.filter((r) => r.startsWith(path)).length, 0);
    await training.getByRole("button", { name: "Adjust schedule", exact: true }).waitFor();
    assert.equal(
      await training.getByRole("button", { name: "Adjust schedule", exact: true }).count(),
      1,
    );
    await training.getByRole("button", { name: "Adjust schedule", exact: true }).click();
    const adjust = page.getByRole("dialog", { name: "Adjust Evening mobility", exact: true });
    await adjust.waitFor();
    assert.equal(await adjust.getByLabel("Revision target").inputValue(), "member-evening");
    assert.equal(await adjust.getByLabel("Destination date").getAttribute("min"), date);
    await adjust.getByLabel("Destination date").fill("2026-12-16");
    await adjust.getByRole("button", { name: "Add operation", exact: true }).click();
    assert.deepEqual(writes, []);
    await adjust.getByRole("button", { name: "Preview changes", exact: true }).click();
    const preview = page.getByRole("dialog", { name: "Reschedule preview", exact: true });
    await preview.getByText("Protected rest blocks this move", { exact: true }).waitFor();
    assert.ok(
      await preview.getByRole("button", { name: "Confirm revision", exact: true }).isDisabled(),
    );
    assert.equal(writes.length, 1);
    assert.equal(writes[0].body.expectedPublicationVersion, 1);
    assert.equal(writes[0].body.expectedAuthorityBasis, basis);
    assert.equal(writes[0].body.commands[0].contributionIdentity, "member-evening");
    await preview.getByRole("button", { name: "Save draft", exact: true }).click();
    await preview.waitFor({ state: "hidden" });
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[1].body.commands, writes[0].body.commands);
    savedDrafts.push({
      ...savedDrafts[0],
      draftId: "stale-draft",
      state: "stale",
      expectedAuthorityBasis: "c".repeat(64),
    });
    await page.getByRole("button", { name: "Schedule drafts", exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Project cycle", exact: true })
      .click();
    const drafts = page.getByRole("dialog", { name: "Schedule drafts", exact: true });
    await drafts.getByText("Stale · inspection only", { exact: true }).waitFor();
    assert.equal(
      await drafts.getByRole("button", { name: "Resume draft", exact: true }).count(),
      1,
    );
    await drafts.getByRole("button", { name: "Inspect original commands" }).last().click();
    await drafts.getByText(/cannot be rebased automatically/).waitFor();
    await drafts.getByRole("button", { name: "Resume draft", exact: true }).click();
    await page
      .getByText("Saved draft loaded. Preview changes again before confirmation.")
      .waitFor();
    await page.getByRole("button", { name: "Preview changes", exact: true }).click();
    await preview.getByText("Protected rest blocks this move", { exact: true }).waitFor();
    assert.deepEqual(writes[2].body.commands, writes[0].body.commands);
    await preview.getByRole("button", { name: "Discard preview", exact: true }).click();
    await preview.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "+ Add session", exact: true }).click();
    const intent = page.getByRole("dialog", { name: "Add session", exact: true });
    await intent.getByRole("button", { name: "Project cycle", exact: true }).click();
    const insertion = page.getByRole("dialog", { name: "Add future training", exact: true });
    await insertion.waitFor();
    assert.equal(await insertion.getByLabel("Destination date").inputValue(), date);
    await insertion.getByRole("button", { name: "Close", exact: true }).click();
    await insertion.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "‹ Schedule", exact: true }).click();
    await calendarView.getByRole("button", { name: "Agenda", exact: true }).click();
    await scheduled.getByRole("button", { name: /Morning strength/ }).waitFor();
    assert.deepEqual(await dailyCardTitles(), ["Morning strength", "Evening mobility"]);
    await calendarView.getByRole("button", { name: "Month", exact: true }).click();
    await scheduled
      .getByRole("button", { name: "2 sessions on Monday, December 14, 2026", exact: true })
      .waitFor();
    assert.equal(await scheduled.getByRole("button", { name: /Morning strength/ }).count(), 0);
    await scheduled
      .getByRole("button", { name: "Open day Wednesday, December 16, 2026", exact: true })
      .click();
    await training.getByText("Protected rest", { exact: true }).waitFor();
    assert.equal(
      await training.getByRole("button", { name: "Adjust schedule", exact: true }).count(),
      0,
    );
    await page.getByRole("button", { name: "+ Add session", exact: true }).click();
    const restIntent = page.getByRole("dialog", { name: "Add session", exact: true });
    await restIntent.getByText(/No eligible published program/).waitFor();
    await restIntent.getByRole("button", { name: "Add independent session" }).click();
    const independent = page.getByRole("dialog", { name: "Add workout", exact: true });
    await independent.getByText(/Independent session · Does not change/).waitFor();
    await independent.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(writes.length, 3); // two previews and a draft; nothing published
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    );
  });
}

test("schedule overview renders without full reads; opening a card requests exactly its detail", async (t) => {
  const { page, requests, dialog } = await openSchedule(t, "/schedule?date=" + date);
  const scheduled = page.getByRole("region", { name: "Scheduled sessions", exact: true });
  const workout = scheduled.getByRole("button", { name: /Android strength/ });
  await workout.waitFor();
  assert.equal(requests.filter((r) => r === calendar + "/overview").length, 1);
  assert.equal(
    requests.filter((r) => r === calendar || r.startsWith(calendar + "/sessions/")).length,
    0,
  );
  await workout.click();
  await dialog.getByText("Synced from Android", { exact: true }).waitFor();
  assert.deepEqual(
    requests.filter((r) => r.startsWith(calendar + "/sessions/")),
    [calendar + "/sessions/synced"],
  );
  assert.equal(requests.filter((r) => r === calendar).length, 0);
});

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

test("a backfilled workout can be corrected with its earlier actual interval for heart-rate sync", async (t) => {
  const { dialog, writes } = await openSchedule(t, "/schedule" + sessionQuery(planned.id), {
    workoutHealth: true,
  });
  await dialog.getByRole("button", { name: "Record completed workout" }).click();
  await dialog.getByLabel("Training duration (minutes)").fill("45");
  await dialog.getByRole("button", { name: "Save completion", exact: true }).click();
  await dialog.getByText(/Heart-rate sync needs the actual workout time/).waitFor();
  await dialog.getByRole("button", { name: "Edit completion details" }).click();
  await dialog.getByText("Add actual workout time (optional)", { exact: true }).click();
  await dialog.getByLabel("Actual start").fill(date + "T07:00");
  const save = dialog.getByRole("button", { name: "Save completion details" });
  assert.equal(await save.isDisabled(), true);
  await dialog.getByLabel("Actual end").fill(date + "T08:00");
  await save.click();
  await dialog.getByRole("button", { name: "Sync heart rate", exact: true }).waitFor();
  assert.equal(writes.length, 2);
  assert.equal(writes[1].body.action, "edit-completion");
  assert.deepEqual(writes[1].body.completion.timing, {
    startedAt: Date.parse(date + "T07:00Z"),
    stoppedAt: Date.parse(date + "T08:00Z"),
    activeDurationMs: 45 * 60000,
    sections: [],
  });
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
  // Wait for the read-only result view, rather than the editor or a stale view.
  await dialog.getByRole("button", { name: "Edit completion details" }).waitFor();
  await dialog.getByText("Corrected on web", { exact: true }).waitFor();
  // The native details element can stay expanded across the saved result refresh.
  // Open it only when closed so this assertion never toggles visible results shut.
  const componentSummary = dialog.locator("details > summary").filter({
    hasText: /^Component results \(1\)$/,
  });
  await componentSummary.waitFor();
  if (!(await componentSummary.evaluate((summary) => summary.parentElement.open))) {
    await componentSummary.click();
  }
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
  for (const name of [
    "sleep",
    "resting heart rate",
    "heart rate variability",
    "import weight",
    "export weight",
  ]) {
    assert.equal(
      await page.getByRole("button", { name: "Turn off " + name, exact: true }).isDisabled(),
      true,
    );
  }
  assert.equal(
    await page.getByRole("button", { name: "Sync now", exact: true }).isDisabled(),
    true,
  );
  assert.equal(
    await page.getByRole("button", { name: "Save auto-sync settings" }).isDisabled(),
    true,
  );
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
  assert.equal(
    await page.getByRole("button", { name: "Reconnect Google Health" }).isEnabled(),
    true,
  );
  assert.deepEqual(writes, []);
});

test("connected Google Health explains missing recovery payload instead of silently hiding settings", async (t) => {
  const { page } = await openSchedule(t, "/settings", {
    healthStatus: { connected: true, available: true, autoSync: connectedHealth.autoSync },
  });
  await page.getByText(/Recovery and weight settings were not returned by the server/).waitFor();
  assert.equal(await page.getByRole("heading", { name: "Recovery and weight" }).count(), 0);
});

// Figma activation review, blocked, success and narrow-width behavior.
for (const width of [1440, 390]) {
  test(`reviewed activation stays safe and responsive at ${width}px`, async (t) => {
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
      (auth) => localStorage.setItem("pocketbase_auth", JSON.stringify(auth)),
      auth,
    );
    const id = "activation-fixture";
    const root = "/api/paideuo/programs";
    const path = root + "/" + id;
    const program = {
      id,
      name: "Winter Capacity",
      description: "",
      objective: "",
      status: "draft",
      weekCount: 0,
      blockCount: 0,
      scheduled: false,
      blocks: [],
      schedule: null,
      pendingScheduleChanges: false,
    };
    const disabled = {
      executionEnabled: false,
      completionEnabled: false,
      offlineSyncAuthority: "unverified",
    };
    const workout = {
      ...disabled,
      schemaVersion: 2,
      kind: "v2_published_execution",
      programId: id,
      state: "published",
      executionId: "execution-1",
      stagingId: "stage-1",
      logicalKey: "logical-1",
      hostIdentity: "host-1",
      revision: 1,
      plannedLocalDate: date,
      timezone: "UTC",
      members: [
        {
          contributionIdentity: "contribution-1",
          componentKey: "member-1",
          trackKey: "strength",
          sourceRuleKey: "strength-rule",
          recurrenceOrdinal: 1,
          prescriptionVersion: 1,
          order: 0,
          required: true,
          prescriptionSnapshot: { title: "Strength", sessionType: "strength" },
        },
      ],
    };
    const published = {
      ...disabled,
      schemaVersion: 2,
      kind: "v2_published_execution_collection",
      programId: id,
      items: [workout],
      seals: [{ executionId: workout.executionId, snapshotHash: "a".repeat(64) }],
    };
    const matrix = {
      kind: "published_program_workspace",
      programId: id,
      anchor: { startLocalDate: date, endLocalDate: date, timezone: "UTC" },
      cycles: [
        {
          key: "cycle-1",
          phaseKey: "phase-1",
          phaseName: "Foundation",
          startLocalDate: date,
          endLocalDate: date,
          days: [{ date, kind: "training", protectedRest: false }],
          assignments: [
            {
              executionId: workout.executionId,
              contributionIdentity: "contribution-1",
              trackKey: "strength",
              trackName: "Strength",
              date,
            },
          ],
        },
      ],
    };
    let blocked = true;
    let active = false;
    const writes = [];
    const basisHash = "b".repeat(64);
    const readiness = () => ({
      ...disabled,
      kind: active ? "v2_native_authority" : "v2_native_activation_preview",
      programId: id,
      publicationReceiptId: "publication-1",
      publicationFingerprint: "c".repeat(64),
      publishedCount: 1,
      basisHash,
      authorityVersion: active ? 1 : 0,
      status: active ? "active" : blocked ? "blocked" : "ready",
      runtimeCompatible: active || !blocked,
      executionEnabled: active,
      completionEnabled: active,
      blocker: blocked ? "routine_targets" : null,
    });
    await page.route(
      (url) => url.pathname.startsWith("/api/"),
      async (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname.endsWith("/auth-refresh")) return route.fulfill({ json: auth });
        if (pathname === root)
          return route.fulfill({ json: [{ ...program, nativeRuntime: active }] });
        if (pathname === path) return route.fulfill({ json: program });
        if (pathname === path + "/v2/runtime")
          return route.fulfill({
            json: { programId: id, enabled: active, completedExecutionIds: [] },
          });
        if (pathname === path + "/v2/published-executions")
          return route.fulfill({ json: published });
        if (pathname === path + "/v2/published-workspace") return route.fulfill({ json: matrix });
        if (pathname === path + "/v2/runtime-activation/preview")
          return route.fulfill({ json: readiness() });
        if (pathname === path + "/v2/runtime-activation/confirm") {
          writes.push(route.request().postDataJSON());
          if (blocked) return route.fulfill({ status: 409, json: {} });
          active = true;
          return route.fulfill({ status: 201, json: readiness() });
        }
        return route.fulfill({ status: 404, json: {} });
      },
    );
    await page.goto(origin + "/programs/" + id);
    await page.getByRole("button", { name: "Activate program", exact: true }).click();
    await page.getByRole("heading", { name: "Activation needs attention" }).waitFor();
    await page.getByText(/Routine timer configuration is unsupported/).waitFor();
    assert.equal(
      await page.getByRole("button", { name: "Activate", exact: true }).isEnabled(),
      false,
    );
    assert.equal(writes.length, 0);
    blocked = false;
    await page.getByRole("button", { name: "Refresh readiness" }).click();
    await page.getByRole("heading", { name: "Activate published program" }).waitFor();
    const left = await page.getByRole("heading", { name: "Selected publication" }).boundingBox();
    const right = await page.getByRole("heading", { name: "Readiness", exact: true }).boundingBox();
    assert.ok(left && right);
    if (width === 1440) assert.ok(right.x > left.x && Math.abs(right.y - left.y) < 4);
    else assert.ok(right.y > left.y && Math.abs(right.x - left.x) < 4);
    assert.equal(await page.getByRole("dialog").count(), 0);
    assert.equal(writes.length, 0);
    await page.getByRole("button", { name: "Activate →", exact: true }).click();
    await page.getByRole("heading", { name: "Program is ready for training" }).waitFor();
    assert.equal(writes.length, 1);
    assert.equal(writes[0].expectedAuthorityVersion, 0);
    assert.equal(writes[0].expectedBasisHash, basisHash);
    assert.ok(writes[0].operationId);
    await page.getByRole("button", { name: "Open calendar →", exact: true }).click();
    const tab = page
      .getByRole("group", { name: "Authoring views" })
      .getByRole("button", { name: "Calendar", exact: true });
    await tab.waitFor();
    assert.equal(await tab.getAttribute("aria-pressed"), "true");
    assert.equal(writes.length, 1);
  });
}

test("canonical editor saves a scoped microcycle override and confirms the exact unpublished draft", async (t) => {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    timezoneId: "UTC",
    locale: "en-US",
    colorScheme: "dark",
  });
  t.after(() => page.close());
  page.setDefaultTimeout(15000);
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(
    (auth) => localStorage.setItem("pocketbase_auth", JSON.stringify(auth)),
    auth,
  );
  const id = "canonical-edit-draft",
    root = "/api/paideuo/programs",
    path = root + "/" + id;
  const program = {
    id,
    name: "Canonical season",
    description: "",
    objective: "",
    status: "draft",
    weekCount: 0,
    blockCount: 0,
    scheduled: false,
  };
  const digest = "a".repeat(64),
    previewHash = "b".repeat(64),
    successor = "c".repeat(64);
  let workspace = {
    model: {
      modelVersion: 2,
      programKey: id,
      timezone: "UTC",
      cycles: [],
      instances: [],
      relativeDays: [],
      tracks: [],
      contributions: [],
    },
    anchor: {
      programId: id,
      startLocalDate: "2027-01-01",
      endLocalDate: null,
      timezone: "UTC",
      revision: 1,
    },
    authorityBasis: digest,
    publicationVersion: 0,
    draftRevision: 1,
    drafts: [],
  };
  let saved = null,
    commits = 0,
    previewed = false;
  const libraryVersion = {
    kind: "sessionPrescription",
    key: "board-library",
    version: 1,
    contentHash: "e".repeat(64),
    payload: {
      title: "Board practice",
      status: "active",
      prescription: {
        title: "Board practice",
        sessionType: "climbing",
        description: "",
        notes: "",
        optional: false,
        plannedDurationMin: 20,
        plannedDurationMax: 20,
        plannedIntensity: null,
        requiredMeasurements: [],
        components: [
          {
            key: "board-component",
            name: "Board practice",
            instructions: "Rest fully",
            durationMin: 20,
            durationMax: 20,
            classification: "movement",
            targets: { climbing: { problemCount: 4, maxAttemptsPerProblem: 3 } },
          },
        ],
      },
    },
  };
  const trainingGoal = {
    kind: "trainingGoal",
    key: "foundation-goal",
    version: 1,
    contentHash: "a".repeat(64),
    operationId: "goal-op",
    payload: {
      title: "Strength foundation",
      category: "strength",
      status: "planned",
      targetDate: "2027-02-01",
      target: { kind: "milestone", description: "Complete foundation training" },
      evidenceReferences: [],
    },
  };
  let libraryWrites = 0;
  const libraryChains = [
    { key: libraryVersion.key, latest: libraryVersion, versions: [libraryVersion] },
  ];

  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.endsWith("/auth-refresh")) return route.fulfill({ json: auth });
      if (pathname === "/api/paideuo/v2/planning-workspace")
        return route.fulfill({
          json: {
            sessionPrescription: libraryChains,
            recoveryProtocol: [],
            trainingGoal: [
              { key: trainingGoal.key, latest: trainingGoal, versions: [trainingGoal] },
            ],
            seasonPlanEntry: [],
          },
        });
      if (pathname === "/api/paideuo/v2/planning-workspace/save") {
        libraryWrites++;
        const req = route.request().postDataJSON();
        assert.equal(req.kind, "sessionPrescription");
        assert.equal(req.expectedVersion, 1);
        assert.equal(req.key, libraryVersion.key);
        assert.equal(
          req.payload.prescription.components[0].targets.climbing.maxAttemptsPerProblem,
          4,
        );
        const next = {
          kind: req.kind,
          key: req.key,
          version: 2,
          contentHash: "f".repeat(64),
          payload: req.payload,
        };
        libraryChains[0].versions.push(next);
        libraryChains[0].latest = next;
        return route.fulfill({ json: next });
      }
      if (
        pathname === "/api/paideuo/templates" ||
        pathname === "/api/paideuo/exercises" ||
        pathname === "/api/paideuo/routines"
      )
        return route.fulfill({ json: [] });
      if (pathname === root) return route.fulfill({ json: [program] });
      if (pathname === path)
        return route.fulfill({
          json: { ...program, blocks: [], schedule: null, pendingScheduleChanges: false },
        });
      if (pathname === path + "/v2/runtime")
        return route.fulfill({
          json: { programId: id, enabled: false, completedExecutionIds: [] },
        });
      if (pathname === path + "/v2/published-executions")
        return route.fulfill({
          json: {
            executionEnabled: false,
            completionEnabled: false,
            offlineSyncAuthority: "unverified",
            schemaVersion: 2,
            kind: "v2_published_execution_collection",
            programId: id,
            items: [],
            seals: [],
          },
        });
      if (pathname === path + "/v2/structural-revision") return route.fulfill({ json: workspace });
      if (pathname === path + "/v2/structural-revision/save") {
        const body = route.request().postDataJSON();
        assert.equal(body.expectedAuthorityBasis, digest);
        assert.equal(body.expectedPublicationVersion, 0);
        assert.match(body.operationId, /^structure-save:/);
        assert.deepEqual(body.model.contributions, []);
        saved = { ...body, draftId: "saved-copy", draftHash: "d".repeat(64) };
        workspace = { ...workspace, drafts: [saved] };
        return route.fulfill({ json: { draftId: saved.draftId, draftHash: saved.draftHash } });
      }
      if (pathname === path + "/v2/structural-revision/preview") {
        assert.equal(route.request().postDataJSON().draftId, saved.draftId);
        previewed = true;
        return route.fulfill({
          json: {
            draftId: saved.draftId,
            ready: true,
            commitEnabled: true,
            requiresExplicitConfirmation: true,
            publicationVersion: 0,
            proposedPublicationVersion: 0,
            draftRevision: 1,
            proposedDraftRevision: 2,
            previewId: "structure-preview:" + previewHash,
            previewHash,
            changes: [],
            conflicts: [],
            publicationBlockers: [{ code: "missing_components", message: "Add a component" }],
            anchor: workspace.anchor,
          },
        });
      }
      if (pathname === path + "/v2/structural-revision/commit") {
        const body = route.request().postDataJSON();
        assert.equal(previewed, true);
        assert.equal(body.draftId, saved.draftId);
        assert.equal(body.previewHash, previewHash);
        assert.equal(body.previewId, "structure-preview:" + previewHash);
        commits++;
        workspace = {
          ...workspace,
          model: saved.model,
          authorityBasis: successor,
          draftRevision: 2,
          anchor: { ...workspace.anchor, endLocalDate: "2027-01-18" },
        };
        return route.fulfill({
          json: {
            draftId: saved.draftId,
            publicationVersion: 0,
            draftRevision: 2,
            authorityBasis: successor,
          },
        });
      }
      return route.fulfill({ status: 404, json: {} });
    },
  );
  await page.goto(origin + "/programs/" + id + "?view=copy");
  const draftActions = page.getByRole("button", { name: "Draft actions", exact: true });
  const chooseDraftAction = async (name) => {
    await draftActions.click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  await draftActions.waitFor();
  assert.equal(await page.getByRole("navigation", { name: "Draft editor views" }).count(), 1);
  assert.equal(await page.getByRole("heading", { name: "Working draft", exact: true }).count(), 0);
  assert.equal(await page.getByRole("region", { name: "Linked training goals" }).count(), 0);
  assert.equal(
    await page.getByRole("button", { name: "+ Add macrocycle", exact: true }).count(),
    0,
  );
  await chooseDraftAction("Add macrocycle");
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Macrocycle name").waitFor();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await chooseDraftAction("Draft settings");
  await dialog.getByLabel("Proposed start date").waitFor();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await chooseDraftAction("Linked goals");
  await dialog.getByLabel("Link season objective").selectOption(trainingGoal.key);
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await chooseDraftAction("Open current draft");
  await page.getByRole("dialog", { name: "Discard unsaved edits?" }).waitFor();
  await dialog.getByRole("button", { name: "Keep editing", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "+ Add mesocycle", exact: true }).click();
  await dialog.getByLabel("Mesocycle name").fill("Foundation");
  await dialog.getByLabel("Microcycle length (days)").fill("9");
  await dialog.getByLabel("Number of repeats").fill("2");
  await dialog.getByRole("button", { name: "Apply to working copy" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "+ Add training track" }).click();
  const trackName = dialog.getByLabel("Track name");
  const drawer = page.locator("[data-track-drawer]");
  await drawer.waitFor();
  // The drawer's modal focus scope activates asynchronously. Wait for its
  // initial focus and final position before interacting with the input so
  // opening the drawer cannot steal focus from a subsequent fill.
  await page.waitForFunction(() => {
    const panel = document.querySelector("[data-track-drawer]");
    const bounds = panel?.getBoundingClientRect();
    return (
      bounds &&
      Math.abs(bounds.right - innerWidth) <= 2 &&
      bounds.width <= 522 &&
      bounds.width >= 500 &&
      bounds.top >= 60 &&
      panel.contains(document.activeElement)
    );
  });
  await trackName.click();
  await trackName.fill("Climbing");
  assert.equal(
    await page.locator("body").evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(0, 0, 0)",
  );
  assert.equal(
    await drawer.evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(17, 18, 20)",
  );
  assert.equal(
    await trackName.evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(11, 12, 13)",
  );
  // Filling the input focuses it, so the focus ring replaces its ordinary
  // control border. Verify both states and allow the CSS transition to settle.
  const trackNameElement = await trackName.elementHandle();
  await page.waitForFunction(
    (el) =>
      document.activeElement === el && getComputedStyle(el).borderTopColor === "rgb(112, 229, 206)",
    trackNameElement,
  );
  await dialog.getByRole("button", { name: "Violet track color" }).focus();
  await page.waitForFunction(
    (el) =>
      document.activeElement !== el && getComputedStyle(el).borderTopColor === "rgb(139, 158, 181)",
    trackNameElement,
  );
  await trackNameElement.dispose();
  assert.equal(
    await dialog
      .getByRole("button", { name: "Violet track color" })
      .evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(76, 59, 84)",
  );
  assert.equal(
    await dialog
      .getByRole("button", { name: "Save track" })
      .evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(112, 229, 206)",
  );
  assert.equal(
    await dialog.getByLabel("Track scope").count(),
    0,
    "phase internals are collapsed by default",
  );
  assert.equal(await dialog.getByLabel("Placement rhythm").inputValue(), "cycle_relative");
  assert.equal(await dialog.getByLabel("Default session placement").inputValue(), "standalone");
  await dialog.getByRole("button", { name: "Violet track color" }).click();
  await dialog.getByLabel("Default priority").selectOption("optional");
  await dialog.getByRole("button", { name: "Save track" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page
    .getByRole("region", { name: "Draft program matrix" })
    .locator('[data-track-color="violet"]')
    .waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  const phaseHeader = page.getByRole("button", { name: "Foundation ▾" });
  assert.equal(
    await phaseHeader.evaluate((el) => getComputedStyle(el).color),
    "rgb(255, 255, 255)",
  );
  await phaseHeader.hover();
  assert.equal(
    await phaseHeader.evaluate((el) => getComputedStyle(el).color),
    "rgb(255, 255, 255)",
  );
  await phaseHeader.click();
  await page.getByRole("button", { name: "Edit phase", exact: true }).click();
  await dialog.getByLabel("Training objective").fill("Build repeatable climbing volume");
  await dialog.getByRole("button", { name: "Preview changes" }).click();
  await dialog.getByRole("button", { name: "Apply to draft" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByText("Build repeatable climbing volume", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Open ›", exact: true }).first().click();
  await page.getByRole("region", { name: "Draft microcycle matrix" }).waitFor();
  await page.getByRole("button", { name: "Cycle settings", exact: true }).click();
  await dialog.getByLabel("Pattern name").waitFor();
  assert.equal(await dialog.getByLabel("Microcycle length (days)").inputValue(), "9");
  assert.equal(await dialog.getByLabel("Edit scope").inputValue(), "pattern");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("checkbox", { name: "Select day 1", exact: true }).count(), 0);
  await chooseDraftAction("Select days");
  await page.getByRole("checkbox", { name: "Select day 1", exact: true }).check();
  await page.getByRole("button", { name: "Clear selection" }).waitFor();
  await chooseDraftAction("Finish selecting days");
  assert.equal(await page.getByRole("checkbox", { name: "Select day 1", exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Clear selection" }).count(), 0);
  await page.getByRole("button", { name: "Add session to Climbing, Day 1", exact: true }).click();
  await dialog.getByRole("button", { name: "Create ›", exact: true }).click();
  await dialog.getByLabel("Session name").fill("Volume");
  assert.equal(await dialog.getByLabel("Priority", { exact: true }).inputValue(), "optional");
  await dialog.getByLabel("Priority", { exact: true }).selectOption("required");
  await dialog.getByLabel("Duration target (min)").fill("30");
  await dialog.getByLabel("Maximum duration (min)").fill("30");
  await dialog.getByRole("button", { name: "Continue to placement" }).click();
  await dialog.getByText("2 affected assignments", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Apply to draft" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Next cycle ›" }).click();
  await page.getByRole("button", { name: "This microcycle only", exact: true }).click();
  await page.getByRole("button", { name: "Edit session Volume, Day 1", exact: true }).click();
  await dialog.getByLabel("Session name").fill("Limit");
  assert.equal(await dialog.getByLabel("Apply changes to").inputValue(), "instance");
  await dialog.getByRole("button", { name: "Save session" }).click();
  await dialog.getByText("1 affected assignments", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Apply to draft" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "‹ Previous", exact: true }).click();
  await page.getByText("Volume", { exact: true }).first().waitFor();
  assert.equal(await page.getByText("Limit", { exact: true }).count(), 0);
  await page.getByRole("button", { name: "Open Day 1 planner" }).click();
  await page.getByRole("heading", { name: "Sessions", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Change track", exact: true }).count(), 0);
  await page.getByRole("button", { name: "Session actions for Volume", exact: true }).click();
  await page.getByRole("menuitem", { name: "Change track", exact: true }).click();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Back to cycle" }).click();
  await page.getByRole("button", { name: "Program", exact: true }).click();
  await page.getByRole("region", { name: "Draft program matrix" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Done selecting", exact: true }).count(), 0);
  await chooseDraftAction("Select cells");
  await page.getByRole("button", { name: "Done selecting", exact: true }).waitFor();
  const filledCell = page.getByRole("button", {
    name: "Limit, Cycle 2, 1 assignments",
    exact: true,
  });
  assert.equal(await filledCell.evaluate((el) => getComputedStyle(el).color), "rgb(255, 255, 255)");
  await filledCell.click();
  assert.equal(await filledCell.evaluate((el) => getComputedStyle(el).color), "rgb(255, 255, 255)");
  await page.getByRole("button", { name: "Edit 1 selected cells" }).click();
  await dialog.getByLabel("Destination").selectOption({ label: "Cycle 1 · 2027-01-01" });
  await dialog.getByRole("button", { name: "Preview copy" }).click();
  await dialog.getByRole("button", { name: "Apply to draft" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Limit, Cycle 1, 1 assignments", exact: true }).click();
  await page.getByRole("button", { name: "Edit 1 selected cells" }).click();
  await dialog.getByLabel("Bulk operation").selectOption("remove");
  await dialog.getByRole("button", { name: "Preview removal" }).click();
  await dialog.getByRole("button", { name: "Apply to draft" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Limit, Cycle 1, 0 assignments", exact: true }).waitFor();
  await page.getByRole("button", { name: "Done selecting", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: "Done selecting", exact: true }).count(), 0);
  await page.getByRole("button", { name: "Climbing", exact: true }).click();
  await dialog.getByLabel("Track focus").fill("Build climbing capacity");
  assert.equal(
    await dialog.getByRole("button", { name: "Violet track color" }).getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(await dialog.getByLabel("Default priority").inputValue(), "optional");
  const saveTrack = dialog.getByRole("button", { name: "Save track" });
  const saveBounds = await saveTrack.boundingBox();
  assert.ok(
    saveBounds && saveBounds.y + saveBounds.height <= 845,
    "mobile drawer footer stays visible",
  );
  await saveTrack.click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Cycle 1 · 9 days", exact: true }).click();
  await page.getByRole("button", { name: "Open Day 1 planner" }).click();
  await page.getByRole("button", { name: "Edit day availability" }).click();
  await dialog.getByLabel("Apply changes to").selectOption("pattern");
  await dialog.getByLabel("Set explicit day availability and recovery policy").check();
  await dialog.getByLabel("Daily budget (minutes)").fill("90");
  await dialog.getByRole("button", { name: "+ Add window" }).click();
  await dialog.getByLabel("Location").fill("Gym");
  await dialog.getByRole("button", { name: "Preview changes" }).click();
  await dialog
    .getByText("Placement issues to resolve before publication", { exact: true })
    .waitFor();
  await dialog.getByRole("button", { name: "Apply to draft" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Place session", exact: true }).click();
  await dialog.getByRole("button", { name: "Preview placement" }).click();
  await dialog
    .getByLabel("Keep incomplete draft; resolve remaining placement issues before publication.")
    .check();
  await dialog.getByRole("button", { name: "Apply to draft" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Back to cycle" }).click();
  await page.getByRole("button", { name: "Next cycle ›" }).click();
  await page.getByRole("button", { name: "Open Day 1 planner" }).click();
  await page.getByRole("button", { name: "Place session", exact: true }).click();
  await dialog.getByRole("button", { name: "Preview placement" }).click();
  await dialog.getByText("No explicit placement conflicts found.", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Apply to draft" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Back to cycle" }).click();
  await page.getByRole("button", { name: "Add session to Climbing, Day 2", exact: true }).click();
  await dialog.getByRole("button", { name: "Select session Board practice", exact: true }).click();
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await dialog.getByRole("button", { name: "Reuse shared definition" }).waitFor();
  await dialog.getByRole("button", { name: "Only this microcycle", exact: false }).click();
  await dialog.getByRole("button", { name: "Apply to draft", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page
    .getByRole("button", { name: "Edit session Board practice, Day 2", exact: true })
    .click();
  await dialog.getByRole("button", { name: "Create new version", exact: true }).click();
  const componentActions = dialog.getByRole("button", { name: /^Component actions for / });
  await componentActions.waitFor();
  assert.equal(await dialog.getByRole("button", { name: "Up", exact: true }).count(), 0);
  await componentActions.click();
  await page.getByRole("menuitem", { name: "Move up", exact: true }).waitFor();
  assert.ok(await page.getByRole("menuitem", { name: "Move up", exact: true }).isDisabled());
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "Edit", exact: true }).click();
  await dialog.getByLabel("Attempt cap per problem").fill("4");
  await dialog.getByRole("button", { name: "Save prescription", exact: true }).click();
  await dialog.getByLabel("Apply changes to").selectOption("instance");
  await dialog.getByRole("button", { name: "Save session", exact: true }).click();
  await dialog.getByRole("button", { name: "Apply to draft", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(libraryWrites, 1);
  assert.equal(saved, null);
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    "canonical editor must not overflow a narrow viewport",
  );
  await page.getByRole("button", { name: "Save draft copy" }).click();
  await page.getByRole("link", { name: "Review proposed changes" }).waitFor();
  assert.deepEqual(saved.model.planning.goalBindings, [
    { goal: { key: trainingGoal.key, version: 1, contentHash: trainingGoal.contentHash } },
  ]);
  assert.equal(saved.model.tracks[0].prescriptionRules.length, 3);
  const linked = saved.model.planning.prescriptionLinks[0];
  assert.deepEqual(linked.prescription, {
    key: "board-library",
    version: 2,
    contentHash: "f".repeat(64),
  });
  const linkedRule = saved.model.tracks[0].prescriptionRules.find((r) => r.key === linked.ruleKey);
  assert.equal(linkedRule.snapshot.components[0].targets.climbing.maxAttemptsPerProblem, 4);
  assert.equal(
    libraryVersion.payload.prescription.components[0].targets.climbing.maxAttemptsPerProblem,
    3,
  );
  assert.equal(saved.model.planning.trainingTracks[0].objective, "Build climbing capacity");
  assert.equal(saved.model.planning.trainingTracks[0].color, "violet");
  assert.equal(saved.model.planning.trainingTracks[0].defaultPriority, "optional");
  assert.ok(
    saved.model.tracks[0].prescriptionRules.every((r) => r.snapshot.optional === false),
    "the explicit session priority overrides the track default",
  );
  assert.equal(saved.model.planning.trackPhaseBindings[0].trackKeys[0], saved.model.tracks[0].key);
  assert.equal(saved.model.planning.dayPolicies[0].maxDurationMinutes, 90);
  assert.equal(saved.model.planning.dayPolicies[0].windows[0].location, "Gym");
  assert.equal(saved.model.planning.placements.length, 2);
  assert.ok(saved.model.planning.placements.every((p) => p.durationMinutes === 30));
  assert.equal(commits, 0);
  await page.getByRole("link", { name: "Review proposed changes" }).click();
  await page.getByRole("button", { name: "Preview changes" }).click();
  await page.getByRole("button", { name: "Apply to draft" }).click();
  assert.equal(commits, 0);
  await page.getByRole("dialog").getByRole("button", { name: "Confirm", exact: true }).click();
  await page.getByText("Unpublished · Draft revision 2", { exact: true }).waitFor();
  assert.equal(commits, 1);
});

test("annual season goals, intentions and unpublished program dates use canonical planning endpoints", async (t) => {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    timezoneId: "UTC",
    colorScheme: "dark",
  });
  t.after(() => page.close());
  page.setDefaultTimeout(15000);
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(
    (auth) => localStorage.setItem("pocketbase_auth", JSON.stringify(auth)),
    auth,
  );
  const programId = "draft1234567890";
  const draft = {
    id: programId,
    name: "Winter foundation",
    description: "",
    objective: "Strength",
    status: "draft",
    blockCount: 0,
    weekCount: 0,
    scheduled: false,
  };
  const model = {
    modelVersion: 2,
    programKey: programId,
    timezone: "UTC",
    cycles: [],
    instances: [],
    relativeDays: [],
    tracks: [],
    contributions: [],
  };
  const library = { trainingGoal: [], seasonPlanEntry: [], sessionPrescription: [] };
  const writes = [];
  const assessmentWrites = [];
  const assessments = [];
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.endsWith("/auth-refresh")) return route.fulfill({ json: auth });
      if (pathname === "/api/paideuo/annual-plan")
        return route.fulfill({ json: { programs: [], v2Programs: [], workload: [] } });
      if (pathname === "/api/paideuo/programs") return route.fulfill({ json: [draft] });
      if (pathname.endsWith("/v2/structural-revision"))
        return route.fulfill({
          json: {
            model,
            anchor: {
              startLocalDate: "2027-01-04",
              endLocalDate: null,
              timezone: "UTC",
              revision: 0,
            },
            draftRevision: 0,
            publicationVersion: 0,
            authorityBasis: "a".repeat(64),
            drafts: [],
          },
        });
      if (pathname === "/api/paideuo/v2/planning-workspace")
        return route.fulfill({ json: library });
      if (pathname === "/api/paideuo/v2/goal-assessments")
        return route.fulfill({ json: { assessments } });
      const goalAssessment = (goal) => ({
        evidence: {
          goal,
          target: library.trainingGoal[0].latest.payload.target,
          targetDate: library.trainingGoal[0].latest.payload.targetDate,
          declaredStatus: library.trainingGoal[0].latest.payload.status,
          observations: [],
          missingReferences: [],
        },
        evidenceHash: "c".repeat(64),
        status: "manual_assessment_required",
        firstQualifying: null,
        latest: null,
        metByDeadline: null,
      });
      if (pathname === "/api/paideuo/v2/goal-assessments/preview") {
        const { goal } = route.request().postDataJSON();
        assert.equal(goal.version, 2);
        return route.fulfill({ json: { ...goalAssessment(goal), version: 0 } });
      }
      if (pathname === "/api/paideuo/v2/goal-assessments/save") {
        const body = route.request().postDataJSON();
        assessmentWrites.push(body);
        assert.equal(body.expectedEvidenceHash, "c".repeat(64));
        assert.equal(body.goal.version, 2);
        const receipt = {
          key: body.goal.key,
          version: 1,
          contentHash: "d".repeat(64),
          operationId: body.operationId,
          payload: {
            ...goalAssessment(body.goal),
            interpretation: body.interpretation,
            attestation: body.attestation,
            reviewReferences: body.reviewReferences,
          },
        };
        assessments.push({ key: receipt.key, latest: receipt, versions: [receipt] });
        return route.fulfill({ json: receipt });
      }

      if (pathname === "/api/paideuo/v2/planning-workspace/save") {
        const req = route.request().postDataJSON();
        writes.push(req);
        const existing = library[req.kind].find((c) => c.key === req.key);
        assert.equal(req.expectedVersion, existing?.latest.version ?? 0);
        assert.ok(req.operationId);
        const version = {
          ...req,
          version: req.expectedVersion + 1,
          contentHash: (req.expectedVersion ? "b" : "a").repeat(64),
        };
        if (existing) {
          existing.versions.push(version);
          existing.latest = version;
        } else library[req.kind].push({ key: req.key, latest: version, versions: [version] });
        return route.fulfill({ json: version });
      }
      if (pathname === "/api/paideuo/v1/performance-measurements/definitions")
        return route.fulfill({ json: { definitions: [], schemaVersion: 1 } });
      return route.fulfill({ status: 404, json: {} });
    },
  );
  await page.goto(origin + "/annual-plan?year=2027");
  const season = page.getByRole("region", { name: "Season timeline", exact: true });
  await season
    .getByRole("button", { name: /Winter foundation/ })
    .first()
    .waitFor();
  const trainingDetail = page.getByRole("button", { name: "Show training detail", exact: true });
  assert.equal(await trainingDetail.getAttribute("aria-expanded"), "false");
  assert.equal(
    await page.getByRole("heading", { name: "Planned structure", exact: true }).count(),
    0,
  );
  await trainingDetail.click();
  await page.getByRole("heading", { name: "Planned structure", exact: true }).waitFor();
  await page.getByRole("button", { name: "Hide training detail", exact: true }).click();
  await page.getByRole("button", { name: "+ Add goal", exact: true }).first().click();
  let dialog = page.getByRole("dialog", { name: "Add season objective" });
  await dialog.getByLabel("Goal name").fill("Three V7 benchmarks");
  await dialog.getByLabel("Target", { exact: true }).fill("Send three V7s at the benchmark gym");
  await dialog.getByLabel("Target date").fill("2027-11-06");
  await dialog.getByLabel("Evidence / success criteria").fill("Record the sends");
  await dialog.getByRole("button", { name: "Save goal" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(writes[0].kind, "trainingGoal");
  assert.equal(writes[0].expectedVersion, 0);
  assert.equal(writes[0].payload.target.description, "Send three V7s at the benchmark gym");
  await season
    .getByRole("button", { name: /Three V7 benchmarks/ })
    .first()
    .waitFor();
  await season.getByRole("button", { name: "+ Add season entry" }).click();
  dialog = page.getByRole("dialog", { name: "Add season entry" });
  await dialog.getByLabel("Name", { exact: true }).fill("Autumn performance");
  await dialog.getByLabel("Start date").fill("2027-09-01");
  await dialog.getByLabel("End date").fill("2027-11-30");
  await dialog.getByLabel("Linked program (optional)").selectOption(programId);
  await dialog.getByLabel("Attach objective").selectOption(writes[0].key);
  await dialog.getByRole("button", { name: "Save entry" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(writes[1].kind, "seasonPlanEntry");
  assert.equal(writes[1].payload.status, "tentative");
  assert.equal(writes[1].payload.programId, programId);
  assert.deepEqual(writes[1].payload.goalReferences, [
    { key: writes[0].key, version: 1, contentHash: "a".repeat(64) },
  ]);
  const objectives = page.getByRole("region", { name: "Season objectives" });
  await objectives.getByRole("button", { name: "Edit ›" }).click();
  dialog = page.getByRole("dialog", { name: "Edit season objective" });
  await dialog.getByLabel("Goal name").fill("Four V7 benchmarks");
  await dialog.getByRole("button", { name: "Save goal" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(writes[2].expectedVersion, 1);
  assert.equal(writes[2].key, writes[0].key);
  assert.equal(library.seasonPlanEntry[0].latest.payload.goalReferences[0].version, 1);
  const winterProgram = season.getByRole("button", { name: /Winter foundation/ });
  await winterProgram.first().waitFor();
  await page.getByLabel("Timeline zoom").selectOption("quarter-4");
  // Search-parameter navigation commits asynchronously. The November objective
  // is already visible in the full-year view, so waiting for it alone does not
  // establish that the new timeline has rendered.
  await page.waitForURL((url) => url.searchParams.get("quarter") === "4");
  await page.getByRole("button", { name: "Quarter", exact: true, pressed: true }).waitFor();
  await winterProgram.first().waitFor({ state: "detached" });
  assert.equal(await winterProgram.count(), 0);
  await season
    .getByRole("button", { name: /Four V7 benchmarks/ })
    .first()
    .waitFor();
  await page.getByRole("button", { name: "Back to full year" }).click();
  await page.waitForURL((url) => !url.searchParams.has("quarter"));
  await winterProgram.first().waitFor();
  assert.equal(writes.length, 3);
  await objectives.getByRole("button", { name: /Four V7 benchmarks/ }).click();
  const selection = page.getByRole("region", { name: "Season selection", exact: true });
  await selection.getByRole("heading", { name: "Four V7 benchmarks" }).waitFor();
  await page.setViewportSize({ width: 390, height: 900 });
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  );
  await selection.getByRole("button", { name: "Assess goal", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Assess training goal" });
  await dialog.getByRole("button", { name: "Preview goal evidence" }).click();
  await dialog
    .getByLabel("Assessment interpretation")
    .fill("Three of the four sends are documented");
  const saveAssessment = dialog.getByRole("button", { name: "Save assessment" });
  assert.equal(await saveAssessment.isEnabled(), false);
  await dialog.getByLabel("Manual attestation").selectOption("uncertain");
  await saveAssessment.click();
  await dialog.getByText("Saved interpretation", { exact: true }).waitFor();
  assert.equal(assessmentWrites.length, 1);
  assert.equal(assessmentWrites[0].attestation, "uncertain");
  assert.equal(writes.length, 3, "assessment must not edit the declared goal");
});

test("period review pins evidence and resolves a structural decision only after explicit confirmation", async (t) => {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    timezoneId: "UTC",
    colorScheme: "dark",
  });
  t.after(() => page.close());
  page.setDefaultTimeout(15000);
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(
    (auth) => localStorage.setItem("pocketbase_auth", JSON.stringify(auth)),
    auth,
  );
  const id = "native-review-program";
  const root = "/api/paideuo/programs/" + id;
  const digest = "a".repeat(64),
    evidenceHash = "b".repeat(64),
    previewHash = "c".repeat(64);
  const program = {
    id,
    name: "Review program",
    description: "",
    objective: "",
    status: "active",
    scheduled: false,
    blockCount: 0,
    weekCount: 0,
    blocks: [],
    schedule: null,
    pendingScheduleChanges: false,
    nativeRuntime: true,
  };
  const model = {
    modelVersion: 2,
    programKey: id,
    timezone: "UTC",
    cycles: [
      {
        key: "phase-def",
        kind: "meso",
        durationDays: 31,
        objectives: ["Project Specificity and Performance"],
      },
      { key: "cycle-def", kind: "micro", durationDays: 1, parentKey: "phase-def" },
    ],
    instances: [
      {
        key: "phase-1",
        cycleKey: "phase-def",
        ordinal: 1,
        startRelativeDay: 1,
        endRelativeDayExclusive: 32,
      },
      {
        key: "cycle-1",
        cycleKey: "cycle-def",
        parentKey: "phase-1",
        ordinal: 1,
        startRelativeDay: 16,
        endRelativeDayExclusive: 17,
      },
    ],
    relativeDays: [],
    tracks: [],
    contributions: [],
  };
  const disabled = {
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
  };
  const item = {
    ...disabled,
    schemaVersion: 2,
    kind: "v2_published_execution",
    programId: id,
    state: "published",
    executionId: "future-execution",
    stagingId: "future-stage",
    logicalKey: "future-logical",
    hostIdentity: "future-host",
    plannedLocalDate: "2026-12-16",
    timezone: "UTC",
    revision: 1,
    members: [
      {
        contributionIdentity: "future-contribution",
        componentKey: "member",
        trackKey: "strength",
        sourceRuleKey: "rule",
        recurrenceOrdinal: 1,
        prescriptionVersion: 1,
        order: 0,
        required: true,
        prescriptionSnapshot: { title: "Strength", sessionType: "strength" },
      },
    ],
  };
  const anchor = {
    programId: id,
    startLocalDate: "2026-12-01",
    endLocalDate: "2026-12-31",
    timezone: "UTC",
    revision: 1,
  };
  const draft = {
    draftId: "review-draft",
    draftHash: "d".repeat(64),
    expectedAuthorityBasis: digest,
    expectedPublicationVersion: 1,
    effectiveLocalDate: "2026-12-16",
    model,
  };
  const period = {
    key: "period:" + digest,
    selector: { kind: "calendarWeek", weekStart: "2026-12-07" },
    label: "Week of 2026-12-07",
    window: { start: "2026-12-07", end: "2026-12-13" },
  };
  const proof = {
    programId: id,
    period,
    asOfLocalDate: date,
    publicationVersion: 1,
    selectionId: "selection",
    authorityBasis: digest,
    sessions: [
      {
        id: "v2-history:past-execution",
        date: "2026-12-12",
        revision: "historical-record-hash",
        status: "completed",
        evidenceHash,
      },
    ],
    checkIns: [{ id: "recovery-record", date: "2026-12-12", evidenceHash }],
    progression: [],
  };
  const changes = [
    {
      kind: "move",
      identity: "future-contribution",
      before: { plannedLocalDate: "2026-12-16" },
      after: { plannedLocalDate: "2026-12-17" },
    },
  ];
  const preview = {
    period,
    evidence: proof,
    evidenceHash,
    total: {
      compliance: {
        required: { scheduled: 8, completed: 6, skipped: 1 },
        actualMinutes: 120,
        plannedMinutes: 180,
        measuredCompletions: 3,
        specifiedDurations: 8,
      },
      recovery: { sleepHours: { mean: null, count: 0 } },
    },
    protectedRestDays: 2,
    trackEvidence: {
      tracks: [
        {
          trackKey: "strength",
          name: "Strength",
          contributions: 8,
          contributionsInCompletedSessions: 6,
          recordedComponents: 4,
          timedActiveMs: null,
        },
      ],
      measuredSessions: 0,
      unknownSessions: 6,
      attributedActiveMs: null,
      unattributedActiveMs: null,
    },
  };
  const workspace = {
    programId: id,
    publicationVersion: 1,
    authorityBasis: digest,
    periods: [period],
    reviews: [],
    decisions: [],
  };
  const writes = [];
  const rules = [];
  const ruleWrites = [];
  const ref = ({ key, version, contentHash }) => ({ key, version, contentHash });
  const append = (chains, key, body, payload) => {
    const receipt = {
      key,
      version: body.expectedVersion + 1,
      operationId: body.operationId,
      contentHash: "f".repeat(64),
      payload,
    };
    const chain = chains.find((c) => c.key === key);
    if (chain) {
      chain.latest = receipt;
      chain.versions.push(receipt);
    } else chains.push({ key, latest: receipt, versions: [receipt] });
    return receipt;
  };
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.endsWith("/auth-refresh")) return route.fulfill({ json: auth });
      if (pathname === "/api/paideuo/v2/planning-workspace")
        return route.fulfill({
          json: { progressionRule: rules, trainingGoal: [], seasonPlanEntry: [] },
        });
      if (pathname === "/api/paideuo/exercises")
        return route.fulfill({
          json: [{ id: "exercise1234567", name: "Pull-up", isLoaded: true }],
        });
      if (pathname === "/api/paideuo/v2/planning-workspace/save") {
        const req = route.request().postDataJSON();
        ruleWrites.push(req);
        return route.fulfill({ json: append(rules, req.key, req, req.payload) });
      }
      if (pathname === "/api/paideuo/programs") return route.fulfill({ json: [program] });
      if (pathname === root) return route.fulfill({ json: program });
      if (pathname === root + "/v2/runtime")
        return route.fulfill({
          json: {
            programId: id,
            enabled: true,
            authorityVersion: workspace.publicationVersion,
            basisHash: digest,
            completedExecutionIds: [],
          },
        });
      if (pathname === root + "/v2/published-executions")
        return route.fulfill({
          json: {
            ...disabled,
            schemaVersion: 2,
            kind: "v2_published_execution_collection",
            programId: id,
            items: [item],
            seals: [{ executionId: item.executionId, snapshotHash: digest }],
          },
        });
      if (pathname === root + "/v2/published-workspace")
        return route.fulfill({
          json: {
            kind: "published_program_workspace",
            programId: id,
            anchor,
            cycles: [
              {
                key: "cycle-1",
                phaseKey: "phase-1",
                phaseName: "Project Specificity and Performance",
                startLocalDate: item.plannedLocalDate,
                endLocalDate: item.plannedLocalDate,
                days: [{ date: item.plannedLocalDate, kind: "training", protectedRest: false }],
                assignments: [
                  {
                    executionId: item.executionId,
                    contributionIdentity: item.members[0].contributionIdentity,
                    trackKey: "strength",
                    trackName: "Strength",
                    date: item.plannedLocalDate,
                  },
                ],
              },
            ],
          },
        });
      if (pathname === root + "/v2/structural-revision")
        return route.fulfill({
          json: {
            model,
            anchor,
            authorityBasis: digest,
            publicationVersion: workspace.publicationVersion,
            drafts: [
              draft,
              {
                ...draft,
                draftId: "historical-draft",
                expectedPublicationVersion: 0,
                effectiveLocalDate: "2026-12-01",
              },
            ],
          },
        });
      if (pathname === root + "/v2/revisions") return route.fulfill({ json: [] });
      if (pathname === root + "/v2/period-reviews") return route.fulfill({ json: workspace });
      if (pathname === root + "/v2/period-reviews/preview")
        return route.fulfill({
          json: { ...preview, version: workspace.reviews[0]?.latest.version ?? 0 },
        });
      if (pathname === root + "/v2/period-reviews/save") {
        const body = route.request().postDataJSON();
        writes.push({ action: "review", body });
        assert.equal(body.expectedEvidenceHash, evidenceHash);
        assert.deepEqual(body.period, period.selector);
        return route.fulfill({
          json: append(workspace.reviews, period.key, body, {
            programId: id,
            period,
            evidence: proof,
            evidenceHash,
            notes: body.notes,
          }),
        });
      }
      if (pathname === root + "/v2/structural-revision/preview") {
        assert.equal(route.request().postDataJSON().draftId, draft.draftId);
        return route.fulfill({
          json: {
            draftId: draft.draftId,
            ready: true,
            commitEnabled: true,
            requiresExplicitConfirmation: true,
            publicationVersion: 1,
            proposedPublicationVersion: 2,
            previewId: "structure-preview:" + previewHash,
            previewHash,
            changes,
            conflicts: [],
            anchor,
          },
        });
      }
      if (pathname === root + "/v2/review-decisions/propose") {
        const body = route.request().postDataJSON();
        writes.push({ action: "propose", body });
        assert.deepEqual(body.review, ref(workspace.reviews[0].latest));
        assert.deepEqual(body.proposal, { kind: "structural", draftId: draft.draftId });
        return route.fulfill({
          json: append(workspace.decisions, body.key, body, {
            programId: id,
            review: body.review,
            evidenceHash,
            interpretation: body.interpretation,
            proposal: body.proposal,
            scope: ["cycle", "program"],
            progressionRule: null,
            status: "proposed",
            previewId: "structure-preview:" + previewHash,
            previewHash,
            publicationVersion: 1,
            authorityBasis: digest,
            changes,
            resultingRevision: null,
          }),
        });
      }
      if (pathname === root + "/v2/review-decisions/apply") {
        const body = route.request().postDataJSON();
        writes.push({ action: "apply", body });
        assert.equal(body.confirm, true);
        assert.deepEqual(body.decision, ref(workspace.decisions[0].latest));
        const payload = {
          ...workspace.decisions[0].latest.payload,
          status: "applied",
          resultingRevision: {
            status: "committed",
            publicationVersion: 2,
            revisionReceiptId: "receipt",
          },
        };
        workspace.publicationVersion = 2;
        return route.fulfill({ json: append(workspace.decisions, body.key, body, payload) });
      }
      if (pathname.endsWith("/commit") || pathname.endsWith("/commit-successor")) {
        writes.push({ action: "unexpected-direct-commit" });
        return route.fulfill({ status: 500, json: {} });
      }
      return route.fulfill({ status: 404, json: {} });
    },
  );
  // Exercise the canonical matrix (which uses clickable phase headings)
  // at the width where the old fixed-height phase button overflowed.
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(origin + "/programs/" + id);
  const nativeMatrix = page.getByRole("table", { name: "Program matrix" });
  await nativeMatrix
    .getByRole("button", { name: "Project Specificity and Performance", exact: true })
    .waitFor();
  await verifyPublishedMatrixHeader(nativeMatrix);
  const tabs = page.getByRole("group", { name: "Authoring views" });
  const actions = page.getByRole("button", { name: "Program actions", exact: true });
  const chooseAction = async (name) => {
    await actions.click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  assert.equal(await tabs.count(), 1);
  assert.equal(await tabs.getByRole("button").count(), 4);
  assert.equal(
    await tabs.getByRole("button", { name: "Program", exact: true }).getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(await page.getByRole("button", { name: "Edit schedule", exact: true }).count(), 1);
  assert.equal(await page.getByText("CURRENT CYCLE", { exact: true }).count(), 0);
  assert.equal(await page.getByRole("region", { name: "Linked training goals" }).count(), 0);
  assert.equal(
    await page.getByRole("button", { name: "Program settings", exact: true }).count(),
    0,
  );
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));

  // The new navigation keeps the matrix authoritative and opens secondary tools on demand.
  await tabs.getByRole("button", { name: "Microcycle", exact: true }).click();
  await page.getByRole("table", { name: "Published microcycle day grid" }).waitFor();
  assert.equal(await tabs.count(), 1);
  await page.getByRole("button", { name: "Edit schedule", exact: true }).click();
  let workspaceDialog = page.getByRole("dialog", { name: "Revise active program" });
  await workspaceDialog.waitFor();
  await workspaceDialog.getByRole("button", { name: "Close", exact: true }).click();
  await workspaceDialog.waitFor({ state: "hidden" });
  await chooseAction("Publication history");
  workspaceDialog = page.getByRole("dialog", { name: "Publication history" });
  await workspaceDialog.waitFor();
  await workspaceDialog.getByRole("button", { name: "Close", exact: true }).click();
  await workspaceDialog.waitFor({ state: "hidden" });
  await page.getByRole("table", { name: "Published microcycle day grid" }).waitFor();
  await chooseAction("Linked goals");
  workspaceDialog = page.getByRole("dialog", { name: "Linked goals" });
  await workspaceDialog.getByText("No objectives linked to this scope.").waitFor();
  await workspaceDialog.getByRole("button", { name: "Close", exact: true }).click();
  await workspaceDialog.waitFor({ state: "hidden" });
  await chooseAction("Program settings");
  workspaceDialog = page.getByRole("dialog", { name: "Program settings" });
  await workspaceDialog.getByRole("button", { name: "Complete program", exact: true }).waitFor();
  await workspaceDialog.getByRole("button", { name: "Close program settings" }).click();
  await workspaceDialog.waitFor({ state: "hidden" });

  await chooseAction("Working drafts");
  workspaceDialog = page.getByRole("dialog", { name: "Working drafts" });
  await workspaceDialog.getByText("Available", { exact: true }).waitFor();
  assert.equal(await workspaceDialog.getByRole("button", { name: "Resume draft" }).count(), 1);
  assert.equal(
    await workspaceDialog.getByRole("button", { name: "Inspect", exact: true }).count(),
    1,
  );
  assert.equal(await workspaceDialog.getByText("historical-draft", { exact: true }).count(), 0);
  await workspaceDialog.getByRole("button", { name: "Inspect", exact: true }).click();
  await workspaceDialog.waitFor({ state: "hidden" });
  await page.getByText("Historical draft · Read only", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Edit schedule" }).count(), 0);
  await actions.click();
  assert.equal(
    await page.getByRole("menuitem", { name: "Edit draft copy", exact: true }).count(),
    0,
  );
  await page.getByRole("menuitem", { name: "Open published plan", exact: true }).click();
  await nativeMatrix.waitFor();
  await chooseAction("Working drafts");
  workspaceDialog = page.getByRole("dialog", { name: "Working drafts" });
  await workspaceDialog.getByRole("button", { name: "Resume draft" }).click();
  await workspaceDialog.waitFor({ state: "hidden" });
  await page.getByText("Working draft", { exact: true }).waitFor();
  await page.getByRole("navigation", { name: "Draft editor views" }).waitFor();
  assert.equal(await tabs.count(), 0, "the draft graph owns its navigation");
  // Legacy home and drafts URLs remain usable; no write from opening any of these surfaces.
  await page.goto(origin + "/programs/" + id + "?view=home");
  await nativeMatrix.waitFor();
  await page.goto(origin + "/programs/" + id + "?view=drafts");
  workspaceDialog = page.getByRole("dialog", { name: "Working drafts" });
  await workspaceDialog.waitFor();
  await workspaceDialog.getByRole("button", { name: "Close", exact: true }).click();
  await workspaceDialog.waitFor({ state: "hidden" });
  await nativeMatrix.waitFor();
  assert.equal(writes.length, 0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await tabs.getByRole("button", { name: "Reviews", exact: true }).click();
  await page.getByText("6/8", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("What worked", { exact: true }).count(), 0);
  await page.getByRole("button", { name: "Review execution evidence", exact: true }).click();
  let evidenceDrawer = page.getByRole("dialog", { name: "Execution evidence", exact: true });
  await evidenceDrawer.waitFor();
  assert.equal(
    await evidenceDrawer
      .getByRole("link", { name: "Open session evidence", exact: true })
      .getAttribute("href"),
    "/schedule?view=week&date=2026-12-12&session=v2-history%3Apast-execution",
  );
  await evidenceDrawer.getByText("Completed · Recorded revision", { exact: true }).waitFor();
  await evidenceDrawer.getByRole("button", { name: /Recovery check-ins/ }).click();
  await evidenceDrawer.getByText("Record recovery-record", { exact: true }).waitFor();
  await evidenceDrawer.getByText(/Sleep hours: Not measured/i).waitFor();
  await evidenceDrawer.getByRole("button", { name: "Done", exact: true }).click();
  await evidenceDrawer.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Edit notes", exact: true }).click();
  const notesDialog = page.getByRole("dialog", { name: "Review notes", exact: true });
  await notesDialog.getByLabel("What worked", { exact: true }).fill("Discarded note");
  await notesDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Edit notes", exact: true }).click();
  assert.equal(await notesDialog.getByLabel("What worked", { exact: true }).inputValue(), "");
  await notesDialog.getByLabel("What worked", { exact: true }).fill("Consistent strength work");
  await notesDialog.getByRole("button", { name: "Done", exact: true }).click();
  assert.equal(writes.length, 0);
  await page.getByRole("button", { name: "Save period review" }).click();
  await page.getByText("Saved review v1", { exact: true }).waitFor();
  assert.equal(writes.length, 1);
  await page.getByLabel("Saved review history", { exact: true }).selectOption("1");
  await page
    .getByText("Historical snapshot — not today's plan or measurements.", { exact: true })
    .waitFor();
  assert.equal(await page.getByText("6/8", { exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Create revision", exact: true }).count(), 0);
  await page.getByRole("button", { name: "Read all notes", exact: true }).click();
  await notesDialog.getByText("Consistent strength work", { exact: true }).waitFor();
  assert.equal(await notesDialog.getByRole("textbox").count(), 0);
  await notesDialog.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByLabel("Saved review history", { exact: true }).selectOption("");
  await page.getByRole("button", { name: "Create revision", exact: true }).click();
  let dialog = page.getByRole("dialog", { name: "Create a targeted revision" });
  await dialog.getByLabel("Reason for change").fill("Move future strength session");
  await dialog.getByLabel("Revision type").selectOption("structural");
  await dialog.getByLabel("Working draft").selectOption(draft.draftId);
  await dialog.getByRole("button", { name: "Preview draft changes" }).click();
  await dialog.getByRole("button", { name: "Save proposed decision" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(
    writes.map((w) => w.action),
    ["review", "propose"],
  );
  await page.getByRole("button", { name: "Inspect decision" }).click();
  dialog = page.getByRole("dialog", { name: "Revision review" });
  const apply = dialog.getByRole("button", { name: "Confirm and publish revision" });
  await apply.waitFor();
  assert.equal(await apply.isEnabled(), false);
  await dialog.getByText("Confirm publication of these exact changes", { exact: true }).click();
  await apply.click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(
    writes.map((w) => w.action),
    ["review", "propose", "apply"],
  );

  await chooseAction("Progression criteria");
  await page.getByRole("button", { name: "Add progression rule" }).click();
  dialog = page.getByRole("dialog", { name: "New progression criterion" });
  await dialog.getByLabel("Rule name").fill("Pull-up progression");
  await dialog.getByLabel("Exercise", { exact: true }).selectOption("exercise1234567");
  await dialog.getByLabel("Component metric").selectOption("maxSetLoad");
  await dialog.getByLabel("Threshold").fill("20");
  await dialog.getByLabel("Minimum samples").fill("2");
  await dialog.getByLabel("Recommendation description").fill("Increase next source prescription");
  await dialog.getByLabel("Change scope").selectOption("source-prescription");
  await dialog.getByRole("button", { name: "Save rule" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(ruleWrites.length, 1);
  assert.equal(ruleWrites[0].kind, "progressionRule");
  assert.deepEqual(ruleWrites[0].payload.metric, {
    kind: "component",
    exerciseId: "exercise1234567",
    field: "maxSetLoad",
    unit: "kg",
  });
  assert.equal(ruleWrites[0].payload.criterion.minimumSamples, 2);
  assert.equal(ruleWrites[0].payload.recommendation.scope, "source-prescription");

  // Completed programs retain all read paths and cannot reopen structural or schedule authoring.
  program.status = "completed";
  await page.goto(origin + "/programs/" + id + "?view=copy");
  await nativeMatrix.waitFor();
  await page.getByText(/This version is not editable/).waitFor();
  await page.getByText("Completed · Published v2", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Edit schedule", exact: true }).count(), 0);
  await actions.click();
  assert.equal(
    await page.getByRole("menuitem", { name: "Edit structure (draft copy)", exact: true }).count(),
    0,
  );
  await page.getByRole("menuitem", { name: "Working drafts", exact: true }).click();
  workspaceDialog = page.getByRole("dialog", { name: "Working drafts" });
  await workspaceDialog.getByRole("button", { name: "Inspect", exact: true }).first().waitFor();
  assert.equal(await workspaceDialog.getByRole("button", { name: "Resume draft" }).count(), 0);
  assert.equal(await workspaceDialog.getByRole("button", { name: "Create draft copy" }).count(), 0);
  await workspaceDialog.getByRole("button", { name: "Close", exact: true }).click();
  await workspaceDialog.waitFor({ state: "hidden" });
  await chooseAction("Publication history");
  workspaceDialog = page.getByRole("dialog", { name: "Publication history" });
  await workspaceDialog.waitFor();
  assert.equal(await workspaceDialog.getByRole("button", { name: "Back to revision" }).count(), 0);
  await workspaceDialog.getByRole("button", { name: "Close", exact: true }).click();
  await workspaceDialog.waitFor({ state: "hidden" });
  await tabs.getByRole("button", { name: "Reviews", exact: true }).click();
  await page.getByText("Saved review v1", { exact: true }).waitFor();
  assert.deepEqual(
    writes.map((w) => w.action),
    ["review", "propose", "apply"],
  );
});
