/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const Module = require("node:module");
const fs = require("node:fs");
const path = require("node:path");

const fixture = () => {
  const owner = "athlete";
  const records = new Map();
  const row = (id, fields) => ({
    id,
    fields,
    getString: (key) => {
      const value = fields[key];
      return value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
    },
    getBool: (key) => fields[key] === true,
    expandedOne: () => null,
  });
  const sessions = [];
  const completions = [];
  const results = [];
  // A week of two sessions/day with ordinary multi-component training
  // prescriptions. Include actuals, optional sessions, AM/PM and a rest day.
  for (let i = 0; i < 14; i++) {
    const scheduled = "2027-01-" + String(4 + Math.floor(i / 2)).padStart(2, "0");
    const id = "workout-" + i;
    const rest = i === 12;
    const prescription = {
      title: rest ? "Rest" : "Strength and mobility " + i,
      sessionType: rest ? "rest" : "strength",
      description: "Session focus: controlled repetitions and full range of motion.",
      notes: "Record the actual load and allow recovery between sets.",
      plannedDurationMin: rest ? null : 60,
      plannedDurationMax: rest ? null : 75,
      plannedRpeMin: rest ? null : 6,
      plannedRpeMax: rest ? null : 8,
      plannedIntensity: rest ? null : "moderate",
      optional: i % 3 === 0,
      ...(rest ? { rest: true } : { trainingPeriod: i % 2 === 0 ? "pm" : "am" }),
      components: rest
        ? []
        : Array.from({ length: 8 }, (_, n) => ({
            key: "movement-" + n,
            name: "Exercise " + n,
            instructions:
              "Use a controlled eccentric, pause at the end of range, and maintain technique. Rest between sets.",
            durationMin: 5,
            classification: "strength",
            targets: { sets: 3, reps: "8" },
          })),
    };
    const completed = !rest && i < 4;
    sessions.push(
      row(id, {
        owner,
        scheduled_date: scheduled,
        original_date: scheduled,
        timezone: "UTC",
        status: rest ? "rest" : completed ? "completed" : "planned",
        prescription_snapshot: prescription,
      }),
    );
    if (completed) {
      completions.push(
        row("completion-" + i, {
          session: id,
          completed_date: scheduled,
          actual_duration_min: 55,
          session_rpe: 7,
          notes: "Logged completion notes",
        }),
      );
      results.push(
        row("result-" + i, {
          session: id,
          component_key: "movement-0",
          sets_completed: 3,
          reps_completed: "8",
          actual_load: { value: 20, unit: "kg" },
          notes: "Maintained form",
        }),
      );
    }
  }
  sessions.push(row("foreign", { ...sessions[0].fields, owner: "someone-else" }));
  sessions.push(row("deleted", { ...sessions[0].fields, deleted: true }));
  records.set("paideuo_scheduled_sessions", sessions);
  records.set("paideuo_session_completions", completions);
  records.set("paideuo_workout_component_results", results);
  records.set("paideuo_programs", []);
  records.set("paideuo_program_schedules", []);
  const db = {
    findCollectionByNameOrId: (name) => {
      if (!records.has(name)) throw Error("Legacy schema without " + name);
      return { name };
    },
    findRecordsByFilter: (table, _filter, _sort, _limit, _offset, params) =>
      (records.get(table) ?? []).filter((record) => {
        const source = record.fields.session
          ? sessions.find((session) => session.id === record.fields.session)
          : record;
        return (
          source.fields.owner === params.owner &&
          (!params.start || source.fields.scheduled_date >= params.start) &&
          (!params.end || source.fields.scheduled_date <= params.end) &&
          !source.fields.deleted
        );
      }),
    runInTransaction: (fn) => fn(db),
    expandRecords: () => {},
  };
  return { db, owner, sessions };
};

