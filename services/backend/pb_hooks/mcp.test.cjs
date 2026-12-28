/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

global.__hooks = __dirname;
global.BadRequestError = class BadRequestError extends Error {};
global.ApiError = class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
global.NotFoundError = class NotFoundError extends Error {};
global.$security = {
  sha256: (input) => `hash_${Buffer.from(input).toString("base64").slice(0, 8)}`,
  randomString: (length) => Buffer.alloc(length / 2).toString("hex"),
};
global.Record = class Record {
  constructor(collection, data = {}) {
    this.id = data.id || `rec_${$security.randomString(16)}`;
    this.collection = typeof collection === "string" ? collection : (collection?.name ?? "");
    this.data = { ...data };
  }
  set(key, value) {
    this.data[key] = value;
  }
  get(key) {
    return this.data[key];
  }
  getString(key) {
    const value = this.data[key];
    return key === "prescription_snapshot" && value && typeof value === "object"
      ? JSON.stringify(value)
      : (value ?? "");
  }
  getInt(key) {
    return parseInt(this.data[key] || "0", 10);
  }
  getBool(key) {
    return Boolean(this.data[key]);
  }
};

const credentials = {
  requiredScopesForImportKind: () => ["imports:commit"],
  servicePrincipalFromEvent: () => ({
    type: "service",
    ownerId: "owner",
    scopes: new Set(["programs:read", "metrics:read", "workouts:read", "workouts:write"]),
  }),
  importPrincipalFromEvent: () => ({
    type: "user",
    ownerId: "owner",
    scopes: new Set(),
  }),
};
const imports = {
  preview: () => ({ status: 200, value: { previewToken: "preview", items: [] } }),
  commit: () => ({ status: 200, value: { committed: true } }),
  domainBatch: () => ({ status: 200, value: { created: 1, updated: 0, skipped: 0, error: 0 } }),
};

const filename = path.join(__dirname, "mcp-tools.js");
const source = new Module(filename);
source.filename = filename;
source.paths = Module._nodeModulePaths(__dirname);
source.require = (id) => {
  if (id === path.join(__hooks, "nutrition-adapters.cjs")) {
    const { publishedOperations, mcpContract } = require("./nutrition-contracts.cjs");
    return {
      publishedMcpOperations: new Map(
        publishedOperations.map((operation) => {
          const contract = mcpContract(operation);
          return [
            contract.name,
            {
              contract,
              invoke: (_app, principal, input) => ({
                ok: true,
                scope: contract.scope,
                principalType: principal.type,
                input,
              }),
            },
          ];
        }),
      ),
    };
  }
  if (id === path.join(__hooks, "nutrition-contracts.cjs")) return require(id);
  if (id === path.join(__hooks, "service-credentials.cjs")) return credentials;
  if (id === path.join(__hooks, "imports.js")) return imports;
  if (id === path.join(__hooks, "mcp-program-edits.cjs")) return require(id);
  if (id === path.join(__hooks, "mcp-v2-program.cjs")) return require(id);
  if (id === path.join(__hooks, "mcp-library-images.cjs")) return require(id);
  if (id === path.join(__hooks, "program-model-v2-schedule-clock.cjs")) return require(id);
  if (id === path.join(__hooks, "calendar-dates.js")) {
    return {
      parse: (dateStr) => {
        try {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
          const date = new Date(`${dateStr}T00:00:00Z`);
          return Number.isFinite(date.getTime()) ? date : null;
        } catch {
          return null;
        }
      },
      validTimezone: (tz) => {
        try {
          new Intl.DateTimeFormat("en-US", { timeZone: tz });
          return true;
        } catch {
          return false;
        }
      },
    };
  }
  if (id === path.join(__hooks, "workout-prescriptions.js")) {
    return (prescription) => prescription;
  }
  if (id === path.join(__hooks, "component-execution-store.cjs")) return require(id);
  if (id === path.join(__hooks, "calendar-sessions.js")) {
    return {
      ownerFilter: (prefix = "") =>
        `((${prefix}schedule = '' && ${prefix}owner = {:owner}) || ${prefix}schedule.program.owner = {:owner})`,
      completionCollection: "paideuo_session_completions",
      completionData: (record) =>
        record
          ? {
              completedDate: record.getString("completed_date"),
              actualDurationMin: JSON.parse(record.getString("actual_duration_min") || "null"),
              sessionRpe: JSON.parse(record.getString("session_rpe") || "null"),
              notes: record.getString("notes"),
            }
          : null,
    };
  }
  if (id === path.join(__hooks, "google-health-recordings.js")) {
    const recordings = new Module(id, module);
    recordings._compile(fs.readFileSync(id, "utf8"), id);
    return recordings.exports;
  }
  if (id === "./aerobic-measurements.cjs") return require(id);
  throw new Error(`Unexpected require: ${id}`);
};
source._compile(fs.readFileSync(filename, "utf8"), filename);
const { tools, handle, callTool } = source.exports;