// The hook runtime treats .js as CommonJS; simulate that loader while keeping
// actual backend handlers, presentation, validation and MCP dispatch intact.
const withHooks = async (fn) => {
  const loaded = [];
  const load = (filename) => {
    if (require.cache[filename]) return require.cache[filename].exports;
    const source = new Module(filename, module);
    source.filename = filename;
    source.paths = Module._nodeModulePaths(__dirname);
    source.require = (id) =>
      id.endsWith(".js") && id.startsWith(__dirname) ? load(id) : require(id);
    require.cache[filename] = source;
    loaded.push(filename);
    source._compile(fs.readFileSync(filename, "utf8"), filename);
    return source.exports;
  };
  const routes = new Map();
  global.__hooks = __dirname;
  global.routerAdd = (method, url, handler) => routes.set(method + " " + url, handler);
  global.$apis = { requireAuth: () => null };
  global.$security = { sha256: (value) => createHash("sha256").update(value).digest("hex") };
  global.BadRequestError = class extends Error {
    status = 400;
  };
  global.ApiError = class extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  };
  global.Timezone = class {
    constructor(name) {
      this.name = name;
    }
    string() {
      return this.name;
    }
  };
  global.DateTime = class {
    time() {
      return { in: () => ({ format: () => "2027-01-06" }) };
    }
  };
  try {
    for (const name of [
      "calendar-dates.js",
      "calendar-sessions.js",
      "training-load.js",
      "compliance.js",
      "component-results.js",
      "import-schemas.js",
    ])
      load(path.join(__dirname, name));
    load(path.join(__dirname, "calendar.pb.js"));
    await fn(routes, load(path.join(__dirname, "mcp-tools.js")));
  } finally {
    for (const filename of loaded) delete require.cache[filename];
    for (const name of [
      "__hooks",
      "routerAdd",
      "$apis",
      "$security",
      "Timezone",
      "DateTime",
      "BadRequestError",
      "ApiError",
    ])
      delete global[name];
  }
};

test("compact weekly REST and MCP schedule preserves card facts at a fraction of the detailed report size", async (t) => {
  await withHooks(async (routes, mcp) => {
    const f = fixture();
    const args = { start: "2027-01-04", end: "2027-01-10" };
    const principal = { type: "service", ownerId: f.owner, scopes: new Set(["workouts:read"]) };
    const event = (params, owner = f.owner) => ({
      app: f.db,
      auth: { id: owner },
      request: {
        pathValue: (key) => params[key],
        url: { query: () => ({ get: (key) => params[key] ?? null }) },
      },
      response: { header: () => ({ set: () => {} }) },
      json: (status, value) => ({ status, value }),
    });
    const rest = (route, params, owner) => routes.get("GET " + route)(event(params, owner)).value;
    const route = "/api/paideuo/calendar";
    const full = rest(route, { ...args, summary: "true" });
    const overview = rest(route + "/overview", args);
    assert.equal(full.sessions.length, 14);
    assert.equal(overview.sessions.length, 14);
    assert.deepEqual(overview.summary, full.summary);
    assert.deepEqual(overview.trainingWeeks, full.trainingWeeks);
    assert.deepEqual(overview, mcp.callTool(event(args), principal, "get_schedule_overview", args));
    assert.equal(overview.sessions[0].trainingPeriod, "am");
    assert.equal(overview.sessions[1].trainingPeriod, "pm");
    assert.equal(overview.sessions.at(-1).status, "rest");
    assert.equal(overview.cycles.length, 0);
    assert.equal(overview.restDays.length, 0);
    assert.equal(overview.unactivated, false);
    for (const card of overview.sessions) {
      const detailed = full.sessions.find((session) => session.id === card.id);
      assert.equal(card.title, detailed.prescription.title);
      assert.equal(card.revision, detailed.revision);
      assert.equal(card.status, detailed.status);
      assert.equal(card.actualDurationMin, detailed.completion?.actualDurationMin ?? null);
      assert.equal(card.plannedDurationMax, detailed.prescription.plannedDurationMax ?? null);
      assert.equal(card.measurementState, detailed.measurementCompleteness.state);
      for (const omitted of [
        "prescription",
        "componentResults",
        "completion",
        "executionEnabled",
        "basisHash",
      ])
        assert.equal(Object.hasOwn(card, omitted), false);
    }
    const fullBytes = Buffer.byteLength(JSON.stringify(full));
    const compactBytes = Buffer.byteLength(JSON.stringify(overview));
    assert.ok(compactBytes <= fullBytes * 0.4, `${compactBytes} / ${fullBytes} bytes`);
    t.diagnostic(`overview ${compactBytes} vs detailed ${fullBytes} bytes`);

    const card = overview.sessions[0];
    const detail = { id: card.id, date: card.scheduledDate };
    const detailRoute = route + "/sessions/{id}";
    const expected = full.sessions.find((session) => session.id === card.id);
    assert.deepEqual(rest(detailRoute, detail), expected);
    assert.deepEqual(
      mcp.callTool(event(detail), principal, "get_schedule_session", detail),
      expected,
    );
    assert.throws(() => rest(detailRoute, { ...detail, date: "2027-01-05" }), { status: 404 });
    assert.throws(() => rest(detailRoute, { ...detail, id: "foreign" }), { status: 404 });
    assert.throws(() => rest(detailRoute, detail, "someone-else"), { status: 404 });
    assert.throws(() => rest(route + "/overview", { ...args, end: "2027-02-15" }), { status: 400 });
    assert.throws(() => rest(route + "/overview", { ...args, start: "2027-02-30" }), {
      status: 400,
    });
    assert.throws(
      () =>
        mcp.callTool(
          event(args),
          { ...principal, scopes: new Set() },
          "get_schedule_overview",
          args,
        ),
      { status: 403 },
    );
    assert.throws(
      () =>
        mcp.callTool(
          event(detail),
          { ...principal, scopes: new Set() },
          "get_schedule_session",
          detail,
        ),
      { status: 403 },
    );

    // Both response contracts are checked by the actual OpenAPI validator.
    const { assertResponse } = await import("../../../packages/contracts/validate-response.mjs");
    assertResponse(route + "/overview", "GET", 200, overview);
    assertResponse(detailRoute, "GET", 200, expected);
  });
});

test("REST and MCP order title-only AM, Midday and PM without rewriting prescriptions", async () => {
  await withHooks(async (routes, mcp) => {
    const f = fixture();
    const date = "2027-01-04";
    const titles = [
      ["PM · Bike starts", undefined],
      ["Midday · Mobility", undefined],
      ["AM · Tension block", undefined],
      ["AM · Explicit midday wins", "midday"],
      ["AM · Activation / PM · Strength", undefined],
      ["Midday mobility without delimiter", undefined],
    ];
    for (const [index, [title, period]] of titles.entries()) {
      const fields = f.sessions[index].fields;
      fields.scheduled_date = date;
      fields.original_date = date;
      fields.prescription_snapshot.title = title;
      if (period === undefined) delete fields.prescription_snapshot.trainingPeriod;
      else fields.prescription_snapshot.trainingPeriod = period;
    }
    const principal = { type: "service", ownerId: f.owner, scopes: new Set(["workouts:read"]) };
    const args = { start: date, end: date };
    const event = (params) => ({
      app: f.db,
      auth: { id: f.owner },
      request: {
        pathValue: (key) => params[key],
        url: { query: () => ({ get: (key) => params[key] ?? null }) },
      },
      response: { header: () => ({ set: () => {} }) },
      json: (status, value) => ({ status, value }),
    });
    const route = "/api/paideuo/calendar/overview";
    const overview = routes.get("GET " + route)(event(args)).value;
    assert.deepEqual(overview, mcp.callTool(event(args), principal, "get_schedule_overview", args));
    assert.deepEqual(
      overview.sessions.map((card) => [card.id, card.trainingPeriod]),
      [
        ["workout-2", "am"],
        ["workout-1", "midday"],
        ["workout-3", "midday"],
        ["workout-0", "pm"],
        ["workout-4", null],
        ["workout-5", null],
      ],
    );
    const full = mcp.callTool(event({ id: "workout-1", date }), principal, "get_schedule_session", {
      id: "workout-1",
      date,
    });
    assert.equal(full.prescription.trainingPeriod, undefined);
    assert.equal(f.sessions[1].fields.prescription_snapshot.trainingPeriod, undefined);
    const { assertResponse } = await import("../../../packages/contracts/validate-response.mjs");
    assertResponse(route, "GET", 200, overview);
  });
});