const event = (body) => {
  const records = new Map();
  const mockTx = {
    findRecordsByFilter: (collection, _filter, _sort, _limit, _offset, params) => {
      return Array.from(records.values()).filter(
        (r) =>
          r.collection === collection &&
          !r.getBool("deleted") &&
          (collection !== "paideuo_google_health_recordings" ||
            (r.getString("owner") === params.owner && r.getString("session") === params.session)),
      );
    },
    findCollectionByNameOrId: (name) => ({ name, id: `coll_${name}` }),
    save: (record) => {
      records.set(record.id, record);
    },
    expandRecords: () => {},
    delete: (record) => {
      records.delete(record.id);
    },
  };
  return {
    records,
    app: {
      findRecordsByFilter: (collection, filter, sort, skip, limit, params) =>
        mockTx.findRecordsByFilter(collection, filter, sort, skip, limit, params),
      runInTransaction: (callback) => callback(mockTx),
      findCollectionByNameOrId: (name) => mockTx.findCollectionByNameOrId(name),
    },
    auth: { id: "owner" },
    request: { header: { get: () => "" } },
    requestInfo: () => ({ body }),
    json: (status, value) => ({ status, value }),
  };
};

test("OAuth MCP permits public discovery and requires authorization for tool calls", () => {
  const settings = {
    PAIDEUO_MCP_OAUTH_ORIGIN: "https://paideuo.example.com",
    PAIDEUO_MCP_OAUTH_CLIENT_ID: "test-client",
    PAIDEUO_MCP_OAUTH_CLIENT_SECRET: "abcdefghijklmnopqrstuvwxyz0123456789",
  };
  const oauth = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "mcp-oauth.js"), "utf8"), {
    module: oauth,
    require: (id) => {
      if (id === "./mcp-tools.js") return source.exports;
      if (id === "./oauth-pkce.js") return {};
      throw new Error(`Unexpected require: ${id}`);
    },
    $os: { getenv: (key) => settings[key] ?? "" },
  });
  const request = (method, authorization = "") => {
    const headers = new Map();
    const result = oauth.exports.mcp({
      ...event({ jsonrpc: "2.0", id: 1, method, params: { name: "list_programs" } }),
      auth: null,
      request: { header: { get: () => authorization } },
      response: { header: () => headers },
      noContent: (status) => ({ status }),
    });
    return { ...result, headers };
  };
  assert.equal(request("initialize").status, 200);
  assert.equal(request("notifications/initialized").status, 202);
  const list = request("tools/list");
  assert.equal(list.status, 200);
  assert.equal(list.value.result.tools.length, tools.length);
  assert.ok(list.value.result.tools.every((tool) => tool.securitySchemes[0].type === "oauth2"));
  assert.equal(request("tools/call").status, 401);
  const invalid = request("tools/list", "Bearer invalid");
  assert.equal(invalid.status, 401);
  assert.match(invalid.headers.get("WWW-Authenticate"), /invalid_token/);
});

test("MCP advertises ingestion and direct program editing tools", () => {
  const names = tools.map((tool) => tool.name);
  assert.equal(new Set(names).size, names.length);
  for (const name of [
    "list_programs",
    "get_program",
    "get_v2_program_graph",
    "export_v2_program_draft",
    "export_v2_program_revision_state",
    "export_v2_program_revision_transfer",
    "import_v2_program_revision_transfer",
    "export_v2_canonical_draft",
    "import_v2_canonical_draft",
    "import_v2_program_draft",
    "create_draft",
    "preview_import",
    "commit_import",
    "record_workout",
    "correct_workout_component_executions",
    "submit_check_ins",
    "fetch_metrics",
    "list_workouts",
    "get_workout",
    "get_schedule_overview",
    "get_schedule_session",
    "create_one_off_workout",
    "edit_one_off_workout",
    "delete_one_off_workout",
    "edit_program",
    "preview_program_block_deletion",
    "delete_program_block",
    "get_program_workout",
    "edit_program_workout",
    "edit_session_template",
    "preview_program_calendar_changes",
    "apply_program_calendar_changes",
  ])
    assert.ok(names.includes(name), name);
});

test("read-only service cannot create or commit", () => {
  const principal = credentials.servicePrincipalFromEvent();
  assert.throws(
    () =>
      callTool(event({}), principal, "create_draft", {
        name: "Draft",
        externalId: "draft",
      }),
    /Missing required scope/,
  );
  assert.throws(
    () =>
      callTool(event({}), principal, "commit_import", {
        previewToken: "preview",
        document: { kind: "daily-check-ins" },
      }),
    /Missing required scope/,
  );
});

test("OAuth user principals are not scope-gated on nutrition tools", () => {
  const res = handle(
    event({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "nutrition_foods_create", arguments: { name: "Apple" } },
    }),
  );
  assert.equal(res.status, 200);
  const result = res.value.result;
  assert.equal(result.isError, false);
  assert.equal(result._meta?.["mcp/www_authenticate"], undefined);
  assert.equal(result.structuredContent.principalType, "user");
});

test("nutrition tools receive the caller's principal for downstream scope checks", () => {
  const service = credentials.servicePrincipalFromEvent();
  const res = callTool(event({}), service, "nutrition_foods_list", {});
  assert.equal(res.principalType, "service");
});

test("tools/list and tools/call are JSON-RPC responses", () => {
  const list = handle(event({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
  assert.equal(list.status, 200);
  assert.deepEqual(list.value.result.tools, tools);
});

test("one-off workout CRUD behavior", () => {
  const evt = event({});
  const principal = credentials.servicePrincipalFromEvent();
  const operationId = "12345678-1234-1234-1234-123456789abc";
  const prescription = { title: "Day 1", components: [] };

  const created = callTool(evt, principal, "create_one_off_workout", {
    scheduledDate: "2026-01-10",
    timezone: "UTC",
    prescription,
    operationId,
  });
  assert.equal(evt.records.size, 1);

  const idempotent = callTool(evt, principal, "create_one_off_workout", {
    scheduledDate: "2026-01-10",
    timezone: "UTC",
    prescription,
    operationId,
  });
  assert.equal(idempotent.id, created.id);
  assert.equal(evt.records.size, 1);

  const edited = callTool(evt, principal, "edit_one_off_workout", {
    id: created.id,
    scheduledDate: "2026-01-11",
  });
  assert.equal(edited.scheduledDate, "2026-01-11");

  const fetched = callTool(evt, principal, "get_workout", { id: created.id });
  assert.equal(fetched.id, created.id);
  assert.equal(fetched.scheduledDate, "2026-01-11");
  assert.equal(fetched.actualDurationMin, null);
  assert.equal(fetched.completion, null);

  evt.records.set(
    "recording",
    new Record("paideuo_google_health_recordings", {
      id: "recording",
      owner: evt.auth.id,
      session: created.id,
    }),
  );
  const deleted = callTool(evt, principal, "delete_one_off_workout", { id: created.id });
  assert.equal(evt.records.has("recording"), false);
  assert.deepEqual(deleted, { id: created.id, deleted: true });
  assert.throws(
    () => callTool(evt, principal, "get_workout", { id: created.id }),
    /Workout not found/,
  );
});

test("get_workout resolves program-scheduled sessions by schedule ownership", () => {
  const principal = credentials.servicePrincipalFromEvent();
  const scheduled = new Record("paideuo_scheduled_sessions", {
    id: "program-session",
    schedule: "schedule-1",
    owner: "",
    deleted: false,
    scheduled_date: "2026-01-11",
    timezone: "UTC",
    status: "planned",
    prescription_snapshot: { title: "Strength B", components: [] },
  });
  const completion = new Record("paideuo_session_completions", {
    id: "completion-1",
    session: scheduled.id,
    completed_date: "2026-01-11",
    actual_duration_min: 74,
    session_rpe: 8,
    notes: "Strong session.",
  });
  const evt = {
    app: {
      runInTransaction: (callback) =>
        callback({
          findRecordsByFilter: (collection, filter, _sort, _skip, _limit, params) => {
            if (
              collection === "paideuo_session_completions" &&
              filter.includes("session = {:session}") &&
              params.session === scheduled.id
            ) {
              return [completion];
            }
            if (
              filter.includes("schedule.program.owner = {:owner}") &&
              filter.includes("id = {:id}") &&
              params.id === scheduled.id &&
              params.owner === principal.ownerId
            ) {
              return [scheduled];
            }
            return [];
          },
        }),
    },
  };
  const fetched = callTool(evt, principal, "get_workout", { id: scheduled.id });
  assert.equal(fetched.id, scheduled.id);
  assert.equal(fetched.prescription.title, "Strength B");
  assert.equal(fetched.completedDate, "2026-01-11");
  assert.equal(fetched.actualDurationMin, 74);
  assert.equal(fetched.sessionRpe, 8);
  assert.equal(fetched.completionNotes, "Strong session.");
  assert.equal(fetched.completion.actualDurationMin, 74);
});

test("V2 MCP declares separate graph and interchange operations, not V1 week edits", () => {
  const get = tools.find((t) => t.name === "get_v2_program_graph");
  const exportTool = tools.find((t) => t.name === "export_v2_program_draft");
  const importTool = tools.find((t) => t.name === "import_v2_program_draft");
  assert.equal(get.annotations.readOnlyHint, true);
  assert.equal(exportTool.annotations.readOnlyHint, true);
  assert.equal(importTool.annotations.readOnlyHint, false);
  assert.equal(importTool.inputSchema.additionalProperties, false);
  assert.deepEqual(importTool.inputSchema.required, ["programId", "operationId", "document"]);
  const principal = credentials.servicePrincipalFromEvent();
  assert.throws(
    () =>
      callTool(event({}), principal, "import_v2_program_draft", {
        programId: "aaaaaaaaaaaaaaa",
        operationId: "one",
        document: {},
      }),
    /Missing required scope: programs:write/,
  );
  const scoped = { ...principal, oauthScopes: new Set(["programs:read"]) };
  assert.throws(
    () =>
      callTool(event({}), scoped, "import_v2_program_draft", {
        programId: "aaaaaaaaaaaaaaa",
        operationId: "one",
        document: {},
      }),
    /Missing required scope: programs:write/,
  );
  const writeOnly = { ...principal, scopes: new Set(["programs:write"]) };
  assert.throws(
    () =>
      callTool(event({}), writeOnly, "get_v2_program_graph", {
        programId: "aaaaaaaaaaaaaaa",
      }),
    /Missing required scope: programs:read/,
  );
});

test("native authoring MCP advertises exact scope and reviewed confirmation contracts", () => {
  const reader = credentials.servicePrincipalFromEvent();
  const oauthReader = { ...reader, type: "user", oauthScopes: new Set(["programs:read"]) };
  const list = handle(event({ jsonrpc: "2.0", id: 1, method: "tools/list" }), {
    oauthScope: "paideuo:mcp",
    oauthGrantScopes: ["programs:read"],
  });
  const advertised = list.value.result.tools;
  for (const suffix of ["cycle_structure", "relative_days", "workouts", "tracks"]) {
    const preview = advertised.find((t) => t.name === "preview_program_" + suffix);
    const confirm = advertised.find((t) => t.name === "confirm_program_" + suffix);
    assert.equal(preview.annotations.readOnlyHint, true);
    assert.equal(confirm.annotations.readOnlyHint, false);
    assert.deepEqual(preview.securitySchemes[0].scopes, ["paideuo:mcp", "programs:read"]);
    assert.deepEqual(confirm.securitySchemes[0].scopes, ["paideuo:mcp", "programs:write"]);
    assert.ok(confirm.inputSchema.required.includes("previewHash"));
    assert.ok(confirm.inputSchema.required.includes("operationId"));
    assert.equal(confirm.inputSchema.additionalProperties, false);
    assert.throws(
      () => callTool(event({}), reader, confirm.name, {}),
      /Missing required scope: programs:write/,
    );
    assert.throws(
      () => callTool(event({}), oauthReader, confirm.name, {}),
      /Missing required scope: programs:write/,
    );
    assert.throws(
      () =>
        callTool(event({}), { ...reader, scopes: new Set(["programs:write"]) }, preview.name, {}),
      /Missing required scope: programs:read/,
    );
  }
  assert.throws(
    () => callTool(event({}), reader, "create_native_program", {}),
    /Missing required scope: programs:write/,
  );
});

test("activation MCP uses the reviewed runtime operation and separates read/write scopes", () => {
  const reader = credentials.servicePrincipalFromEvent();
  const preview = tools.find((t) => t.name === "preview_program_activation");
  const confirm = tools.find((t) => t.name === "confirm_program_activation");
  assert.equal(preview.annotations.readOnlyHint, true);
  assert.equal(confirm.annotations.readOnlyHint, false);
  assert.deepEqual(confirm.inputSchema.required, [
    "programId",
    "operationId",
    "expectedBasisHash",
    "expectedAuthorityVersion",
  ]);
  assert.equal(confirm.inputSchema.additionalProperties, false);
  assert.throws(
    () => callTool(event({}), reader, confirm.name, {}),
    /Missing required scope: programs:write/,
  );
  assert.throws(
    () => callTool(event({}), { ...reader, scopes: new Set(["programs:write"]) }, preview.name, {}),
    /Missing required scope: programs:read/,
  );
});

test("successor revisions use reviewed exact-set contracts and matching scopes", () => {
  const principal = {
    ...credentials.servicePrincipalFromEvent(),
    scopes: new Set(),
  };
  for (const [name, scope, readonly] of [
    ["list_program_revisions", "programs:read", true],
    ["list_program_schedule_drafts", "programs:read", true],
    ["save_program_schedule_draft", "programs:write", false],
    ["preview_program_revision", "programs:read", true],
    ["commit_program_revision", "programs:write", false],
    ["get_athlete_planning_workspace", "programs:read", true],
    ["save_athlete_planning_entity", "programs:write", false],
    ["list_training_period_reviews", "programs:read", true],
    ["get_legacy_retirement_status", "programs:read", true],
    ["preview_training_period_review", "programs:read", true],
    ["save_training_period_review", "programs:write", false],
    ["propose_review_decision", "programs:write", false],
    ["apply_review_decision", "programs:write", false],
    ["dismiss_review_decision", "programs:write", false],
    ["list_goal_assessments", "programs:read", true],
    ["preview_goal_assessment", "programs:read", true],
    ["save_goal_assessment", "programs:write", false],
    ["get_program_structural_revision", "programs:read", true],
    ["save_program_structural_draft", "programs:write", false],
    ["preview_program_structural_revision", "programs:read", true],
    ["commit_program_structural_revision", "programs:write", false],
    ["export_v2_canonical_draft", "programs:read", true],
    ["import_v2_canonical_draft", "programs:write", false],
  ]) {
    const tool = tools.find((candidate) => candidate.name === name);
    assert.ok(tool);
    assert.equal(tool.annotations.readOnlyHint, readonly);
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.throws(
      () => callTool(event({}), principal, name, {}),
      new RegExp("Missing required scope: " + scope),
    );
  }
  const commit = tools.find((tool) => tool.name === "commit_program_revision");
  assert.ok(commit.inputSchema.required.includes("commands"));
  assert.ok(commit.inputSchema.required.includes("previewHash"));
  assert.ok(commit.inputSchema.required.includes("operationId"));
});

test("native runtime MCP uses workout scopes and exposes the stable attempt contract", () => {
  const principal = {
    ...credentials.servicePrincipalFromEvent(),
    scopes: new Set(["programs:read", "programs:write"]),
  };
  for (const [name, scope] of [
    ["get_v2_runtime_access", "workouts:read"],
    ["download_v2_workouts", "workouts:read"],
    ["submit_v2_workout_completion", "workouts:write"],
    ["record_v2_download_authority", "workouts:write"],
    ["release_v2_download_authority", "workouts:write"],
  ]) {
    assert.ok(tools.some((tool) => tool.name === name));
    assert.throws(
      () => callTool(event({}), principal, name, {}),
      new RegExp("Missing required scope: " + scope),
    );
  }
  const submit = tools.find((tool) => tool.name === "submit_v2_workout_completion");
  assert.deepEqual(submit.inputSchema.required, ["programId", "executionId", "attempt"]);
  assert.equal(submit.annotations.readOnlyHint, false);
});

test("recovery log MCP grants separately protect read and append operations", () => {
  const principal = {
    ...credentials.servicePrincipalFromEvent(),
    scopes: new Set(["programs:read"]),
  };
  for (const [name, scope] of [
    ["get_recovery_log", "workouts:read"],
    ["list_recovery_logs", "workouts:read"],
    ["save_recovery_log", "workouts:write"],
  ]) {
    assert.ok(tools.some((tool) => tool.name === name));
    assert.throws(
      () => callTool(event({}), principal, name, {}),
      new RegExp("Missing required scope: " + scope),
    );
    assert.throws(
      () =>
        callTool(event({}), { type: "user", ownerId: "owner", oauthScopes: new Set() }, name, {}),
      new RegExp("Missing required scope: " + scope),
    );
  }
});
test("library image MCP uses program read/write grants and exposes no storage keys", () => {
  const reader = credentials.servicePrincipalFromEvent();
  const list = handle(event({ jsonrpc: "2.0", id: 1, method: "tools/list" }), {
    oauthScope: "paideuo:mcp",
  });
  for (const [name, read] of [
    ["list_library_images", true],
    ["get_library_image", true],
    ["set_library_image", false],
    ["remove_library_image", false],
  ]) {
    const tool = list.value.result.tools.find((t) => t.name === name);
    assert.ok(tool);
    assert.deepEqual(tool.securitySchemes[0].scopes, [
      "paideuo:mcp",
      read ? "programs:read" : "programs:write",
    ]);
    assert.equal(tool.annotations.readOnlyHint, read);
    const wrong = read ? "programs:write" : "programs:read";
    assert.throws(
      () => callTool(event({}), { ...reader, scopes: new Set([wrong]) }, name, {}),
      /Missing required scope/,
    );
    assert.throws(
      () =>
        callTool(event({}), { ...reader, type: "user", oauthScopes: new Set([wrong]) }, name, {}),
      /Missing required scope/,
    );
  }
  assert.deepEqual(callTool(event({}), reader, "list_library_images", {}), { items: [] });
});

test("MCP preserves safe media 503 diagnostics but masks unrecognized provider errors", (t) => {
  const media = require("./library-images.cjs");
  const storage = require("./library-image-storage.cjs");
  const details = "403 AccessDenied: private URL and test-secret";
  global.$os = { getenv: () => "test-value" };
  global.$filesystem = {
    s3: () => ({
      upload: () => {
        throw Error(details);
      },
      close: () => {},
    }),
  };
  t.mock.method(media, "set", () => storage.put("owner", "revision", { display: { bytes: [] } }));
  const body = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "set_library_image",
      arguments: {
        itemKind: "exercise",
        itemId: "123456789012345",
        expectedRevision: "none",
        imageBase64: "AAAA",
      },
    },
  };
  const request = () => ({
    ...event(body),
    response: { header: () => ({ set: () => {} }) },
  });
  try {
    const result = handle(request()).value.result;
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.status, 503);
    assert.match(result.structuredContent.message, /denied access/);
    assert.doesNotMatch(JSON.stringify(result), /private URL|test-secret/);
    t.mock.method(media, "set", () => {
      const error = new ApiError(503, details);
      error.details = { raw: details };
      throw error;
    });
    const unexpected = handle(request()).value.result;
    assert.equal(unexpected.isError, true);
    assert.deepEqual(unexpected.structuredContent, {
      status: 503,
      message: "The operation failed.",
    });
  } finally {
    delete global.$os;
    delete global.$filesystem;
  }
});

test("MCP preserves the fixed timezone 503 diagnostic and masks unexpected V2 server errors", (t) => {
  const v2 = require("./mcp-v2-program.cjs");
  const calendarPath = require.resolve("./calendar-sessions.js");
  const originalCalendar = require.cache[calendarPath];
  require.cache[calendarPath] = { exports: { calendarTodayIn: () => null } };
  t.after(() => {
    if (originalCalendar) require.cache[calendarPath] = originalCalendar;
    else delete require.cache[calendarPath];
  });
  const clock = require("./program-model-v2-schedule-clock.cjs");
  t.mock.method(v2, "run", () => clock.todayFor("America/New_York"));
  const request = (name) =>
    event({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: { programId: "123456789012345" } },
    });
  for (const name of [
    "preview_program_structural_revision",
    "commit_program_structural_revision",
    "preview_training_period_review",
  ]) {
    const result = handle(request(name)).value.result;
    assert.equal(result.isError, true);
    assert.deepEqual(result.structuredContent, {
      status: 503,
      message:
        "Schedule timezone is unavailable on the server. Install IANA timezone data (tzdata) in PocketBase and retry.",
    });
  }
  t.mock.method(v2, "run", () => {
    throw new ApiError(503, "private configuration detail");
  });
  const result = handle(request("preview_program_structural_revision")).value.result;
  assert.equal(result.isError, true);
  assert.deepEqual(result.structuredContent, { status: 503, message: "The operation failed." });
});
