/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const net = require("node:net");
const test = require("node:test");
const PocketBase = require("pocketbase/cjs");

const repoRoot = path.join(__dirname, "..", "..", "..");
const migrationsDir = path.join(repoRoot, "services", "backend", "pb_migrations");
const baseHooksDir = path.join(repoRoot, "services", "backend", "pb_hooks");
const sampleProgramPath = path.join(repoRoot, "docs", "examples", "import-v1-program.json");
const injectedFailureHookName = "zz_imports_injected_failure.pb.js";
const injectedFailureMarker = "__INJECT_NESTED_FAIL__";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Failed to allocate a test port.")));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });

const waitForHealth = async (baseUrl, timeoutMs, processRef) => {
  const deadline = performance.now() + timeoutMs;
  let lastError = null;
  while (performance.now() < deadline) {
    if (processRef.exitCode !== null) {
      throw new Error(`PocketBase exited early with status ${processRef.exitCode}.`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
      lastError = new Error(`Unexpected health status ${response.status}.`);
    } catch (error) {
      lastError = error;
    }
    await pause(100);
  }
  throw new Error(`Timed out waiting for PocketBase healthcheck. ${String(lastError ?? "")}`);
};

const pocketbaseCreateOrUpdateSuperuser = (dataDir, hooksDir, email, password, migrations) => {
  const result = spawnSync(
    "pocketbase",
    [
      "superuser",
      "upsert",
      email,
      password,
      `--dir=${dataDir}`,
      `--migrationsDir=${migrations}`,
      `--hooksDir=${hooksDir}`,
    ],
    { cwd: repoRoot, encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(`Failed to configure superuser: ${result.stderr || result.stdout}`);
  }
};

const makeProgramDocument = () => ({
  schema: "paideuo",
  version: 1,
  kind: "program",
  data: {
    program: {
      externalId: "integration-program",
      name: "Integration Program",
      description: "Original description",
      objective: "Original objective",
      status: "draft",
    },
    blocks: [
      {
        externalId: "integration-base",
        name: "Base",
        objective: "",
        position: 1,
        durationWeeks: 1,
        slots: [
          { externalId: "integration-base-slot", weekday: 1, position: 1, label: "Climbing" },
        ],
        weeks: [
          {
            externalId: "integration-base-week-1",
            position: 1,
            label: "",
            focus: "Technique",
            weekType: "normal",
            prescriptions: [
              {
                slotExternalId: "integration-base-slot",
                workout: {
                  title: "Base session",
                  sessionType: "climbing",
                  description: "",
                  notes: "",
                  plannedDurationMin: 60,
                  plannedIntensity: "moderate",
                  components: [
                    {
                      key: "warm-up",
                      name: "Warm-up",
                      instructions: "",
                      durationMin: 10,
                      targets: null,
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
      {
        externalId: "integration-build",
        name: "Build",
        objective: "",
        position: 2,
        durationWeeks: 1,
        slots: [
          { externalId: "integration-build-slot", weekday: 3, position: 1, label: "Strength" },
        ],
        weeks: [
          {
            externalId: "integration-build-week-1",
            position: 1,
            label: "",
            focus: "Power",
            weekType: "normal",
            prescriptions: [
              {
                slotExternalId: "integration-build-slot",
                workout: {
                  title: "Build session",
                  sessionType: "strength",
                  description: "",
                  notes: "",
                  plannedDurationMin: 45,
                  plannedIntensity: "hard",
                  components: [
                    {
                      key: "main-set",
                      name: "Main set",
                      instructions: "",
                      durationMin: 20,
                      targets: null,
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    ],
  },
});

const previewImport = (client, document) =>
  client.send("/api/paideuo/v1/imports/preview", { method: "POST", body: document });

const commitImport = (client, document, previewToken, metadata = {}) =>
  client.send("/api/paideuo/v1/imports/commit", {
    method: "POST",
    body: { document, previewToken, ...metadata },
  });

const domainRequest = (client, path, body) =>
  client.send("/api/paideuo/v1/" + path, { method: "POST", body });

const heartRateToolName = "get_workout_heart_rate_recording";
const heartRateToolRequest = (args) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name: heartRateToolName, arguments: args },
});

const serviceImportRequest = async (baseUrl, path, token, body) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const payload = text ? JSON.parse(text) : {};
  if (!response.ok) {
    const error = new Error(payload?.message || `Request failed (${response.status})`);
    error.status = response.status;
    error.response = payload;
    throw error;
  }
  return payload;
};

const servicePreviewImport = (baseUrl, token, document) =>
  serviceImportRequest(baseUrl, "/api/paideuo/v1/imports/service/preview", token, document);

const serviceCommitImport = (baseUrl, token, document, previewToken, metadata = {}) =>
  serviceImportRequest(baseUrl, "/api/paideuo/v1/imports/service/commit", token, {
    document,
    previewToken,
    ...metadata,
  });

const createAuthedUser = async (admin, baseUrl, suffix) => {
  const email = `imports-integration-${suffix}@example.com`;
  const password = "Password123!";
  await admin.collection("paideuo_users").create({ email, password, passwordConfirm: password });
  const client = new PocketBase(baseUrl);
  client.autoCancellation(false);
  await client.collection("paideuo_users").authWithPassword(email, password);
  return { client, userId: client.authStore.record.id };
};

const withPocketBase = async (
  run,
  { pendingMigration, env, prepareHooks, useCollectionsExport = false } = {},
) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "paideuo-imports-it-"));
  const dataDir = path.join(tempRoot, "pb_data");
  const hooksDir = path.join(tempRoot, "pb_hooks");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.cpSync(baseHooksDir, hooksDir, { recursive: true });
  prepareHooks?.(hooksDir);
  const migrations =
    pendingMigration || useCollectionsExport ? path.join(tempRoot, "pb_migrations") : migrationsDir;
  if (useCollectionsExport) fs.mkdirSync(migrations);
  const pendingMigrations = [pendingMigration].flat().filter(Boolean);
  if (pendingMigrations.length) {
    fs.cpSync(migrationsDir, migrations, {
      recursive: true,
      filter: (source) => !pendingMigrations.includes(path.basename(source)),
    });
  }
  fs.writeFileSync(
    path.join(hooksDir, injectedFailureHookName),
    `onRecordValidate((event) => {
  if (event.record.getString("name") === "${injectedFailureMarker}") {
    throw new BadRequestError("Injected nested write failure.");
  }
  event.next();
}, "paideuo_training_components");
onRecordValidate((event) => {
  if (event.record.getString("measurements").includes("__INJECT_NESTED_FAIL__")) {
    throw new BadRequestError("Injected check-in write failure.");
  }
  event.next();
}, "paideuo_daily_recovery");
onRecordValidate((event) => {
  if (event.record.getString("notes") === "${injectedFailureMarker}") {
    throw new BadRequestError("Injected component result write failure.");
  }
  event.next();
}, "paideuo_workout_component_results");
`,
    "utf8",
  );

  const superuserEmail = "imports-it-superuser@example.com";
  const superuserPassword = "Password123!";
  pocketbaseCreateOrUpdateSuperuser(
    dataDir,
    hooksDir,
    superuserEmail,
    superuserPassword,
    migrations,
  );

  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const startServer = () =>
    spawn(
      "pocketbase",
      [
        "serve",
        `--http=127.0.0.1:${port}`,
        `--dir=${dataDir}`,
        `--migrationsDir=${migrations}`,
        `--hooksDir=${hooksDir}`,
        "--hooksWatch=false",
        "--automigrate=false",
      ],
      { cwd: repoRoot, stdio: "pipe", env: { ...process.env, ...env } },
    );
  const stopServer = async (processRef) => {
    await new Promise((resolve) => {
      if (processRef.exitCode !== null) {
        resolve();
        return;
      }
      processRef.once("exit", resolve);
      processRef.kill("SIGTERM");
    });
  };
  let server = startServer();

  try {
    await waitForHealth(baseUrl, 20000, server);

    const admin = new PocketBase(baseUrl);
    await admin.collection("_superusers").authWithPassword(superuserEmail, superuserPassword);
    if (useCollectionsExport) {
      const exportPath = path.join(repoRoot, "services", "backend", "paideuo-collections.json");
      await admin.collections.import(JSON.parse(fs.readFileSync(exportPath, "utf8")), false);
    }

    const restart = async () => {
      await stopServer(server);
      server = startServer();
      await waitForHealth(baseUrl, 20000, server);
    };
    const upgrade = async () => {
      for (const migration of pendingMigrations)
        fs.copyFileSync(path.join(migrationsDir, migration), path.join(migrations, migration));
      await restart();
    };
    await run({ admin, baseUrl, restart, upgrade });
  } finally {
    if (server.exitCode === null) await stopServer(server);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
};

test("Performance measurement routes load the system definition for an authenticated user", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client } = await createAuthedUser(admin, baseUrl, "performance-measurements");
    const base = "/api/paideuo/v1/performance-measurements";
    for (const collection of ["paideuo_measurement_definitions", "paideuo_measurement_attempts"]) {
      await assert.rejects(admin.collection(collection).getList(1, 1), { status: 404 });
    }
    await assert.rejects(client.send("/api/paideuo/measurement-definitions"), { status: 404 });
    await assert.rejects(client.send("/api/paideuo/measurements"), { status: 404 });

    const catalog = await client.send(base + "/definitions");
    assert.equal(catalog.schemaVersion, 1);
    const systemDefinition = catalog.definitions.find(
      ({ slug }) => slug === "max_hang_20mm_two_hands",
    );
    assert.equal(systemDefinition?.status, "published");
    assert.equal(systemDefinition.source, "system");
    assert.deepEqual(
      await client.send(base + "/definitions/" + systemDefinition.id),
      systemDefinition,
    );

    const draft = await client.send(base + "/definitions/" + systemDefinition.id + "/clone", {
      method: "POST",
    });
    assert.deepEqual(draft.fields, systemDefinition.fields);
    assert.deepEqual(draft.comparison, systemDefinition.comparison);
    const archived = await client.send(base + "/definitions/" + draft.id + "/archive", {
      method: "POST",
    });
    assert.equal(archived.status, "archived");
    assert.deepEqual(await client.send(base + "/definitions"), catalog);
    const catalogWithArchived = await client.send(base + "/definitions?includeArchived=true");
    assert.deepEqual(catalogWithArchived.definitions, [...catalog.definitions, archived]);
    assert.deepEqual(await client.send(base + "/records?limit=1"), {
      records: [],
      nextCursor: null,
      hasMore: false,
    });
    assert.deepEqual(
      await client.send(base + "/records/latest?definitionId=" + systemDefinition.id),
      { record: null },
    );
  });
});

test("Library imports reconcile templates and snapshot program baselines", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client } = await createAuthedUser(admin, baseUrl, "library-owner");
    const { client: other } = await createAuthedUser(admin, baseUrl, "library-other");
    const library = JSON.parse(
      fs.readFileSync(
        path.join(repoRoot, "docs", "examples", "import-v1-session-templates.json"),
        "utf8",
      ),
    );
    const importDocument = async (document) => {
      const preview = await previewImport(client, document);
      return commitImport(client, document, preview.previewToken);
    };
    assert.equal((await importDocument(library)).rows[0].status, "created");
    assert.equal((await importDocument(library)).rows[0].status, "skipped");

    const program = makeProgramDocument();
    const [block] = program.data.blocks;
    block.slots[0].templateExternalId = "easy-run";
    const foreignPreview = await previewImport(other, program);
    assert.equal(foreignPreview.items.find(({ type }) => type === "slot").status, "conflict");
    const programPreview = await previewImport(client, program);
    assert.match(programPreview.items.find(({ type }) => type === "slot").detail, /Easy run/);
    program.data.templateWorkoutKeys = [
      programPreview.items.find(({ type }) => type === "prescription").key,
    ];
    const selectedPreview = await previewImport(client, program);
    assert.equal(
      selectedPreview.items.find(({ type }) => type === "session-template").label,
      "Base session",
    );

    library.data.templates[0].plannedDurationMax = 45;
    assert.equal((await importDocument(library)).rows[0].status, "updated");
    await assert.rejects(
      commitImport(client, program, selectedPreview.previewToken),
      (error) => error.status === 409 && /stale/.test(error.response.message),
    );

    const committed = await importDocument(program);
    assert.equal(committed.rows.templates[0].status, "created");
    const repeated = await importDocument(program);
    assert.equal(repeated.rows.templates[0].status, "skipped");
    assert.equal(repeated.rows.unchanged, true);
    const templates = await client.send("/api/paideuo/templates", { method: "GET" });
    assert.equal(templates.length, 2);
    assert.ok(templates.some(({ externalId }) => externalId === "easy-run"));

    const rejectedProgram = structuredClone(program);
    const rejectedWorkout = rejectedProgram.data.blocks[0].weeks[0].prescriptions[0].workout;
    rejectedWorkout.title = "Rejected template update";
    rejectedWorkout.components[0].name = injectedFailureMarker;
    await assert.rejects(
      importDocument(rejectedProgram),
      (error) =>
        error.status === 400 && /Injected nested write failure/.test(error.response.message),
    );
    const afterRollback = await client.send("/api/paideuo/templates", { method: "GET" });
    assert.ok(afterRollback.some(({ name }) => name === "Base session"));
    assert.ok(afterRollback.every(({ name }) => name !== rejectedWorkout.title));

    library.data.templates[0].plannedDurationMax = 50;
    await importDocument(library);
    const readSlot = () =>
      admin
        .collection("paideuo_session_slots")
        .getFirstListItem(admin.filter("external_id = {:key}", { key: block.slots[0].externalId }));
    assert.equal((await readSlot()).baseline.plannedDurationMax, 45);
    delete block.slots[0].templateExternalId;
    await importDocument(program);
    assert.equal((await readSlot()).baseline.name, "Easy run");
    block.slots[0].templateExternalId = null;
    await importDocument(program);
    assert.equal((await readSlot()).baseline, null);
  });
});

test("direct REST and MCP program edits share template propagation and calendar protection", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client } = await createAuthedUser(admin, baseUrl, "direct-edits");
    const { client: other } = await createAuthedUser(admin, baseUrl, "direct-edits-other");
    const send = (path, method = "GET", body) =>
      client.send("/api/paideuo/" + path, { method, body });
    const issue = async (scopes) =>
      (await send("v1/service-credentials/issue", "POST", { label: "direct edits", scopes }))
        .plaintextToken;
    const reader = await issue(["programs:read"]);
    const writer = await issue(["programs:read", "programs:write"]);
    const call = async (name, args, token = writer) =>
      (
        await serviceImportRequest(baseUrl, "/api/paideuo/v1/service/mcp", token, {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        })
      ).result;
    const mcp = async (name, args) => {
      const result = await call(name, args);
      assert.equal(result.isError, false, JSON.stringify(result));
      return result.structuredContent;
    };

    const { id: programId } = await send("programs", "POST", {
      name: "GPP",
      description: "Original",
      objective: "Build capacity",
    });
    const root = "programs/" + programId;
    assert.equal(
      (await call("edit_program", { programId, name: "Blocked" }, reader)).structuredContent.status,
      403,
    );
    await mcp("edit_program", { programId, name: "Updated GPP" });
    const program = await send(root);
    assert.equal(program.name, "Updated GPP");
    assert.equal(program.description, "Original");
    assert.equal(program.objective, "Build capacity");
    await assert.rejects(
      other.send("/api/paideuo/" + root, { method: "PATCH", body: { name: "Blocked" } }),
      { status: 404 },
    );

    const { id: blockId } = await mcp("add_program_block", {
      programId,
      name: "Base",
      durationWeeks: 2,
    });
    const blockRoot = root + "/blocks/" + blockId;
    const { id: slotId } = await send(blockRoot + "/slots", "POST", {
      weekday: 1,
      label: "Aerobic",
    });
    const { id: templateId } = await send("templates", "POST", {
      name: "Easy run",
      sessionType: "conditioning",
      plannedDurationMin: 35,
      components: [{ key: "warmup", name: "Warm-up" }],
    });
    await mcp("set_program_slot_template", { programId, blockId, slotId, templateId });
    assert.equal((await mcp("initialize_program_weeks", { programId, blockId })).created, 2);
    const block = await send(blockRoot);
    const ids = (index) => ({ programId, blockId, weekId: block.weeks[index].id, slotId });
    const cellPath = (index) => blockRoot + "/weeks/" + ids(index).weekId + "/cells/" + slotId;
    const original = await mcp("get_program_workout", ids(0));
    assert.equal(original.templateId, templateId);
    const template = await send("templates/" + templateId);
    await mcp("edit_session_template", {
      templateId,
      updated: template.updated,
      name: "Long easy run",
      plannedDurationMin: 45,
      components: [{ key: "warmup", name: "Warm-up", optional: true }],
    });
    assert.equal((await send(blockRoot)).slots[0].baselineName, "Long easy run");
    const revised = await send(cellPath(0));
    assert.equal(revised.prescription.plannedDurationMin, 45);
    assert.equal(revised.prescription.components[0].optional, true);
    assert.equal(
      (
        await call("edit_program_workout", {
          ...ids(0),
          revision: original.revision,
          notes: "Stale",
        })
      ).structuredContent.status,
      400,
    );

    const fields = { startDate: "2099-01-05", timezone: "UTC" };
    const { revision } = await send(root + "/schedule/preview", "POST", fields);
    const schedule = await send(root + "/schedule", "POST", { ...fields, revision });
    const sessions = admin.collection("paideuo_scheduled_sessions");
    const filter = admin.filter("schedule = {:schedule}", { schedule: schedule.id });
    const [protectedSession, futureSession] = await sessions.getFullList({
      filter,
      sort: "scheduled_date",
    });
    await sessions.update(protectedSession.id, { status: "skipped" });

    await mcp("edit_program_workout", {
      ...ids(0),
      revision: revised.revision,
      notes: "Individual edit",
    });
    let currentTemplate = await mcp("get_session_template", { templateId });
    await send("templates/" + templateId, "PATCH", {
      updated: currentTemplate.updated,
      plannedDurationMin: 50,
    });
    assert.equal((await send(cellPath(0))).prescription.plannedDurationMin, 45);
    assert.equal((await mcp("get_program_workout", ids(1))).prescription.plannedDurationMin, 50);
    const detached = await send(cellPath(0));
    assert.equal(detached.templateId, null);
    await mcp("link_program_workout_template", {
      ...ids(0),
      templateId,
      revision: detached.revision,
    });
    assert.equal((await send(cellPath(0))).prescription.plannedDurationMin, 50);
    currentTemplate = await mcp("get_session_template", { templateId });
    await mcp("edit_session_template", {
      templateId,
      updated: currentTemplate.updated,
      description: "Stay conversational",
      components: [
        {
          key: "warmup",
          name: "Warm-up",
          classification: "aerobic",
          optional: true,
          samplingProtocol: { kind: "walking", intervalMinutes: 5 },
        },
      ],
    });
    const linked = await send(cellPath(0));
    assert.equal(linked.prescription.description, "Stay conversational");
    assert.equal(linked.prescription.notes, "Individual edit");

    const future = await mcp("get_program_workout", ids(1));
    const { key, name } = future.prescription.components[0];
    const protocol = { kind: "cycling_continuous" };
    const invalidEdit = await call("edit_program_workout", {
      ...ids(1),
      revision: future.revision,
      classification: "aerobic",
      samplingProtocol: protocol,
    });
    assert.equal(invalidEdit.structuredContent.status, 400);
    assert.equal(
      (await call("edit_program_workout", { ...ids(1), revision: future.revision }))
        .structuredContent.status,
      400,
    );
    const updated = await mcp("edit_program_workout", {
      ...ids(1),
      revision: future.revision,
      components: [
        { key, name, classification: "aerobic", optional: true, samplingProtocol: protocol },
      ],
    });
    const readback = await mcp("get_program_workout", ids(1));
    assert.notEqual(updated.revision, future.revision);
    assert.equal(updated.revision, readback.revision);
    assert.equal(readback.prescription.components[0].classification, "aerobic");
    assert.deepEqual(readback.prescription.components[0].samplingProtocol, protocol);

    await mcp("edit_program_block", { programId, blockId, name: "Updated Base" });
    const review = await mcp("preview_program_calendar_changes", { programId });
    const eligible = review.changes.filter((item) => !item.blockedReason);
    assert.equal(eligible.length, 1);
    assert.equal(eligible[0].before.prescription.components[0].samplingProtocol, undefined);
    assert.deepEqual(eligible[0].after.prescription.components[0].samplingProtocol, protocol);
    assert.equal(review.changes.filter((item) => item.blockedReason).length, 1);
    await mcp("apply_program_calendar_changes", {
      programId,
      revision: review.revision,
      changeIds: eligible.map(({ id }) => id),
      operationId: "0630ca33-6454-4caf-a0dd-90881ef4a402",
    });
    const updatedFuture = await sessions.getOne(futureSession.id);
    assert.equal(updatedFuture.prescription_snapshot.plannedDurationMin, 50);
    assert.deepEqual(updatedFuture.prescription_snapshot.components[0].samplingProtocol, protocol);
    assert.equal(updatedFuture.source_attribution.blockName, "Updated Base");
    const historical = await sessions.getOne(protectedSession.id);
    assert.equal(historical.prescription_snapshot.notes, "");
    assert.equal(historical.source_attribution.blockName, "Base");

    await send(root + "/complete", "POST");
    assert.equal((await send(blockRoot)).editable, false);
    assert.equal(
      (await call("edit_program", { programId, name: "Blocked" })).structuredContent.status,
      400,
    );
    await send(root + "/archive", "POST");
    const frozen = await send(cellPath(1));
    await assert.rejects(
      send(cellPath(1), "PATCH", { revision: frozen.revision, title: "Blocked" }),
      { status: 400 },
    );
    currentTemplate = await mcp("get_session_template", { templateId });
    await mcp("edit_session_template", {
      templateId,
      updated: currentTemplate.updated,
      name: "Renamed in Library",
      plannedDurationMin: 55,
    });
    assert.equal((await send(blockRoot)).slots[0].baselineName, "Long easy run");
    assert.equal((await send(cellPath(1))).prescription.plannedDurationMin, 50);
  });
});

test("PocketBase-backed hierarchy imports are transactional and schedule-safe", async () => {
  const fixtureSample = JSON.parse(fs.readFileSync(sampleProgramPath, "utf8"));
  assert.equal(fixtureSample.kind, "program");

  await withPocketBase(async ({ admin, baseUrl, restart }) => {
    const owner = await createAuthedUser(admin, baseUrl, "owner");
    const intruder = await createAuthedUser(admin, baseUrl, "intruder");

    const initialDocument = makeProgramDocument();
    const domainProgramBody = {
      ...structuredClone(initialDocument.data),
      operationId: "domain-program",
    };
    delete domainProgramBody.blocks[0].weeks[0].prescriptions[0].workout.components[0].key;
    const domainProgram = await domainRequest(intruder.client, "programs", domainProgramBody);
    assert.equal(domainProgram.created, 1);
    assert.equal(domainProgram.rows[0].status, "created");
    const domainProgramRecord = await admin
      .collection("paideuo_programs")
      .getOne(domainProgram.rows[0].programId);
    assert.equal(domainProgramRecord.owner, intruder.userId);
    assert.equal(domainProgramRecord.external_id, initialDocument.data.program.externalId);

    const defaultKeyComponent = await admin
      .collection("paideuo_training_components")
      .getFirstListItem(
        admin.filter('prescription.program_week.block.program = {:program} && name = "Warm-up"', {
          program: domainProgramRecord.id,
        }),
      );
    assert.equal(defaultKeyComponent.external_key, "component-1");

    const conflictingProgram = structuredClone(initialDocument.data);
    conflictingProgram.program.description = "Must roll back";
    conflictingProgram.blocks = [conflictingProgram.blocks[0]];
    conflictingProgram.blocks[0].position = 2;
    await assert.rejects(
      () => domainRequest(intruder.client, "programs", conflictingProgram),
      (error) => {
        assert.equal(error.status, 409);
        assert.equal(error.response.rolledBack, true);
        assert.equal(error.response.error, 1);
        const conflict = error.response.rows.find((row) => row.status === "conflict");
        assert.equal(conflict.key, conflictingProgram.blocks[0].externalId);
        assert.ok(error.response.rows.some((row) => row.status === "not_committed"));
        return true;
      },
    );
    assert.equal(
      (await admin.collection("paideuo_programs").getOne(domainProgramRecord.id)).description,
      domainProgramRecord.description,
    );

    const initialPreview = await previewImport(owner.client, initialDocument);
    assert.equal(initialPreview.conflicting, 0);
    const initialCommit = await commitImport(
      owner.client,
      initialDocument,
      initialPreview.previewToken,
      {
        operationId: "integration-program-001",
        sourceLabel: "integration-test",
        importTimestamp: "2026-11-20T21:50:13Z",
      },
    );
    assert.equal(initialCommit.committed, true);
    assert.ok(initialCommit.rows.programId);
    assert.equal(initialCommit.rows.scheduleSynchronization, null);
    assert.equal(initialCommit.audit.summary.programs, 1);
    assert.ok(initialCommit.audit.summary.created > 0);

    await restart();
    assert.deepEqual(
      await domainRequest(intruder.client, "programs", domainProgramBody),
      domainProgram,
    );
    await assert.rejects(
      () =>
        domainRequest(intruder.client, "programs", {
          ...domainProgramBody,
          program: { ...domainProgramBody.program, name: "Different name" },
        }),
      (error) => error?.status === 409,
    );
    assert.equal(
      (await admin.collection("paideuo_programs").getOne(domainProgramRecord.id)).updated,
      domainProgramRecord.updated,
    );
    const restartedReplay = await commitImport(
      owner.client,
      initialDocument,
      "preview-state-does-not-survive-restart",
      { operationId: "integration-program-001" },
    );
    assert.deepEqual(restartedReplay, initialCommit);

    const createdProgram = await admin
      .collection("paideuo_programs")
      .getOne(initialCommit.rows.programId);
    assert.equal(createdProgram.external_id, "integration-program");
    const createdBlocks = await admin.collection("paideuo_blocks").getFullList({
      filter: `program = "${createdProgram.id}"`,
      sort: "position",
    });
    assert.equal(createdBlocks.length, 2);
    const allWeeks = await admin.collection("paideuo_program_weeks").getFullList();
    const programBlockIds = new Set(createdBlocks.map((row) => row.id));
    const weekIds = new Set(
      allWeeks.filter((row) => programBlockIds.has(row.block)).map((row) => row.id),
    );
    const programPrescriptions = (
      await admin.collection("paideuo_session_prescriptions").getFullList()
    ).filter((row) => weekIds.has(row.program_week));
    assert.ok(programPrescriptions.length > 0);

    const repeatPreview = await previewImport(owner.client, initialDocument);
    assert.ok(repeatPreview.items.every((item) => item.status === "skip"));
    const repeatCommit = await commitImport(
      owner.client,
      initialDocument,
      repeatPreview.previewToken,
    );
    assert.equal(repeatCommit.rows.unchanged, true);

    const skipSafetyDocument = structuredClone(initialDocument);
    skipSafetyDocument.data.program.description = "Program-only change";
    const trackedPrescriptionId = programPrescriptions[0].id;
    const trackedBefore = await admin
      .collection("paideuo_session_prescriptions")
      .getOne(trackedPrescriptionId);
    const skipSafetyPreview = await previewImport(owner.client, skipSafetyDocument);
    assert.ok(
      skipSafetyPreview.items
        .filter((item) => item.type === "prescription")
        .every((item) => item.status === "skip"),
    );
    await commitImport(owner.client, skipSafetyDocument, skipSafetyPreview.previewToken);
    const trackedAfter = await admin
      .collection("paideuo_session_prescriptions")
      .getOne(trackedPrescriptionId);
    assert.equal(trackedAfter.updated, trackedBefore.updated);

    const updatedDocument = structuredClone(skipSafetyDocument);
    updatedDocument.data.program.description = "Updated description";
    updatedDocument.data.blocks[0].weeks[0].prescriptions[0].workout.components[0].instructions =
      "Updated instructions";
    const updatePreview = await previewImport(owner.client, updatedDocument);
    const updateCommit = await commitImport(
      owner.client,
      updatedDocument,
      updatePreview.previewToken,
    );
    assert.equal(updateCommit.committed, true);
    const updatedProgram = await admin.collection("paideuo_programs").getOne(createdProgram.id);
    assert.equal(updatedProgram.description, "Updated description");

    const identityDocument = structuredClone(updatedDocument);
    const workout = identityDocument.data.blocks[0].weeks[0].prescriptions[0].workout;
    const prescriptionId = updatePreview.items.find(
      (item) => item.type === "prescription" && item.status === "update",
    ).id;
    const trainingComponents = () =>
      admin.collection("paideuo_training_components").getFullList({
        filter: admin.filter("prescription = {:id}", { id: prescriptionId }),
        sort: "position",
      });
    const [warmup] = await trainingComponents();
    const mainSet = { key: "climb drill", name: "Climb", targets: null };
    workout.components = [mainSet, ...workout.components];
    const importIdentityDocument = async () => {
      const preview = await previewImport(owner.client, identityDocument);
      return commitImport(owner.client, identityDocument, preview.previewToken);
    };
    await importIdentityDocument();
    const [climb, movedWarmup] = await trainingComponents();
    assert.equal(movedWarmup.id, warmup.id);
    assert.equal(movedWarmup.position, 2);
    assert.equal(climb.external_key, mainSet.key);

    workout.components.reverse();
    await importIdentityDocument();
    assert.deepEqual(
      (await trainingComponents()).map((row) => row.id),
      [warmup.id, climb.id],
    );

    delete workout.components[1].key;
    const keyless = await previewImport(owner.client, identityDocument);
    assert.equal(keyless.conflicting, 1);
    assert.match(
      keyless.items.find((item) => item.status === "conflict").error,
      /explicit component keys/,
    );
    await assert.rejects(
      () => commitImport(owner.client, identityDocument, keyless.previewToken),
      (error) => error.status === 409,
    );
    assert.deepEqual(
      (await trainingComponents()).map((row) => row.id),
      [warmup.id, climb.id],
    );

    workout.components.pop();
    await importIdentityDocument();
    assert.deepEqual(
      (await trainingComponents()).map((row) => row.id),
      [warmup.id],
    );

    const prescription = await admin
      .collection("paideuo_session_prescriptions")
      .getOne(prescriptionId);
    const week = await admin.collection("paideuo_program_weeks").getOne(prescription.program_week);
    const cellPath = `/api/paideuo/programs/${createdProgram.id}/blocks/${week.block}/weeks/${week.id}/cells/${prescription.slot}`;
    const cell = await owner.client.send(cellPath);
    const editCell = (current, components) =>
      owner.client.send(cellPath, {
        method: "PATCH",
        body: { ...current.prescription, revision: current.revision, components },
      });
    await editCell(cell, [mainSet, ...cell.prescription.components]);
    const [editorClimb, editorWarmup] = await trainingComponents();
    assert.equal(editorWarmup.id, warmup.id);
    const editedCell = await owner.client.send(cellPath);
    await editCell(editedCell, [...editedCell.prescription.components].reverse());
    assert.deepEqual(
      (await trainingComponents()).map((row) => row.id),
      [warmup.id, editorClimb.id],
    );
    const reorderedCell = await owner.client.send(cellPath);
    await editCell(reorderedCell, reorderedCell.prescription.components.slice(0, 1));
    assert.deepEqual(
      (await trainingComponents()).map((row) => row.id),
      [warmup.id],
    );

    const swappedDocument = structuredClone(updatedDocument);
    swappedDocument.data.blocks[0].position = 2;
    swappedDocument.data.blocks[1].position = 1;
    const blockBeforeSwap = new Map(
      (
        await admin
          .collection("paideuo_blocks")
          .getFullList({ filter: `program = "${createdProgram.id}"` })
      ).map((row) => [row.external_id, { id: row.id, position: row.position }]),
    );
    const swapPreview = await previewImport(owner.client, swappedDocument);
    await commitImport(owner.client, swappedDocument, swapPreview.previewToken);
    const blockAfterSwap = new Map(
      (
        await admin
          .collection("paideuo_blocks")
          .getFullList({ filter: `program = "${createdProgram.id}"` })
      ).map((row) => [row.external_id, { id: row.id, position: row.position }]),
    );
    assert.equal(
      blockAfterSwap.get("integration-base").id,
      blockBeforeSwap.get("integration-base").id,
    );
    assert.equal(
      blockAfterSwap.get("integration-build").id,
      blockBeforeSwap.get("integration-build").id,
    );
    assert.equal(blockAfterSwap.get("integration-base").position, 2);
    assert.equal(blockAfterSwap.get("integration-build").position, 1);

    const schedule = await admin.collection("paideuo_program_schedules").create({
      program: createdProgram.id,
      start_date: "2026-11-01",
      timezone: "UTC",
      source_revision: "it",
      status: "active",
    });
    const scheduledSession = await admin.collection("paideuo_scheduled_sessions").create({
      schedule: schedule.id,
      source_prescription_id: prescriptionId,
      scheduled_date: "2026-11-21",
      original_date: "2026-11-21",
      program_date: "2026-11-21",
      slot_position: 1,
      prescription_snapshot: {
        title: "Snapshot",
        components: [{ key: warmup.external_key, name: warmup.name }],
      },
      status: "planned",
      manually_moved: false,
      source_removal_acknowledged: false,
      manually_edited: false,
      deleted: false,
    });

    const scheduleUpdateDocument = structuredClone(swappedDocument);
    scheduleUpdateDocument.data.program.objective = "Updated objective";
    const schedulePreview = await previewImport(owner.client, scheduleUpdateDocument);
    const scheduleCommit = await commitImport(
      owner.client,
      scheduleUpdateDocument,
      schedulePreview.previewToken,
    );
    assert.equal(scheduleCommit.rows.scheduleSynchronization, "review-required");
    const persistedSession = await admin
      .collection("paideuo_scheduled_sessions")
      .getOne(scheduledSession.id);
    assert.equal(persistedSession.scheduled_date, "2026-11-21");
    assert.equal(persistedSession.status, "planned");

    const workoutDocument = {
      schema: "paideuo",
      version: 1,
      kind: "workout-component-results",
      data: {
        sourceSessionId: scheduledSession.id,
        sourceWorkoutKey: "integration-workout-result",
        completedDate: "2026-11-20",
        actualDurationMin: 58,
        sessionRpe: 7,
        notes: "Completed",
        components: [
          {
            key: warmup.external_key,
            plannedPosition: 1,
            name: warmup.name,
            completed: true,
            rpe: 6,
          },
        ],
      },
    };
    const workoutPath = "workouts/results/batch";
    for (const sourceWorkoutKey of [workoutDocument.data.sourceWorkoutKey, "alias-key"]) {
      await assert.rejects(
        () =>
          domainRequest(owner.client, workoutPath, {
            results: [workoutDocument.data, { ...workoutDocument.data, sourceWorkoutKey }],
          }),
        (error) => {
          assert.equal(error.status, 409);
          assert.equal(error.response.rolledBack, true);
          assert.equal(error.response.error, 2);
          assert.ok(error.response.rows.every((row) => row.code === "duplicate_target"));
          return true;
        },
      );
    }
    assert.deepEqual(
      await admin.collection("paideuo_session_completions").getFullList({
        filter: admin.filter("session = {:id}", { id: scheduledSession.id }),
      }),
      [],
    );
    const workoutPreview = await previewImport(owner.client, workoutDocument);
    const workoutCommit = await commitImport(
      owner.client,
      workoutDocument,
      workoutPreview.previewToken,
      { operationId: "integration-workout-001" },
    );
    assert.equal(workoutCommit.audit.summary.committed, 1);

    const calendarSession = async () => {
      const sessions = await owner.client.send(
        "/api/paideuo/calendar?start=2026-11-21&end=2026-11-21",
      );
      return sessions.find((session) => session.id === scheduledSession.id);
    };
    const historicalSession = await calendarSession();
    assert.equal(historicalSession.status, "completed");
    assert.equal(historicalSession.componentResults[0].rpe, 6);
    const beforeHistoricalEdit = await owner.client.send(cellPath);
    await editCell(beforeHistoricalEdit, [
      mainSet,
      { ...beforeHistoricalEdit.prescription.components[0], name: "Revised warm-up" },
    ]);
    assert.deepEqual(await calendarSession(), historicalSession);

    const replacementDocument = structuredClone(workoutDocument);
    replacementDocument.data.notes = "Replacement";
    replacementDocument.data.replaceExistingCompletion = true;
    await assert.rejects(
      () => domainRequest(owner.client, workoutPath, { results: [replacementDocument.data] }),
      (error) => error?.status === 409 && error.response.rows[0].status === "conflict",
    );

    const hrBody = {
      sourceSessionId: scheduledSession.id,
      sourceWorkoutKey: workoutDocument.data.sourceWorkoutKey,
      externalId: "sensor-domain-test",
      startedAt: "2026-11-20T21:00:00Z",
      endedAt: "2026-11-20T21:58:00Z",
      timezone: "UTC",
      units: "bpm",
      operationId: "domain-recording",
    };
    const hrPath = "heart-rate/recordings/attach";
    const [hr, concurrentHr] = await Promise.all([
      domainRequest(owner.client, hrPath, hrBody),
      domainRequest(owner.client, hrPath, hrBody),
    ]);
    assert.equal(hr.created, 1);
    assert.deepEqual(concurrentHr, hr);
    assert.deepEqual(await domainRequest(owner.client, hrPath, hrBody), hr);
    const recordings = await admin.collection("paideuo_heart_rate_recordings").getFullList({
      filter: admin.filter("owner = {:id}", { id: owner.userId }),
    });
    assert.equal(recordings.length, 1);
    assert.equal(recordings[0].session, scheduledSession.id);

    const replacementPreview = await previewImport(owner.client, replacementDocument);
    assert.equal(replacementPreview.conflicting, 1);
    await assert.rejects(
      () => commitImport(owner.client, replacementDocument, replacementPreview.previewToken),
      (error) => error?.status === 409,
    );

    const concurrentDocument = {
      schema: "paideuo",
      version: 1,
      kind: "daily-check-ins",
      data: {
        entries: [
          {
            date: "2026-11-20",
            recovery: { sleepHours: 8 },
            nutrition: { proteinGrams: 140 },
          },
        ],
      },
    };
    const credentialListPath = "/api/paideuo/v1/service-credentials";
    const emptyCredentialList = await owner.client.send(credentialListPath);
    assert.deepEqual(emptyCredentialList.credentials, []);
    assert.ok(emptyCredentialList.availableScopes.includes("imports:commit"));

    const scopeDenied = await owner.client.send("/api/paideuo/v1/service-credentials/issue", {
      method: "POST",
      body: { label: "scope-denied", scopes: ["imports:commit"], expiresAt: "" },
    });
    await assert.rejects(
      () => servicePreviewImport(baseUrl, scopeDenied.plaintextToken, concurrentDocument),
      (error) => error?.status === 403 && /metrics:write/.test(error?.response?.message ?? ""),
    );

    const checkInPath = "check-ins/upsert";
    await assert.rejects(
      () =>
        serviceImportRequest(
          baseUrl,
          "/api/paideuo/v1/service/" + checkInPath,
          scopeDenied.plaintextToken,
          concurrentDocument.data,
        ),
      (error) => error?.status === 403 && /metrics:write/.test(error?.response?.message ?? ""),
    );

    const checkInDate = "2026-10-11";
    const submitCheckIn = (entry, operationId) =>
      domainRequest(owner.client, checkInPath, {
        entries: [{ date: checkInDate, ...entry }],
        operationId,
      });
    await submitCheckIn(
      {
        recovery: { sleepHours: 8, notes: "Keep notes" },
        nutrition: { proteinGrams: 140 },
      },
      "domain-check-in-create",
    );
    const nutritionPath = `/api/paideuo/check-ins/${checkInDate}`;
    const preferencesPath = "/api/paideuo/check-in-preferences";
    const nutritionFields = {
      calories: 2100,
      mealTiming: "Breakfast at 8 am",
      skippedMeals: 0,
      morningWeightKg: 72.5,
      hunger: 2,
      digestion: 4,
      energy: 5,
      trainingRecovery: 3,
    };
    const writeNutrition = (body) => owner.client.send(nutritionPath, { method: "PUT", body });
    await writeNutrition(nutritionFields);
    const toggleCalories = (enabled) =>
      owner.client.send(preferencesPath, { method: "PUT", body: { key: "calories", enabled } });
    assert.ok((await toggleCalories(false)).disabled.includes("calories"));
    assert.equal((await writeNutrition({ calories: null })).calories, 2100);
    assert.ok(!(await toggleCalories(true)).disabled.includes("calories"));
    const setNutritionView = (planNutritionView) =>
      owner.client.send(preferencesPath, {
        method: "PUT",
        body: { group: "planNutritionView", planNutritionView },
      });
    assert.equal((await owner.client.send(preferencesPath)).planNutritionView, "dashboard");
    await assert.rejects(() => setNutritionView("invalid"), { status: 400 });
    assert.equal((await setNutritionView("planner")).planNutritionView, "planner");
    assert.equal((await toggleCalories(true)).planNutritionView, "planner");
    assert.equal((await owner.client.send(preferencesPath)).planNutritionView, "planner");
    await assert.rejects(() => writeNutrition({ energy: 6 }), { status: 400 });
    const checkInPatch = { recovery: { sleepHours: null } };
    const patched = await submitCheckIn(checkInPatch, "domain-check-in-patch");
    assert.equal(patched.updated, 1);
    const [checkIn] = await admin.collection("paideuo_daily_recovery").getFullList({
      filter: admin.filter("owner = {:owner} && date = {:date}", {
        owner: owner.userId,
        date: checkInDate,
      }),
    });
    assert.equal(checkIn.measurements.sleepHours, null);
    assert.equal(checkIn.measurements.notes, "Keep notes");
    assert.equal(checkIn.nutrition.proteinGrams, 140);
    const [logged] = await owner.client.send(
      `/api/paideuo/check-ins?start=${checkInDate}&end=${checkInDate}`,
    );
    for (const [key, value] of Object.entries(nutritionFields)) assert.equal(logged[key], value);
    await owner.client.send("/api/paideuo/check-ins/2026-10-10", {
      method: "PUT",
      body: { calories: 1900, skippedMeals: 2 },
    });
    const metrics = await owner.client.send(
      `/api/paideuo/metrics?view=weekly&start=${checkInDate}`,
    );
    const measurements = metrics.total.nutritionMeasurements;
    assert.deepEqual(measurements.calories, { value: 2000, count: 2 });
    assert.deepEqual(measurements.skippedMeals, { value: 2, count: 2 });
    assert.deepEqual(measurements.mealTiming, { value: 1, count: 1 });
    assert.deepEqual(measurements.morningWeightKg, { value: 72.5, count: 1 });
    assert.deepEqual(measurements.proteinGrams, { value: 140, count: 1 });
    assert.deepEqual(measurements.trainingRecovery, { value: 3, count: 1 });
    assert.deepEqual(metrics.days[0].nutritionMeasurements.calories, { value: null, count: 0 });
    assert.deepEqual(metrics.days.at(-1).nutritionMeasurements.skippedMeals, {
      value: 0,
      count: 1,
    });
    const chartPreference = await owner.client.send(preferencesPath, {
      method: "PUT",
      body: { group: "hiddenCharts", key: "morningWeightKg", enabled: false },
    });
    assert.ok(chartPreference.hiddenCharts.includes("morningWeightKg"));

    await assert.rejects(
      () => submitCheckIn({ recovery: {} }, "domain-check-in-patch"),
      (error) => error?.status === 409,
    );
    await submitCheckIn({ recovery: { sleepHours: 6 } }, "domain-check-in-later");
    assert.deepEqual(await submitCheckIn(checkInPatch, "domain-check-in-patch"), patched);
    assert.equal(
      (await admin.collection("paideuo_daily_recovery").getOne(checkIn.id)).measurements.sleepHours,
      6,
    );

    const rollbackDate = "2026-10-12";
    const validEntry = { date: rollbackDate, recovery: { sleepHours: 7 } };
    for (const [badEntry, status, code] of [
      [{ date: "2026-10-13", recovery: { sleepHours: 50 } }, 400, "invalid_item"],
      [{ date: "2026-10-13", recovery: { notes: injectedFailureMarker } }, 409, "write_failed"],
    ]) {
      const operationId = "domain-check-in-" + code;
      await assert.rejects(
        () =>
          domainRequest(owner.client, checkInPath, {
            entries: [validEntry, badEntry],
            operationId,
          }),
        (error) => {
          assert.equal(error.status, status);
          assert.equal(error.response.rolledBack, true);
          assert.equal(error.response.error, 1);
          assert.equal(error.response.created, 0);
          assert.equal(error.response.rows[0].status, "not_committed");
          assert.equal(error.response.rows[1].key, badEntry.date);
          assert.equal(error.response.rows[1].code, code);
          assert.doesNotMatch(JSON.stringify(error.response), /Injected check-in write failure/);
          return true;
        },
      );
      assert.deepEqual(
        await admin.collection("paideuo_import_operations").getFullList({
          filter: admin.filter("operation_id = {:id}", { id: operationId }),
        }),
        [],
      );
      assert.deepEqual(
        await admin.collection("paideuo_daily_recovery").getFullList({
          filter: admin.filter("owner = {:owner} && (date = {:first} || date = {:second})", {
            owner: owner.userId,
            first: rollbackDate,
            second: badEntry.date,
          }),
        }),
        [],
      );
    }

    const tokenCredential = await owner.client.send("/api/paideuo/v1/service-credentials/issue", {
      method: "POST",
      body: {
        label: "ingestion-agent",
        scopes: ["imports:commit", "metrics:write", "workouts:write", "programs:write"],
        allowHistoryRewrite: true,
      },
    });
    const credentialList = await owner.client.send(credentialListPath);
    assert.equal(credentialList.credentials.length, 2);
    const listedCredential = credentialList.credentials.find(
      (credential) => credential.id === tokenCredential.credential.id,
    );
    assert.deepEqual(listedCredential, tokenCredential.credential);
    assert.ok(listedCredential.created);
    assert.deepEqual((await intruder.client.send(credentialListPath)).credentials, []);

    const tokenPreview = await servicePreviewImport(
      baseUrl,
      tokenCredential.plaintextToken,
      concurrentDocument,
    );
    const tokenCommit = await serviceCommitImport(
      baseUrl,
      tokenCredential.plaintextToken,
      concurrentDocument,
      tokenPreview.previewToken,
      { operationId: "integration-service-token-001" },
    );
    assert.equal(
      tokenCommit.audit.provenance.credentialRef,
      `service:${tokenCredential.credential.id}`,
    );

    const replacementWithTokenPreview = await servicePreviewImport(
      baseUrl,
      tokenCredential.plaintextToken,
      replacementDocument,
    );
    assert.equal(replacementWithTokenPreview.conflicting, 0);
    await serviceCommitImport(
      baseUrl,
      tokenCredential.plaintextToken,
      replacementDocument,
      replacementWithTokenPreview.previewToken,
    );

    const rewrittenCompletion = await admin
      .collection("paideuo_session_completions")
      .getFirstListItem(`session = "${scheduledSession.id}"`);
    assert.equal(rewrittenCompletion.notes, "Replacement");

    const domainReplacement = await serviceImportRequest(
      baseUrl,
      "/api/paideuo/v1/service/" + workoutPath,
      tokenCredential.plaintextToken,
      {
        operationId: "domain-workout-replacement",
        results: [{ ...replacementDocument.data, notes: "Domain replacement" }],
      },
    );
    assert.equal(domainReplacement.updated, 1);
    assert.equal(domainReplacement.audit.summary.updated, 1);
    assert.equal(
      (await admin.collection("paideuo_session_completions").getOne(rewrittenCompletion.id)).notes,
      "Domain replacement",
    );

    const intruderProgram = await admin.collection("paideuo_programs").create({
      owner: intruder.userId,
      name: "Intruder program",
      objective: "",
      description: "",
      status: "draft",
    });
    const ownerBoundProgramDocument = structuredClone(initialDocument);
    ownerBoundProgramDocument.data.program.id = intruderProgram.id;
    await assert.rejects(
      () =>
        servicePreviewImport(baseUrl, tokenCredential.plaintextToken, ownerBoundProgramDocument),
      (error) =>
        error?.status === 400 && /Unauthorized program id/.test(error?.response?.message ?? ""),
    );

    await owner.client.send(
      `/api/paideuo/v1/service-credentials/${tokenCredential.credential.id}/revoke`,
      {
        method: "POST",
      },
    );
    await assert.rejects(
      () => servicePreviewImport(baseUrl, tokenCredential.plaintextToken, concurrentDocument),
      (error) => error?.status === 401 && /revoked/.test(error?.response?.message ?? ""),
    );

    const expiredCredential = await owner.client.send("/api/paideuo/v1/service-credentials/issue", {
      method: "POST",
      body: {
        label: "expired-token",
        scopes: ["imports:commit", "metrics:write"],
      },
    });
    const expiredRecord = await admin
      .collection("paideuo_service_credentials")
      .update(expiredCredential.credential.id, { expires_at: "2000-01-01T00:00:00.000Z" });
    assert.equal(expiredRecord.expires_at, "2000-01-01T00:00:00.000Z");
    await assert.rejects(
      () => servicePreviewImport(baseUrl, expiredCredential.plaintextToken, concurrentDocument),
      (error) => error?.status === 401 && /expired/.test(error?.response?.message ?? ""),
    );
    const [concurrentPreviewA, concurrentPreviewB] = await Promise.all([
      previewImport(owner.client, concurrentDocument),
      previewImport(owner.client, concurrentDocument),
    ]);
    const [concurrentA, concurrentB] = await Promise.all([
      commitImport(owner.client, concurrentDocument, concurrentPreviewA.previewToken, {
        operationId: "integration-concurrent-001",
      }),
      commitImport(owner.client, concurrentDocument, concurrentPreviewB.previewToken, {
        operationId: "integration-concurrent-001",
      }),
    ]);
    assert.deepEqual(concurrentA, concurrentB);
    const concurrentRows = await admin.collection("paideuo_daily_recovery").getFullList({
      filter: `owner = "${owner.userId}" && date = "2026-11-20"`,
    });
    assert.equal(concurrentRows.length, 1);

    const conflictingDocument = structuredClone(concurrentDocument);
    conflictingDocument.data.entries[0].recovery.sleepHours = 7;
    await assert.rejects(
      () =>
        commitImport(owner.client, conflictingDocument, concurrentPreviewB.previewToken, {
          operationId: "integration-concurrent-001",
        }),
      (error) => error?.status === 409,
    );
    const rowsAfterConflict = await admin.collection("paideuo_daily_recovery").getFullList({
      filter: `owner = "${owner.userId}" && date = "2026-11-20"`,
    });
    assert.equal(rowsAfterConflict.length, 1);

    const unauthorizedDocument = structuredClone(initialDocument);
    unauthorizedDocument.data.program.id = createdProgram.id;
    await assert.rejects(
      () => previewImport(intruder.client, unauthorizedDocument),
      (error) =>
        error?.status === 400 && /Unauthorized program id/.test(error?.response?.message ?? ""),
    );

    const beforeFailure = await admin.collection("paideuo_programs").getOne(createdProgram.id);
    const failureDocument = structuredClone(scheduleUpdateDocument);
    failureDocument.data.program.description = "Should roll back";
    failureDocument.data.blocks[0].weeks[0].prescriptions[0].workout.components[0].name =
      injectedFailureMarker;
    const failurePreview = await previewImport(owner.client, failureDocument);
    await assert.rejects(
      () =>
        commitImport(owner.client, failureDocument, failurePreview.previewToken, {
          operationId: "integration-rollback-001",
        }),
      (error) =>
        error?.status === 400 &&
        /Injected nested write failure/.test(error?.response?.message ?? ""),
    );
    const afterFailure = await admin.collection("paideuo_programs").getOne(createdProgram.id);
    assert.equal(afterFailure.description, beforeFailure.description);
    const componentRows = await admin.collection("paideuo_training_components").getFullList({
      filter: `name = "${injectedFailureMarker}"`,
    });
    assert.equal(componentRows.length, 0);
    const failedReceipts = await admin.collection("paideuo_import_operations").getFullList({
      filter: 'operation_id = "integration-rollback-001"',
    });
    assert.equal(failedReceipts.length, 0);

    // Start the MCP scenarios with a fresh request-rate window for the same owner.
    await restart();

    const issueMcpCredential = async (scopes, allowHistoryRewrite = false) =>
      (
        await owner.client.send("/api/paideuo/v1/service-credentials/issue", {
          method: "POST",
          body: { label: "mcp-test", scopes, allowHistoryRewrite },
        })
      ).plaintextToken;
    const mcpRequest = (name, args) => ({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
    const callMcp = async (token, name, args) =>
      (
        await serviceImportRequest(
          baseUrl,
          "/api/paideuo/v1/service/mcp",
          token,
          mcpRequest(name, args),
        )
      ).result;
    const expectMcpError = (result, status) => {
      assert.equal(result.isError, true, JSON.stringify(result));
      assert.equal(result.structuredContent.status, status, JSON.stringify(result));
      return result.structuredContent.details;
    };
    const readOnly = await issueMcpCredential(["programs:read"]);
    const missingCommit = await issueMcpCredential([
      "programs:write",
      "workouts:write",
      "metrics:write",
    ]);
    const writer = await issueMcpCredential(
      ["imports:commit", "programs:read", "programs:write", "workouts:write", "metrics:write"],
      true,
    );
    const draftArgs = { name: "MCP draft", externalId: "mcp-draft", operationId: "mcp-draft-1" };
    for (const token of [readOnly, missingCommit]) {
      for (const [tool, args] of [
        ["create_draft", draftArgs],
        ["commit_import", { document: scheduleUpdateDocument, previewToken: "missing" }],
        ["record_workout", { data: workoutDocument.data }],
        ["submit_check_ins", { entries: [validEntry] }],
      ])
        expectMcpError(await callMcp(token, tool, args), 403);
    }

    const ownedRead = await callMcp(readOnly, "get_program", { id: createdProgram.id });
    assert.equal(ownedRead.isError, false);
    const readBlock = ownedRead.structuredContent.blocks.find(({ weeks }) =>
      weeks.some(({ prescriptions }) => prescriptions.length),
    );
    const readPrescription = readBlock.weeks.flatMap(({ prescriptions }) => prescriptions)[0];
    assert.ok(readBlock.slots.some(({ id }) => id === readPrescription.slotId));
    assert.ok(readPrescription.workout.components[0].name);
    expectMcpError(await callMcp(readOnly, "get_program", { id: intruderProgram.id }), 404);

    const draftResult = await callMcp(writer, "create_draft", draftArgs);
    assert.equal(draftResult.isError, false);
    assert.equal(draftResult.structuredContent.created, 1);
    assert.deepEqual(
      (await callMcp(writer, "create_draft", draftArgs)).structuredContent,
      draftResult.structuredContent,
    );
    const existingDraftConflict = expectMcpError(
      await callMcp(writer, "create_draft", {
        name: "Do not overwrite",
        externalId: scheduleUpdateDocument.data.program.externalId,
      }),
      409,
    );
    assert.equal(existingDraftConflict.rows[0].code, "program_exists");

    const change = structuredClone(scheduleUpdateDocument);
    change.data.program.description = "Approved MCP change";
    const mcpPreview = (await callMcp(writer, "preview_import", { document: change }))
      .structuredContent;
    assert.equal(mcpPreview.approvalRequired, true);
    const currentDescription = async () =>
      (await admin.collection("paideuo_programs").getOne(createdProgram.id)).description;
    assert.equal(await currentDescription(), beforeFailure.description);
    const commitArgs = { document: change, previewToken: mcpPreview.previewToken };
    expectMcpError(await callMcp(writer, "commit_import", commitArgs), 409);
    expectMcpError(
      await callMcp(writer, "commit_import", {
        ...commitArgs,
        approvedScheduledPlanChanges: true,
        approvalReceipt: "forged",
      }),
      409,
    );
    const humanMcp = await owner.client.send("/api/paideuo/v1/mcp", {
      method: "POST",
      body: mcpRequest("commit_import", commitArgs),
    });
    expectMcpError(humanMcp.result, 409);
    assert.equal(await currentDescription(), beforeFailure.description);
    await assert.rejects(
      () => domainRequest(intruder.client, "imports/approve", commitArgs),
      (error) => error.status === 409,
    );

    await assert.rejects(
      () => serviceImportRequest(baseUrl, "/api/paideuo/v1/imports/approve", writer, commitArgs),
      (error) => error.status === 401,
    );
    await assert.rejects(
      () => serviceCommitImport(baseUrl, writer, change, mcpPreview.previewToken),
      (error) => error.status === 409,
    );
    await assert.rejects(
      () => serviceImportRequest(baseUrl, "/api/paideuo/v1/service/programs", writer, change.data),
      (error) => error.status === 409 && error.response.rows[0].code === "approval_required",
    );

    const { approvalReceipt } = await domainRequest(owner.client, "imports/approve", commitArgs);
    const otherPreview = (await callMcp(writer, "preview_import", { document: change }))
      .structuredContent;
    expectMcpError(
      await callMcp(writer, "commit_import", {
        ...commitArgs,
        previewToken: otherPreview.previewToken,
        approvalReceipt,
      }),
      409,
    );
    const approvedCommit = await callMcp(writer, "commit_import", {
      ...commitArgs,
      approvalReceipt,
    });
    assert.equal(approvedCommit.isError, false, JSON.stringify(approvedCommit));
    assert.equal(approvedCommit.structuredContent.audit.summary.approval.approvedBy, owner.userId);
    assert.deepEqual(
      (await callMcp(writer, "commit_import", { ...commitArgs, approvalReceipt }))
        .structuredContent,
      approvedCommit.structuredContent,
    );
    assert.equal(await currentDescription(), change.data.program.description);
    const noOpPreview = (await callMcp(writer, "preview_import", { document: change }))
      .structuredContent;
    assert.equal(noOpPreview.approvalRequired, false);
    const noOpCommit = await callMcp(writer, "commit_import", {
      document: change,
      previewToken: noOpPreview.previewToken,
    });
    assert.equal(noOpCommit.structuredContent.rows.unchanged, true);
    expectMcpError(await callMcp(writer, "commit_import", { document: change }), 400);

    const laterChange = structuredClone(change);
    laterChange.data.program.objective = "A later MCP change";
    const laterPreview = (await callMcp(writer, "preview_import", { document: laterChange }))
      .structuredContent;
    const laterArgs = { document: laterChange, previewToken: laterPreview.previewToken };
    const laterApproval = await domainRequest(owner.client, "imports/approve", laterArgs);
    await admin.collection("paideuo_program_schedules").update(schedule.id, {
      source_revision: "new-schedule-revision",
    });
    expectMcpError(await callMcp(writer, "commit_import", { ...laterArgs, ...laterApproval }), 409);
    assert.equal(
      (await admin.collection("paideuo_programs").getOne(createdProgram.id)).objective,
      change.data.program.objective,
    );

    const draftProgramId = draftResult.structuredContent.rows[0].programId;
    await admin.collection("paideuo_programs").update(draftProgramId, { status: "completed" });
    const completedChange = {
      schema: "paideuo",
      version: 1,
      kind: "program",
      data: {
        program: { externalId: draftArgs.externalId, name: "New name", status: "completed" },
        blocks: [],
      },
    };
    const completedPreview = (
      await callMcp(writer, "preview_import", { document: completedChange })
    ).structuredContent;
    assert.equal(completedPreview.approvalRequired, false);
    assert.match(completedPreview.items[0].error, /read-only/);
    expectMcpError(
      await callMcp(writer, "commit_import", {
        document: completedChange,
        previewToken: completedPreview.previewToken,
      }),
      409,
    );
    assert.equal(
      (await admin.collection("paideuo_programs").getOne(draftProgramId)).name,
      draftArgs.name,
    );

    const entry = { date: "2026-10-14", recovery: { sleepHours: 7 } };
    const checkInConflict = expectMcpError(
      await callMcp(writer, "submit_check_ins", {
        entries: [entry, entry],
      }),
      409,
    );
    assert.equal(checkInConflict.rolledBack, true);
    assert.ok(checkInConflict.rows.every(({ code }) => code === "duplicate_target"));
    const mcpCheckIns = () =>
      admin.collection("paideuo_daily_recovery").getFullList({
        filter: admin.filter("owner = {:owner} && date = {:date}", {
          owner: owner.userId,
          date: entry.date,
        }),
      });
    assert.equal((await mcpCheckIns()).length, 0);
    const checkInArgs = { entries: [entry], operationId: "mcp-check-in-1" };
    const checkInResult = await callMcp(writer, "submit_check_ins", checkInArgs);
    assert.equal(checkInResult.structuredContent.created, 1);
    assert.deepEqual(
      (await callMcp(writer, "submit_check_ins", checkInArgs)).structuredContent,
      checkInResult.structuredContent,
    );
    assert.equal((await mcpCheckIns()).length, 1);

    const workoutArgs = {
      data: { ...replacementDocument.data, notes: "MCP workout result" },
      operationId: "mcp-workout-1",
      replaceExistingCompletion: true,
    };
    const workoutResult = await callMcp(writer, "record_workout", workoutArgs);
    assert.equal(workoutResult.structuredContent.updated, 1, JSON.stringify(workoutResult));
    assert.deepEqual(
      (await callMcp(writer, "record_workout", workoutArgs)).structuredContent,
      workoutResult.structuredContent,
    );
    assert.equal(
      (await admin.collection("paideuo_session_completions").getOne(rewrittenCompletion.id)).notes,
      workoutArgs.data.notes,
    );
  });
});

test("PocketBase upgrades historical component results and rolls back failed completion edits", async () => {
  await withPocketBase(
    async ({ admin, baseUrl, upgrade }) => {
      const { client, userId } = await createAuthedUser(admin, baseUrl, "legacy-results");
      const date = "2026-01-05";
      const createSession = (components, operationId) =>
        admin.collection("paideuo_scheduled_sessions").create({
          owner: userId,
          timezone: "UTC",
          operation_id: operationId,
          scheduled_date: date,
          original_date: date,
          slot_position: 1,
          prescription_snapshot: { title: "Strength", components },
          status: "completed",
        });
      const session = await createSession(
        [{ name: "Squat" }, { name: "Press" }, { name: "Row" }, { name: "Carry", key: "carry" }],
        "legacy-component-session",
      );
      const sessionOnly = await createSession([{ name: "Cooldown" }], "legacy-session-only");
      const completions = admin.collection("paideuo_session_completions");
      const results = admin.collection("paideuo_workout_component_results");
      const completion = await completions.create({
        session: session.id,
        completed_date: date,
        actual_duration_min: 50,
        session_rpe: 7,
        notes: "Legacy completion",
        external_id: "legacy-import",
      });
      await completions.create({
        session: sessionOnly.id,
        completed_date: date,
        notes: "Legacy session without component results",
      });
      const squat = await results.create({
        session: session.id,
        component_key: "imported-squat",
        planned_position: 1,
        name: "Squat",
        completed: true,
        sets_completed: 3,
        reps_completed: "5",
        actual_load: { value: 60, unit: "kg" },
        rpe: 6,
      });
      const press = await results.create({
        session: session.id,
        component_key: "imported-press",
        planned_position: 2,
        name: "Press",
        completed: true,
      });
      const calendar = () => client.send(`/api/paideuo/calendar?start=${date}&end=${date}`);
      const readSession = async () => (await calendar()).find(({ id }) => id === session.id);
      const save = (current, body) =>
        client.send(`/api/paideuo/calendar/sessions/${session.id}/execution`, {
          method: "PATCH",
          body: {
            action: "edit-completion",
            revision: current.revision,
            completion: current.completion,
            ...body,
          },
        });
      const beforeUpgrade = await readSession();
      await upgrade();

      const migrated = await readSession();
      assert.equal(migrated.status, "completed");
      assert.deepEqual(migrated.completion, beforeUpgrade.completion);
      assert.notEqual(migrated.revision, beforeUpgrade.revision);
      const [squatKey, pressKey, rowKey, carryKey] = migrated.prescription.components.map(
        ({ key }) => key,
      );
      assert.equal(squatKey, squat.component_key);
      assert.equal(pressKey, press.component_key);
      assert.match(rowKey, /^snapshot:[a-f0-9]{64}$/);
      assert.equal(carryKey, "carry");
      assert.deepEqual(migrated.componentResults, [
        {
          componentKey: squatKey,
          load: { value: 60, unit: "kg" },
          sets: 3,
          reps: "5",
          rpe: 6,
          durationMin: null,
          rounds: null,
          runningMin: null,
          walkingMin: null,
          continuousBoutMin: null,
          aerobicModality: null,
          notes: "",
          observation: null,
        },
        {
          componentKey: pressKey,
          load: null,
          sets: null,
          reps: null,
          rpe: null,
          durationMin: null,
          rounds: null,
          runningMin: null,
          walkingMin: null,
          continuousBoutMin: null,
          aerobicModality: null,
          notes: "",
          observation: null,
        },
      ]);
      const sessionOnlyState = (await calendar()).find(({ id }) => id === sessionOnly.id);
      assert.equal(sessionOnlyState.status, "completed");
      assert.equal(sessionOnlyState.completion.notes, "Legacy session without component results");
      assert.deepEqual(sessionOnlyState.componentResults, []);
      const editedSquat = { ...migrated.componentResults[0], rpe: 8 };
      const emptyRow = { ...migrated.componentResults[1], componentKey: rowKey };

      await assert.rejects(
        () => save(beforeUpgrade, { componentResults: [editedSquat] }),
        (error) => error.status === 409,
      );
      for (const componentResults of [[editedSquat, editedSquat], [{ componentKey: "unknown" }]]) {
        await assert.rejects(
          () => save(migrated, { componentResults }),
          (error) => error.status === 400,
        );
      }

      await assert.rejects(
        () =>
          save(migrated, {
            completion: { ...migrated.completion, notes: "Should roll back" },
            componentResults: [
              editedSquat,
              emptyRow,
              { componentKey: carryKey, notes: injectedFailureMarker },
            ],
          }),
        (error) =>
          error.status === 400 &&
          /Injected component result write failure/.test(error.response.message),
      );
      assert.deepEqual(await readSession(), migrated);
      assert.equal((await results.getOne(squat.id)).rpe, 6);
      assert.equal((await results.getOne(press.id)).component_key, pressKey);
      assert.equal((await completions.getOne(completion.id)).notes, "Legacy completion");

      const edited = await save(migrated, { componentResults: [emptyRow, editedSquat] });
      assert.deepEqual(edited.componentResults, [editedSquat, emptyRow]);
      assert.equal(edited.completion.sessionRpe, 7);
      assert.equal((await results.getOne(squat.id)).rpe, 8);
      await assert.rejects(
        () => results.getOne(press.id),
        (error) => error.status === 404,
      );
      const refreshed = await readSession();
      assert.equal(refreshed.revision, edited.revision);
      assert.deepEqual(refreshed.componentResults, edited.componentResults);
      await assert.rejects(
        () => save(migrated, { componentResults: migrated.componentResults }),
        (error) => error.status === 409,
      );
      const legacyClient = await save(refreshed, {
        completion: { ...refreshed.completion, notes: "Saved without a component payload" },
      });
      assert.deepEqual(legacyClient.componentResults, edited.componentResults);
      assert.deepEqual((await readSession()).componentResults, edited.componentResults);
    },
    { pendingMigration: "1760000021_component_workout_results.js" },
  );
});

test("imported Winter GPP intervals and saved component results reach weekly metrics", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client, userId } = await createAuthedUser(admin, baseUrl, "aerobic-metrics");
    const document = makeProgramDocument();
    document.data.program.name = "Winter GPP";
    const [block] = document.data.blocks;
    document.data.blocks = [block];
    block.durationWeeks = 3;
    block.slots = [
      { externalId: "tue", weekday: 2, position: 1, label: "Jogging" },
      { externalId: "wed", weekday: 3, position: 2, label: "Cycling and mobility" },
      { externalId: "sat", weekday: 6, position: 3, label: "Endurance and sauna" },
    ];
    const workout = (slotExternalId, components) => ({
      slotExternalId,
      workout: { title: slotExternalId, sessionType: "other", components },
    });
    const component = (key, durationMin, classification = "aerobic") => ({
      key,
      name: key,
      durationMin,
      classification,
    });
    block.weeks = [
      [3, 300],
      [4, 300],
      [2, 600],
    ].map(([repetitions, seconds], index) => {
      const run = {
        ...component("run", null),
        targets: {
          repetitions,
          segments: [
            { type: "warmup", duration_seconds: 120, modality: "walking" },
            { type: "work", duration_seconds: seconds, modality: "running" },
            { type: "recovery", duration_seconds: 60, modality: "walking" },
          ],
        },
      };
      return {
        externalId: `week-${index + 1}`,
        position: index + 1,
        weekType: "normal",
        prescriptions: [
          workout("tue", [run]),
          ...(index === 0
            ? [
                workout("wed", [component("cycle", 30), component("mobility", 10, "mobility")]),
                workout("sat", [
                  component("endurance", 40),
                  component("sauna", 15, "other"),
                  { key: "legacy", name: "Legacy", durationMin: 10 },
                ]),
              ]
            : []),
        ],
      };
    });
    const preview = await previewImport(client, document);
    await commitImport(client, document, preview.previewToken);
    const repeatedPreview = await previewImport(client, document);
    assert.deepEqual(
      repeatedPreview.items.filter(({ status }) => status !== "skip"),
      [],
    );
    const program = await admin
      .collection("paideuo_programs")
      .getFirstListItem(admin.filter("owner = {:owner}", { owner: userId }));
    const path = `/api/paideuo/programs/${program.id}/schedule`;
    const schedule = { startDate: "2026-01-05", timezone: "UTC" };
    const { revision } = await client.send(path + "/preview", { method: "POST", body: schedule });
    await client.send(path, { method: "POST", body: { ...schedule, revision } });

    const weekly = async (start) =>
      (await client.send(`/api/paideuo/metrics?view=weekly&program=${program.id}&start=${start}`))
        .total.compliance;
    const [first, second, third] = await Promise.all(
      ["2026-01-06", "2026-01-13", "2026-01-20"].map(weekly),
    );
    assert.deepEqual(
      [first, second, third].map((week) => week.plannedRunningMinutes),
      [15, 20, 20],
    );
    assert.deepEqual(
      [first, second, third].map((week) => week.plannedContinuousBoutMinutes),
      [5, 5, 10],
    );
    assert.deepEqual(
      [first, second, third].map((week) => week.plannedWalkingMinutes),
      [5, 6, 4],
    );
    assert.deepEqual(
      [first, second, third].map((week) => week.plannedAerobicMinutes),
      [90, 26, 24],
    );

    const sessions = await client.send("/api/paideuo/calendar?start=2026-01-05&end=2026-01-11");
    const [tuesday, wednesday, saturday] = sessions;
    const complete = (session, componentResults) =>
      client.send(`/api/paideuo/calendar/sessions/${session.id}/execution`, {
        method: "PATCH",
        body: {
          action: "complete",
          revision: session.revision,
          completion: { completedDate: session.scheduledDate, actualDurationMin: 50 },
          componentResults,
        },
      });
    await assert.rejects(
      () =>
        complete(tuesday, [
          { componentKey: "run", durationMin: 15, runningMin: 20, walkingMin: 5 },
        ]),
      (error) => error.status === 400 && /elapsed component duration/.test(error.response.message),
    );
    await assert.rejects(
      () => complete(tuesday, [{ componentKey: "run", runningMin: 12, continuousBoutMin: 13 }]),
      (error) => error.status === 400 && /longest continuous bout/.test(error.response.message),
    );
    await complete(tuesday, []);
    const missing = await weekly("2026-01-06");
    assert.equal(missing.aerobicMinutes, null);
    assert.deepEqual(missing.aerobicCoverage, { measured: 0, specified: 1 });

    await complete(wednesday, [
      { componentKey: "cycle", durationMin: 25, aerobicModality: "Cycling", continuousBoutMin: 20 },
      { componentKey: "mobility", durationMin: 10 },
    ]);
    await complete(saturday, [
      {
        componentKey: "endurance",
        runningMin: 30,
        walkingMin: 4,
        continuousBoutMin: 12,
        aerobicModality: "Run/walk",
      },
      { componentKey: "sauna", durationMin: 15 },
      { componentKey: "legacy", durationMin: 10 },
    ]);
    const measured = await weekly("2026-01-06");
    assert.equal(measured.actualMinutes, 150);
    assert.equal(measured.aerobicMinutes, 59);
    assert.equal(measured.actualRunningMinutes, 30);
    assert.equal(measured.actualWalkingMinutes, 4);
    assert.equal(measured.actualContinuousBoutMinutes, 20);
    assert.deepEqual(measured.aerobicByModality, { cycling: 25, "run/walk": 34 });
    assert.deepEqual(measured.aerobicCoverage, { measured: 2, specified: 3 });
  });
});

test("invalid prescription segment text cannot become a save payload", async () => {
  const { componentPayload, segmentError } =
    await import("../../../apps/web/src/features/prescriptions/components.ts");
  const draft = { key: 0, name: "Intervals", instructions: "" };
  for (const value of ["[", "[]", '[{"type":"work","duration_seconds":-1}]']) {
    assert.match(segmentError(value), /nonempty JSON array/);
    assert.throws(
      () => componentPayload({ ...draft, targets: { segments: [value] } }),
      /nonempty JSON array/,
    );
  }
  const segments = [{ type: "work", duration_seconds: 60, modality: "running" }];
  const value = JSON.stringify(segments);
  assert.equal(segmentError(value), "");
  assert.deepEqual(
    componentPayload({ ...draft, targets: { segments: [value] } }).targets.segments,
    segments,
  );
});

test("archived programs can be unscheduled after a schedule revision", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client } = await createAuthedUser(admin, baseUrl, "archived-unschedule");
    const document = makeProgramDocument();
    const preview = await previewImport(client, document);
    const { rows } = await commitImport(client, document, preview.previewToken);
    const root = `/api/paideuo/programs/${rows.programId}`;
    const post = (action, body) => client.send(root + action, { method: "POST", body });
    const start = { startDate: "2026-01-05", timezone: "UTC" };
    const { revision } = await post("/schedule/preview", start);
    const schedule = await post("/schedule", { ...start, revision });
    const receipt = await admin.collection("paideuo_schedule_revision_receipts").create({
      schedule: schedule.id,
      operation_id: "2f946a91-409c-4646-b62f-010c5adbcd04",
      request_hash: "a".repeat(64),
      applied: 1,
    });
    const sessions = admin.collection("paideuo_scheduled_sessions");
    const filter = admin.filter("schedule = {:id}", { id: schedule.id });

    await post("/archive", { unscheduleWorkouts: false });
    assert.equal((await client.send(root)).scheduled, true);
    assert.ok((await sessions.getFullList({ filter })).length > 0);

    await post("/unschedule");
    const program = await client.send(root);
    assert.equal(program.status, "archived");
    assert.equal(program.scheduled, false);
    assert.deepEqual(await sessions.getFullList({ filter }), []);
    await assert.rejects(
      admin.collection("paideuo_schedule_revision_receipts").getOne(receipt.id),
      { status: 404 },
    );
  });
});

test("program deletion removes owned data and preserves independent copies", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client, userId } = await createAuthedUser(admin, baseUrl, "delete-program");
    const { client: other } = await createAuthedUser(admin, baseUrl, "delete-program-other");
    const document = makeProgramDocument();
    const preview = await previewImport(client, document);
    const { rows } = await commitImport(client, document, preview.previewToken, {
      operationId: "delete-program-import",
    });
    const domainImport = await domainRequest(client, "programs", {
      document,
      operationId: "delete-program-domain-import",
    });
    assert.equal(domainImport.rows[0].programId, rows.programId);
    const root = `/api/paideuo/programs/${rows.programId}`;
    const post = (action, body) => client.send(root + action, { method: "POST", body });
    const { id: copyId } = await post("/duplicate", {
      operationId: "2f946a91-409c-4646-b62f-010c5adbcd04",
    });
    const start = { startDate: "2026-01-05", timezone: "UTC" };
    const { revision } = await post("/schedule/preview", start);
    const schedule = await post("/schedule", { ...start, revision });
    const [session] = await admin.collection("paideuo_scheduled_sessions").getFullList({
      filter: admin.filter("schedule = {:id}", { id: schedule.id }),
    });
    await admin.collection("paideuo_session_completions").create({
      session: session.id,
      completed_date: session.scheduled_date,
    });
    await admin.collection("paideuo_workout_component_results").create({
      session: session.id,
      component_key: "warm-up",
      planned_position: 1,
      name: "Warm-up",
      completed: true,
    });
    await admin.collection("paideuo_heart_rate_recordings").create({
      owner: userId,
      session: session.id,
      source_workout_key: "linked-workout",
      started_at: `${session.scheduled_date}T12:00:00Z`,
      ended_at: `${session.scheduled_date}T13:00:00Z`,
      timezone: "UTC",
      device: { name: "Test device" },
      units: "bpm",
      algorithm: { name: "Test algorithm" },
    });
    await admin.collection("paideuo_schedule_revision_receipts").create({
      schedule: schedule.id,
      operation_id: "2f946a91-409c-4646-b62f-010c5adbcd05",
      request_hash: "a".repeat(64),
      applied: 1,
    });
    const { blockId, weekId } = session.source_attribution;
    await admin.collection("paideuo_weekly_reviews").create({
      program: rows.programId,
      source_block: blockId,
      source_week: weekId,
      week_label: "Week 1",
      block_label: "Base",
    });

    await assert.rejects(other.send(root + "/delete", { method: "POST" }), { status: 404 });
    assert.equal((await client.send(root)).scheduled, true);
    await post("/archive");
    await post("/delete");
    await assert.rejects(client.send(root), { status: 404 });
    const copyPath = `/api/paideuo/programs/${copyId}`;
    assert.equal((await client.send(copyPath)).blocks.length, 2);
    await client.send(copyPath, { method: "DELETE" });

    for (const collection of [
      "programs",
      "blocks",
      "program_weeks",
      "session_slots",
      "session_prescriptions",
      "training_components",
      "program_schedules",
      "scheduled_sessions",
      "session_completions",
      "workout_component_results",
      "heart_rate_recordings",
      "schedule_revision_receipts",
      "weekly_reviews",
      "program_duplications",
      "import_operations",
    ]) {
      assert.deepEqual(
        await admin.collection("paideuo_" + collection).getFullList(),
        [],
        collection,
      );
    }
  });
});

test("program deletion works on installations without import receipt storage", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client, userId } = await createAuthedUser(admin, baseUrl, "delete-without-receipts");
    const program = await admin.collection("paideuo_programs").create({
      owner: userId,
      name: "Program without import receipts",
      status: "draft",
    });
    await admin.collections.delete("paideuo_import_operations");

    const root = `/api/paideuo/programs/${program.id}`;
    assert.deepEqual(await client.send(root + "/delete", { method: "POST" }), {
      id: program.id,
    });
    await assert.rejects(client.send(root), { status: 404 });
  });
});

test("prescription ranges survive import, editing, templates, block duplication and scheduling", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client } = await createAuthedUser(admin, baseUrl, "prescription-ranges");
    const request = (path, method = "GET", body) => client.send(path, { method, body });
    const document = makeProgramDocument();
    const [rangeBlock, scalarBlock] = document.data.blocks;
    const ranges = {
      plannedDurationMin: 35,
      plannedDurationMax: 40,
      plannedRpeMin: 6,
      plannedRpeMax: 7,
    };
    const components = [
      {
        key: "cycle",
        name: "Cycle",
        instructions: "Steady",
        classification: "aerobic",
        durationMin: 35,
        durationMax: 40,
        targets: { intensity: { min: 6, max: 7, scale: "RPE" } },
      },
      { key: "zero", name: "Zero", instructions: "", durationMin: 0, durationMax: 0 },
    ];
    Object.assign(rangeBlock.weeks[0].prescriptions[0].workout, ranges, { components });
    scalarBlock.weeks[0].prescriptions[0].workout.plannedDurationMin = 35;

    const preview = await previewImport(client, document);
    const imported = await commitImport(client, document, preview.previewToken);
    const root = `/api/paideuo/programs/${imported.rows.programId}`;
    const location = async (blockId, slotId) => {
      const [week] = await admin.collection("paideuo_program_weeks").getFullList({
        filter: admin.filter("block = {:block}", { block: blockId }),
        sort: "position",
      });
      const slot = slotId
        ? null
        : await admin
            .collection("paideuo_session_slots")
            .getFirstListItem(admin.filter("block = {:block}", { block: blockId }));
      return `${root}/blocks/${blockId}/weeks/${week.id}/cells/${slotId ?? slot.id}`;
    };
    const findBlock = (externalId) =>
      admin.collection("paideuo_blocks").getFirstListItem(
        admin.filter("program = {:program} && external_id = {:externalId}", {
          program: imported.rows.programId,
          externalId,
        }),
      );
    const [block, scalar] = await Promise.all([
      findBlock(rangeBlock.externalId),
      findBlock(scalarBlock.externalId),
    ]);
    const cellPath = await location(block.id);
    const assertRanges = (prescription, expected = ranges) => {
      for (const [key, value] of Object.entries(expected)) assert.equal(prescription[key], value);
      const [cycle, zero] = prescription.components;
      assert.deepEqual(
        Object.fromEntries(Object.keys(components[0]).map((key) => [key, cycle[key]])),
        components[0],
      );
      assert.equal(zero.durationMin, 0);
      assert.equal(zero.durationMax, 0);
    };
    const first = await request(cellPath);
    assertRanges(first.prescription);
    const repeated = await previewImport(client, document);
    assert.deepEqual(
      repeated.items.filter(({ status }) => status !== "skip"),
      [],
    );
    assert.equal(
      (await commitImport(client, document, repeated.previewToken)).rows.unchanged,
      true,
    );

    const patch = (path, cell, changes) =>
      request(path, "PATCH", { ...cell.prescription, revision: cell.revision, ...changes });
    const scalarPath = await location(scalar.id);
    const scalarCell = await request(scalarPath);
    assert.equal(scalarCell.prescription.plannedDurationMin, 35);
    assert.equal(scalarCell.prescription.plannedDurationMax, null);
    await patch(scalarPath, scalarCell, { title: "Edited scalar" });
    const editedScalar = (await request(scalarPath)).prescription;
    assert.equal(editedScalar.title, "Edited scalar");
    assert.equal(editedScalar.plannedDurationMin, 35);
    assert.equal(editedScalar.plannedDurationMax, null);
    assert.equal(editedScalar.plannedRpeMin, null);
    assert.equal(editedScalar.components[0].durationMax, null);

    const cycle = first.prescription.components[0];
    for (const changes of [
      { plannedDurationMax: 34 },
      { plannedRpeMax: 5 },
      { components: [{ ...cycle, durationMax: 34 }] },
      { components: [{ ...cycle, targets: { intensity: { min: 7, max: 6, scale: "RPE" } } }] },
    ]) {
      await assert.rejects(
        () => patch(cellPath, first, changes),
        (error) => error.status === 400,
      );
    }
    assert.deepEqual(await request(cellPath), first);
    await patch(cellPath, first, { plannedDurationMin: 0, plannedDurationMax: 0 });
    const zeroSession = await request(cellPath);
    assertRanges(zeroSession.prescription, {
      ...ranges,
      plannedDurationMin: 0,
      plannedDurationMax: 0,
    });
    // Clearing a stored zero changes presence even though PocketBase's numeric value stays zero.
    await patch(cellPath, zeroSession, {
      ...ranges,
      components: [cycle, { ...components[1], durationMax: null }],
    });
    const cleared = await request(cellPath);
    assert.equal(cleared.prescription.components[1].durationMax, null);
    await patch(cellPath, cleared, { components });
    const edited = await request(cellPath);
    assertRanges(edited.prescription);

    const { id: duplicateId } = await request(`${root}/blocks/${block.id}/duplicate`, "POST", {
      destinationProgramId: imported.rows.programId,
    });
    assertRanges((await request(await location(duplicateId))).prescription);

    const templates = "/api/paideuo/templates";
    const readTemplate = async (id) =>
      (await request(templates)).find((template) => template.id === id);
    const { id: savedTemplate } = await request(cellPath + "/template", "POST", {
      name: "Range template",
      revision: edited.revision,
    });
    const fromCell = await readTemplate(savedTemplate);
    assertRanges(fromCell);
    const { id: templateId } = await request(templates, "POST", {
      ...fromCell,
      name: "Range baseline",
    });
    const template = await readTemplate(templateId);
    assertRanges(template);
    const slots = `${root}/blocks/${block.id}/slots`;
    const { id: baselineSlot } = await request(slots, "POST", { weekday: 2, label: "Baseline" });
    await request(`${slots}/${baselineSlot}/baseline`, "PATCH", { templateId });
    assert.equal((await request(`${root}/blocks/${block.id}/initialize-weeks`, "POST")).created, 1);
    assertRanges((await request(await location(block.id, baselineSlot))).prescription);

    const { id: insertedSlot } = await request(slots, "POST", { weekday: 3, label: "Inserted" });
    const insertedPath = await location(block.id, insertedSlot);
    // Submit the same fields the week editor uses when inserting a template.
    await patch(insertedPath, await request(insertedPath), {
      ...template,
      title: template.name,
      notes: "",
    });
    assertRanges((await request(insertedPath)).prescription);

    const schedule = { startDate: "2026-01-05", timezone: "UTC" };
    const { revision } = await request(root + "/schedule/preview", "POST", schedule);
    await request(root + "/schedule", "POST", { ...schedule, revision });
    const calendar = () => request("/api/paideuo/calendar?start=2026-01-05&end=2026-01-07");
    const before = await calendar();
    assert.equal(before.length, 3);
    for (const session of before) assertRanges(session.prescription);
    await patch(cellPath, await request(cellPath), { plannedDurationMax: 45, plannedRpeMax: 8 });
    assert.deepEqual(await calendar(), before);

    const { id: oneOffId } = await request("/api/paideuo/calendar/sessions", "POST", {
      scheduledDate: "2026-01-07",
      timezone: "UTC",
      operationId: crypto.randomUUID(),
      prescription: { ...edited.prescription, plannedDurationMin: 0, plannedDurationMax: 0 },
    });
    const oneOff = (await calendar()).find(({ id }) => id === oneOffId);
    assertRanges(oneOff.prescription, { ...ranges, plannedDurationMin: 0, plannedDurationMax: 0 });

    const programFilter = "&program=" + imported.rows.programId;
    const weeklyPath = "/api/paideuo/v1/metrics?view=weekly&start=2026-01-07";
    const weekly = await request(weeklyPath);
    const programWeek = await request(weeklyPath + programFilter);
    assert.deepEqual(weekly.window, { start: "2026-01-05", end: "2026-01-11" });
    assert.deepEqual(programWeek.window, weekly.window);
    assert.equal(weekly.total.compliance.scheduled, programWeek.total.compliance.scheduled + 1);

    const customPath = "/api/paideuo/v1/metrics?view=custom&start=2026-01-05&end=2026-01-07";
    assert.equal((await request(customPath)).total.compliance.scheduled, 4);
    assert.equal((await request(customPath + programFilter)).total.compliance.scheduled, 3);
  });
});

test("Library routines survive programming and scheduling with separate results for each round", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client } = await createAuthedUser(admin, baseUrl, "routine-owner");
    const { client: other } = await createAuthedUser(admin, baseUrl, "routine-other");
    const request = (path, method = "GET", body) => client.send(path, { method, body });
    const library = "/api/paideuo/routines";
    const issue = async (account, scopes) =>
      (
        await account.send("/api/paideuo/v1/service-credentials/issue", {
          method: "POST",
          body: { label: "Routine CRUD", scopes },
        })
      ).plaintextToken;
    const reader = await issue(client, ["programs:read"]);
    const writer = await issue(client, ["programs:read", "programs:write"]);
    const otherWriter = await issue(other, ["programs:read", "programs:write"]);
    const call = async (name, args = {}, token = writer) =>
      (
        await serviceImportRequest(baseUrl, "/api/paideuo/v1/service/mcp", token, {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        })
      ).result;
    const mcp = async (name, args, token) => {
      const result = await call(name, args, token);
      assert.equal(result.isError, false, JSON.stringify(result));
      return result.structuredContent;
    };

    const routine = await mcp("create_routine", {
      name: "Technique circuit",
      components: [
        { name: "Easy traverses", targets: { sets: 2 } },
        { name: "Rest", durationMin: 2 },
      ],
    });
    assert.deepEqual(await request(library), [routine]);
    assert.deepEqual(await other.send(library), []);
    assert.deepEqual(await mcp("list_routines", {}, reader), { items: [routine] });
    assert.deepEqual(await mcp("list_routines", {}, otherWriter), { items: [] });
    const routineId = routine.id;
    assert.deepEqual(await mcp("get_routine", { routineId }, reader), routine);
    assert.equal(
      (await call("get_routine", { routineId }, otherWriter)).structuredContent.status,
      404,
    );
    assert.equal(
      (await call("edit_routine", { routineId, name: "Blocked" }, reader)).structuredContent.status,
      403,
    );
    assert.equal(
      (await call("edit_routine", { routineId, name: "Blocked" }, otherWriter)).structuredContent
        .status,
      404,
    );
    assert.equal(
      (await call("edit_routine", { routineId, components: [] })).structuredContent.status,
      400,
    );
    const renamed = await mcp("edit_routine", { routineId, name: "Renamed circuit" });
    assert.deepEqual(renamed, { ...routine, name: "Renamed circuit" });
    const replaced = await mcp("edit_routine", {
      routineId,
      components: [...routine.components].reverse(),
    });
    assert.deepEqual(replaced, { ...renamed, components: [...routine.components].reverse() });
    assert.deepEqual(await request(`${library}/${routineId}`), replaced);
    await assert.rejects(() => other.send(`${library}/${routine.id}`, { method: "DELETE" }), {
      status: 404,
    });

    const components = [1, 2].flatMap((round) =>
      routine.components.map((component, index) => ({
        ...component,
        key: `round-${round}-component-${index}`,
        routine: { id: "workout-placement", name: routine.name, round },
      })),
    );
    const templatePath = "/api/paideuo/templates";
    const { id: templateId } = await request(templatePath, "POST", {
      name: "Circuit session",
      sessionType: "climbing",
      components,
    });
    assert.deepEqual((await request(`${templatePath}/${templateId}`)).components, components);

    const document = makeProgramDocument();
    const preview = await previewImport(client, document);
    const {
      rows: { programId },
    } = await commitImport(client, document, preview.previewToken);
    const root = `/api/paideuo/programs/${programId}`;
    const block = await admin
      .collection("paideuo_blocks")
      .getFirstListItem(admin.filter("program = {:programId} && position = 1", { programId }));
    const filter = admin.filter("block = {:id}", { id: block.id });
    const [week, slot] = await Promise.all([
      admin.collection("paideuo_program_weeks").getFirstListItem(filter),
      admin.collection("paideuo_session_slots").getFirstListItem(filter),
    ]);
    const cellPath = `${root}/blocks/${block.id}/weeks/${week.id}/cells/${slot.id}`;
    const cell = await request(cellPath);
    await mcp("edit_program_workout", {
      programId,
      blockId: block.id,
      weekId: week.id,
      slotId: slot.id,
      revision: cell.revision,
      components,
    });
    assert.deepEqual(
      (await request(cellPath)).prescription.components,
      components.map((component, index) => ({ ...component, position: index + 1 })),
    );
    const program = await mcp("get_program", { id: programId });
    assert.deepEqual(
      program.blocks[0].weeks[0].prescriptions[0].workout.components.map(({ key, routine }) => ({
        key,
        routine,
      })),
      components.map(({ key, routine }) => ({ key, routine })),
    );
    const date = "2026-01-05";
    const schedule = { startDate: date, timezone: "UTC" };
    const { revision } = await request(root + "/schedule/preview", "POST", schedule);
    await request(root + "/schedule", "POST", { ...schedule, revision });

    const { id: oneOffId } = await request("/api/paideuo/calendar/sessions", "POST", {
      scheduledDate: date,
      timezone: "UTC",
      operationId: crypto.randomUUID(),
      prescription: { ...cell.prescription, title: "One-off circuit", components },
    });
    assert.deepEqual(await mcp("delete_routine", { routineId }), { id: routineId, deleted: true });
    assert.deepEqual(await request(library), []);
    const sessions = await request(`/api/paideuo/calendar?start=${date}&end=${date}`);
    assert.equal(sessions.length, 2);
    for (const { prescription } of sessions) assert.deepEqual(prescription.components, components);

    const oneOff = sessions.find(({ id }) => id === oneOffId);
    const result = await request(`/api/paideuo/calendar/sessions/${oneOffId}/execution`, "PATCH", {
      action: "complete",
      revision: oneOff.revision,
      completion: { completedDate: date, actualDurationMin: 15, sessionRpe: 5 },
      componentResults: [
        { componentKey: components[0].key, sets: 2 },
        { componentKey: components[2].key, sets: 3 },
      ],
    });
    assert.deepEqual(
      result.componentResults.map(({ componentKey, sets }) => ({ componentKey, sets })),
      [
        { componentKey: components[0].key, sets: 2 },
        { componentKey: components[2].key, sets: 3 },
      ],
    );
  });
});

test("component RPE requires a minimum when a maximum is provided", async () => {
  const { componentPayload, targetRangeError } =
    await import("../../../apps/web/src/features/prescriptions/components.ts");
  const draft = { key: 0, name: "Cycle", instructions: "" };
  const payload = (intensity) => componentPayload({ ...draft, targets: { intensity } });
  assert.match(targetRangeError("intensity", ["", "7"]), /Enter a minimum RPE/);
  assert.throws(() => payload(["", "7"]), /Enter a minimum RPE/);
  assert.deepEqual(payload(["6", ""]).targets.intensity, { value: 6, scale: "RPE" });
  assert.deepEqual(payload(["6", "7"]).targets.intensity, { min: 6, max: 7, scale: "RPE" });
});

test("duration presence migration preserves existing positive maxima and scalar prescriptions", async () => {
  await withPocketBase(
    async ({ admin, baseUrl, upgrade }) => {
      const { client, userId } = await createAuthedUser(admin, baseUrl, "range-upgrade");
      const program = await admin.collection("paideuo_programs").create({
        owner: userId,
        name: "Existing program",
        status: "draft",
      });
      const block = await admin.collection("paideuo_blocks").create({
        program: program.id,
        name: "Existing block",
        position: 1,
        duration_weeks: 1,
      });
      const week = await admin.collection("paideuo_program_weeks").create({
        block: block.id,
        position: 1,
        week_type: "normal",
      });
      const createPrescription = async (day, max) => {
        const slot = await admin.collection("paideuo_session_slots").create({
          block: block.id,
          weekday: day,
          position: 1,
          label: "Cycle",
        });
        const session = await admin.collection("paideuo_session_prescriptions").create({
          slot: slot.id,
          program_week: week.id,
          title: "Cycle",
          session_type: "conditioning",
          planned_duration_min: 35,
          duration_specified: true,
          planned_duration_max: max,
        });
        await admin.collection("paideuo_training_components").create({
          prescription: session.id,
          name: "Cycle",
          position: 1,
          duration_min: 35,
          duration_specified: true,
          duration_max: max,
        });
        return `/api/paideuo/programs/${program.id}/blocks/${block.id}/weeks/${week.id}/cells/${slot.id}`;
      };
      const rangedPath = await createPrescription(1, 40);
      const scalarPath = await createPrescription(2);
      await upgrade();

      for (const [url, max] of [
        [rangedPath, 40],
        [scalarPath, null],
      ]) {
        const { prescription } = await client.send(url);
        assert.equal(prescription.plannedDurationMin, 35);
        assert.equal(prescription.plannedDurationMax, max);
        assert.equal(prescription.components[0].durationMin, 35);
        assert.equal(prescription.components[0].durationMax, max);
      }
    },
    { pendingMigration: "1760000024_prescription_max_duration_presence.js" },
  );
});

test("weekly review compares persisted aerobic plans and results and links exact source sessions", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client } = await createAuthedUser(admin, baseUrl, "weekly-progression");
    const request = (path, method = "GET", body) => client.send(path, { method, body });
    const document = makeProgramDocument();
    const [block] = document.data.blocks;
    document.data.blocks = [block];
    block.durationWeeks = 3;
    block.slots = [
      { externalId: "intervals", weekday: 2, position: 1, label: "Intervals" },
      { externalId: "cycling", weekday: 2, position: 2, label: "Cycling" },
      { externalId: "endurance", weekday: 3, position: 3, label: "Endurance" },
      { externalId: "rowing", weekday: 4, position: 4, label: "Rowing" },
    ];
    const component = (key, name, fields = {}) => ({
      key,
      name,
      classification: "aerobic",
      ...fields,
    });
    const intervals = {
      repetitions: 4,
      segments: [
        { type: "warmup", duration_seconds: 300, modality: "walking" },
        { type: "work", duration_seconds: 180, modality: "running" },
        { type: "recovery", duration_seconds: 120, modality: "walking" },
        { type: "cooldown", duration_seconds: 300, modality: "walking" },
      ],
    };
    const prescribedRpe = { min: 6, max: 7, scale: "RPE" };
    const workout = (slotExternalId, title, components) => ({
      slotExternalId,
      workout: { title, sessionType: "conditioning", plannedDurationMin: 60, components },
    });
    const cycling = workout("cycling", "Bike training", [
      component("cycle", "Steady cycling", {
        durationMin: 35,
        durationMax: 40,
        samplingProtocol: { kind: "cycling_benchmark" },
      }),
    ]);
    block.weeks = [
      [
        workout("intervals", "Interval training", [
          component("jog", "Jog/walk intervals", { targets: intervals }),
          component("squat", "Front squat", {
            classification: "strength",
            targets: {
              sets: 3,
              reps: "5",
              load: { value: 80, unit: "kg" },
              intensity: prescribedRpe,
            },
          }),
          component("circuit", "Strength circuit", {
            classification: "other",
            targets: { repetitions: 4 },
          }),
        ]),
        cycling,
        workout("endurance", "Endurance work", [component("walk", "Walking", { durationMin: 25 })]),
        workout("rowing", "Row training", [component("row", "Rowing", { durationMin: 20 })]),
      ],
      [],
      [cycling],
    ].map((prescriptions, index) => ({
      externalId: `review-week-${index + 1}`,
      position: index + 1,
      weekType: "normal",
      prescriptions,
    }));
    const preview = await previewImport(client, document);
    const {
      rows: { programId },
    } = await commitImport(client, document, preview.previewToken);
    const root = `/api/paideuo/programs/${programId}`;

    const monday = new Date();
    monday.setUTCHours(0, 0, 0, 0);
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7) - 7);
    const date = (offset) =>
      new Date(monday.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
    const schedule = { startDate: date(0), timezone: "UTC" };
    const { revision } = await request(root + "/schedule/preview", "POST", schedule);
    await request(root + "/schedule", "POST", { ...schedule, revision });
    const calendarPath = `/api/paideuo/calendar?start=${date(0)}&end=${date(6)}`;
    const calendar = await request(calendarPath);
    const [jog, cycle, missing, skipped] = calendar;
    assert.equal(jog.scheduledDate, cycle.scheduledDate);
    const complete = (session, componentResults, aerobicMeasurements) =>
      request(`/api/paideuo/calendar/sessions/${session.id}/execution`, "PATCH", {
        action: "complete",
        revision: session.revision,
        completion: {
          completedDate: session.scheduledDate,
          actualDurationMin: 50,
          aerobicMeasurements,
        },
        componentResults,
      });
    await complete(jog, [
      {
        componentKey: "jog",
        runningMin: 10,
        walkingMin: 17,
        continuousBoutMin: 4,
        aerobicModality: "Run/walk",
      },
      { componentKey: "squat", sets: 3, reps: "5", load: { value: 75, unit: "kg" }, rpe: 7 },
      { componentKey: "circuit", rounds: 3 },
    ]);
    const samplingProtocol = { kind: "cycling_benchmark" };
    assert.deepEqual(cycle.prescription.components[0].samplingProtocol, samplingProtocol);
    const setup = { bike: "Stationary bike", resistance: 3, targetRpm: 80 };
    await complete(
      cycle,
      [{ componentKey: "cycle", durationMin: 36, aerobicModality: "BIKE" }],
      [
        {
          componentKey: "cycle",
          protocol: samplingProtocol,
          benchmark: setup,
          benchmarkSeconds: 900,
          benchmarkRpe: 4,
          samples: [
            { elapsedSeconds: 180, watts: 0 },
            { elapsedSeconds: 300, talk: "POS" },
          ],
        },
      ],
    );
    await complete(missing, []);
    await domainRequest(client, "check-ins/upsert", {
      entries: [{ date: date(1), recovery: { sleepHours: 8 } }],
    });

    const scheduled = await admin.collection("paideuo_scheduled_sessions").getOne(jog.id);
    const weekId = scheduled.source_attribution.weekId;
    const reviewPath = `${root}/weekly-reviews`;
    const review = await request(`${reviewPath}/${weekId}`);
    const source = (session, status) => ({
      id: session.id,
      date: session.scheduledDate,
      title: session.prescription.title,
      status,
    });
    const outcome = {
      sessionId: jog.id,
      date: jog.scheduledDate,
      status: "completed",
    };
    assert.equal(review.programName, document.data.program.name);
    assert.equal(review.weekId, weekId);
    assert.deepEqual(review.aerobicMeasurements, {
      protocols: [
        {
          protocol: samplingProtocol,
          logs: 1,
          observations: 2,
          watts: 0,
          powerSamples: 1,
          expectedPowerSamples: 5,
          talk: { POS: 1, EQ: 0, NEG: 0 },
        },
      ],
      benchmarks: [
        {
          previous: null,
          current: {
            sessionId: cycle.id,
            date: cycle.scheduledDate,
            setup,
            watts: 0,
            heartRate: null,
            rpe: 4,
          },
        },
      ],
    });
    assert.deepEqual(review.dataCoverage, {
      scheduledSessions: 4,
      completedSessions: 3,
      recoveryDays: 1,
    });
    assert.equal(review.total.recovery.sleepHours.mean, 8);
    assert.equal(review.total.compliance.plannedMinutes, 240);
    assert.equal(review.total.compliance.actualMinutes, 150);
    assert.deepEqual(review.progression, {
      jogging: [{ ...outcome, title: "Jog/walk intervals", plannedBoutMin: 3, actualBoutMin: 4 }],
      frontSquat: [
        {
          ...outcome,
          title: "Front squat",
          plannedLoad: { value: 80, unit: "kg" },
          plannedSets: 3,
          plannedReps: "5",
          plannedRpe: prescribedRpe,
          actualLoad: { value: 75, unit: "kg" },
          actualSets: 3,
          actualReps: "5",
          actualRpe: 7,
        },
      ],
      circuits: [{ ...outcome, title: "Strength circuit", plannedRounds: 4, actualRounds: 3 }],
      aerobicByModality: { running: 10, walking: 17, cycling: 36 },
      plannedAerobicByModality: { running: 12, walking: 43, cycling: 35, rowing: 20 },
      plannedAerobicMaxByModality: { running: 12, walking: 43, cycling: 40, rowing: 20 },
      aerobicCoverage: { planned: 4, measured: 2, specified: 3 },
      sourceSessions: [
        source(jog, "completed"),
        source(cycle, "completed"),
        source(missing, "completed"),
        source(skipped, "planned"),
      ],
    });
    const metrics = (
      await request(`/api/paideuo/metrics?view=weekly&program=${programId}&start=${date(1)}`)
    ).total.compliance;
    assert.equal(metrics.plannedAerobicMinutes, 110);
    assert.equal(metrics.aerobicMinutes, 63);
    assert.equal(
      Object.values(review.progression.plannedAerobicByModality).reduce(
        (sum, value) => sum + value,
        0,
      ),
      metrics.plannedAerobicMinutes,
    );
    assert.deepEqual(review.total.compliance, metrics);

    const { sessionCalendarUrl, selectedCalendarSession } =
      await import("../../../apps/web/src/features/calendar/session-links.ts");
    for (const session of review.progression.sourceSessions.slice(0, 2)) {
      const url = new URL(sessionCalendarUrl(session.date, session.id), baseUrl);
      assert.equal(url.searchParams.get("date"), jog.scheduledDate);
      assert.equal(selectedCalendarSession(calendar, url.searchParams).id, session.id);
    }
    const { formatPlannedRpe } =
      await import("../../../apps/web/src/features/prescriptions/format.ts");
    const { min, max } = review.progression.frontSquat[0].plannedRpe;
    assert.equal(formatPlannedRpe(min, max), "6–7 RPE");

    const weekRows = await admin.collection("paideuo_program_weeks").getFullList({
      filter: admin.filter("block.program = {:programId}", { programId }),
      sort: "position",
    });
    const future = await request(`${reviewPath}/${weekRows[2].id}`);
    assert.deepEqual(future.progression.aerobicCoverage, { planned: 1, measured: 0, specified: 0 });
    assert.deepEqual(future.progression.aerobicByModality, {});
    assert.equal(future.progression.sourceSessions[0].status, "planned");

    const original = await admin
      .collection("paideuo_session_prescriptions")
      .getOne(scheduled.source_prescription_id);
    const cellPath = `${root}/blocks/${weekRows[0].block}/weeks/${weekId}/cells/${original.slot}`;
    const cell = await request(cellPath);
    await request(cellPath, "PATCH", {
      ...cell.prescription,
      title: "Changed plan",
      components: [],
      revision: cell.revision,
    });
    assert.deepEqual(await request(`${reviewPath}/${weekId}`), review);
  });
});

test("movement observations survive completion edits, import reconciliation and weekly review", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client } = await createAuthedUser(admin, baseUrl, "movement-observations");
    const request = (path, method = "GET", body) => client.send(path, { method, body });
    const document = makeProgramDocument();
    const [block] = document.data.blocks;
    document.data.blocks = [block];
    block.slots = [
      { externalId: "manual", weekday: 1, position: 1, label: "Manual result" },
      { externalId: "imported", weekday: 1, position: 2, label: "Imported result" },
    ];
    block.weeks[0].prescriptions = block.slots.map((slot) => ({
      slotExternalId: slot.externalId,
      workout: {
        title: slot.label,
        sessionType: "strength",
        components: [{ key: "front-squat", name: "Front squat", classification: "strength" }],
      },
    }));
    const plan = await previewImport(client, document);
    const {
      rows: { programId },
    } = await commitImport(client, document, plan.previewToken);
    const date = "2026-01-05";
    const root = `/api/paideuo/programs/${programId}`;
    const schedule = { startDate: date, timezone: "UTC" };
    const { revision } = await request(root + "/schedule/preview", "POST", schedule);
    await request(root + "/schedule", "POST", { ...schedule, revision });
    const calendar = () => request(`/api/paideuo/calendar?start=${date}&end=${date}`);
    const sessions = await calendar();
    const manual = sessions.find(({ prescription }) => prescription.title === "Manual result");
    const imported = sessions.find(({ prescription }) => prescription.title === "Imported result");
    const source = await admin.collection("paideuo_scheduled_sessions").getOne(manual.id);
    const review = async () =>
      (await request(`${root}/weekly-reviews/${source.source_attribution.weekId}`))
        .movementObservations;
    const completion = { completedDate: date, actualDurationMin: 30, sessionRpe: 6, notes: "" };
    const execution = (state, action, result) =>
      request(`/api/paideuo/calendar/sessions/${manual.id}/execution`, "PATCH", {
        action,
        revision: state.revision,
        completion,
        componentResults: [result],
      });
    const result = { componentKey: "front-squat", sets: 3, notes: "Original component notes" };
    const observation = {
      category: "knee_tracking",
      severity: "not_assessed",
      context: "",
      notes: "",
    };
    for (const invalid of [
      { ...observation, category: " " },
      { ...observation, severity: "invalid" },
    ]) {
      await assert.rejects(
        () => execution(manual, "complete", { ...result, observation: invalid }),
        (error) => error.status === 400,
      );
    }
    assert.deepEqual(await calendar(), sessions);
    const initial = await execution(manual, "complete", result);
    assert.equal(initial.componentResults[0].observation, null);
    assert.deepEqual(await review(), []);

    const recorded = await execution(initial, "edit-completion", {
      ...initial.componentResults[0],
      observation,
    });
    const identify = (session, value) => ({
      sessionId: session.id,
      sessionDate: date,
      componentKey: "front-squat",
      componentName: "Front squat",
      ...value,
    });
    assert.deepEqual(await review(), [identify(manual, observation)]);
    const assessed = { ...observation, severity: "none", context: "Working sets" };
    const assessedState = await execution(recorded, "edit-completion", {
      ...recorded.componentResults[0],
      observation: assessed,
    });
    assert.deepEqual((await review())[0].severity, "none");
    const edited = await execution(assessedState, "edit-completion", {
      ...assessedState.componentResults[0],
      notes: "Updated component notes",
    });
    assert.deepEqual(edited.componentResults[0].observation, assessed);

    const importedObservation = {
      category: "trunk_position",
      severity: "mild",
      notes: "Final set",
    };
    const workoutDocument = {
      schema: "paideuo",
      version: 1,
      kind: "workout-component-results",
      data: {
        ...completion,
        sourceSessionId: imported.id,
        sourceWorkoutKey: "movement-import",
        components: [
          {
            key: "front-squat",
            plannedPosition: 1,
            name: "Front squat",
            completed: true,
            setsCompleted: 3,
            notes: "Imported component notes",
            observation: importedObservation,
          },
        ],
      },
    };
    const importPreview = await previewImport(client, workoutDocument);
    await commitImport(client, workoutDocument, importPreview.previewToken);
    const retry = await previewImport(client, workoutDocument);
    assert.equal(retry.items[0].status, "skip");
    const repeated = await commitImport(client, workoutDocument, retry.previewToken);
    assert.deepEqual(repeated.rows, [{ key: "movement-import", status: "skipped" }]);

    const getObserved = async () =>
      new Map((await review()).map((entry) => [entry.sessionId, entry]));
    const observed = await getObserved();
    assert.deepEqual(observed.get(manual.id), identify(manual, assessed));
    assert.deepEqual(
      observed.get(imported.id),
      identify(imported, { ...importedObservation, context: "" }),
    );
    const { sessionCalendarUrl, selectedCalendarSession } =
      await import("../../../apps/web/src/features/calendar/session-links.ts");
    const refreshed = await calendar();
    for (const entry of observed.values()) {
      const { searchParams } = new URL(
        sessionCalendarUrl(entry.sessionDate, entry.sessionId),
        baseUrl,
      );
      assert.equal(selectedCalendarSession(refreshed, searchParams).id, entry.sessionId);
    }

    const cleared = await execution(edited, "edit-completion", {
      ...edited.componentResults[0],
      observation: null,
    });
    assert.deepEqual(cleared.componentResults[0], {
      ...edited.componentResults[0],
      observation: null,
    });
    assert.equal((await getObserved()).has(manual.id), false);

    const credential = await request("/api/paideuo/v1/service-credentials/issue", "POST", {
      label: "observation-replacement",
      scopes: ["imports:commit", "workouts:write"],
      allowHistoryRewrite: true,
    });
    const { plaintextToken } = credential;
    const replacement = structuredClone(workoutDocument);
    replacement.data.replaceExistingCompletion = true;
    const updatedObservation = {
      ...importedObservation,
      severity: "pronounced",
      context: "Last rep",
    };
    replacement.data.components[0].observation = updatedObservation;
    assert.equal((await previewImport(client, replacement)).items[0].status, "conflict");
    const replace = async (payload) => {
      const preview = await servicePreviewImport(baseUrl, plaintextToken, payload);
      assert.equal(preview.items[0].status, "update");
      return serviceCommitImport(baseUrl, plaintextToken, payload, preview.previewToken);
    };
    await replace(replacement);
    assert.deepEqual(
      (await getObserved()).get(imported.id),
      identify(imported, updatedObservation),
    );

    delete replacement.data.components[0].observation;
    await replace(replacement);
    assert.deepEqual(await review(), []);
    delete replacement.data.replaceExistingCompletion;
    const noObservationRetry = await previewImport(client, replacement);
    assert.equal(noObservationRetry.items[0].status, "skip");
    const after = (await calendar()).find(({ id }) => id === imported.id).componentResults[0];
    assert.equal(after.observation, null);
    assert.equal(after.sets, 3);
    assert.equal(after.notes, "Imported component notes");
  });
});

test("published contracts validate live calendar, execution, nutrition and check-in responses", async () => {
  const { assertResponse } = await import("../../../packages/contracts/validate-response.mjs");
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client } = await createAuthedUser(admin, baseUrl, "contract-owner");
    const request = async (path, method = "GET", body) => {
      const response = await fetch(baseUrl + path, {
        method,
        headers: { Authorization: client.authStore.token, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return {
        status: response.status,
        body: response.status === 204 ? undefined : await response.json(),
      };
    };
    const expect = async (route, path, method, status, data) => {
      const response = await request(path, method, data);
      assert.equal(response.status, status, JSON.stringify(response.body));
      assertResponse(route, method, status, response.body);
      return response.body;
    };

    const day = "2026-01-05";
    const calendar = "/api/paideuo/calendar";
    const { id } = await expect(calendar + "/sessions", calendar + "/sessions", "POST", 200, {
      scheduledDate: day,
      timezone: "UTC",
      operationId: crypto.randomUUID(),
      prescription: {
        title: "Contract workout",
        sessionType: "strength",
        components: [{ name: "Warm-up" }],
      },
    });
    const range = `${calendar}?start=${day}&end=${day}`;
    const [session] = await expect(calendar, range, "GET", 200);
    assert.equal(session.id, id);
    const report = await expect(calendar, range + "&summary=true", "GET", 200);
    assert.deepEqual(report.sessions, [session]);
    const overviewPath = calendar + "/overview";
    const overview = await expect(
      overviewPath,
      overviewPath + `?start=${day}&end=${day}`,
      "GET",
      200,
    );
    assert.equal(overview.sessions[0].id, id);
    assert.equal(overview.sessions[0].revision, session.revision);
    assert.deepEqual(overview.summary, report.summary);
    assert.deepEqual(overview.trainingWeeks, report.trainingWeeks);
    const detailRoute = calendar + "/sessions/{id}";
    const detailUrl = detailRoute.replace("{id}", id) + `?date=${day}`;
    assert.deepEqual(await expect(detailRoute, detailUrl, "GET", 200), session);
    await expect(detailRoute, detailRoute.replace("{id}", id) + "?date=2026-01-06", "GET", 404);
    await expect(overviewPath, overviewPath + "?start=2026-01-01&end=2026-02-12", "GET", 400);

    const executionRoute = calendar + "/sessions/{id}/execution";
    const execution = executionRoute.replace("{id}", id);
    const completion = { completedDate: day };
    const saved = await expect(executionRoute, execution, "PATCH", 200, {
      action: "complete",
      revision: session.revision,
      completion,
    });
    assert.equal(saved.status, "completed");
    await expect(executionRoute, execution, "PATCH", 409, {
      action: "edit-completion",
      revision: session.revision,
      completion: { ...completion, notes: "Stale edit" },
    });

    const summary = "/api/paideuo/v1/nutrition/days/summary";
    await expect(summary, summary, "POST", 200, { date: day });
    const checkIns = "/api/paideuo/check-ins";
    await expect(checkIns + "/{date}", checkIns + "/" + day, "PUT", 200, { fatigue: 2 });
    await expect(checkIns + "/{date}", checkIns + "/" + day, "DELETE", 204);
  });
});

test("calendar training context follows scheduled block weeks even without workouts", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client } = await createAuthedUser(admin, baseUrl, "calendar-context");
    const request = (path, method = "GET", body) => client.send(path, { method, body });
    const document = makeProgramDocument();
    const [block] = document.data.blocks;
    document.data.blocks = [block];
    block.durationWeeks = 3;
    for (const position of [2, 3]) {
      block.weeks.push({
        externalId: `integration-base-week-${position}`,
        position,
        weekType: "normal",
        prescriptions: [],
      });
    }
    const { previewToken } = await previewImport(client, document);
    const {
      rows: { programId },
    } = await commitImport(client, document, previewToken);
    const path = `/api/paideuo/programs/${programId}/schedule`;
    const schedule = { startDate: "2026-01-05", timezone: "UTC" };
    const { revision } = await request(path + "/preview", "POST", schedule);
    await request(path, "POST", { ...schedule, revision });

    const calendar = (start, end) =>
      request(`/api/paideuo/calendar?start=${start}&end=${end}&summary=true`);
    const { sessions, trainingWeeks } = await calendar("2026-01-12", "2026-01-18");
    assert.deepEqual(sessions, []);
    assert.deepEqual(trainingWeeks, [
      {
        programId,
        programName: "Integration Program",
        blockName: "Base",
        week: 2,
        durationWeeks: 3,
        startDate: "2026-01-12",
      },
    ]);
    const outside = await calendar("2026-01-26", "2026-02-01");
    assert.deepEqual(outside.trainingWeeks, []);
  });
});

test("optional sessions stay out of required completion totals and retain logged activity", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client } = await createAuthedUser(admin, baseUrl, "optional-sessions");
    const request = (path, method = "GET", body) => client.send(path, { method, body });
    const document = makeProgramDocument();
    const [block] = document.data.blocks;
    document.data.blocks = [block];
    block.slots.push({ externalId: "bonus", weekday: 2, position: 2, label: "Bonus" });
    block.weeks[0].prescriptions.push({
      slotExternalId: "bonus",
      workout: {
        title: "Bonus conditioning",
        sessionType: "conditioning",
        optional: true,
        plannedDurationMin: 30,
        components: [],
      },
    });
    const { previewToken } = await previewImport(client, document);
    const {
      rows: { programId },
    } = await commitImport(client, document, previewToken);
    const root = `/api/paideuo/programs/${programId}`;
    const date = "2026-01-05";
    const schedule = { startDate: date, timezone: "UTC" };
    const { revision } = await request(root + "/schedule/preview", "POST", schedule);
    await request(root + "/schedule", "POST", { ...schedule, revision });

    const calendar = () =>
      request(`/api/paideuo/calendar?start=${date}&end=2026-01-11&summary=true`);
    const { sessions, summary } = await calendar();
    const optional = sessions.find(({ prescription }) => prescription.optional);
    assert.equal(optional.prescription.title, "Bonus conditioning");
    assert.deepEqual(summary.required, { scheduled: 1, skipped: 0, completed: 0 });
    assert.equal(summary.unresolved, 2);
    assert.equal(summary.adherence, 0);

    const outcome = await request(
      `/api/paideuo/calendar/sessions/${optional.id}/execution`,
      "PATCH",
      {
        action: "complete",
        revision: optional.revision,
        completion: { completedDate: optional.scheduledDate, actualDurationMin: 30, sessionRpe: 5 },
        componentResults: [],
      },
    );
    assert.equal(outcome.sessionLoad, 150);
    const totals = (await calendar()).summary;
    assert.deepEqual(totals.required, summary.required);
    assert.equal(totals.adherence, 0);
    assert.equal(totals.completed, 1);
    assert.equal(totals.actualMinutes, 30);
    const { program } = await request(root + "/compliance");
    assert.deepEqual(program.required, totals.required);
    assert.equal(program.adherence, 0);
    const { total } = await request(
      `/api/paideuo/metrics?view=weekly&program=${programId}&start=${date}`,
    );
    assert.deepEqual(total.compliance.required, totals.required);
    assert.equal(total.load, 150);
  });
});

test("rest and optional recovery survive editing, scheduling, and reporting", async () => {
  await withPocketBase(
    async ({ admin, baseUrl, upgrade }) => {
      const { client } = await createAuthedUser(admin, baseUrl, "rest-recovery");
      const request = (path, method = "GET", body) => client.send(path, { method, body });
      const document = makeProgramDocument();
      const [block] = document.data.blocks;
      document.data.blocks = [block];
      block.slots.push(
        { externalId: "friday-rest", weekday: 5, position: 2, label: "Friday" },
        { externalId: "sunday-rest", weekday: 7, position: 3, label: "Sunday" },
      );
      const { previewToken } = await previewImport(client, document);
      const {
        rows: { programId },
      } = await commitImport(client, document, previewToken);
      const root = `/api/paideuo/programs/${programId}`;
      const [week] = await admin.collection("paideuo_program_weeks").getFullList({
        filter: admin.filter("block.program = {:programId}", { programId }),
      });
      const slots = await admin.collection("paideuo_session_slots").getFullList({
        filter: admin.filter("block = {:block}", { block: week.block }),
        sort: "weekday",
      });
      const cellPath = (slot) => `${root}/blocks/${week.block}/weeks/${week.id}/cells/${slot.id}`;
      const [monday, friday] = slots;
      await upgrade();
      const legacy = (await request(cellPath(monday))).prescription;
      assert.equal(legacy.components[0].name, "Warm-up");
      assert.equal(legacy.components[0].optional, false);
      block.weeks[0].prescriptions.push({
        slotExternalId: "sunday-rest",
        workout: { title: "Sunday rest", sessionType: "rest", components: [] },
      });
      const restImport = await previewImport(client, document);
      await commitImport(client, document, restImport.previewToken);

      const templatePath = "/api/paideuo/templates";
      const { id: templateId } = await request(templatePath, "POST", {
        name: "Rest",
        description: "",
        sessionType: "rest",
        components: [],
      });
      const template = (await request(templatePath)).find(({ id }) => id === templateId);
      const patch = async (slot, prescription) => {
        const path = cellPath(slot);
        const { revision } = await request(path);
        await request(path, "PATCH", { ...prescription, revision });
        return (await request(path)).prescription;
      };
      const rest = await patch(friday, { ...template, title: "Friday rest", notes: "" });
      assert.equal(rest.sessionType, "rest");
      const edited = await patch(monday, {
        ...(await request(cellPath(monday))).prescription,
        plannedDurationMin: 85,
        components: [
          {
            key: "sauna",
            name: "Sauna",
            classification: "aerobic",
            durationMin: 15,
            optional: true,
          },
          {
            key: "stretch",
            name: "Stretch",
            classification: "mobility",
            durationMin: 10,
            optional: true,
          },
        ],
      });
      assert.deepEqual(
        edited.components.map(({ optional }) => optional),
        [true, true],
      );

      const date = "2026-01-05";
      const schedule = { startDate: date, timezone: "UTC" };
      const { revision } = await request(root + "/schedule/preview", "POST", schedule);
      await request(root + "/schedule", "POST", { ...schedule, revision });
      const calendar = () => request(`/api/paideuo/calendar?start=${date}&end=2026-01-11`);
      const [workout, ...restDays] = await calendar();
      assert.deepEqual(
        restDays.map(({ scheduledDate, status, completion }) => [
          scheduledDate,
          status,
          completion,
        ]),
        [
          ["2026-01-09", "rest", null],
          ["2026-01-11", "rest", null],
        ],
      );
      assert.deepEqual(
        workout.prescription.components.map(({ optional }) => optional),
        [true, true],
      );

      await domainRequest(client, "check-ins/upsert", {
        entries: [{ date: restDays[0].scheduledDate, recovery: { sleepHours: 8 } }],
      });
      const executionPath = `/api/paideuo/calendar/sessions/${workout.id}/execution`;
      const completion = { completedDate: date, actualDurationMin: 60, sessionRpe: 7 };
      const complete = (state, action, componentResults) =>
        request(executionPath, "PATCH", {
          action,
          revision: state.revision,
          completion,
          componentResults,
        });
      const checkReports = async () => {
        assert.equal((await calendar())[0].sessionLoad, 420);
        const metrics = (
          await request(`/api/paideuo/metrics?view=weekly&program=${programId}&start=${date}`)
        ).total;
        const { weeks } = await request(root + "/training-load");
        assert.equal(weeks[0].totals.all.load, 420);
        assert.equal(weeks[0].totals.all.scheduledSessions, 1);
        const review = await request(`${root}/weekly-reviews/${week.id}`);
        assert.equal(metrics.load, 420);
        assert.equal(review.total.load, 420);
        assert.equal(review.dataCoverage.scheduledSessions, 1);
        assert.deepEqual(review.total.compliance, metrics.compliance);
        assert.equal(metrics.compliance.scheduled, 1);
        assert.equal(metrics.compliance.adherence, 1);
        assert.equal(metrics.compliance.plannedMinutes, 60);
        assert.equal(metrics.compliance.actualMinutes, 60);
        assert.equal(metrics.compliance.aerobicMinutes, null);
        assert.equal(review.total.recovery.sleepHours.mean, 8);
        assert.deepEqual(review.progression.aerobicByModality, {});
      };
      const completed = await complete(workout, "complete", []);
      await checkReports();
      const logged = await complete(completed, "edit-completion", [
        { componentKey: "sauna", durationMin: 12 },
      ]);
      assert.equal(logged.componentResults[0].durationMin, 12);
      await checkReports();
    },
    { pendingMigration: "1760000026_rest_and_optional_components.js" },
  );
});

test("ChatGPT OAuth discovers MCP, authorizes a Paideuo user, and rotates credentials", async () => {
  const origin = "https://paideuo.example.com";
  const mcpPath = "/api/paideuo/v1/mcp";
  const oauthPath = "/api/paideuo/v1/mcp-oauth";
  const resource = origin + mcpPath;
  const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
  const clientId = "chatgpt";
  const secret = "test-secret-0123456789-0123456789-0123456789";
  const verifier = "test-verifier-0123456789-0123456789-0123456789";
  const basic = "Basic " + Buffer.from(clientId + ":" + secret).toString("base64");
  await withPocketBase(
    async ({ admin, baseUrl, restart }) => {
      const { client } = await createAuthedUser(admin, baseUrl, "mcp-oauth");
      const { client: other } = await createAuthedUser(admin, baseUrl, "mcp-other");
      const rpc = (method, params, authorization, path = mcpPath) =>
        fetch(baseUrl + path, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            ...(authorization ? { Authorization: authorization } : {}),
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            ...(method.startsWith("notifications/") ? {} : { id: 1 }),
            method,
            params,
          }),
        });
      const tokenRequest = (path, fields, authorization = basic) =>
        fetch(baseUrl + oauthPath + path, {
          method: "POST",
          headers: authorization ? { Authorization: authorization } : {},
          body: new URLSearchParams(fields),
        });

      const init = {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      };
      const anonymousInit = await rpc("initialize", init);
      assert.equal(anonymousInit.status, 200);
      assert.equal((await anonymousInit.json()).result.protocolVersion, init.protocolVersion);
      assert.equal((await rpc("notifications/initialized")).status, 202);
      const discovered = await rpc("tools/list");
      assert.equal(discovered.status, 200);
      const publicTools = (await discovered.json()).result.tools;
      assert.ok(publicTools.some((tool) => tool.name === "list_programs"));
      for (const tool of publicTools) {
        assert.equal(tool.securitySchemes.length, 1, tool.name);
        assert.equal(tool.securitySchemes[0].type, "oauth2", tool.name);
      }
      const unauthorized = await rpc("tools/call", { name: "list_programs" });
      assert.equal(unauthorized.status, 401);
      const metadataPath = "/.well-known/oauth-protected-resource" + mcpPath;
      assert.match(unauthorized.headers.get("www-authenticate"), /resource_metadata=/);
      const metadata = await (await fetch(baseUrl + metadataPath)).json();
      assert.equal(metadata.resource, resource);
      assert.deepEqual(metadata.authorization_servers, [origin]);
      const issuer = await (
        await fetch(baseUrl + "/.well-known/oauth-authorization-server")
      ).json();
      assert.equal(issuer.issuer, origin);
      assert.equal(issuer.authorization_response_iss_parameter_supported, true);
      assert.deepEqual(issuer.code_challenge_methods_supported, ["S256"]);
      assert.equal((await fetch(baseUrl + mcpPath)).status, 405);

      const authorize = {
        response_type: "code",
        redirect_uri: redirectUri,
        client_id: clientId,
        code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        scope: "paideuo:mcp",
        resource,
        state: "state & test",
      };
      const authorizeRequest = (params) =>
        fetch(baseUrl + oauthPath + "/authorize?" + new URLSearchParams(params), {
          redirect: "manual",
        });
      for (const [params, code, detail] of [
        [{ client_id: "wrong-client" }, "invalid_client", /PAIDEUO_MCP_OAUTH_CLIENT_ID/],
        [
          { redirect_uri: "https://example.org/" },
          "invalid_request",
          /PAIDEUO_MCP_OAUTH_REDIRECT_URI/,
        ],
        [{ scope: "openid paideuo:mcp" }, "invalid_scope", /paideuo:mcp/],
        [{ resource: resource + "/" }, "invalid_target", /exact MCP URL/],
        [{ code_challenge_method: "plain" }, "invalid_request", /S256/],
      ]) {
        const invalid = await authorizeRequest({ ...authorize, ...params });
        assert.equal(invalid.status, 400);
        assert.equal(invalid.headers.get("location"), null);
        const error = await invalid.json();
        assert.equal(error.error, code);
        assert.match(error.error_description, detail);
      }
      const start = await authorizeRequest({ ...authorize, scope: "paideuo:mcp paideuo:mcp" });
      assert.equal(start.status, 302);
      const consentUrl = new URL(start.headers.get("location"));
      assert.equal(consentUrl.pathname, "/mcp/authorize");
      const consent = async (approved) =>
        new URL(
          (
            await client.send(oauthPath + "/consent", {
              method: "POST",
              body: { ...Object.fromEntries(consentUrl.searchParams), approved },
            })
          ).redirect,
        );
      const denied = await consent(false);
      assert.equal(denied.searchParams.get("error"), "access_denied");
      assert.equal(denied.searchParams.get("iss"), origin);
      const allowed = await consent(true);
      assert.equal(allowed.searchParams.get("state"), authorize.state);
      assert.equal(allowed.searchParams.get("iss"), origin);

      const exchange = {
        grant_type: "authorization_code",
        code: allowed.searchParams.get("code"),
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource,
      };
      const badVerifier = await tokenRequest("/token", {
        ...exchange,
        code_verifier: "x".repeat(43),
      });
      assert.equal(badVerifier.status, 400);
      assert.equal((await badVerifier.json()).error, "invalid_grant");
      const wrongResource = await tokenRequest("/token", {
        ...exchange,
        resource: origin + "/other",
      });
      assert.equal((await wrongResource.json()).error, "invalid_target");
      const exchanges = await Promise.all([
        tokenRequest("/token", exchange),
        tokenRequest("/token", exchange),
      ]);
      assert.deepEqual(exchanges.map((response) => response.status).sort(), [200, 400]);
      const tokens = await exchanges.find((response) => response.ok).json();

      const grants = admin.collection("paideuo_mcp_oauth_grants");
      const baseGrant = await grants.getFirstListItem("access_hash != ''");
      await grants.update(baseGrant.id, { scopes: "" }); // Existing grants predate stored scopes.
      const authorization = "Bearer " + tokens.access_token;
      const initialized = await (await rpc("initialize", init, authorization)).json();
      assert.equal(initialized.result.protocolVersion, init.protocolVersion);
      const notification = await rpc("notifications/initialized", {}, authorization);
      assert.equal(notification.status, 202);
      assert.equal(await notification.text(), "");
      const catalog = await (await rpc("tools/list", {}, authorization)).json();
      for (const tool of catalog.result.tools) {
        assert.deepEqual(tool.securitySchemes, tool._meta.securitySchemes);
      }
      const toolNames = catalog.result.tools.map(({ name }) => name);
      for (const name of [
        "list_workouts",
        "get_workout",
        "get_schedule_overview",
        "get_schedule_session",
        "create_one_off_workout",
        "edit_one_off_workout",
        "delete_one_off_workout",
      ]) {
        assert.ok(toolNames.includes(name), `OAuth tool catalog is missing ${name}`);
      }
      assert.equal(
        catalog.result.tools.find(({ name }) => name === "list_programs").annotations.readOnlyHint,
        true,
      );
      assert.deepEqual(issuer.scopes_supported, [
        "paideuo:mcp",
        "heart-rate:read",
        "nutrition:read",
        "nutrition:write",
        "nutrition:estimate",
        "programs:read",
        "programs:write",
        "workouts:read",
        "workouts:write",
      ]);
      assert.deepEqual(metadata.scopes_supported, issuer.scopes_supported);
      for (const tool of catalog.result.tools) {
        for (const scheme of tool.securitySchemes) {
          for (const scope of scheme.scopes) {
            assert.ok(
              issuer.scopes_supported.includes(scope),
              `${tool.name} advertises unsupported scope ${scope}`,
            );
          }
        }
        assert.deepEqual(tool._meta.securitySchemes, tool.securitySchemes);
      }
      for (const name of ["get_schedule_overview", "get_schedule_session"]) {
        const tool = catalog.result.tools.find((tool) => tool.name === name);
        assert.equal(tool.annotations.readOnlyHint, true);
        assert.deepEqual(tool.securitySchemes[0].scopes, ["paideuo:mcp", "workouts:read"]);
      }
      const heartRateTool = catalog.result.tools.find(({ name }) => name === heartRateToolName);
      assert.equal(heartRateTool.annotations.readOnlyHint, true);
      assert.deepEqual(heartRateTool.securitySchemes[0].scopes, ["paideuo:mcp", "heart-rate:read"]);
      assert.deepEqual(
        catalog.result.tools.find(({ name }) => name === "nutrition_foods_list")._meta
          .securitySchemes[0].scopes,
        ["paideuo:mcp", "nutrition:read"],
      );
      const foodTool = async (name, args, auth) =>
        (
          await (
            await rpc("tools/call", { name: "nutrition_foods_" + name, arguments: args }, auth)
          ).json()
        ).result;
      const legacyFoodList = await foodTool("list", {}, authorization);
      assert.equal(legacyFoodList.isError, false);
      assert.deepEqual(legacyFoodList.structuredContent.items, []);

      const connectWithScopes = async (scope) => {
        const connection = await authorizeRequest({ ...authorize, scope });
        assert.equal(connection.status, 302);
        const request = Object.fromEntries(
          new URL(connection.headers.get("location")).searchParams,
        );
        const decision = await client.send(oauthPath + "/consent", {
          method: "POST",
          body: { ...request, approved: true },
        });
        const code = new URL(decision.redirect).searchParams.get("code");
        const response = await tokenRequest("/token", { ...exchange, code });
        assert.equal(response.status, 200);
        return response.json();
      };
      const exerciseCall = async (name, args, token) =>
        (await (await rpc("tools/call", { name, arguments: args }, "Bearer " + token)).json())
          .result;
      const exerciseInput = { name: "OAuth exercise", isLoaded: false };
      const unscopedExercise = await exerciseCall("list_exercises", {}, tokens.access_token);
      assert.equal(unscopedExercise.structuredContent.status, 403);
      const exerciseReader = await connectWithScopes("paideuo:mcp programs:read");
      assert.equal(
        (await exerciseCall("list_exercises", {}, exerciseReader.access_token)).isError,
        false,
      );
      assert.equal(
        (await exerciseCall("save_exercise", exerciseInput, exerciseReader.access_token))
          .structuredContent.status,
        403,
      );
      // Existing grants retain their original scopes. New execution operations
      // require the specifically requested workout read/write grant.
      const runtimeName = "get_v2_runtime_access";
      const submitName = "submit_v2_workout_completion";
      const missingProgram = { programId: "000000000000000" };
      assert.deepEqual(
        catalog.result.tools.find(({ name }) => name === runtimeName).securitySchemes[0].scopes,
        ["paideuo:mcp", "workouts:read"],
      );
      assert.deepEqual(
        catalog.result.tools.find(({ name }) => name === submitName).securitySchemes[0].scopes,
        ["paideuo:mcp", "workouts:write"],
      );
      assert.equal(
        (await exerciseCall(runtimeName, missingProgram, tokens.access_token)).structuredContent
          .status,
        403,
      );
      const workoutReader = await connectWithScopes("paideuo:mcp workouts:read");
      assert.equal(
        (await exerciseCall(runtimeName, missingProgram, workoutReader.access_token))
          .structuredContent.status,
        404,
      );
      assert.equal(
        (await exerciseCall(submitName, {}, workoutReader.access_token)).structuredContent.status,
        403,
      );
      const workoutWriter = await connectWithScopes("paideuo:mcp workouts:write");
      assert.equal(
        (await exerciseCall(runtimeName, missingProgram, workoutWriter.access_token))
          .structuredContent.status,
        403,
      );
      assert.equal(
        (await exerciseCall(submitName, {}, workoutWriter.access_token)).structuredContent.status,
        400,
      );
      const requested =
        "heart-rate:read nutrition:read nutrition:estimate programs:write nutrition:write programs:read workouts:read workouts:write paideuo:mcp";
      const fullGrant = await connectWithScopes(requested);
      assert.deepEqual(fullGrant.scope.split(" ").sort(), requested.split(" ").sort());
      const refreshedFull = await tokenRequest("/token", {
        grant_type: "refresh_token",
        refresh_token: fullGrant.refresh_token,
        scope: requested,
      });
      assert.equal(refreshedFull.status, 200);
      const fullTokens = await refreshedFull.json();
      assert.deepEqual(fullTokens.scope.split(" ").sort(), requested.split(" ").sort());
      const savedExercise = await exerciseCall(
        "save_exercise",
        exerciseInput,
        fullTokens.access_token,
      );
      assert.equal(savedExercise.isError, false, JSON.stringify(savedExercise));
      const narrowedExercise = await tokenRequest("/token", {
        grant_type: "refresh_token",
        refresh_token: fullTokens.refresh_token,
        scope: "paideuo:mcp programs:read",
      });
      assert.equal(narrowedExercise.status, 200);
      const narrowedExerciseTokens = await narrowedExercise.json();
      assert.equal(narrowedExerciseTokens.scope, "paideuo:mcp programs:read");
      assert.equal(
        (await exerciseCall("save_exercise", exerciseInput, narrowedExerciseTokens.access_token))
          .structuredContent.status,
        403,
      );
      const exerciseEscalation = await tokenRequest("/token", {
        grant_type: "refresh_token",
        refresh_token: narrowedExerciseTokens.refresh_token,
        scope: "paideuo:mcp programs:read programs:write",
      });
      assert.equal(exerciseEscalation.status, 400);
      assert.equal((await exerciseEscalation.json()).error, "invalid_scope");

      const heartRateRequest = heartRateToolRequest({ id: "missing" });
      const unscopedRead = await rpc(
        heartRateRequest.method,
        heartRateRequest.params,
        authorization,
      );
      assert.equal(unscopedRead.headers.get("cache-control"), "no-store");
      assert.equal((await unscopedRead.json()).result.structuredContent.status, 403);
      const heartRateGrant = await connectWithScopes("paideuo:mcp heart-rate:read");
      assert.equal(heartRateGrant.scope, "paideuo:mcp heart-rate:read");
      const scopedRead = await rpc(
        heartRateRequest.method,
        heartRateRequest.params,
        `Bearer ${heartRateGrant.access_token}`,
      );
      assert.equal((await scopedRead.json()).result.structuredContent.status, 404);

      const estimateTool = catalog.result.tools.find(
        ({ name }) => name === "nutrition_foods_predict_macros",
      );
      assert.deepEqual(estimateTool._meta.securitySchemes[0].scopes, [
        "paideuo:mcp",
        "nutrition:estimate",
      ]);
      const estimateCall = async (auth) =>
        (
          await (
            await rpc(
              "tools/call",
              {
                name: "nutrition_foods_predict_macros",
                arguments: {
                  title: "Tofu",
                  category: "Meals",
                  servingDescription: "One portion",
                  servingUnit: "g",
                  servingSize: 100,
                },
              },
              auth,
            )
          ).json()
        ).result.structuredContent;
      const legacyEstimate = await estimateCall(authorization);
      assert.equal(legacyEstimate.status, 400);
      assert.match(legacyEstimate.message, /OpenAI/);
      const estimator = await connectWithScopes("paideuo:mcp nutrition:estimate");
      const estimateDenied = await estimateCall("Bearer " + estimator.access_token);
      assert.equal(estimateDenied.status, 400);
      assert.match(estimateDenied.message, /OpenAI/);

      const reader = await connectWithScopes("paideuo:mcp nutrition:read");
      assert.equal(reader.scope, "paideuo:mcp nutrition:read");
      const readAuth = "Bearer " + reader.access_token;
      const metricsArgs = {
        name: "fetch_metrics",
        arguments: { view: "custom", start: "2026-11-01", end: "2026-11-01" },
      };
      const fetchMetrics = async (auth) =>
        (await (await rpc("tools/call", metricsArgs, auth)).json()).result.structuredContent;
      const legacyMetrics = await fetchMetrics(authorization);
      assert.equal(legacyMetrics.total.foodNutrition.days, 1);
      assert.equal(legacyMetrics.nutritionDays[0].date, "2026-11-01");
      const nutritionMetrics = await fetchMetrics(readAuth);
      assert.equal(nutritionMetrics.total.foodNutrition.days, 1);
      assert.equal(nutritionMetrics.nutritionDays[0].date, "2026-11-01");
      const foodInput = {
        operationId: "oauth-tofu",
        externalId: "oauth-tofu",
        data: {
          title: "Tofu",
          serving: { description: "one portion", size: 100, unit: "g" },
          macros: { protein: 12 },
        },
      };
      const createdFood = await foodTool("create", foodInput, readAuth);
      assert.equal(createdFood.isError, false, JSON.stringify(createdFood));
      const readerEscalation = await tokenRequest("/token", {
        grant_type: "refresh_token",
        refresh_token: reader.refresh_token,
        scope: "paideuo:mcp nutrition:read nutrition:write",
      });
      assert.equal(readerEscalation.status, 400);
      assert.equal((await readerEscalation.json()).error, "invalid_scope");

      const writer = await connectWithScopes("paideuo:mcp nutrition:read nutrition:write");
      assert.equal(
        (await foodTool("list", {}, readAuth)).structuredContent.items[0].data.title,
        "Tofu",
      );
      assert.equal(
        (await foodTool("get", { id: createdFood.structuredContent.id }, other.authStore.token))
          .structuredContent.status,
        404,
      );
      const recipeCall = async (name, args, auth) =>
        (
          await (
            await rpc(
              "tools/call",
              {
                name: "nutrition_recipes_" + name,
                arguments: args,
              },
              auth,
            )
          ).json()
        ).result;
      const recipeInput = {
        operationId: "oauth-tofu-recipe",
        externalId: "oauth-tofu-recipe",
        foodId: createdFood.structuredContent.id,
        data: { ingredients: [{ name: "Tofu", quantity: 100, unit: "g" }] },
      };
      const oauthRecipe = await recipeCall("create", recipeInput, readAuth);
      assert.equal(oauthRecipe.isError, false, JSON.stringify(oauthRecipe));
      assert.deepEqual(
        (await recipeCall("get", { id: oauthRecipe.structuredContent.id }, readAuth))
          .structuredContent,
        oauthRecipe.structuredContent,
      );
      const narrowedResponse = await tokenRequest("/token", {
        grant_type: "refresh_token",
        refresh_token: writer.refresh_token,
        scope: "paideuo:mcp nutrition:read",
      });
      assert.equal(narrowedResponse.status, 200);
      const narrowed = await narrowedResponse.json();
      assert.equal(narrowed.scope, "paideuo:mcp nutrition:read");
      const narrowedFood = await foodTool(
        "create",
        {
          ...foodInput,
          operationId: "oauth-tempeh",
          externalId: "oauth-tempeh",
          data: { ...foodInput.data, title: "Tempeh" },
        },
        "Bearer " + narrowed.access_token,
      );
      assert.equal(narrowedFood.isError, false, JSON.stringify(narrowedFood));
      const renewNarrowed = await tokenRequest("/token", {
        grant_type: "refresh_token",
        refresh_token: narrowed.refresh_token,
      });
      assert.equal((await renewNarrowed.json()).scope, "paideuo:mcp nutrition:read");

      const document = {
        schema: "paideuo",
        version: 1,
        kind: "program",
        data: {
          program: { name: "OAuth imported program", externalId: "oauth-import", status: "draft" },
          blocks: [],
        },
      };
      const previewResponse = await rpc(
        "tools/call",
        {
          name: "preview_import",
          arguments: { document },
        },
        authorization,
      );
      assert.equal(previewResponse.status, 200);
      const preview = await previewResponse.json();
      assert.equal(preview.result.isError, false, JSON.stringify(preview));
      const { previewToken } = preview.result.structuredContent;
      const commit = await (
        await rpc(
          "tools/call",
          { name: "commit_import", arguments: { document, previewToken } },
          authorization,
        )
      ).json();
      assert.equal(commit.result.isError, false, JSON.stringify(commit));
      assert.equal(commit.result.structuredContent.committed, true);

      const create = await (
        await rpc(
          "tools/call",
          {
            name: "create_draft",
            arguments: { name: "OAuth draft", externalId: "oauth-draft" },
          },
          authorization,
        )
      ).json();
      assert.equal(create.result.isError, false, JSON.stringify(create));
      const list = (auth) => rpc("tools/call", { name: "list_programs" }, auth);
      const own = await (await list(authorization)).json();
      assert.match(JSON.stringify(own.result.structuredContent), /OAuth draft/);
      assert.match(JSON.stringify(own.result.structuredContent), /OAuth imported program/);
      const foreign = await (await list(other.authStore.token)).json();
      assert.doesNotMatch(JSON.stringify(foreign.result.structuredContent), /OAuth draft/);
      assert.equal((await list(client.authStore.token)).status, 200);
      const legacyMcp = await rpc("tools/list", {}, authorization, "/api/paideuo/v1/service/mcp");
      assert.equal(legacyMcp.status, 401); // OAuth grants are accepted by the OAuth MCP endpoint.

      await restart();
      const refresh = { grant_type: "refresh_token", refresh_token: tokens.refresh_token };
      const refreshed = await tokenRequest(
        "/token",
        { ...refresh, client_id: clientId, client_secret: secret },
        "",
      );
      const rotated = await refreshed.json();
      assert.equal(refreshed.status, 200, JSON.stringify(rotated));
      assert.equal((await tokenRequest("/token", refresh)).status, 400);
      assert.equal((await list(authorization)).status, 401);
      assert.equal((await list("Bearer " + rotated.access_token)).status, 200);
      assert.equal((await tokenRequest("/revoke", { token: rotated.refresh_token })).status, 200);
      assert.equal((await list("Bearer " + rotated.access_token)).status, 401);

      await admin.collections.delete("paideuo_mcp_oauth_grants");
      await assert.rejects(
        () => consent(true),
        (error) =>
          error.status === 503 &&
          error.response.error === "temporarily_unavailable" &&
          /migration/.test(error.response.error_description),
      );
    },
    {
      useCollectionsExport: true,
      env: {
        PAIDEUO_MCP_OAUTH_ORIGIN: origin,
        PAIDEUO_MCP_OAUTH_CLIENT_ID: clientId,
        PAIDEUO_MCP_OAUTH_CLIENT_SECRET: secret,
      },
    },
  );
});

test("Google Health links only verified profiles and keeps credentials private", async () => {
  const scopes = [
    "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",
    "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly",
  ];
  const origin = "https://paideuo.example.com";
  const endpoint = "/api/paideuo/v1/google-health";
  const collection = "paideuo_google_health_connections";
  const key = "0123456789abcdefghijklmnopqrstuv";

  await withPocketBase(
    async ({ admin, baseUrl, restart }) => {
      const { client, userId } = await createAuthedUser(admin, baseUrl, "health-owner");
      const { client: other } = await createAuthedUser(admin, baseUrl, "health-other");
      const getStatus = async (account = client) => {
        const { recovery, ...status } = await account.send(endpoint);
        assert.ok(Object.values(recovery.categories).every(({ enabled }) => !enabled));
        return status;
      };
      const start = () => client.send(endpoint + "/start", { method: "POST" });
      const complete = (account, state, code) =>
        account.send(endpoint + "/complete", { method: "POST", body: { state, code } });
      assert.deepEqual(await getStatus(), {
        available: true,
        connected: false,
        autoSync: { enabled: false, delayMinutes: 5 },
      });
      await assert.rejects(getStatus(new PocketBase(baseUrl)), { status: 401 });

      const first = await start();
      await assert.rejects(complete(other, first.state, "unlinked"), { status: 400 });
      await assert.rejects(complete(client, first.state, "unlinked"), (error) => {
        assert.equal(error.response.data.reason, "ACCOUNT_NOT_LINKED");
        return error.status === 400;
      });
      await assert.rejects(complete(client, first.state, "linked"), { status: 400 });
      assert.equal((await getStatus()).connected, false);

      const partial = await start();
      await assert.rejects(complete(client, partial.state, "partial"), (error) => {
        assert.match(error.response.message, /Allow both requested Google Health permissions/);
        return error.status === 400;
      });
      assert.equal((await getStatus()).connected, false);

      const second = await start();
      const authorization = new URL(second.authorizationUrl);
      assert.equal(authorization.origin, "https://accounts.google.com");
      assert.equal(authorization.searchParams.get("state"), second.state);
      assert.equal(authorization.searchParams.get("redirect_uri"), origin + "/settings");
      assert.deepEqual(authorization.searchParams.get("scope").split(" "), scopes);
      assert.equal(authorization.searchParams.get("access_type"), "offline");
      assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
      const challenge = authorization.searchParams.get("code_challenge");
      assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
      assert.deepEqual(await complete(client, second.state, "linked-" + challenge), {
        connected: true,
      });
      await restart();
      assert.deepEqual(await getStatus(), {
        available: true,
        connected: true,
        autoSync: { enabled: false, delayMinutes: 5 },
      });
      assert.deepEqual(await getStatus(other), {
        available: true,
        connected: false,
        autoSync: { enabled: false, delayMinutes: 5 },
      });
      await assert.rejects(start(), { status: 400 });
      await assert.rejects(complete(client, second.state, "linked"), { status: 400 });
      const reconnect = await client.send(endpoint + "/start", {
        method: "POST",
        body: { reconnect: true },
      });
      const reconnectChallenge = new URL(reconnect.authorizationUrl).searchParams.get(
        "code_challenge",
      );
      assert.deepEqual(await complete(client, reconnect.state, "linked-" + reconnectChallenge), {
        connected: true,
      });
      await assert.rejects(client.collection(collection).getList(), { status: 403 });
      const stored = await admin.send("/api/test/google-health-storage", {
        method: "POST",
        body: { owner: userId },
      });
      assert.deepEqual(stored, { healthUserId: "health-123", encrypted: true, stateCleared: true });
    },
    {
      env: {
        PAIDEUO_GOOGLE_HEALTH_ORIGIN: origin,
        PAIDEUO_GOOGLE_HEALTH_CLIENT_ID: "test-client",
        PAIDEUO_GOOGLE_HEALTH_CLIENT_SECRET: "test-secret",
        PAIDEUO_GOOGLE_HEALTH_ENCRYPTION_KEY: key,
      },
      prepareHooks: (hooksDir) => {
        const integration = path.join(hooksDir, "google-health.js");
        const source = fs.readFileSync(integration, "utf8");
        fs.writeFileSync(
          integration,
          source.replace("$http.send({ ...request, timeout: 10 })", "mockGoogle(request)") +
            `
const mockGoogle = (request) => {
  if (request.url === "https://oauth2.googleapis.com/token" && request.method === "POST") {
    const fields = Object.fromEntries(request.body.split("&").map((pair) => pair.split("=").map(decodeURIComponent)));
    if (fields.grant_type !== "authorization_code" ||
        fields.redirect_uri !== "${origin}/settings" ||
        fields.client_id !== "test-client" || fields.client_secret !== "test-secret" ||
        (fields.code !== "unlinked" && fields.code !== "partial" && fields.code !== "linked-" + pkceChallenge(fields.code_verifier))) {
      throw new Error("Invalid token request");
    }
    return { statusCode: 200, json: {
      access_token: fields.code === "unlinked" ? "unlinked" : "access-token",
      refresh_token: "refresh-token",
      scope: fields.code === "partial" ? "${scopes[0]}" : "${scopes[1]} ${scopes[0]}",
    } };
  }
  if (request.url === "https://health.googleapis.com/v4/users/me/identity") {
    if (request.headers.Authorization === "Bearer unlinked") {
      return { statusCode: 400, json: { error: { details: [{ reason: "ACCOUNT_NOT_LINKED" }] } } };
    }
    if (request.headers.Authorization === "Bearer access-token") {
      return { statusCode: 200, json: { healthUserId: "health-123" } };
    }
  }
  throw new Error("Unexpected Google request");
};
`,
        );
        fs.writeFileSync(
          path.join(hooksDir, "zz_google_health_storage_test.pb.js"),
          `routerAdd("POST", "/api/test/google-health-storage", (event) => {
  const record = event.app.findFirstRecordByFilter("${collection}", "owner = {:owner}", {
    owner: event.requestInfo().body.owner,
  });
  const ciphertext = record.getString("encrypted_refresh_token");
  return event.json(200, {
    healthUserId: record.getString("health_user_id"),
    encrypted: ciphertext !== "refresh-token" && toString($security.decrypt(ciphertext, "${key}")) === "refresh-token",
    stateCleared: !record.getString("state_hash") && !record.getString("code_verifier"),
  });
}, $apis.requireSuperuserAuth());`,
        );
      },
    },
  );
});

const nutritionMigration = "1760000032_nutrition.js";

const nutritionRequest = (client, operation, body) =>
  domainRequest(client, "nutrition/" + operation.replace(".", "/"), body);

test("nutrition migration preserves existing check-ins and leaves existing programs without plans", async () => {
  await withPocketBase(
    async ({ admin, baseUrl, upgrade }) => {
      const { client } = await createAuthedUser(admin, baseUrl, "nutrition-upgrade");
      const program = await client.send("/api/paideuo/programs", {
        method: "POST",
        body: { name: "Existing program" },
      });
      const date = "2026-10-10";
      const checkIn = "/api/paideuo/check-ins/" + date;
      const saved = await client.send(checkIn, { method: "PUT", body: { calories: 1900 } });
      await upgrade();
      assert.equal(
        (await client.send("/api/paideuo/programs/" + program.id)).name,
        "Existing program",
      );
      assert.deepEqual(await client.send("/api/paideuo/check-ins?start=" + date + "&end=" + date), [
        saved,
      ]);
      const result = await nutritionRequest(client, "days.summary", {
        programId: program.id,
        date,
      });
      assert.equal(result.target.active, false);
      assert.equal(result.target.macros, null);
      assert.equal(result.consumed.macros.calories.subtotal, null);
    },
    { pendingMigration: [nutritionMigration, "1760000036_nutrition_parity.js"] },
  );
});

test("nutrition contracts share owner rules, immutable snapshots and retry receipts", async () => {
  const { contractFor, matches } = require("./nutrition-contracts.cjs");
  await withPocketBase(
    async ({ admin, baseUrl }) => {
      const owner = await createAuthedUser(admin, baseUrl, "nutrition-contracts");
      const intruder = await createAuthedUser(admin, baseUrl, "nutrition-contracts-other");
      const rest = (operation, input) => nutritionRequest(owner.client, operation, input);
      const issue = async (scopes) =>
        (
          await domainRequest(owner.client, "service-credentials/issue", {
            label: "nutrition tests",
            scopes,
          })
        ).plaintextToken;
      const readOnly = await issue(["nutrition:read"]);
      const write = await issue(["nutrition:write"]);
      const mcp = async (operation, input, token) => {
        const { result } = await serviceImportRequest(
          baseUrl,
          "/api/paideuo/v1/service/mcp",
          token,
          {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "nutrition_" + operation.replace(".", "_"), arguments: input },
          },
        );
        if (result.isError)
          throw Object.assign(
            new Error(result.structuredContent.message),
            result.structuredContent,
          );
        return result.structuredContent;
      };

      const bankInput = {
        externalId: "rice",
        operationId: "new-rice",
        data: {
          title: "Rice",
          serving: { description: "one bowl", size: 150, unit: "g" },
          macros: { calories: 100.001, protein: 0 },
        },
      };
      await assert.rejects(mcp("foods.create", bankInput, readOnly), { status: 403 });
      await assert.rejects(
        rest("foods.create", {
          ...bankInput,
          data: { ...bankInput.data, macros: { calories: 100.0001 } },
        }),
        { status: 400 },
      );
      const [food, replay] = await Promise.all([
        rest("foods.create", bankInput),
        mcp("foods.create", bankInput, write),
      ]);
      assert.deepEqual(replay, food);
      assert.ok(matches(contractFor("foods.create").outputSchema, food));
      assert.deepEqual(await mcp("foods.get", { id: food.id }, readOnly), food);
      await assert.rejects(rest("foods.create", { ...bankInput, externalId: "other" }), {
        status: 409,
      });
      await assert.rejects(nutritionRequest(intruder.client, "foods.get", { id: food.id }), {
        status: 404,
      });
      await assert.rejects(owner.client.collection("paideuo_nutrition_foods").getOne(food.id), {
        status: 403,
      });

      const date = "2026-11-01";
      const timezone = "America/New_York";
      const plan = await rest("planned.create", {
        externalId: "dinner",
        operationId: "plan-dinner",
        data: { date, timezone, source: { kind: "bank", foodId: food.id }, quantity: 2 },
      });
      await rest("recipes.create", {
        externalId: "recipe",
        operationId: "attach-recipe",
        foodId: food.id,
        data: { ingredients: [{ name: "Rice", quantity: 150, unit: "g" }] },
      });
      await rest("foods.update", {
        id: food.id,
        operationId: "edit-rice",
        data: { ...bankInput.data, macros: { calories: 120 }, archived: true },
      });
      assert.deepEqual((await rest("foods.list", {})).items, []);
      assert.equal((await rest("foods.list", { includeArchived: true })).items.length, 1);
      const actual = await rest("consumed.create", {
        externalId: "actual-dinner",
        operationId: "log-dinner",
        data: {
          plannedId: plan.id,
          source: { kind: "planned" },
          quantity: 1.5,
          overrides: { protein: 12, fat: null },
          consumedAt: "2026-11-02T04:30:00Z",
        },
      });
      assert.equal(actual.data.date, date);
      assert.deepEqual(actual.data.snapshot, plan.data.snapshot);
      const substitution = await rest("consumed.create", {
        externalId: "extra",
        operationId: "log-extra",
        data: {
          plannedId: plan.id,
          date,
          quantity: 1,
          source: { kind: "inline", food: { ...bankInput.data, macros: { protein: 0 } } },
        },
      });
      assert.equal(substitution.data.plannedId, plan.id);
      assert.equal(substitution.data.source.kind, "inline");

      const summary = await rest("days.summary", { date });
      assert.deepEqual(await mcp("days.summary", { date }, readOnly), summary);
      assert.ok(matches(contractFor("days.summary").outputSchema, summary));
      assert.deepEqual(summary.consumed.macros.calories, { subtotal: 150.002, knownCount: 1 });
      assert.deepEqual(summary.consumed.macros.protein, { subtotal: 12, knownCount: 2 });
      assert.deepEqual(summary.planned.macros.protein, { subtotal: 0, knownCount: 1 });
      assert.equal(summary.target.active, false);
      await rest("planned.update", {
        id: plan.id,
        operationId: "cancel",
        data: { canceled: true },
      });
      await rest("consumed.delete", { id: actual.id, operationId: "undo-dinner" });
      assert.equal((await rest("consumed.list", { date })).items.length, 1);
      const after = await rest("days.summary", { date });
      assert.equal(after.planned.entryCount, 0);
      assert.equal(after.consumed.macros.calories.subtotal, null);
      assert.deepEqual(after.consumed.macros.protein, { subtotal: 0, knownCount: 1 });
    },
    { useCollectionsExport: true },
  );
});

test("nutrition targets follow training weeks and keep exact-date overrides on civil dates", async () => {
  await withPocketBase(
    async ({ admin, baseUrl }) => {
      const { client } = await createAuthedUser(admin, baseUrl, "nutrition-targets");
      const rest = (operation, input) => nutritionRequest(client, operation, input);
      const { client: other } = await createAuthedUser(admin, baseUrl, "nutrition-targets-other");
      const credential = async (scopes) =>
        (
          await domainRequest(client, "service-credentials/issue", {
            label: "Nutrition targets test",
            scopes,
          })
        ).plaintextToken;
      const reader = await credential(["nutrition:read"]);
      const writer = await credential(["nutrition:write"]);
      const service = (operation, input, token) =>
        serviceImportRequest(
          baseUrl,
          "/api/paideuo/v1/service/nutrition/" + operation.replace(".", "/"),
          token,
          input,
        );
      const mcp = (operation, input, token) =>
        serviceImportRequest(baseUrl, "/api/paideuo/v1/service/mcp", token, {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "nutrition_" + operation.replace(".", "_"), arguments: input },
        });
      const { id: programId } = await client.send("/api/paideuo/programs", {
        method: "POST",
        body: { name: "Training program" },
      });
      const { id: overlappingId } = await client.send("/api/paideuo/programs", {
        method: "POST",
        body: { name: "Other program" },
      });
      const block = await admin.collection("paideuo_blocks").create({
        program: programId,
        position: 1,
        duration_weeks: 2,
        name: "Base",
      });
      await admin
        .collection("paideuo_program_weeks")
        .create({ block: block.id, position: 1, week_type: "normal" });
      const week = await admin.collection("paideuo_program_weeks").create({
        block: block.id,
        position: 2,
        week_type: "normal",
      });
      const schedules = admin.collection("paideuo_program_schedules");
      const schedule = await schedules.create({
        program: programId,
        start_date: "2026-10-26",
        timezone: "America/New_York",
        source_revision: "fixture",
        status: "active",
      });
      await schedules.create({
        program: overlappingId,
        start_date: "2026-10-26",
        timezone: "America/New_York",
        source_revision: "fixture",
        status: "active",
      });

      const planInput = {
        operationId: "program-default",
        externalId: "program-default",
        programId,
        data: { active: true, macros: { calories: 2200, protein: 100, fat: 60 } },
      };
      const plan = await rest("plans.create", planInput);
      assert.deepEqual(await service("plans.create", planInput, writer), plan);
      assert.deepEqual(
        (await mcp("plans.create", planInput, writer)).result.structuredContent,
        plan,
      );
      await assert.rejects(service("plans.create", planInput, reader), { status: 403 });
      const consumed = await rest("consumed.create", {
        operationId: "record-snack",
        externalId: "snack",
        data: {
          date: "2026-11-03",
          timezone: "America/New_York",
          quantity: 1,
          source: {
            kind: "inline",
            food: {
              title: "Snack",
              serving: { description: "One", size: 1, unit: "bar" },
              macros: { protein: 9 },
            },
          },
        },
      });
      const target = (key, data) =>
        rest("targets.create", {
          operationId: key,
          externalId: key,
          planId: plan.id,
          data,
        });
      const blockTarget = await target("block", {
        selector: { kind: "block", blockId: block.id },
        macros: { protein: 120 },
      });
      const weekTarget = await target("week", {
        selector: { kind: "week", weekId: week.id },
        active: false,
        macros: { protein: 140 },
      });
      const weekdayTarget = await target("tuesday", {
        selector: { kind: "weekday", weekId: week.id, weekday: 2 },
        active: true,
        macros: { protein: null, carbohydrate: 0 },
      });
      const exactTarget = await target("specific-date", {
        selector: { kind: "date", date: "2026-11-03" },
        macros: { fat: 75 },
      });
      const resolve = (date, id = programId) => rest("targets.resolve", { date, programId: id });
      assert.deepEqual((await resolve("2026-10-27")).macros.protein, {
        value: 120,
        source: { kind: "block", id: blockTarget.id },
      });
      assert.deepEqual(await resolve("2026-11-02"), {
        active: false,
        activationSource: { kind: "week", id: weekTarget.id },
        macros: null,
      });
      const tuesday = await resolve("2026-11-03");
      assert.deepEqual(tuesday, {
        active: true,
        activationSource: { kind: "weekday", id: weekdayTarget.id },
        macros: {
          calories: { value: 2200, source: { kind: "program", id: plan.id } },
          protein: { value: null, source: { kind: "weekday", id: weekdayTarget.id } },
          carbohydrate: { value: 0, source: { kind: "weekday", id: weekdayTarget.id } },
          fat: { value: 75, source: { kind: "date", id: exactTarget.id } },
        },
      });
      assert.equal((await resolve("2026-11-03", overlappingId)).active, false);
      const range = { programId, startDate: "2026-11-01", endDate: "2026-11-03" };
      const automaticRange = {
        startDate: range.startDate,
        endDate: range.endDate,
        autoTargets: true,
      };
      const automatic = await rest("days.summary_range", automaticRange);
      assert.equal(automatic.days[0].targetProgramId, programId);
      assert.equal(automatic.days[0].target.active, true);
      assert.equal(automatic.days[0].planned.entryCount, 0);
      assert.equal(automatic.days[0].consumed.entryCount, 0);
      assert.equal(automatic.days[1].targetProgramId, undefined);
      assert.equal(automatic.days[1].target.active, false);
      assert.deepEqual(automatic.days[2].target, tuesday);
      assert.deepEqual(
        (await mcp("days.summary_range", automaticRange, reader)).result.structuredContent,
        automatic,
      );
      const hidden = await rest("days.summary_range", { ...automaticRange, autoTargets: false });
      assert.ok(hidden.days.every((day) => !day.target.active));

      const bulk = await rest("targets.resolve_bulk", range);
      assert.deepEqual(bulk, {
        days: await Promise.all(
          ["2026-11-01", "2026-11-02", "2026-11-03"].map(async (date) => ({
            date,
            target: await resolve(date),
          })),
        ),
      });
      assert.deepEqual(await service("targets.resolve_bulk", range, reader), bulk);
      assert.deepEqual(
        (await mcp("targets.resolve_bulk", range, reader)).result.structuredContent,
        bulk,
      );
      await assert.rejects(service("targets.resolve_bulk", range, writer), { status: 403 });
      await assert.rejects(nutritionRequest(other, "targets.resolve_bulk", range), { status: 404 });
      await assert.rejects(rest("targets.resolve_bulk", { ...range, endDate: "2026-10-31" }), {
        status: 400,
      });
      await assert.rejects(rest("targets.resolve_bulk", { ...range, endDate: "2027-01-02" }), {
        status: 400,
      });
      await assert.rejects(rest("targets.resolve_bulk", { ...range, startDate: "2026-11-00" }), {
        status: 400,
      });

      await rest("targets.update", {
        id: weekdayTarget.id,
        operationId: "inherit-protein",
        data: { active: true },
      });
      assert.deepEqual((await resolve("2026-11-03")).macros.protein, {
        value: 140,
        source: { kind: "week", id: weekTarget.id },
      });
      await schedules.update(schedule.id, { start_date: "2026-11-02" });
      assert.equal((await resolve("2026-11-03")).macros.fat.value, 75);
      assert.equal((await resolve("2026-11-10")).macros.fat.value, 60);
      assert.equal((await resolve("2026-11-10")).macros.protein.value, 140);
      assert.equal((await resolve("2026-02-28")).active, false);
      await assert.rejects(resolve("2026-02-29"), { status: 400 });
      const removePlan = { id: plan.id, operationId: "remove-plan" };
      assert.deepEqual(await service("plans.delete", removePlan, writer), { id: plan.id });
      assert.deepEqual(await rest("plans.delete", removePlan), { id: plan.id });
      await assert.rejects(rest("targets.get", { id: exactTarget.id }), { status: 404 });
      assert.equal((await resolve("2026-11-03")).active, false);
      assert.deepEqual(await rest("consumed.get", { id: consumed.id }), consumed);
    },
    { useCollectionsExport: true },
  );
});

test("food bank production HTTP and MCP share pagination, duplication and archive state", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client } = await createAuthedUser(admin, baseUrl, "food-bank");
    const { client: other } = await createAuthedUser(admin, baseUrl, "food-bank-other");
    const rest = (name, input) => nutritionRequest(client, "foods." + name, input);
    const credential = async (scopes) =>
      (
        await domainRequest(client, "service-credentials/issue", {
          label: "food bank test",
          scopes,
        })
      ).plaintextToken;
    const readOnly = await credential(["nutrition:read"]);
    const writer = await credential(["nutrition:write"]);
    const service = (name, input, token) =>
      serviceImportRequest(
        baseUrl,
        "/api/paideuo/v1/service/nutrition/foods/" + name,
        token,
        input,
      );
    const mcp = async (name, input, token) =>
      (
        await serviceImportRequest(baseUrl, "/api/paideuo/v1/service/mcp", token, {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "nutrition_foods_" + name, arguments: input },
        })
      ).result;
    const create = (key, title, category, extras = {}) =>
      rest("create", {
        operationId: key,
        externalId: key,
        data: {
          title,
          category,
          serving: { description: "one bowl", size: 150.5, unit: "g" },
          macros: { fat: 0, calories: 190.125 },
          ...extras,
        },
      });
    const rice = await create("rice-bowl", "Rice bowl", "Meals");
    const side = await create("side", "Side", "Meals", { description: "Steamed rice" });
    await create("plain-rice", "Plain rice", "Ingredients", {
      serving: { description: "one scoop", size: 0.5, unit: "cup" },
      macros: { carbohydrate: 24 },
    });
    const filters = { search: "RICE", category: "Meals", limit: 1 };
    const first = await rest("list", filters);
    assert.equal(first.items.length, 1);
    assert.ok(first.next);
    assert.deepEqual(await service("list", filters, readOnly), first);
    assert.deepEqual((await mcp("list", filters, readOnly)).structuredContent, first);
    const second = await rest("list", { ...filters, after: first.next });
    assert.equal(second.next, null);
    assert.deepEqual(new Set([first.items[0].id, second.items[0].id]), new Set([rice.id, side.id]));
    assert.deepEqual(await nutritionRequest(other, "foods.list", {}), { items: [], next: null });

    const copy = {
      id: rice.id,
      operationId: "duplicate",
      externalId: "copy",
      title: "Rice bowl copy",
    };
    assert.equal((await mcp("duplicate", copy, readOnly)).structuredContent.status, 403);
    await assert.rejects(service("duplicate", copy, readOnly), { status: 403 });
    await assert.rejects(nutritionRequest(other, "foods.duplicate", copy), { status: 404 });
    const copied = (await mcp("duplicate", copy, writer)).structuredContent;
    assert.notEqual(copied.id, rice.id);
    assert.equal(copied.externalId, copy.externalId);
    assert.deepEqual(copied.data, { ...rice.data, archived: false, title: copy.title });
    assert.deepEqual(await rest("duplicate", copy), copied);
    await assert.rejects(rest("duplicate", { ...copy, title: "Changed" }), { status: 409 });
    await assert.rejects(
      rest("create", {
        operationId: "bad-serving",
        externalId: "bad-serving",
        data: { ...rice.data, serving: { ...rice.data.serving, size: -1 } },
      }),
      { status: 400 },
    );

    const archive = { id: copied.id, operationId: "archive-copy", archived: true };
    assert.equal((await service("set_archive", archive, writer)).data.archived, true);
    assert.equal((await rest("get", { id: copied.id })).data.archived, true);
    assert.deepEqual(
      (await rest("list", { status: "archived" })).items.map(({ id }) => id),
      [copied.id],
    );
    assert.equal((await rest("list", {})).items.length, 3);
    assert.equal((await rest("list", { includeArchived: true })).items.length, 4);
    assert.equal((await rest("list", { status: "all" })).items.length, 4);
    const restore = { ...archive, operationId: "restore-copy", archived: false };
    assert.equal(
      (await mcp("set_archive", restore, writer)).structuredContent.data.archived,
      false,
    );
    assert.equal((await rest("list", { status: "archived" })).items.length, 0);
    assert.deepEqual((await rest("get", { id: copied.id })).data.macros, {
      calories: 190.125,
      fat: 0,
    });
  });
});

test("OAuth scope migration preserves preexisting grants", async () => {
  await withPocketBase(
    async ({ admin, baseUrl, upgrade }) => {
      const { userId } = await createAuthedUser(admin, baseUrl, "oauth-scope-upgrade");
      const grants = admin.collection("paideuo_mcp_oauth_grants");
      const grant = await grants.create({
        owner: userId,
        client_id: "test",
        resource: "https://paideuo.example.com/api/paideuo/v1/mcp",
        exchange_hash: "existing",
        exchange_expires_at: 2000000000,
      });
      await upgrade();
      const migrated = await grants.getOne(grant.id);
      assert.equal(migrated.scopes, "");
      assert.equal(migrated.exchange_hash, grant.exchange_hash);
      assert.equal(migrated.owner, userId);
    },
    { pendingMigration: "1760000033_mcp_oauth_scopes.js" },
  );
});

test("recipes use shared production contracts and preserve food entry provenance", async () => {
  await withPocketBase(
    async ({ admin, baseUrl }) => {
      const { client } = await createAuthedUser(admin, baseUrl, "recipes");
      const { client: other } = await createAuthedUser(admin, baseUrl, "recipes-other");
      const call = (name, input) => nutritionRequest(client, name, input);
      const http = (name, input) => call("recipes." + name, input);
      const issue = async (scopes) =>
        (
          await domainRequest(client, "service-credentials/issue", {
            label: "recipes test",
            scopes,
          })
        ).plaintextToken;
      const reader = await issue(["nutrition:read"]);
      const writer = await issue(["nutrition:write"]);
      const service = (name, input, token) =>
        serviceImportRequest(
          baseUrl,
          "/api/paideuo/v1/service/nutrition/recipes/" + name,
          token,
          input,
        );
      const mcp = async (name, input, token) =>
        (
          await serviceImportRequest(baseUrl, "/api/paideuo/v1/service/mcp", token, {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "nutrition_recipes_" + name, arguments: input },
          })
        ).result;

      const foodData = {
        title: "Rice bowl",
        serving: { description: "bowl", size: 1, unit: "bowl" },
        macros: { calories: 240, protein: 0 },
      };
      const food = await call("foods.create", {
        operationId: "create-food",
        externalId: "rice-bowl",
        data: foodData,
      });
      const foodId = food.id;
      const entry = (kind, key, source, extra = {}) =>
        call(kind + ".create", {
          operationId: key,
          externalId: key,
          data: { date: "2026-11-25", timezone: "UTC", quantity: 1, source, ...extra },
        });
      const planned = await entry("planned", "planned-rice", { kind: "bank", foodId });
      const consumed = await entry(
        "consumed",
        "consumed-rice",
        { kind: "planned" },
        { plannedId: planned.id },
      );
      const direct = await entry("consumed", "bank-rice", { kind: "bank", foodId });
      const substitute = await entry(
        "consumed",
        "substitute",
        { kind: "inline", food: foodData },
        { plannedId: planned.id },
      );
      const resolve = (entryKind, entryId) => http("for_entry", { entryId, entryKind });
      assert.deepEqual(await resolve("planned", planned.id), { recipe: null });
      assert.deepEqual(await http("list", { foodId }), { items: [], next: null });

      const data = {
        ingredients: [
          { name: " Rice ", quantity: 150.25, unit: " g ", prep: "Rinsed" },
          { name: "Salt", prep: "To taste" },
        ],
        instructions: "Simmer until tender.",
        portions: 2.5,
      };
      const input = { operationId: "attach", externalId: "rice-recipe", foodId, data };
      assert.equal((await mcp("create", input, reader)).structuredContent.status, 403);
      await assert.rejects(nutritionRequest(other, "recipes.create", input), { status: 404 });
      await assert.rejects(
        http("create", {
          ...input,
          data: { ingredients: [{ name: "Rice", quantity: 150 }] },
        }),
        { status: 400 },
      );
      await assert.rejects(
        http("create", {
          ...input,
          data: { ingredients: [{ name: "Rice", quantity: 150, unit: " " }] },
        }),
        { status: 400 },
      );
      await assert.rejects(
        http("create", {
          ...input,
          data: { ingredients: [{ name: "Rice", unit: "g" }] },
        }),
        { status: 400 },
      );
      const attached = await service("create", input, writer);
      assert.deepEqual(attached.data.ingredients, [
        { name: "Rice", quantity: 150.25, unit: "g", prep: "Rinsed" },
        { name: "Salt", prep: "To taste" },
      ]);
      assert.deepEqual(await http("create", input), attached);
      await assert.rejects(
        http("create", { ...input, operationId: "second", externalId: "second" }),
        { status: 409 },
      );
      assert.deepEqual((await mcp("get", { id: attached.id }, reader)).structuredContent, attached);
      assert.deepEqual((await mcp("list", { foodId }, reader)).structuredContent.items, [attached]);
      assert.deepEqual(await resolve("planned", planned.id), { recipe: attached });
      assert.deepEqual(await resolve("consumed", direct.id), { recipe: attached });
      assert.deepEqual(await resolve("consumed", substitute.id), { recipe: null });
      await assert.rejects(
        nutritionRequest(other, "recipes.for_entry", {
          entryKind: "consumed",
          entryId: consumed.id,
        }),
        { status: 404 },
      );

      await call("foods.set_archive", { id: foodId, operationId: "archive-food", archived: true });
      await call("planned.delete", { id: planned.id, operationId: "delete-planned" });
      assert.deepEqual(
        (await mcp("for_entry", { entryKind: "consumed", entryId: consumed.id }, reader))
          .structuredContent,
        { recipe: attached },
      );
      await assert.rejects(resolve("planned", planned.id), { status: 404 });

      const reordered = { ingredients: [...attached.data.ingredients].reverse() };
      const update = { id: attached.id, operationId: "update-recipe", data: reordered };
      const updated = (await mcp("update", update, writer)).structuredContent;
      assert.deepEqual(updated.data, { ...reordered, foodId });
      assert.deepEqual(await http("update", update), updated);
      assert.deepEqual(await resolve("consumed", consumed.id), { recipe: updated });
      const detach = { id: attached.id, operationId: "detach" };
      assert.deepEqual((await mcp("delete", detach, writer)).structuredContent, {
        id: attached.id,
      });
      assert.deepEqual(await http("delete", detach), { id: attached.id });
      assert.deepEqual(await resolve("consumed", consumed.id), { recipe: null });
      assert.deepEqual((await call("foods.get", { id: foodId })).data.macros, foodData.macros);
      assert.deepEqual(
        (await call("consumed.get", { id: consumed.id })).data.snapshot,
        consumed.data.snapshot,
      );
      const savedPlanned = await admin.collection("paideuo_nutrition_planned").getOne(planned.id);
      assert.deepEqual(savedPlanned.data.snapshot, planned.data.snapshot);
    },
    { useCollectionsExport: true },
  );
});

test("food category preferences are owner-scoped and preserve earlier assignments", async () => {
  await withPocketBase(
    async ({ admin, baseUrl, upgrade }) => {
      const { client } = await createAuthedUser(admin, baseUrl, "food-categories");
      const { client: other } = await createAuthedUser(admin, baseUrl, "food-categories-other");
      const endpoint = "/api/paideuo/v1/nutrition/food-categories";
      const seedFood = (account, title, category) =>
        nutritionRequest(account, "foods.create", {
          operationId: title,
          externalId: title,
          data: {
            title,
            category,
            serving: { description: "One", size: 1, unit: "bowl" },
            macros: { calories: 200, fat: 0 },
          },
        });
      const food = await seedFood(client, "Rice bowl", "Meals");
      await seedFood(client, "Prepared rice", "Old category");
      const foreign = await seedFood(other, "Soup", "Meals");
      await upgrade();

      const change = (body) => client.send(endpoint, { method: "PUT", body });
      const defaults = await client.send(endpoint);
      assert.ok(defaults.categories.includes("Meals"));
      assert.deepEqual(defaults.previousCategories, ["Old category"]);
      assert.deepEqual((await other.send(endpoint)).previousCategories, []);
      assert.ok((await change({ action: "add", newName: "Sides" })).categories.includes("Sides"));
      await assert.rejects(change({ action: "add", newName: " sides " }), { status: 409 });
      await assert.rejects(change({ action: "add", newName: " " }), { status: 400 });
      await change({ action: "rename", name: "Meals", newName: "Main dishes" });
      const getFood = (account, id) => nutritionRequest(account, "foods.get", { id });
      const renamed = await getFood(client, food.id);
      assert.deepEqual(renamed.data, { ...food.data, category: "Main dishes" });
      assert.equal((await getFood(other, foreign.id)).data.category, "Meals");
      const removed = await change({ action: "remove", name: "Main dishes" });
      assert.ok(!removed.categories.includes("Main dishes"));
      assert.deepEqual(removed.previousCategories, ["Main dishes", "Old category"]);
      assert.equal((await getFood(client, food.id)).data.category, "Main dishes");
      assert.deepEqual(await client.send(endpoint), removed);
      assert.deepEqual((await other.send(endpoint)).categories, defaults.categories);

      for (const name of removed.categories) await change({ action: "remove", name });
      assert.deepEqual((await client.send(endpoint)).categories, []);
    },
    { pendingMigration: "1760000034_food_categories.js" },
  );
});

test("OpenAI macro estimates use encrypted owner credentials and validate provider output", async () => {
  const endpoint = "/api/paideuo/v1/settings/openai";
  const prediction = "/api/paideuo/v1/nutrition/foods/predict-macros";
  const collection = "paideuo_openai_settings";
  const secret = "0123456789abcdef0123456789abcdef";
  const food = {
    title: "Tofu",
    category: "Ingredients",
    servingDescription: "One portion",
    servingSize: 150,
    servingUnit: "g",
    description: "Firm tofu",
  };
  const recipe = {
    ingredients: [{ name: "Firm tofu", quantity: 450, unit: "g" }],
    instructions: "Bake until golden.",
    portions: 3,
  };

  await withPocketBase(
    async ({ admin, baseUrl }) => {
      const { client, userId } = await createAuthedUser(admin, baseUrl, "openai-owner");
      const { client: other } = await createAuthedUser(admin, baseUrl, "openai-other");
      const put = (body) => client.send(endpoint, { method: "PUT", body });
      const predict = (account, body) => account.send(prediction, { method: "POST", body });
      const defaults = { available: true, configured: false, model: "gpt-5.4-mini" };
      await assert.rejects(new PocketBase(baseUrl).send(endpoint), { status: 401 });
      await assert.rejects(predict(new PocketBase(baseUrl), food), { status: 401 });
      assert.deepEqual(await client.send(endpoint), defaults);
      await assert.rejects(put({ model: "gpt-5.4-mini" }), { status: 400 });
      assert.deepEqual(await put({ model: defaults.model, apiKey: "owner-key" }), {
        ...defaults,
        configured: true,
      });
      await assert.rejects(client.collection(collection).getList(), { status: 403 });
      assert.deepEqual(await other.send(endpoint), defaults);
      await assert.rejects(predict(other, food), { status: 400 });

      const foodWithoutDescription = { ...food, description: undefined };
      for (const field of Object.keys(food)) {
        if (field === "description") continue;
        const invalid = { ...food };
        delete invalid[field];
        await assert.rejects(predict(client, invalid), { status: 400 });
      }
      for (const servingSize of [0, -1, 0.0001, 1001, "150"]) {
        await assert.rejects(predict(client, { ...food, servingSize }), { status: 400 });
      }

      const model = "gpt-5.4-mini-test";
      assert.deepEqual(await put({ model }), { ...defaults, configured: true, model });
      const inspect = (expected) =>
        admin.send("/api/test/openai-storage", {
          method: "POST",
          body: { owner: userId, expected },
        });
      assert.deepEqual(await inspect("owner-key"), { encrypted: true });
      const estimate = { macros: { calories: 145.125, protein: 16, carbohydrate: 4, fat: 8 } };
      const savedFood = await nutritionRequest(client, "foods.create", {
        externalId: "tofu",
        operationId: "create-tofu",
        data: {
          title: food.title,
          category: food.category,
          serving: { description: food.servingDescription, size: 150, unit: "g" },
          macros: {},
        },
      });
      assert.deepEqual(
        await predict(client, { ...food, foodId: savedFood.id, title: " Tofu ", notes: "private" }),
        estimate,
      );
      assert.deepEqual(await predict(client, foodWithoutDescription), estimate);
      await nutritionRequest(client, "recipes.create", {
        externalId: "tofu-recipe",
        operationId: "attach-tofu-recipe",
        foodId: savedFood.id,
        data: recipe,
      });
      assert.deepEqual(
        await predict(client, { ...food, foodId: savedFood.id, description: "   " }),
        { macros: { ...estimate.macros, protein: 20 } },
      );
      await other.send(endpoint, { method: "PUT", body: { model, apiKey: "owner-key" } });
      await assert.rejects(predict(other, { ...food, foodId: savedFood.id }), { status: 404 });
      const issue = async (scopes) =>
        (
          await domainRequest(other, "service-credentials/issue", {
            label: "Macro estimation",
            scopes,
          })
        ).plaintextToken;
      const estimateToken = await issue(["nutrition:estimate"]);
      const writeToken = await issue(["nutrition:write"]);
      const serviceEstimate = (token) =>
        serviceImportRequest(
          baseUrl,
          "/api/paideuo/v1/service/nutrition/foods/predict-macros",
          token,
          food,
        );
      const mcpEstimate = async (token) =>
        (
          await serviceImportRequest(baseUrl, "/api/paideuo/v1/service/mcp", token, {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "nutrition_foods_predict_macros", arguments: food },
          })
        ).result;
      await assert.rejects(serviceEstimate(writeToken), { status: 403 });
      assert.equal((await mcpEstimate(writeToken)).structuredContent.status, 403);
      assert.deepEqual(await serviceEstimate(estimateToken), estimate);
      assert.deepEqual((await mcpEstimate(estimateToken)).structuredContent, estimate);
      await assert.rejects(
        serviceImportRequest(
          baseUrl,
          "/api/paideuo/v1/service/nutrition/foods/list",
          estimateToken,
          {},
        ),
        { status: 403 },
      );
      assert.deepEqual(await nutritionRequest(other, "foods.list", {}), { items: [], next: null });
      const otherId = other.authStore.record.id;
      const counters = admin.collection("paideuo_nutrition_rate_limits");
      const counter = await counters.getFirstListItem(
        admin.filter("owner = {:owner}", { owner: otherId }),
      );
      await counters.update(counter.id, { estimates: 10 });
      await assert.rejects(serviceEstimate(estimateToken), { status: 429 });
      assert.equal((await mcpEstimate(estimateToken)).structuredContent.status, 429);
      assert.deepEqual(await nutritionRequest(other, "foods.list", {}), { items: [], next: null });

      for (const description of [123, "x".repeat(4001)]) {
        await assert.rejects(predict(client, { ...food, description }), { status: 400 });
      }
      for (const [description, message] of [
        ["rejected", "OpenAI rejected the API key or model access. Check your OpenAI settings."],
        ["quota", "OpenAI rate limit or quota reached."],
        ["timeout", "Unable to reach OpenAI. Try predicting again."],
        ...["refusal", "incomplete", "bad-json", "bad-value"].map((input) => [
          input,
          "OpenAI did not return a complete macro estimate.",
        ]),
      ]) {
        await assert.rejects(
          predict(client, { ...food, description }),
          (error) => error.status === 400 && error.response.message === message,
        );
      }

      assert.deepEqual(await put({ model, apiKey: "replacement-key" }), {
        ...defaults,
        configured: true,
        model,
      });
      assert.deepEqual(await inspect("replacement-key"), { encrypted: true });
      assert.deepEqual(await client.send(endpoint, { method: "DELETE" }), defaults);
      assert.deepEqual(await client.send(endpoint, { method: "DELETE" }), defaults);
      await assert.rejects(predict(client, food), { status: 400 });
    },
    {
      env: { PAIDEUO_OPENAI_ENCRYPTION_KEY: secret },
      prepareHooks: (hooksDir) => {
        const hook = path.join(hooksDir, "openai.cjs");
        fs.writeFileSync(
          hook,
          fs.readFileSync(hook, "utf8").replace("$http.send({", "mockOpenAI({") +
            `
const mockOpenAI = (request) => {
  const body = JSON.parse(request.body);
  const input = JSON.parse(body.input);
  const recipe = input.recipe;
  delete input.recipe;
  const expected = ${JSON.stringify(food)};
  if (input.description === undefined) delete expected.description;
  if (request.url !== "https://api.openai.com/v1/responses" ||
      request.headers.Authorization !== "Bearer owner-key" ||
      request.timeout !== 25 ||
      body.model !== "gpt-5.4-mini-test" ||
      body.store !== false ||
      body.text.format.strict !== true ||
      Object.keys(input).length !== Object.keys(expected).length ||
      Object.keys(expected).some((field) => field !== "description" && input[field] !== expected[field])) {
    return { statusCode: 500 };
  }
  if (input.description === "rejected") return { statusCode: 401 };
  if (input.description === "quota") return { statusCode: 429 };
  if (input.description === "timeout") throw new Error("Timed out");
  if (recipe && JSON.stringify(recipe) !== JSON.stringify(${JSON.stringify(recipe)})) {
    return { statusCode: 500 };
  }
  if (![undefined, "Firm tofu", "refusal", "incomplete", "bad-json", "bad-value"].includes(input.description)) {
    return { statusCode: 500 };
  }
  const text = JSON.stringify({
    calories: input.description === "bad-value" ? -1 : 145.1251,
    protein: recipe ? 20 : 16, carbohydrate: 4, fat: 8,
  });
  const content = input.description === "refusal"
    ? { type: "refusal", refusal: "Declined" }
    : { type: "output_text", text: input.description === "bad-json" ? "{" : text };
  return { statusCode: 200, json: {
    status: input.description === "incomplete" ? "incomplete" : "completed",
    output: [{ type: "reasoning" }, { type: "message", role: "assistant", content: [content] }],
  } };
};
`,
        );
        fs.writeFileSync(
          path.join(hooksDir, "zz_openai_storage_test.pb.js"),
          `routerAdd("POST", "/api/test/openai-storage", (event) => {
  const { owner, expected } = event.requestInfo().body;
  const row = event.app.findFirstRecordByFilter("${collection}", "owner = {:owner}", { owner });
  const ciphertext = row.getString("encrypted_api_key");
  return event.json(200, {
    encrypted: ciphertext !== expected && toString($security.decrypt(ciphertext, "${secret}")) === expected,
  });
}, $apis.requireSuperuserAuth());`,
        );
      },
    },
  );
});

test("planned nutrition batches preview and append atomically through production adapters", async () => {
  const { contractFor, matches } = require("./nutrition-contracts.cjs");
  await withPocketBase(
    async ({ admin, baseUrl }) => {
      const { client } = await createAuthedUser(admin, baseUrl, "meal-planner");
      const { client: other } = await createAuthedUser(admin, baseUrl, "meal-planner-other");
      const rest = async (name, input) => {
        const operation = "planned." + name;
        const result = await nutritionRequest(client, operation, input);
        assert.ok(matches(contractFor(operation).outputSchema, result), operation);
        return result;
      };
      const credential = async (scope) =>
        (
          await domainRequest(client, "service-credentials/issue", {
            label: scope,
            scopes: [scope],
          })
        ).plaintextToken;
      const reader = await credential("nutrition:read");
      const writer = await credential("nutrition:write");
      const service = (name, input, token) =>
        serviceImportRequest(
          baseUrl,
          "/api/paideuo/v1/service/nutrition/planned/" + name,
          token,
          input,
        );
      const mcp = async (name, input, token) => {
        const { result } = await serviceImportRequest(
          baseUrl,
          "/api/paideuo/v1/service/mcp",
          token,
          {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "nutrition_planned_" + name, arguments: input },
          },
        );
        assert.equal(result.isError, false, JSON.stringify(result));
        return result.structuredContent;
      };
      const { id: programId } = await client.send("/api/paideuo/programs", {
        method: "POST",
        body: { name: "Meal planner training" },
      });
      await admin.collection("paideuo_blocks").create({
        program: programId,
        position: 1,
        duration_weeks: 3,
        name: "Base",
      });
      await admin.collection("paideuo_program_schedules").create({
        program: programId,
        start_date: "2026-10-26",
        timezone: "America/New_York",
        source_revision: "fixture",
        status: "active",
      });
      await nutritionRequest(client, "plans.create", {
        operationId: "target",
        externalId: "target",
        programId,
        data: { active: true, macros: { calories: 250, protein: 10 } },
      });
      const food = {
        title: "Rice",
        serving: { description: "one bowl", size: 150, unit: "g" },
        macros: { calories: 100.001, protein: 0 },
      };
      const bank = await nutritionRequest(client, "foods.create", {
        externalId: "rice",
        operationId: "create-rice",
        data: food,
      });
      const inline = {
        kind: "inline",
        food: { ...food, title: "One-off", macros: { calories: 20 } },
      };
      const entry = (externalId, date, source = inline) => ({
        externalId,
        data: { date, source, programId, quantity: 1 },
      });
      const batch = {
        kind: "schedule",
        entries: [
          entry("friday", "2026-10-30", { kind: "bank", foodId: bank.id }),
          entry("sunday", "2026-11-01"),
        ],
      };
      const { previewToken } = await mcp("preview", batch, reader);
      await assert.rejects(service("preview", batch, writer), { status: 403 });
      const commit = { batch, previewToken, operationId: "schedule" };
      await assert.rejects(service("commit", commit, reader), { status: 403 });
      await assert.rejects(nutritionRequest(other, "planned.commit", commit), { status: 409 });
      const committed = await mcp("commit", commit, writer);
      assert.deepEqual(await rest("commit", commit), committed);
      await assert.rejects(rest("commit", { ...commit, operationId: "new-op" }), { status: 409 });
      const weekInput = { startDate: "2026-10-26", programId };
      const week = await rest("week", weekInput);
      assert.deepEqual(await service("week", weekInput, reader), week);
      assert.deepEqual(await mcp("week", weekInput, reader), week);
      assert.equal(week.days[0].remaining.calories, 250);
      assert.equal(week.days[4].planned.macros.protein.subtotal, 0);
      assert.equal(week.days[4].remaining.calories, 149.999);
      assert.equal(week.days[6].remaining.protein, null);
      assert.equal(
        (await rest("week", { startDate: weekInput.startDate })).days[4].target.active,
        false,
      );

      await nutritionRequest(client, "foods.update", {
        id: bank.id,
        operationId: "edit-rice",
        data: { ...food, macros: { calories: 500 } },
      });
      await nutritionRequest(client, "foods.set_archive", {
        id: bank.id,
        operationId: "archive-rice",
        archived: true,
      });
      const clone = {
        kind: "clone",
        startDate: "2026-10-30",
        endDate: "2026-11-01",
        destinationDate: "2026-10-31",
      };
      let review = await rest("preview", clone);
      assert.deepEqual(
        review.additions.map(({ data }) => data.date),
        ["2026-10-31", "2026-11-02"],
      );
      assert.equal(review.additions[0].data.snapshot.macros.calories, 100.001);
      const existing = await rest("create", {
        ...entry("existing", "2026-10-31"),
        operationId: "occupy",
      });
      await assert.rejects(
        rest("commit", { batch: clone, previewToken: review.previewToken, operationId: "clone" }),
        { status: 409 },
      );
      review = await rest("preview", clone);
      assert.equal(review.destinations[0].entries[0].id, existing.id);
      const copied = await rest("commit", {
        batch: clone,
        previewToken: review.previewToken,
        operationId: "clone",
      });
      const copiedEntry = await rest("get", { id: copied.items[0].id });
      assert.equal(copiedEntry.data.order, 1);
      assert.equal(copiedEntry.data.timezone, "America/New_York");
      const move = {
        id: copiedEntry.id,
        operationId: "move",
        data: { date: "2026-11-03", quantity: 2, order: 2 },
      };
      const moved = await rest("update", move);
      assert.equal(moved.data.date, "2026-11-03");
      assert.deepEqual(moved.data.snapshot, copiedEntry.data.snapshot);
      assert.deepEqual((await rest("list", { date: "2026-10-31" })).items, [existing]);

      const single = { kind: "copy", id: moved.id, destinationDate: "2026-11-04" };
      const copiedSingle = await rest("preview", single);
      assert.equal(copiedSingle.additions[0].data.quantity, 2);
      await rest("delete", { id: moved.id, operationId: "delete" });
      await assert.rejects(
        rest("commit", {
          batch: single,
          previewToken: copiedSingle.previewToken,
          operationId: "copy-stale",
        }),
        { status: 409 },
      );
      await assert.rejects(rest("week", { startDate: "2026-02-30" }), { status: 400 });

      const brokenBatch = {
        kind: "schedule",
        entries: [entry("rollback-first", "2026-11-05"), entry("rollback-sentinel", "2026-11-05")],
      };
      const rollback = await rest("preview", brokenBatch);
      await assert.rejects(
        rest("commit", {
          batch: brokenBatch,
          previewToken: rollback.previewToken,
          operationId: "rollback",
        }),
        { status: 400 },
      );
      assert.deepEqual((await rest("list", { date: "2026-11-05" })).items, []);
      assert.equal(
        (await nutritionRequest(client, "foods.list", { status: "all" })).items.length,
        1,
      );
    },
    {
      prepareHooks: (hooksDir) =>
        fs.writeFileSync(
          path.join(hooksDir, "nutrition-rollback.pb.js"),
          `
onRecordValidate((event) => {
  if (event.record.getString("external_id") === "rollback-sentinel") {
    throw new BadRequestError("Injected planned-food write failure.");
  }
  event.next();
}, "paideuo_nutrition_planned");
`,
        ),
    },
  );
});

test("consumed nutrition logs and batches share production HTTP and MCP contracts", async () => {
  const { contractFor, matches } = require("./nutrition-contracts.cjs");
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client } = await createAuthedUser(admin, baseUrl, "consumed-production");
    const { client: other } = await createAuthedUser(admin, baseUrl, "consumed-other");
    const http = async (operation, input) => {
      const result = await nutritionRequest(client, operation, input);
      assert.ok(matches(contractFor(operation).outputSchema, result), operation);
      return result;
    };
    const issue = async (scope) =>
      (await domainRequest(client, "service-credentials/issue", { label: scope, scopes: [scope] }))
        .plaintextToken;
    const reader = await issue("nutrition:read");
    const writer = await issue("nutrition:write");
    const service = (operation, body, token) =>
      serviceImportRequest(
        baseUrl,
        "/api/paideuo/v1/service/nutrition/" + operation.replace(".", "/"),
        token,
        body,
      );
    const mcp = async (operation, args, token) => {
      const response = await serviceImportRequest(baseUrl, "/api/paideuo/v1/service/mcp", token, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "nutrition_" + operation.replace(".", "_"), arguments: args },
      });
      return response.result;
    };
    const date = "2026-11-01";
    const timezone = "America/New_York";
    const food = {
      title: "Rice",
      serving: { size: 1, unit: "bowl", description: "one bowl" },
      macros: { protein: 5, calories: 100 },
    };
    const bank = await http("foods.create", {
      operationId: "bank",
      externalId: "bank",
      data: food,
    });
    const planned = await http("planned.create", {
      operationId: "plan",
      externalId: "plan",
      data: {
        date,
        timezone,
        quantity: 2,
        meal: "Breakfast",
        source: { kind: "bank", foodId: bank.id },
      },
    });
    await http("foods.update", {
      operationId: "bank-edit",
      id: bank.id,
      data: { ...food, macros: { calories: 200 } },
    });
    const initial = await http("days.summary", { date });
    assert.equal(initial.target.active, false);
    assert.equal(initial.planned.macros.calories.subtotal, 200);
    assert.deepEqual(initial.consumed.macros.calories, { subtotal: null, knownCount: 0 });
    assert.deepEqual(initial.projected, initial.planned);
    const first = {
      operationId: "first",
      externalId: "first",
      data: {
        quantity: 1.5,
        meal: "Lunch",
        source: { kind: "planned" },
        plannedId: planned.id,
        consumedAt: "2026-11-02T04:30:00Z",
        overrides: { protein: 12 },
      },
    };
    await assert.rejects(service("consumed.create", first, reader), { status: 403 });
    await assert.rejects(nutritionRequest(other, "consumed.create", first), { status: 404 });
    const saved = await service("consumed.create", first, writer);
    assert.equal(saved.data.date, date);
    assert.equal(saved.data.snapshot.macros.calories, 100);
    assert.deepEqual((await mcp("consumed.create", first, writer)).structuredContent, saved);
    assert.deepEqual(await http("consumed.create", first), saved);
    await assert.rejects(
      http("consumed.create", { ...first, data: { ...first.data, quantity: 2 } }),
      { status: 409 },
    );

    const substitute = {
      kind: "inline",
      food: { ...food, title: "Yogurt", macros: { protein: 0 } },
    };
    const batch = {
      operationId: "batch",
      entries: [
        {
          externalId: "second",
          data: { date, quantity: 0.5, source: { kind: "planned" }, plannedId: planned.id },
        },
        {
          externalId: "substitute",
          data: { date: "2026-11-02", quantity: 1, source: substitute, plannedId: planned.id },
        },
        { externalId: "standalone", data: { date, timezone, quantity: 1, source: substitute } },
      ],
    };
    const denied = await mcp("consumed.batch_create", batch, reader);
    assert.equal(denied.isError, true);
    assert.equal(denied.structuredContent.status, 403);
    const result = await mcp("consumed.batch_create", batch, writer);
    assert.equal(result.isError, false, JSON.stringify(result));
    const receipt = await http("consumed.batch_create", batch);
    assert.deepEqual(result.structuredContent, receipt);
    assert.deepEqual(
      receipt.items.map((item) => item.externalId),
      ["second", "substitute", "standalone"],
    );
    const linked = await http("consumed.list", { plannedId: planned.id });
    assert.equal(linked.items.length, 3);
    assert.equal((await http("consumed.list", { plannedId: planned.id, date })).items.length, 2);
    assert.equal(
      (await http("consumed.get", { id: receipt.items[1].id })).data.snapshot.title,
      "Yogurt",
    );
    await assert.rejects(nutritionRequest(other, "consumed.list", { plannedId: planned.id }), {
      status: 404,
    });
    const totals = await http("days.summary", { date });
    assert.deepEqual((await mcp("days.summary", { date }, reader)).structuredContent, totals);
    const range = { startDate: date, endDate: "2026-11-03" };
    const calendar = await http("days.summary_range", range);
    assert.deepEqual((await mcp("days.summary_range", range, reader)).structuredContent, calendar);
    assert.deepEqual(calendar.days[0], totals);
    assert.ok(calendar.days.every((day) => !Object.hasOwn(day, "meals")));
    const mealRange = { ...range, includeMeals: true };
    const byMeal = await http("days.summary_range", mealRange);
    assert.deepEqual(
      (await mcp("days.summary_range", mealRange, reader)).structuredContent,
      byMeal,
    );
    const { meals, ...wholeDay } = byMeal.days[0];
    assert.deepEqual(wholeDay, totals);
    const breakfast = meals.find(({ meal }) => meal === "Breakfast");
    assert.deepEqual(breakfast.planned.macros.calories, { subtotal: 200, knownCount: 1 });
    assert.deepEqual(breakfast.projected, breakfast.consumed);
    assert.equal(breakfast.projected.entryCount, 0);
    const lunch = meals.find(({ meal }) => meal === "Lunch");
    assert.equal(lunch.planned.entryCount, 0);
    assert.deepEqual(lunch.projected.macros.calories, { subtotal: 150, knownCount: 1 });
    const unassigned = meals.find(({ meal }) => meal === null);
    assert.equal(unassigned.consumed.macros.calories.knownCount, 1);
    assert.equal(unassigned.consumed.entryCount, 2);
    assert.deepEqual(byMeal.days[1].meals[0].consumed.macros.protein, {
      subtotal: 0,
      knownCount: 1,
    });
    assert.deepEqual(byMeal.days[2].meals, []);
    assert.equal(calendar.days[1].consumed.macros.protein.subtotal, 0);
    assert.equal(calendar.days[1].planned.entryCount, 0);
    assert.equal(calendar.days[2].consumed.macros.protein.subtotal, null);
    await assert.rejects(http("days.summary_range", { ...range, endDate: "2027-01-03" }), {
      status: 400,
    });
    assert.deepEqual(totals.planned, initial.planned);
    assert.deepEqual(totals.consumed.macros.calories, { subtotal: 200, knownCount: 2 });
    assert.deepEqual(totals.consumed.macros.protein, { subtotal: 14.5, knownCount: 3 });
    assert.deepEqual(totals.projected, totals.consumed);
    assert.deepEqual(calendar.days[1].projected, calendar.days[1].consumed);

    const edit = { operationId: "edit", id: saved.id, data: { date: "2026-11-03", quantity: 1 } };
    await assert.rejects(http("consumed.update", edit), { status: 400 });
    await http("planned.update", {
      operationId: "cancel-plan",
      id: planned.id,
      data: { canceled: true },
    });
    const canceled = await http("days.summary", { date });
    assert.equal(canceled.planned.entryCount, 0);
    assert.deepEqual(canceled.projected, totals.consumed);
    await assert.rejects(
      http("consumed.create", { ...first, operationId: "canceled", externalId: "canceled" }),
      { status: 400 },
    );
    await http("planned.delete", { operationId: "delete-plan", id: planned.id });
    await assert.rejects(
      http("consumed.create", { ...first, operationId: "deleted", externalId: "deleted" }),
      { status: 404 },
    );
    const edited = await http("consumed.update", {
      ...edit,
      data: { ...edit.data, consumedAt: null },
    });
    assert.equal(edited.data.date, "2026-11-03");
    assert.equal(edited.data.plannedId, planned.id);
    assert.deepEqual(edited.data.snapshot, saved.data.snapshot);
    assert.equal((await http("consumed.list", { plannedId: planned.id })).items.length, 3);
    await http("consumed.delete", { operationId: "undo", id: saved.id });
    assert.equal((await http("consumed.list", { plannedId: planned.id })).items.length, 2);
    assert.deepEqual(await http("consumed.create", first), saved);

    const rollbackEntry = { ...batch.entries[2], externalId: "rollback-first" };
    await assert.rejects(
      http("consumed.batch_create", {
        operationId: "failed-batch",
        entries: [rollbackEntry, { ...rollbackEntry, externalId: "standalone" }],
      }),
      { status: 409 },
    );
    assert.equal((await http("consumed.list", { date })).items.length, 2);
    assert.ok(await http("consumed.create", { ...rollbackEntry, operationId: "after-rollback" }));
    const fold = await http("consumed.create", {
      operationId: "fold",
      externalId: "fold",
      data: { ...rollbackEntry.data, consumedAt: "2026-11-01T01:30:00-05:00" },
    });
    assert.equal(fold.data.date, date);

    const projectionDate = "2026-11-04";
    const createPlan = (externalId, quantity) =>
      http("planned.create", {
        operationId: externalId,
        externalId,
        data: {
          date: projectionDate,
          timezone,
          quantity,
          source: { kind: "inline", food },
        },
      });
    const meal = await createPlan("projected-meal", 6);
    await createPlan("unlogged-meal", 5);
    const portion = await http("consumed.create", {
      operationId: "projected-portion",
      externalId: "projected-portion",
      data: { quantity: 4, source: { kind: "planned" }, plannedId: meal.id },
    });
    await http("consumed.create", {
      operationId: "projected-standalone",
      externalId: "projected-standalone",
      data: {
        date: projectionDate,
        timezone,
        quantity: 3,
        source: { kind: "inline", food },
      },
    });
    const projection = await http("days.summary", { date: projectionDate });
    assert.equal(projection.planned.macros.calories.subtotal, 1100);
    assert.equal(projection.consumed.macros.calories.subtotal, 700);
    assert.deepEqual(projection.projected.macros.calories, { subtotal: 1200, knownCount: 3 });
    assert.deepEqual(projection.projected.macros.fat, { subtotal: null, knownCount: 0 });
    await http("consumed.delete", { operationId: "undo-projected-portion", id: portion.id });
    const restored = await http("days.summary", { date: projectionDate });
    assert.equal(restored.projected.macros.calories.subtotal, 1400);
  });
});

test("nutrition metrics share daily totals, comparisons, and coverage across adapters", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client } = await createAuthedUser(admin, baseUrl, "nutrition-metrics");
    const { client: other } = await createAuthedUser(admin, baseUrl, "nutrition-metrics-other");
    const createProgram = async (owner, name) => {
      const { id: programId } = await owner.send("/api/paideuo/programs", {
        method: "POST",
        body: { name },
      });
      await admin.collection("paideuo_blocks").create({
        program: programId,
        position: 1,
        duration_weeks: 1,
        name: "Base",
      });
      const block = await admin.collection("paideuo_blocks").create({
        program: programId,
        position: 2,
        duration_weeks: 1,
        name: "Build",
      });
      await admin.collection("paideuo_program_weeks").create({
        block: block.id,
        position: 1,
        week_type: "normal",
      });
      await admin.collection("paideuo_program_schedules").create({
        program: programId,
        start_date: "2026-10-19",
        timezone: "America/New_York",
        source_revision: "fixture",
        status: "active",
      });
      return { programId, blockId: block.id };
    };
    const { programId, blockId } = await createProgram(client, "Metrics program");
    const { programId: overlap } = await createProgram(client, "Optional nutrition");
    const { programId: otherProgram } = await createProgram(other, "Other owner's program");
    const rest = (operation, input) => nutritionRequest(client, operation, input);
    const create = (operation, key, data, parent = {}) =>
      rest(operation, { operationId: key, externalId: key, data, ...parent });
    const plan = await create(
      "plans.create",
      "plan",
      { active: true, macros: { calories: 100, protein: 20, carbohydrate: 0, fat: 8 } },
      { programId },
    );
    const override = (key, date, layer) =>
      create(
        "targets.create",
        key,
        { selector: { kind: "date", date }, ...layer },
        { planId: plan.id },
      );
    await override("override", "2026-11-01", { macros: { calories: 200, fat: null } });
    await override("off", "2026-10-30", { active: false });

    const entry = (date, macros) => ({
      date,
      timezone: "America/New_York",
      quantity: 1,
      source: {
        kind: "inline",
        food: {
          title: "Snack",
          serving: { size: 1, unit: "bar", description: "One bar" },
          macros,
        },
      },
    });
    const date = "2026-11-01";
    await create("planned.create", "planned", entry(date, { calories: 80, protein: 4 }));
    const canceled = await create("planned.create", "canceled", entry(date, { calories: 300 }));
    await rest("planned.update", {
      operationId: "cancel",
      id: canceled.id,
      data: { canceled: true },
    });
    const timestampEntry = entry(undefined, { calories: 100, protein: 5, carbohydrate: 0 });
    await create("consumed.create", "logged", {
      ...timestampEntry,
      consumedAt: "2026-11-02T04:30:00Z",
    });
    await create("consumed.create", "partial-known", entry("2026-10-31", { calories: 50 }));
    await create("consumed.create", "partial-unknown", entry("2026-10-31", { protein: 3 }));
    const removed = await create(
      "consumed.create",
      "removed",
      entry("2026-10-29", { calories: 500 }),
    );
    await rest("consumed.delete", { operationId: "remove", id: removed.id });
    await nutritionRequest(other, "consumed.create", {
      operationId: "other",
      externalId: "other",
      data: entry(date, { calories: 1000 }),
    });
    await client.send(`/api/paideuo/check-ins/${date}`, {
      method: "PUT",
      body: {
        calories: 900,
        proteinGrams: 90,
        hunger: 2,
        skippedMeals: 0,
        nutritionAdequacy: "adequate",
      },
    });

    const query = (args) => new URLSearchParams(args).toString();
    const metrics = (args, owner = client, path = "/api/paideuo/v1/metrics") =>
      owner.send(`${path}?${query(args)}`);
    const weeklyArgs = { view: "weekly", program: programId, start: date };
    const weekly = await metrics(weeklyArgs);
    const { metricsOutput, matches } = require("./nutrition-contracts.cjs");
    assert.ok(matches(metricsOutput, weekly));
    assert.deepEqual(weekly, await metrics(weeklyArgs, client, "/api/paideuo/metrics"));
    const { foodNutrition, nutritionMeasurements, nutrition } = weekly.total;
    assert.deepEqual(nutritionMeasurements.calories, { value: 900, count: 1 });
    assert.deepEqual(nutritionMeasurements.proteinGrams, { value: 90, count: 1 });
    assert.equal(nutrition.adequate, 1);
    assert.equal(foodNutrition.days, 7);
    assert.equal(foodNutrition.loggedDays, 2);
    assert.equal(foodNutrition.activePlanDays, 6);
    assert.equal(foodNutrition.plannedDays, 1);
    const { calories, carbohydrate } = foodNutrition.macros;
    assert.deepEqual(calories.consumed, { total: 150, average: 75, days: 2, partialDays: 1 });
    assert.deepEqual(calories.target, { total: 700, average: 700 / 6, days: 6 });
    assert.deepEqual(calories.attainment, { ratio: 0.5, days: 1 });
    assert.deepEqual(calories.planDifference, { total: 20, average: 20, days: 1 });
    assert.deepEqual(carbohydrate.attainment, { ratio: null, days: 1 });
    assert.equal(carbohydrate.consumed.total, 0);
    const sunday = weekly.nutritionDays.at(-1);
    assert.equal(sunday.date, date);
    assert.equal(sunday.target.macros.fat.value, null);
    assert.equal(sunday.target.macros.protein.value, 20);
    assert.equal(sunday.planned.macros.calories.subtotal, 80);
    assert.equal(sunday.consumed.macros.calories.subtotal, 100);
    assert.equal(weekly.nutritionDays[0].consumed.macros.calories.subtotal, null);
    assert.equal(
      weekly.nutritionDays.find(({ date }) => date === "2026-10-30").target.active,
      false,
    );
    assert.deepEqual(weekly.periods[0].foodNutrition, foodNutrition);

    const blockArgs = { view: "block", program: programId, block: blockId };
    const block = await metrics(blockArgs);
    assert.deepEqual(block.total.foodNutrition, foodNutrition);
    assert.deepEqual(block.periods[0].foodNutrition, foodNutrition);
    const program = await metrics({ view: "program", program: programId });
    assert.equal(program.nutritionDays.length, 14);
    assert.deepEqual(program.periods[1].foodNutrition, foodNutrition);

    const noPlan = await metrics({ ...weeklyArgs, program: overlap });
    assert.equal(noPlan.total.foodNutrition.activePlanDays, 0);
    assert.deepEqual(noPlan.total.foodNutrition.macros.calories.consumed, calories.consumed);
    assert.deepEqual(noPlan.total.foodNutrition.macros.calories.attainment, {
      ratio: null,
      days: 0,
    });
    const custom = await metrics({ view: "custom", start: date, end: date });
    assert.equal(custom.nutritionDays.length, 1);
    assert.equal(custom.total.foodNutrition.macros.calories.consumed.total, 100);
    assert.equal(custom.total.foodNutrition.activePlanDays, 0);
    const customArgs = { view: "custom", program: programId, start: date, end: date };
    const filteredCustom = await metrics(customArgs);
    assert.equal(filteredCustom.total.foodNutrition.activePlanDays, 1);
    assert.equal(filteredCustom.total.foodNutrition.macros.calories.target.total, 200);
    const longRange = await metrics({ view: "custom", start: "2026-01-01", end: "2026-12-31" });
    assert.equal(longRange.nutritionDays.length, 365);
    assert.deepEqual(longRange.total.foodNutrition.macros.calories.consumed, calories.consumed);
    await assert.rejects(metrics({ ...weeklyArgs, program: otherProgram }), { status: 404 });

    const issue = async (scopes) =>
      (await domainRequest(client, "service-credentials/issue", { label: "Metrics test", scopes }))
        .plaintextToken;
    const both = await issue(["metrics:read", "nutrition:read"]);
    const metricsOnly = await issue(["metrics:read"]);
    const nutritionOnly = await issue(["nutrition:read"]);
    const service = (args, token) =>
      fetch(`${baseUrl}/api/paideuo/v1/service/metrics?${query(args)}`, {
        headers: { Authorization: "Bearer " + token },
      });
    const mcp = async (args, token) =>
      (
        await serviceImportRequest(baseUrl, "/api/paideuo/v1/service/mcp", token, {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "fetch_metrics", arguments: args },
        })
      ).result.structuredContent;
    assert.deepEqual(await (await service(weeklyArgs, both)).json(), weekly);
    assert.deepEqual(await mcp(weeklyArgs, both), weekly);
    assert.deepEqual(await mcp(blockArgs, both), block);
    assert.deepEqual(await mcp(customArgs, both), filteredCustom);
    assert.equal((await service(weeklyArgs, nutritionOnly)).status, 403);
    const legacy = await (await service(weeklyArgs, metricsOnly)).json();
    assert.equal(Object.hasOwn(legacy, "nutritionDays"), false);
    assert.equal(Object.hasOwn(legacy.total, "foodNutrition"), false);
    assert.deepEqual(legacy.total.nutritionMeasurements, nutritionMeasurements);
    assert.deepEqual(await mcp(weeklyArgs, metricsOnly), legacy);
  });
});

test("nutrition workflow inventory stays in parity across the three production surfaces", async () => {
  const { operations, mcpContract, matches } = require("./nutrition-contracts.cjs");
  const inventory = {
    foods: ["create", "get", "list", "update", "duplicate", "set_archive", "predict-macros"],
    recipes: ["create", "get", "list", "update", "for_entry", "delete"],
    categories: ["list", "add", "rename", "remove"],
    plans: ["upsert", "create", "get", "list", "update", "delete"],
    targets: ["upsert", "create", "get", "list", "update", "resolve", "resolve_bulk", "delete"],
    planned: ["create", "get", "list", "update", "week", "preview", "commit", "delete"],
    consumed: ["create", "get", "list", "update", "batch_create", "delete"],
    days: ["summary", "summary_range"],
  };
  const expected = Object.entries(inventory).flatMap(([kind, actions]) =>
    actions.map((action) => kind + "." + action),
  );
  assert.deepEqual(Object.keys(operations).sort(), expected.toSorted());

  await withPocketBase(async ({ admin, baseUrl }) => {
    for (const firstAdapter of ["browser", "service", "mcp"]) {
      const { client, userId } = await createAuthedUser(admin, baseUrl, "parity-" + firstAdapter);
      const credential = await domainRequest(client, "service-credentials/issue", {
        label: "Nutrition parity",
        scopes: ["nutrition:read", "nutrition:write", "nutrition:estimate"],
      });
      const token = credential.plaintextToken;
      const mcp = (method, params) =>
        serviceImportRequest(baseUrl, "/api/paideuo/v1/service/mcp", token, {
          jsonrpc: "2.0",
          id: 1,
          method,
          params,
        });
      const catalog = new Map(
        (await mcp("tools/list")).result.tools.map((tool) => [tool.name, tool]),
      );
      for (const operation of expected) {
        const contract = mcpContract(operation);
        assert.deepEqual(catalog.get(contract.name), contract, operation);
        assert.ok(contract.description, operation);
      }

      const seen = new Set();
      const call = async (adapter, operation, input) => {
        let output;
        if (adapter === "browser") output = await nutritionRequest(client, operation, input);
        if (adapter === "service")
          output = await serviceImportRequest(
            baseUrl,
            "/api/paideuo/v1/service/nutrition/" + operation.replace(".", "/"),
            token,
            input,
          );
        if (adapter === "mcp") {
          const { result } = await mcp("tools/call", {
            name: mcpContract(operation).name,
            arguments: input,
          });
          assert.equal(result.isError, false, JSON.stringify(result));
          output = result.structuredContent;
        }
        assert.ok(matches(operations[operation].outputSchema, output), operation);
        return output;
      };
      const run = async (operation, input, comparable = (value) => value) => {
        seen.add(operation);
        const result = await call(firstAdapter, operation, input);
        const adapters = ["browser", "service", "mcp"];
        const replayAdapter = adapters[(adapters.indexOf(firstAdapter) + 1) % adapters.length];
        assert.deepEqual(
          comparable(await call(replayAdapter, operation, input)),
          comparable(result),
          operation,
        );
        return result;
      };
      const create = (kind, key, data, parent) =>
        run(kind + ".create", { operationId: key, externalId: key, data, ...parent });
      const edit = (kind, key, { id }, data) =>
        run(kind + ".update", { operationId: key, id, data });
      const remove = (kind, { id }) => run(kind + ".delete", { operationId: "delete-" + kind, id });
      const get = (kind, { id }) => run(kind + ".get", { id });

      const { id: programId } = await client.send("/api/paideuo/programs", {
        method: "POST",
        body: { name: "Nutrition parity program" },
      });
      const block = await admin.collection("paideuo_blocks").create({
        program: programId,
        position: 1,
        duration_weeks: 1,
        name: "Base",
      });
      const week = await admin.collection("paideuo_program_weeks").create({
        block: block.id,
        position: 1,
        week_type: "normal",
      });
      const date = "2026-11-01";
      const monday = "2026-10-26";
      await admin.collection("paideuo_program_schedules").create({
        program: programId,
        start_date: monday,
        timezone: "America/New_York",
        source_revision: "fixture",
        status: "active",
      });
      const plan = await run("plans.upsert", {
        programId,
        operationId: "upsert-plan",
        externalId: "default-plan",
        data: { active: true, macros: { calories: 160 } },
      });
      assert.equal(
        (
          await run("plans.upsert", {
            programId,
            operationId: "upsert-existing-plan",
            data: { active: true, macros: { calories: 180 } },
          })
        ).id,
        plan.id,
      );
      await get("plans", plan);
      await run("plans.list", { programId });
      await edit("plans", "plan-edit", plan, { active: true, macros: { calories: 150 } });
      const selector = { kind: "week", weekId: week.id };
      const planId = plan.id;
      const target = await run("targets.upsert", {
        planId,
        operationId: "upsert-target",
        externalId: "week-target",
        data: { selector, macros: { calories: 200, protein: 10 } },
      });
      const replacedTarget = await run("targets.upsert", {
        planId,
        operationId: "upsert-existing-target",
        data: { selector, macros: { calories: 220 } },
      });
      assert.equal(replacedTarget.id, target.id);
      assert.equal(replacedTarget.externalId, target.externalId);
      assert.equal(Object.hasOwn(replacedTarget.data.macros, "protein"), false);
      await get("targets", target);
      await run("targets.list", { planId, limit: 1 });
      await edit("targets", "target-edit", target, { macros: { calories: 200 } });
      const exact = await create(
        "targets",
        "exact-target",
        {
          selector: { kind: "date", date },
          macros: { fat: 10 },
        },
        { planId },
      );
      const resolved = await run("targets.resolve", { date, programId });
      assert.equal(resolved.macros.calories.value, 200);
      await run("targets.resolve_bulk", { startDate: monday, endDate: date, programId });

      await run("categories.list", {});
      await run("categories.add", { operationId: "category", newName: "Dishes" });
      const foodDraft = {
        title: "Rice bowl",
        category: "Dishes",
        serving: { description: "One bowl", size: 1, unit: "bowl" },
        macros: { calories: 160, protein: 8, carbohydrate: 30, fat: 1 },
      };
      const food = await create("foods", "food", foodDraft);
      await run("categories.rename", {
        operationId: "category-rename",
        name: "Dishes",
        newName: "Bowls",
      });
      assert.equal((await get("foods", food)).data.category, "Bowls");
      await edit("foods", "food-update", food, { ...foodDraft, category: "Bowls" });
      const copy = await run("foods.duplicate", {
        id: food.id,
        operationId: "food-duplicate",
        externalId: "copy",
        title: "Rice bowl copy",
      });
      await run("foods.set_archive", { id: copy.id, operationId: "food-archive", archived: true });
      await run("foods.set_archive", { id: copy.id, operationId: "food-restore", archived: false });
      const page = await run("foods.list", { limit: 1 });
      assert.ok(page.next);
      const next = await run("foods.list", { limit: 1, after: page.next });
      assert.notEqual(page.items[0].id, next.items[0].id);
      const recipe = await create(
        "recipes",
        "recipe",
        { ingredients: [{ name: "Rice" }] },
        { foodId: food.id },
      );
      await get("recipes", recipe);
      await run("recipes.list", { foodId: food.id });
      await edit("recipes", "recipe-update", recipe, { ingredients: [{ name: "Cooked rice" }] });

      const source = { kind: "bank", foodId: food.id };
      const entry = { date, programId, quantity: 1, source };
      const planned = await create("planned", "planned", { ...entry, date: monday });
      await get("planned", planned);
      await edit("planned", "planned-move", planned, { date });
      const scheduled = await run("planned.list", { startDate: date, endDate: date, limit: 1 });
      assert.equal(scheduled.items[0].id, planned.id);
      await run("planned.week", { startDate: monday, programId });
      const batch = {
        kind: "schedule",
        entries: [{ externalId: "preview-item", data: { ...entry, date: monday } }],
      };
      const preview = await run("planned.preview", batch, ({ additions, destinations }) => ({
        additions,
        destinations,
      }));
      await run("planned.commit", {
        operationId: "planned-commit",
        previewToken: preview.previewToken,
        batch,
      });

      const eaten = await create("consumed", "eaten", {
        plannedId: planned.id,
        source: { kind: "planned" },
        quantity: 0.5,
        overrides: { protein: 6 },
        consumedAt: "2026-11-02T04:30:00Z",
      });
      assert.equal(eaten.data.date, date);
      await get("consumed", eaten);
      await run("consumed.list", { startDate: date, endDate: date, plannedId: planned.id });
      await edit("consumed", "consumed-edit", eaten, { overrides: { protein: 7 } });
      await run("consumed.batch_create", {
        operationId: "consumed-batch",
        entries: [{ externalId: "monday-log", data: { ...entry, date: monday } }],
      });
      assert.equal(
        (await run("recipes.for_entry", { entryKind: "consumed", entryId: eaten.id })).recipe.id,
        recipe.id,
      );
      const summary = await run("days.summary", { date, programId });
      assert.equal(summary.planned.macros.calories.subtotal, 160);
      assert.equal(summary.consumed.macros.calories.subtotal, 80);
      assert.equal(summary.consumed.macros.protein.subtotal, 7);
      await run("days.summary_range", { startDate: monday, endDate: date, programId });
      await remove("consumed", eaten);
      await remove("planned", planned);
      await remove("recipes", recipe);
      await remove("targets", exact);
      await remove("plans", plan);
      await create("plans", "new-plan", { active: false }, { programId });
      const categories = await run("categories.remove", {
        operationId: "category-remove",
        name: "Bowls",
      });
      assert.ok(categories.previousCategories.includes("Bowls"));
      assert.ok(!categories.categories.includes("Bowls"));
      assert.deepEqual(
        [...seen].sort(),
        expected.filter((op) => op !== "foods.predict-macros").toSorted(),
      );

      const receipt = await admin
        .collection("paideuo_nutrition_operations")
        .getFirstListItem(
          admin.filter("owner = {:owner} && operation_id = 'delete-consumed'", { owner: userId }),
        );
      assert.equal(receipt.operation, "consumed.delete");
      assert.equal(
        receipt.actor,
        firstAdapter === "browser" ? "user:" + userId : "service:" + credential.credential.id,
      );
      await client.send(`/api/paideuo/v1/service-credentials/${credential.credential.id}/revoke`, {
        method: "POST",
      });
      await assert.rejects(call("service", "foods.list", {}), { status: 401 });
      await assert.rejects(mcp("tools/list"), { status: 401 });
    }
  });
});

test("nutrition rate budgets are shared by adapters and isolated by owner", async () => {
  const frozenBucket = 30_000_000;
  await withPocketBase(
    async ({ admin, baseUrl }) => {
      const { client, userId } = await createAuthedUser(admin, baseUrl, "nutrition-quota");
      const { client: other } = await createAuthedUser(admin, baseUrl, "nutrition-quota-other");
      const { plaintextToken } = await domainRequest(client, "service-credentials/issue", {
        label: "Nutrition quota test",
        scopes: ["nutrition:read"],
      });
      const counters = admin.collection("paideuo_nutrition_rate_limits");
      const previous = await counters.create({
        owner: userId,
        bucket: frozenBucket - 1,
        requests: 120,
        estimates: 10,
      });
      const current = await counters.create({
        owner: userId,
        bucket: frozenBucket,
        requests: 119,
        estimates: 10,
      });
      const list = (owner) => nutritionRequest(owner, "foods.list", {});
      const { result } = await serviceImportRequest(
        baseUrl,
        "/api/paideuo/v1/service/mcp",
        plaintextToken,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "nutrition_foods_list", arguments: {} },
        },
      );
      assert.equal(result.isError, false);
      await assert.rejects(list(client), { status: 429 });
      await assert.rejects(
        serviceImportRequest(
          baseUrl,
          "/api/paideuo/v1/service/nutrition/foods/list",
          plaintextToken,
          {},
        ),
        { status: 429 },
      );
      assert.deepEqual(await list(other), { items: [], next: null });
      assert.equal((await counters.getOne(current.id)).requests, 120);
      await admin.send("/api/test/prune-nutrition-rate", { method: "POST" });
      await assert.rejects(counters.getOne(previous.id), { status: 404 });
      assert.equal((await counters.getOne(current.id)).bucket, frozenBucket);
    },
    {
      prepareHooks: (hooksDir) => {
        const limiter = path.join(hooksDir, "nutrition-rate-limit.cjs");
        fs.writeFileSync(
          limiter,
          fs
            .readFileSync(limiter, "utf8")
            .replace("Math.floor(Date.now() / minute)", String(frozenBucket)),
        );
        fs.writeFileSync(
          path.join(hooksDir, "test-prune-nutrition.pb.js"),
          `
routerAdd("POST", "/api/test/prune-nutrition-rate", (event) => {
  require(__hooks + "/nutrition-rate-limit.cjs").prune(event.app);
  return event.noContent(204);
}, $apis.requireSuperuserAuth());`,
        );
      },
    },
  );
});

test("workout timer persists sections and drives actual duration and session load", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client } = await createAuthedUser(admin, baseUrl, "workout-timing");
    const request = (path, method = "GET", body) => client.send(path, { method, body });
    const date = "2026-01-05";
    const root = "/api/paideuo/calendar";
    const { id } = await request(root + "/sessions", "POST", {
      scheduledDate: date,
      timezone: "UTC",
      operationId: crypto.randomUUID(),
      prescription: {
        title: "Timed workout",
        sessionType: "strength",
        components: [1, 2].map((round) => ({
          key: `squat-${round}`,
          name: "Squat",
          classification: "strength",
          routine: { id: "circuit", name: "Circuit", round },
        })),
      },
    });
    const calendarSession = async () =>
      (await request(`${root}?start=${date}&end=${date}`)).find((session) => session.id === id);
    const initial = await calendarSession();
    const start = Date.parse(date + "T12:00:00Z");
    const component = { kind: "component", key: "squat-1" };
    const routine = (round) => ({ kind: "routine", id: "circuit", round });
    const interval = (target, from, to) => ({
      target,
      startedAt: start + from * 1000,
      stoppedAt: start + to * 1000,
    });
    const timing = {
      startedAt: start,
      stoppedAt: start + 92000,
      sections: [
        interval(component, 5, 15),
        interval(routine(1), 15, 30),
        interval(component, 35, 40),
        interval(routine(2), 45, 92),
      ],
    };
    const path = `${root}/sessions/${id}/execution`;
    const completion = { completedDate: date, actualDurationMin: 99, sessionRpe: 5 };
    const strengthSets = [
      {
        setNumber: 1,
        load: { value: 60, unit: "kg" },
        reps: "5",
        rpe: 7,
        recordedAt: start + 5000,
      },
      {
        setNumber: 3,
        load: { value: 65, unit: "kg" },
        reps: "3",
        rpe: 8,
        recordedAt: start + 10000,
      },
    ];
    const componentResults = [
      { componentKey: "squat-1", sets: 2, strengthSets: [...strengthSets].reverse() },
      { componentKey: "squat-2", sets: 1, reps: "5" },
    ];
    const complete = (timer, revision = initial.revision, results = componentResults) =>
      request(path, "PATCH", {
        action: "complete",
        revision,
        completion: { ...completion, timing: timer },
        componentResults: results,
      });
    for (const invalid of [
      { ...timing, startedAt: String(start) },
      { ...timing, stoppedAt: start - 1 },
      { ...timing, sections: [interval(component, 5, 15), interval(component, 14, 20)] },
      { ...timing, sections: [interval(component, 45, 93)] },
      { ...timing, sections: [interval(routine(3), 5, 10)] },
    ]) {
      await assert.rejects(
        () => complete(invalid),
        (error) => error.status === 400,
      );
    }
    assert.deepEqual(await calendarSession(), initial);
    await assert.rejects(
      () => complete(timing, "stale"),
      (error) => error.status === 409,
    );
    await assert.rejects(
      () => complete(timing, "stale", [{ componentKey: "old-key", sets: 1 }]),
      (error) => error.status === 409,
    );
    await assert.rejects(
      () =>
        complete(timing, initial.revision, [
          {
            componentKey: "squat-1",
            strengthSets: [strengthSets[0], strengthSets[0]],
          },
        ]),
      (error) => error.status === 400,
    );
    const saved = await complete(timing);
    // Legacy clients may omit notes; the server normalizes them to empty strings.
    const normalizedStrengthSets = strengthSets.map((set) => ({ ...set, notes: "" }));
    assert.deepEqual(saved.componentResults[0].strengthSets, normalizedStrengthSets);
    assert.equal(saved.completion.actualDurationMin, 2);
    assert.equal(saved.sessionLoad, 10);
    const historyUrl = `${root}/strength-load-history?exercise=Squat&before=${date}`;
    const lastLoad = await request(historyUrl);
    assert.deepEqual(lastLoad.latest, {
      date,
      exerciseName: "Squat",
      setNumber: 3,
      load: { value: 65, unit: "kg" },
      reps: "3",
    });
    assert.equal((await request(historyUrl + `&excludeSession=${id}`)).latest, null);
    assert.equal(
      (await request(`${root}/strength-load-history?exercise=Bench%20Press&before=${date}`)).latest,
      null,
    );
    assert.deepEqual(
      saved.completion.timing.sections.map(({ label }) => label),
      [
        "Squat · Circuit, round 1",
        "Circuit · Round 1",
        "Squat · Circuit, round 1",
        "Circuit · Round 2",
      ],
    );
    assert.deepEqual(await complete(timing), saved);
    const fetched = await calendarSession();
    assert.deepEqual(fetched.completion, saved.completion);
    assert.deepEqual(fetched.componentResults, saved.componentResults);
    assert.deepEqual(
      fetched.componentResults.map(({ componentKey, sets }) => [componentKey, sets]),
      [
        ["squat-1", 2],
        ["squat-2", 1],
      ],
    );

    const edited = await request(path, "PATCH", {
      action: "edit-completion",
      revision: saved.revision,
      completion: { ...completion, notes: "Review complete" },
      componentResults: [
        { componentKey: "squat-1", sets: 2, notes: "Edited on web" },
        componentResults[1],
      ],
    });
    assert.equal(edited.completion.actualDurationMin, 2);
    assert.deepEqual(edited.completion.timing, saved.completion.timing);
    assert.deepEqual(edited.componentResults[0].strengthSets, normalizedStrengthSets);
    const correctedSession = await calendarSession();
    assert.deepEqual(correctedSession.completion, edited.completion);
    assert.deepEqual(correctedSession.componentResults, edited.componentResults);
    assert.deepEqual((await request(historyUrl)).latest, lastLoad.latest);
    const cleared = await request(path, "PATCH", {
      action: "edit-completion",
      revision: edited.revision,
      completion,
      componentResults: [{ componentKey: "squat-1", strengthSets: [] }],
    });
    assert.equal(cleared.componentResults[0].strengthSets, undefined);
  });
});

for (const useCollectionsExport of [false, true]) {
  test(`Google Health records and protects workout series (${useCollectionsExport ? "collections export" : "migrations"})`, async () => {
    const { assertResponse } = await import("../../../packages/contracts/validate-response.mjs");
    const key = "0123456789abcdefghijklmnopqrstuv";
    const date = "2026-01-05";
    const start = Date.parse(date + "T12:00:00.500Z");
    const stop = start + 60000;
    const readCalendarSession = async (client, calendar, date, id) =>
      (await client.send(`${calendar}?start=${date}&end=${date}`)).find(
        (session) => session.id === id,
      );
    await withPocketBase(
      async ({ admin, baseUrl }) => {
        const { client, userId } = await createAuthedUser(admin, baseUrl, "check-owner");
        const { client: other } = await createAuthedUser(admin, baseUrl, "check-other");
        const calendar = "/api/paideuo/calendar";
        const { id } = await client.send(calendar + "/sessions", {
          method: "POST",
          body: {
            scheduledDate: date,
            timezone: "UTC",
            operationId: crypto.randomUUID(),
            prescription: {
              title: "Timed workout",
              sessionType: "strength",
              components: [
                { key: "work", name: "Work" },
                { key: "warm", name: "Warm-up" },
              ],
            },
          },
        });
        const endpoint = `/api/paideuo/v1/google-health/workouts/${id}/check`;
        const recordingPath = endpoint.replace(/check$/, "recording");
        const run = () => client.send(endpoint, { method: "POST" });
        const read = () => client.send(recordingPath);
        const readMcp = async (args, account = client) =>
          (
            await account.send("/api/paideuo/v1/mcp", {
              method: "POST",
              body: heartRateToolRequest(args),
            })
          ).result;
        const assertRecording = async (expected) => {
          const result = await readMcp({ id });
          assert.equal(result.isError, false);
          assert.deepEqual(result.structuredContent, expected);
          assert.deepEqual(JSON.parse(result.content[0].text), expected);
        };
        const readWithService = async (scopes) => {
          const { plaintextToken } = await client.send(
            "/api/paideuo/v1/service-credentials/issue",
            {
              method: "POST",
              body: { label: scopes.join(", "), scopes: ["imports:commit", ...scopes] },
            },
          );
          return (
            await serviceImportRequest(
              baseUrl,
              "/api/paideuo/v1/service/mcp",
              plaintextToken,
              heartRateToolRequest({ id }),
            )
          ).result;
        };
        const remove = (account = client) => account.send(recordingPath, { method: "DELETE" });
        const configure = (mode, leaseUntil = 0) =>
          admin.send("/api/test/google-health-check-mode", {
            method: "POST",
            body: { userId, mode, leaseUntil },
          });
        await assert.rejects(other.send(endpoint), { status: 404 });
        await assert.rejects(other.send(endpoint, { method: "POST" }), { status: 404 });
        await assert.rejects(run(), { status: 400 });
        await assert.rejects(new PocketBase(baseUrl).send(recordingPath), { status: 401 });
        await assert.rejects(other.send(recordingPath), { status: 404 });
        await assert.rejects(remove(other), { status: 404 });

        const [session] = await client.send(`${calendar}?start=${date}&end=${date}`);
        // The athlete first backfills a completed workout without its original wall-clock time.
        const recorded = await client.send(`${calendar}/sessions/${id}/execution`, {
          method: "PATCH",
          body: {
            action: "complete",
            revision: session.revision,
            completion: { completedDate: date, actualDurationMin: 1 },
          },
        });
        assert.equal((await client.send(endpoint)).eligible, false);
        await assert.rejects(run(), { status: 400 });
        // Correcting the existing completion enables sync for the historical interval.
        const saved = await client.send(`${calendar}/sessions/${id}/execution`, {
          method: "PATCH",
          body: {
            action: "edit-completion",
            revision: recorded.revision,
            completion: {
              completedDate: date,
              timing: { startedAt: start, stoppedAt: stop, sections: [] },
            },
          },
        });
        assert.equal(saved.completion.actualDurationMin, 1);
        assert.deepEqual(await client.send(endpoint), {
          available: true,
          connected: false,
          eligible: true,
          nextSyncAt: null,
          summary: null,
          recording: null,
        });
        await assert.rejects(run(), { status: 400 });
        await configure("success", Date.now() + 60000);
        await assert.rejects(run(), { status: 409 });
        await configure("success", Date.now() - 1000);
        const { summary, recording } = await run();
        assert.equal(summary.outcome, "samples_found");
        assert.deepEqual(summary.lastSuccess, {
          completedAt: summary.lastSuccess.completedAt,
          sampleCount: 3,
          firstSampleAt: start,
          lastSampleAt: stop - 1000,
          sources: ["HEALTH_CONNECT · example.recorder", "HEALTH_CONNECT · other.recorder"],
        });
        assert.deepEqual((await client.send(endpoint)).summary, summary);
        const first = await read();
        const recordingRoute = "/api/paideuo/v1/google-health/workouts/{id}/recording";
        assertResponse(recordingRoute, "GET", 200, first);
        assertResponse(
          recordingRoute.replace(/recording$/, "check"),
          "GET",
          200,
          await client.send(endpoint),
        );
        const recordingTable = admin.collection("paideuo_google_health_recordings");
        const stored = await recordingTable.getFirstListItem(`session = "${id}"`);
        const eraseFingerprint = () =>
          admin.send("/api/test/google-health-legacy-recording", {
            method: "POST",
            body: { id: stored.id },
          });
        await eraseFingerprint();
        await run();
        assert.deepEqual(await read(), first);
        const replayReceipts = await admin.collection("paideuo_import_operations").getFullList({
          filter: 'summary_json.kind = "google-health-heart-rate"',
        });
        assert.equal(replayReceipts.length, 2);
        assert.deepEqual(new Set(replayReceipts.map((receipt) => receipt.payload_hash)).size, 1);
        assert.ok(replayReceipts.some((receipt) => receipt.summary_json.unchanged === 1));
        assert.ok(
          replayReceipts.every(
            (receipt) => !JSON.stringify(receipt.result_json).includes("samples"),
          ),
        );
        const rangesPath = (workoutId) =>
          `/api/paideuo/v1/google-health/workouts/${workoutId}/component-ranges`;
        const readRanges = (workoutId = id, account = client) =>
          account.send(rangesPath(workoutId));
        const writeRanges = (workoutId, body, account = client) =>
          account.send(rangesPath(workoutId), {
            method: "PATCH",
            body,
          });
        const blank = await readRanges();
        assert.equal(blank.saved, null);
        assert.equal(blank.current, true);
        assert.deepEqual(
          blank.components.map(({ key }) => key),
          ["work", "warm"],
        );
        await assert.rejects(readRanges(id, other), { status: 404 });
        const custom = [
          { componentKey: "warm", startOffsetMs: 0, endOffsetMs: 4000 },
          { componentKey: "work", startOffsetMs: 4000, endOffsetMs: 10000 },
          { componentKey: "work", startOffsetMs: 15000, endOffsetMs: 60000 },
        ];
        const saveBody = { action: "save", basis: blank.basis, revision: null, ranges: custom };
        await assert.rejects(writeRanges(id, saveBody, other), { status: 404 });
        for (const ranges of [
          [{ ...custom[0], componentKey: "unknown" }],
          [{ ...custom[0], startOffsetMs: -1 }],
          [{ ...custom[0], endOffsetMs: 0 }],
          [{ ...custom[0], endOffsetMs: 60001 }],
          [custom[0], { ...custom[1], startOffsetMs: 3999 }],
          [custom[1], custom[0]],
        ])
          await assert.rejects(writeRanges(id, { ...saveBody, ranges }), { status: 400 });
        const savedRanges = await writeRanges(id, saveBody);
        assert.deepEqual(savedRanges.saved.ranges, custom);
        assert.equal(savedRanges.saved.stale, false);
        await assert.rejects(writeRanges(id, saveBody), { status: 409 });
        await assert.rejects(
          writeRanges(id, {
            action: "reset",
            basis: blank.basis,
            revision: null,
          }),
          { status: 409 },
        );
        await assert.rejects(client.collection("paideuo_heart_rate_component_ranges").getList(), {
          status: 403,
        });
        assert.deepEqual(await read(), first);
        await assertRecording(first);
        assert.deepEqual((await readWithService(["heart-rate:read"])).structuredContent, first);
        assert.equal((await readWithService(["workouts:read"])).structuredContent.status, 403);
        assert.equal((await readMcp({ id }, other)).structuredContent.status, 404);
        for (const args of [{}, { id: " " }, { id: 7 }, { id, extra: true }]) {
          assert.equal((await readMcp(args)).structuredContent.status, 400);
        }
        assert.deepEqual(
          (await readCalendarSession(client, calendar, date, id)).completion,
          saved.completion,
        );
        assert.equal(first.provider, "google-health");
        assert.equal(first.stale, false);
        assert.deepEqual(first.series[0].samples, [
          [start, 123],
          [stop - 1000, 125],
        ]);
        assert.deepEqual(first.series[1].samples, [[start, 131]]);
        assert.equal(first.series[0].averageBpm, 124);
        assert.equal(first.series[0].maxBpm, 125);
        assert.equal(recording.series[0].samples, undefined);
        await assert.rejects(other.send(recordingPath), { status: 404 });
        await assert.rejects(remove(other), { status: 404 });
        for (const [mode, outcome] of [
          ["incomplete", "incomplete"],
          ["revoked", "reconnect_required"],
          ["forbidden", "permission_denied"],
          ["oversized", "recording_too_large"],
        ]) {
          await configure(mode);
          const { summary: failed } = await run();
          assert.equal(failed.outcome, outcome);
          assert.equal(failed.lastSuccess.sampleCount, summary.lastSuccess.sampleCount);
          assert.deepEqual(await read(), first);
        }
        await configure("empty");
        const { summary: empty } = await run();
        assert.equal(empty.outcome, "empty");
        assert.equal(empty.lastSuccess.sampleCount, 0);
        assert.equal(empty.lastSuccess.firstSampleAt, null);
        assert.deepEqual(await read(), first);
        await configure("reconciled");
        const { summary: reconciled } = await run();
        assert.equal(reconciled.outcome, "samples_found");
        assert.equal(reconciled.lastSuccess.sampleCount, 1);
        assert.deepEqual((await read()).series[0].samples, [[start, 135]]);
        await configure("corrected");
        await run();
        const corrected = await read();
        assert.deepEqual(corrected.series[0].samples, [[start, 140]]);
        assert.equal(corrected.sampleCount, 1);
        const recordings = "paideuo_google_health_recordings";
        assert.equal((await admin.collection(recordings).getFullList()).length, 1);
        await assert.rejects(client.collection(recordings).getList(), { status: 403 });

        await configure("success", Date.now() + 60000);
        await assert.rejects(remove(), { status: 409 });
        await configure("retimed");
        await assert.rejects(run(), { status: 409 });
        assert.equal((await readRanges()).saved.stale, true);
        await assert.rejects(
          writeRanges(id, { ...saveBody, revision: savedRanges.saved.revision }),
          { status: 409 },
        );
        const stale = await read();
        assert.equal(stale.stale, true);
        assert.deepEqual(stale.series, corrected.series);
        await assertRecording(stale);
        const storedRecording = await admin
          .collection(recordings)
          .getFirstListItem(`session = "${id}"`);
        const largeRecording = structuredClone(storedRecording.recording);
        largeRecording.series[0].samples = Array.from({ length: 10000 }, (_, index) => [
          start + index,
          120 + (index % 10),
        ]);
        await admin
          .collection(recordings)
          .update(storedRecording.id, { recording: largeRecording });
        await assertRecording(await read());
        assert.deepEqual(
          (await admin.collection(recordings).getOne(storedRecording.id)).recording,
          largeRecording,
        );
        assert.equal((await client.send(endpoint)).recording.stale, true);
        const deletion = await fetch(baseUrl + recordingPath, {
          method: "DELETE",
          headers: { Authorization: client.authStore.token },
        });
        assert.equal(deletion.status, 204);
        assert.equal(await deletion.text(), "");
        assertResponse(recordingRoute, "DELETE", deletion.status);
        await remove();
        await assert.rejects(read(), { status: 404 });
        assert.equal((await readMcp({ id })).structuredContent.status, 404);
        assert.equal((await client.send(endpoint)).recording, null);

        await configure("success");
        const retimed = await readCalendarSession(client, calendar, date, id);
        await client.send(`${calendar}/sessions/${id}/execution`, {
          method: "PATCH",
          body: {
            action: "edit-completion",
            revision: retimed.revision,
            completion: saved.completion,
          },
        });
        await run();
        assert.deepEqual((await readRanges()).saved, savedRanges.saved);
        const reset = await writeRanges(id, {
          action: "reset",
          revision: savedRanges.saved.revision,
          basis: blank.basis,
        });
        assert.equal(reset.saved, null);
        const latest = await readCalendarSession(client, calendar, date, id);
        await client.send(`${calendar}/sessions/${id}`, {
          method: "DELETE",
          body: { revision: latest.revision },
        });
        assert.equal((await admin.collection(recordings).getFullList()).length, 0);
        const checks = "paideuo_google_health_workout_checks";
        assert.equal((await admin.collection(checks).getFullList()).length, 1);
        await assert.rejects(client.collection(checks).getList(), { status: 403 });
        const settingsPath = "/api/paideuo/v1/google-health/auto-sync";
        const setAuto = (account, enabled, delayMinutes) =>
          account.send(settingsPath, { method: "PATCH", body: { enabled, delayMinutes } });
        await assert.rejects(setAuto(other, true, 5), { status: 400 });
        await assert.rejects(setAuto(client, true, -1), { status: 400 });
        await assert.rejects(setAuto(client, true, 1.5), { status: 400 });
        assert.deepEqual(await setAuto(client, true, 7), { enabled: true, delayMinutes: 7 });
        assert.deepEqual((await client.send("/api/paideuo/v1/google-health")).autoSync, {
          enabled: true,
          delayMinutes: 7,
        });
        const completeAnother = async (timing, sessionType = "strength") => {
          const { id: sessionId } = await client.send(calendar + "/sessions", {
            method: "POST",
            body: {
              scheduledDate: date,
              timezone: "UTC",
              operationId: crypto.randomUUID(),
              prescription: {
                title: "Automatic sync workout",
                sessionType,
                components: [{ key: "work", name: "Work" }],
              },
            },
          });
          const session = await readCalendarSession(client, calendar, date, sessionId);
          await client.send(`${calendar}/sessions/${sessionId}/execution`, {
            method: "PATCH",
            body: {
              action: "complete",
              revision: session.revision,
              completion: { completedDate: date, timing },
            },
          });
          const path = `/api/paideuo/v1/google-health/workouts/${sessionId}/check`;
          return { sessionId, status: () => client.send(path) };
        };
        const tick = () => admin.send("/api/test/google-health-auto-tick", { method: "POST" });
        const minute = 60000;
        const started = Date.now();
        const auto = await completeAnother(saved.completion.timing);
        const { nextSyncAt: firstAttempt } = await auto.status();
        assert.ok(firstAttempt >= started + 7 * minute && firstAttempt <= Date.now() + 8 * minute);
        assert.equal((await (await completeAnother()).status()).nextSyncAt, null);
        await tick();
        assert.equal((await auto.status()).summary, null);
        const job = await admin
          .collection(checks)
          .getFirstListItem(`session = "${auto.sessionId}"`);
        const makeDue = async (elapsedMinutes) => {
          const now = Date.now();
          const first = now - elapsedMinutes * minute - 1000;
          await admin.send("/api/test/google-health-job-time", {
            method: "POST",
            body: { id: job.id, first, next: now - 1000 },
          });
          return first;
        };

        await configure("empty");
        let initialDue = await makeDue(0);
        await tick();
        let after = await auto.status();
        assert.equal(after.summary.outcome, "empty");
        assert.equal(after.nextSyncAt, initialDue + 2 * minute);
        initialDue = await makeDue(2);
        await tick();
        assert.equal((await auto.status()).nextSyncAt, initialDue + 6 * minute);

        await configure("success", Date.now() + minute);
        await makeDue(6);
        await tick();
        assert.equal((await auto.status()).summary.outcome, "empty");
        await configure("success");
        await tick();
        after = await auto.status();
        assert.equal(after.summary.outcome, "samples_found");
        assert.equal(after.recording.sampleCount, 3);
        assert.equal(after.nextSyncAt, null);
        await tick();
        assert.deepEqual(await auto.status(), after);

        await configure("empty");
        initialDue = await makeDue(30);
        await tick();
        assert.equal((await auto.status()).nextSyncAt, initialDue + 60 * minute);
        await makeDue(60);
        await tick();
        assert.equal((await auto.status()).nextSyncAt, null);
        assert.equal((await auto.status()).summary.outcome, "empty");
        await makeDue(61);
        await configure("success");
        await tick();
        assert.equal((await auto.status()).summary.outcome, "empty");
        assert.equal((await auto.status()).nextSyncAt, null);

        await makeDue(0);
        await configure("revoked");
        await tick();
        assert.equal((await auto.status()).summary.outcome, "reconnect_required");
        assert.equal((await auto.status()).nextSyncAt, null);

        const pending = await completeAnother(saved.completion.timing);
        assert.ok((await pending.status()).nextSyncAt);
        await setAuto(client, false, 7);
        assert.equal((await pending.status()).nextSyncAt, null);
        assert.equal(
          (await (await completeAnother(saved.completion.timing)).status()).nextSyncAt,
          null,
        );
        await setAuto(client, true, 5);
        assert.equal((await pending.status()).nextSyncAt, null);
        const exerciseEndpoint = "/api/paideuo/v1/google-health/exercises/sync";
        const syncExercises = (account = client, startDate = date, endDate = date) =>
          account.send(exerciseEndpoint, { method: "POST", body: { startDate, endDate } });
        const exercises = admin.collection("paideuo_google_health_exercises");
        const exerciseReceipts = () =>
          admin.collection("paideuo_import_operations").getFullList({
            filter: 'summary_json.kind = "google-health-exercise"',
          });
        await assert.rejects(syncExercises(other), { status: 400 });
        await assert.rejects(syncExercises(client, date, "2026-01-12"), { status: 400 });
        await configure("exercise", Date.now() + minute);
        await assert.rejects(syncExercises(), { status: 409 });
        await configure("exerciseIncomplete");
        await assert.rejects(
          syncExercises(),
          (error) => error.status === 502 && /all pages/.test(error.message),
        );
        assert.equal((await exercises.getFullList()).length, 0);
        assert.equal((await exerciseReceipts()).length, 0);
        await configure("exercise");
        assert.deepEqual(await syncExercises(), {
          created: 2,
          updated: 0,
          unchanged: 0,
          skipped: 1,
        });
        assert.deepEqual(await syncExercises(), {
          created: 0,
          updated: 0,
          unchanged: 2,
          skipped: 1,
        });
        const original = await exercises.getFirstListItem('exercise.displayName = "Original"');
        assert.equal(original.exercise.startedAt, "2026-01-06T02:00:00.000Z");
        assert.equal(original.exercise.civilStartDate, date);
        assert.equal(original.exercise.startUtcOffsetSeconds, -18000);
        assert.equal(original.exercise.endUtcOffsetSeconds, -18000);
        await assert.rejects(client.collection("paideuo_google_health_exercises").getList(), {
          status: 403,
        });
        await configure("exerciseCorrected");
        assert.deepEqual(await syncExercises(), {
          created: 0,
          updated: 1,
          unchanged: 0,
          skipped: 0,
        });
        await configure("exercise");
        assert.deepEqual(await syncExercises(), {
          created: 0,
          updated: 0,
          unchanged: 2,
          skipped: 1,
        });
        assert.equal((await exercises.getOne(original.id)).exercise.displayName, "Corrected");
        assert.equal((await exercises.getFullList()).length, 2);
        assert.equal((await exerciseReceipts()).length, 4);
        const matchPath = (item) =>
          `/api/paideuo/v1/google-health/workouts/${item.sessionId}/exercise-link`;
        const review = (item, account = client) => account.send(matchPath(item));
        const linkAction = (item, body) => client.send(matchPath(item), { method: "POST", body });
        const matchTiming = { startedAt: start + 120000, stoppedAt: stop + 120000, sections: [] };
        await setAuto(client, false, 5);
        const matched = await completeAnother(matchTiming, "conditioning");
        assert.equal((await matched.status()).nextSyncAt, null);
        await setAuto(client, true, 5);
        await configure("exerciseMatch");
        assert.equal((await syncExercises()).created, 1);
        let reviewed = await review(matched);
        assert.equal(reviewed.link?.method, "automatic");
        assert.equal(reviewed.link.exercise.displayName, "Timer match");
        assert.equal((await review(matched)).link.revision, reviewed.link.revision);
        assert.equal((await matched.status()).eligible, true);
        assert.ok((await matched.status()).nextSyncAt);
        assert.equal(
          (await readCalendarSession(client, calendar, date, matched.sessionId)).completion.timing
            .startedAt,
          matchTiming.startedAt,
        );
        await assert.rejects(review(matched, other), { status: 404 });
        await assert.rejects(linkAction(matched, { action: "unlink", expectedRevision: "old" }), {
          status: 409,
        });
        await linkAction(matched, { action: "unlink", expectedRevision: reviewed.link.revision });
        await syncExercises();
        assert.equal((await review(matched)).link, null);
        assert.ok(
          (await review(matched)).candidates.some(
            (exercise) => exercise.id === reviewed.link.exercise.id,
          ),
        );
        const competingWorkout = await completeAnother(matchTiming, "conditioning");
        await configure("exerciseAmbiguous");
        await syncExercises();
        assert.equal((await review(matched)).link, null);
        const competingReview = await review(competingWorkout);
        assert.equal(competingReview.link, null);
        assert.ok(
          competingReview.candidates.some(
            (exercise) => exercise.displayName === "Ambiguous run" && exercise.overlapMs === 60000,
          ),
        );

        await configure("exerciseLater");
        await syncExercises();
        const completedLater = await completeAnother(
          {
            startedAt: start + 240000,
            stoppedAt: stop + 240000,
            sections: [],
          },
          "conditioning",
        );
        assert.equal((await review(completedLater)).link?.exercise.displayName, "Later run");

        await setAuto(client, false, 5);
        const untimed = await completeAnother(undefined, "conditioning");
        const destination = await completeAnother(undefined, "conditioning");
        reviewed = await review(untimed);
        assert.equal(reviewed.link, null);
        assert.equal(reviewed.hasTiming, false);
        const candidate = reviewed.candidates.find((exercise) => exercise.id === original.id);
        assert.equal(candidate.overlapMs, 0);
        const rejected = reviewed.candidates.find((exercise) => exercise.displayName === "Second");
        await linkAction(untimed, {
          action: "reject",
          exerciseId: rejected.id,
          expectedRevision: null,
        });
        assert.ok(
          !(await review(untimed)).candidates.some((exercise) => exercise.id === rejected.id),
        );
        await linkAction(untimed, {
          action: "link",
          exerciseId: candidate.id,
          expectedRevision: null,
        });
        assert.ok((await untimed.status()).nextSyncAt);
        await setAuto(client, false, 5);
        assert.ok((await untimed.status()).nextSyncAt);

        const pendingLink = await admin
          .collection(checks)
          .getFirstListItem(`session = "${untimed.sessionId}"`);
        const linkedRead = (item) =>
          client.send(matchPath(item).replace(/exercise-link$/, "recording"));
        await configure("linked");
        await admin.send("/api/test/google-health-job-time", {
          method: "POST",
          body: { id: pendingLink.id, first: Date.now() - 1000, next: Date.now() - 1000 },
        });
        await tick();
        const linkedRecording = await linkedRead(untimed);
        const linkedMcp = await client.send("/api/paideuo/v1/mcp", {
          method: "POST",
          body: heartRateToolRequest({ id: untimed.sessionId }),
        });
        assert.deepEqual(linkedMcp.result.structuredContent, linkedRecording);
        assert.equal(linkedRecording.exerciseId, candidate.id);
        assert.equal(linkedRecording.startedAt, Date.parse(candidate.startedAt));
        assert.equal(linkedRecording.stoppedAt, Date.parse(candidate.endedAt));
        assert.equal((await untimed.status()).nextSyncAt, null);

        const linkedRanges = await readRanges(untimed.sessionId);
        assert.equal(linkedRanges.basis.exerciseId, candidate.id);
        await writeRanges(untimed.sessionId, {
          action: "save",
          basis: linkedRanges.basis,
          revision: null,
          ranges: [{ componentKey: "work", startOffsetMs: 0, endOffsetMs: 60000 }],
        });
        const move = (await review(destination)).candidates.find(
          (exercise) => exercise.id === original.id,
        );
        assert.ok(move.linkedRevision);
        await assert.rejects(
          linkAction(destination, {
            action: "link",
            exerciseId: original.id,
            expectedRevision: null,
          }),
          { status: 409 },
        );
        await linkAction(destination, {
          action: "link",
          exerciseId: original.id,
          expectedRevision: null,
          moveRevision: move.linkedRevision,
        });
        assert.equal((await review(untimed)).link, null);
        await assert.rejects(linkedRead(untimed), { status: 404 });
        assert.ok((await destination.status()).nextSyncAt);
        await assert.rejects(readRanges(untimed.sessionId), { status: 404 });
        assert.equal((await readRanges(destination.sessionId)).saved, null);
        assert.deepEqual(await linkedRead(destination), linkedRecording);
        await configure("linkedCorrection");
        await assert.rejects(
          client.send(matchPath(destination).replace(/exercise-link$/, "check"), {
            method: "POST",
          }),
          { status: 409 },
        );
        const correctedLinkRecording = await linkedRead(destination);
        assert.equal(correctedLinkRecording.stale, true);
        assert.deepEqual(correctedLinkRecording.series, linkedRecording.series);
        const revision = (await review(destination)).link.revision;
        await linkAction(destination, { action: "unlink", expectedRevision: revision });
        assert.equal((await destination.status()).nextSyncAt, null);
        assert.ok(await exercises.getOne(original.id));
      },
      {
        useCollectionsExport,
        env: {
          PAIDEUO_GOOGLE_HEALTH_ORIGIN: "https://paideuo.example.com",
          PAIDEUO_GOOGLE_HEALTH_CLIENT_ID: "test-client",
          PAIDEUO_GOOGLE_HEALTH_CLIENT_SECRET: "test-secret",
          PAIDEUO_GOOGLE_HEALTH_ENCRYPTION_KEY: key,
        },
        prepareHooks: (hooksDir) => {
          const hook = path.join(hooksDir, "google-health-workout-check.js");
          fs.writeFileSync(
            hook,
            fs
              .readFileSync(hook, "utf8")
              .replace("$http.send(options)", "mockGoogle(options, db)") +
              `
const point = (time, bpm = 123, app = "example.recorder") => ({
  heartRate: { sampleTime: { physicalTime: new Date(time).toISOString() }, beatsPerMinute: String(bpm) },
  dataSource: { platform: "HEALTH_CONNECT", application: { packageName: app } },
});
let rateLimited = false;
const mockGoogle = (options, db) => {
  if (options.url === "https://oauth2.googleapis.com/token") {
    if (options.method !== "POST" ||
        options.headers["Content-Type"] !== "application/x-www-form-urlencoded" ||
        !options.body.startsWith("client_id=test-client&client_secret=test-secret&grant_type=refresh_token&")) {
      return { statusCode: 400 };
    }
    const mode = options.body.match(/refresh_token=(\\w+)$/)?.[1];
    if (mode === "revoked") return { statusCode: 400, json: { error: "invalid_grant" } };
    return { statusCode: 200, json: { access_token: "fresh-" + mode } };
  }
  const mode = options.headers.Authorization?.match(/^Bearer fresh-(\\w+)$/)?.[1];
  if (!mode) return { statusCode: 401 };
  if (options.url.includes("/exercise/dataPoints")) {
    const filter = decodeURIComponent(options.url.split("filter=")[1].split("&")[0]);
    if (filter !== 'exercise.interval.civil_start_time >= "${date}" AND exercise.interval.civil_start_time < "2026-01-06"' || !options.url.includes("pageSize=25")) {
      return { statusCode: 400 };
    }
    const exercise = (id, displayName, updateTime) => ({
      name: "users/health-123/dataTypes/exercise/dataPoints/" + id,
      exercise: {
        interval: {
          startTime: "2026-01-06T02:00:00Z", endTime: "2026-01-06T02:15:00Z",
          startUtcOffset: "-18000s", endUtcOffset: "-18000s",
        },
        displayName, updateTime, exerciseType: "RUNNING",
      },
      dataSource: { platform: "HEALTH_CONNECT", application: { packageName: "example.recorder" } },
    });
    if (["exerciseMatch", "exerciseAmbiguous", "exerciseLater"].includes(mode)) {
      const [id, title, from, to] = {
        exerciseMatch: ["timer", "Timer match", "${new Date(start + 120000).toISOString()}", "${new Date(stop + 120000).toISOString()}"],
        exerciseAmbiguous: ["ambiguous", "Ambiguous run", "${new Date(start + 120000).toISOString()}", "${new Date(stop + 120000).toISOString()}"],
        exerciseLater: ["later", "Later run", "${new Date(start + 240000).toISOString()}", "${new Date(stop + 240000).toISOString()}"],
      }[mode];
      const point = exercise(id, title, "2026-01-07T00:00:00Z");
      point.exercise.interval.startTime = from;
      point.exercise.interval.endTime = to;
      return { statusCode: 200, json: { dataPoints: [point] } };
    }
    if (mode === "exerciseCorrected") {
      return { statusCode: 200, json: { dataPoints: [exercise("one", "Corrected", "2026-01-07T00:00:00Z")] } };
    }
    if (options.url.endsWith("pageToken=next")) {
      if (mode === "exerciseIncomplete") return { statusCode: 429, headers: { "Retry-After": ["60"] } };
      return { statusCode: 200, json: { dataPoints: [exercise("two", "Second", "2026-01-06T03:00:00Z"), {}] } };
    }
    return { statusCode: 200, json: { dataPoints: [exercise("one", "Original", "2026-01-06T03:00:00Z")], nextPageToken: "next" } };
  }
  if (mode === "linked" || mode === "linkedCorrection") {
    const filter = decodeURIComponent(options.url.split("filter=")[1].split("&")[0]);
    if (filter !== 'heart_rate.sample_time.physical_time >= "2026-01-06T02:00:00.000Z" AND heart_rate.sample_time.physical_time < "2026-01-06T02:15:00.000Z"') {
      return { statusCode: 400 };
    }
    if (mode === "linkedCorrection") {
      const exercise = db.findFirstRecordByFilter("paideuo_google_health_exercises", "exercise.displayName = 'Corrected'");
      const saved = JSON.parse(exercise.getString("exercise"));
      exercise.set("exercise", { ...saved, startedAt: "2026-01-06T02:00:05.000Z" });
      db.save(exercise);
    }
    return { statusCode: 200, json: { dataPoints: [point(Date.parse("2026-01-06T02:00:10Z"), mode === "linkedCorrection" ? 200 : 123)] } };
  }
  if (mode === "forbidden") return { statusCode: 403 };
  if (mode === "empty") return { statusCode: 200, json: {} };
  if (mode === "corrected") return { statusCode: 200, json: { dataPoints: [point(${start}, 140)] } };
  if (mode === "oversized") return { statusCode: 200, json: { dataPoints: [point(${start}, 123, "a".repeat(1024))] } };
  if (mode === "retimed") {
    const record = db.findFirstRecordByFilter("paideuo_session_completions", "completed_date = '${date}'");
    record.set("timing", { startedAt: ${start} + 1000, stoppedAt: ${stop}, sections: [] });
    db.save(record);
  }
  const filter = decodeURIComponent(options.url.split("filter=")[1].split("&")[0]);
  if (filter !== 'heart_rate.sample_time.physical_time >= "${new Date(start).toISOString()}" AND heart_rate.sample_time.physical_time < "${new Date(stop).toISOString()}"') {
    return { statusCode: 400 };
  }
  if (mode === "reconciled") {
    if (options.url.includes("/heart-rate/dataPoints?")) return { statusCode: 200, json: {} };
    if (!options.url.includes("/heart-rate/dataPoints:reconcile?")) return { statusCode: 400 };
    const sample = { heartRate: point(${start}, 135).heartRate,
      dataPointName: "users/health-123/dataTypes/heart-rate/dataPoints/one" };
    return options.url.endsWith("pageToken=next")
      ? { statusCode: 200, json: { dataPoints: [sample, { heartRate: point(${stop}).heartRate }] } }
      : { statusCode: 200, json: { dataPoints: [sample], nextPageToken: "next" } };
  }
  if (options.url.includes("/heart-rate/dataPoints:reconcile?")) return { statusCode: 400 };
  if (options.url.endsWith("pageToken=next")) {
    if (mode === "success" && !rateLimited) {
      rateLimited = true;
      return { statusCode: 429, headers: { "Retry-After": ["0"] } };
    }
    if (mode === "incomplete") return { statusCode: 429, headers: { "Retry-After": ["60"] } };
    return { statusCode: 200, json: { dataPoints: [point(${stop} - 1000, 125), point(${start}), point(${stop}), point(${start}, 131, "other.recorder")] } };
  }
  return { statusCode: 200, json: { dataPoints: [point(${start})], nextPageToken: "next" } };
};
module.exports.mockGoogle = mockGoogle;
`,
          );
          const exercises = path.join(hooksDir, "google-health-exercises.js");
          fs.writeFileSync(
            exercises,
            fs
              .readFileSync(exercises, "utf8")
              .replace(
                "$http.send(options)",
                'require("./google-health-workout-check.js").mockGoogle(options, event.app)',
              ),
          );
          fs.writeFileSync(
            path.join(hooksDir, "test-google-health-check.pb.js"),
            `
routerAdd("POST", "/api/test/google-health-check-mode", (event) => {
  const { userId, mode, leaseUntil } = event.requestInfo().body;
  const collection = event.app.findCollectionByNameOrId("paideuo_google_health_connections");
  const { forOwner } = require(__hooks + "/google-health.js");
  const record = forOwner(event.app, userId) ?? new Record(collection);
  record.set("owner", userId);
  record.set("health_user_id", "health-123");
  record.set("encrypted_refresh_token", $security.encrypt(mode, "${key}"));
  record.set("check_lease_until", leaseUntil);
  event.app.save(record);
  return event.noContent(204);
}, $apis.requireSuperuserAuth());
routerAdd("POST", "/api/test/google-health-legacy-recording", (event) => {
  const record = event.app.findRecordById("paideuo_google_health_recordings", event.requestInfo().body.id);
  record.set("content_hash", "");
  event.app.save(record);
  return event.noContent(204);
}, $apis.requireSuperuserAuth());

routerAdd("POST", "/api/test/google-health-auto-tick", (event) => {
  require(__hooks + "/google-health-auto-sync.js").runDue(event.app);
  return event.noContent(204);
}, $apis.requireSuperuserAuth());

routerAdd("POST", "/api/test/google-health-job-time", (event) => {
  const { id, first, next } = event.requestInfo().body;
  const record = event.app.findRecordById("paideuo_google_health_workout_checks", id);
  record.set("auto_start_at", first);
  record.set("auto_next_at", next);
  event.app.save(record);
  return event.noContent(204);
}, $apis.requireSuperuserAuth());
`,
          );
        },
      },
    );
  });
}

test("planned GPP protocols travel through MCP templates, scheduling, and revisioned workout logs", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client } = await createAuthedUser(admin, baseUrl, "gpp-measurements");
    const { client: other } = await createAuthedUser(admin, baseUrl, "gpp-measurements-other");
    const send = (path, method = "GET", body) =>
      client.send("/api/paideuo/" + path, { method, body });
    const { plaintextToken } = await send("v1/service-credentials/issue", "POST", {
      label: "GPP planning",
      scopes: ["programs:read", "programs:write"],
    });
    const mcp = async (name, args) => {
      const { result } = await serviceImportRequest(
        baseUrl,
        "/api/paideuo/v1/service/mcp",
        plaintextToken,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        },
      );
      assert.equal(result.isError, false, JSON.stringify(result));
      return result.structuredContent;
    };

    const component = { key: "bike", name: "Stationary bike", classification: "aerobic" };
    const samplingProtocol = { kind: "cycling_benchmark" };
    const { id: templateId } = await mcp("create_session_template", {
      name: "Bike benchmark",
      sessionType: "conditioning",
      components: [{ ...component, samplingProtocol }],
    });
    let template = await send("templates/" + templateId);
    assert.deepEqual(template.components[0].samplingProtocol, samplingProtocol);
    await mcp("edit_session_template", {
      templateId,
      updated: template.updated,
      components: [{ ...component, name: "Benchmark bike" }],
    });
    template = await send("templates/" + templateId);
    assert.deepEqual(template.components[0].samplingProtocol, samplingProtocol);

    const date = "2026-01-05";
    const create = (scheduledDate) =>
      send("calendar/sessions", "POST", {
        scheduledDate,
        timezone: "UTC",
        operationId: crypto.randomUUID(),
        prescription: {
          title: template.name,
          sessionType: template.sessionType,
          components: template.components,
        },
      });
    const { id } = await create(date);
    const calendar = async (day, sessionId) =>
      (await send(`calendar?start=${day}&end=${day}`)).find((session) => session.id === sessionId);
    const session = await calendar(date, id);
    assert.deepEqual(session.prescription.components[0].samplingProtocol, samplingProtocol);

    const benchmark = { bike: "Gym bike", resistance: 3, targetRpm: 80 };
    const log = {
      componentKey: component.key,
      protocol: samplingProtocol,
      benchmark,
      benchmarkSeconds: 900,
      samples: [
        { elapsedSeconds: 180, watts: 0 },
        { elapsedSeconds: 300, talk: "POS" },
      ],
    };
    const path = `calendar/sessions/${id}/execution`;
    const record = (aerobicMeasurements, revision = session.revision, action = "complete") =>
      send(path, "PATCH", {
        action,
        revision,
        completion: { completedDate: date, actualDurationMin: 15, aerobicMeasurements },
      });
    await assert.rejects(() => record([{ ...log, componentKey: "other" }]), { status: 400 });
    const saved = await record([log]);
    assert.equal(saved.completion.aerobicMeasurements[0].samples[0].watts, 0);
    assert.equal(saved.completion.aerobicMeasurements[0].samples[1].watts, null);
    assert.deepEqual(await record([log]), saved);
    await assert.rejects(() => record([], session.revision, "edit-completion"), { status: 409 });
    const edited = await record(undefined, saved.revision, "edit-completion");
    assert.deepEqual(edited.completion.aerobicMeasurements, saved.completion.aerobicMeasurements);
    assert.deepEqual(await send("calendar/benchmark-setup"), benchmark);
    assert.equal(await other.send("/api/paideuo/calendar/benchmark-setup"), null);

    const nextDate = "2026-01-06";
    const next = await create(nextDate);
    const retry = await calendar(nextDate, next.id);
    const nextLog = { ...log, benchmark: undefined };
    const repeated = await send(`calendar/sessions/${next.id}/execution`, "PATCH", {
      action: "complete",
      revision: retry.revision,
      completion: {
        completedDate: nextDate,
        actualDurationMin: 15,
        aerobicMeasurements: [nextLog],
      },
    });
    assert.deepEqual(repeated.completion.aerobicMeasurements[0].benchmark, benchmark);
    const cleared = await record([], edited.revision, "edit-completion");
    assert.equal(cleared.completion.aerobicMeasurements, undefined);
  });
});

test("MCP block deletion previews calendar changes and protects completed workouts", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client } = await createAuthedUser(admin, baseUrl, "mcp-block-deletion");
    const { client: other } = await createAuthedUser(admin, baseUrl, "mcp-block-deletion-other");
    const send = (path, method = "GET", body) =>
      client.send("/api/paideuo/" + path, { method, body });
    const credential = async (account) =>
      (
        await account.send("/api/paideuo/v1/service-credentials/issue", {
          method: "POST",
          body: { label: "Block deletion", scopes: ["programs:read", "programs:write"] },
        })
      ).plaintextToken;
    const token = await credential(client);
    const otherToken = await credential(other);
    const call = async (name, args, auth = token) =>
      (
        await serviceImportRequest(baseUrl, "/api/paideuo/v1/service/mcp", auth, {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        })
      ).result;
    const mcp = async (name, args) => {
      const result = await call(name, args);
      assert.equal(result.isError, false, JSON.stringify(result));
      return result.structuredContent;
    };

    const document = makeProgramDocument();
    document.data.blocks = document.data.blocks.slice(0, 1);
    const preview = await previewImport(client, document);
    const {
      rows: { programId },
    } = await commitImport(client, document, preview.previewToken);
    const root = "programs/" + programId;
    const {
      blocks: [first],
    } = await send(root);
    const ids = { programId, blockId: first.id };
    const { id: secondId } = await mcp("duplicate_program_block", {
      ...ids,
      destinationProgramId: programId,
    });
    const fields = { startDate: "2099-01-05", timezone: "UTC" };
    const { revision } = await send(root + "/schedule/preview", "POST", fields);
    const schedule = await send(root + "/schedule", "POST", { ...fields, revision });

    const readPreview = () => mcp("preview_program_block_deletion", ids);
    const remove = (confirmation) => call("delete_program_block", { ...ids, confirmation });
    assert.equal(
      (await call("preview_program_block_deletion", ids, otherToken)).structuredContent.status,
      404,
    );
    const confirmation = await readPreview();
    assert.equal(confirmation.weekIds.length, 1);
    assert.equal(confirmation.prescriptionIds.length, 1);
    const removedWorkout = confirmation.scheduledSessions.find(
      ({ revisedProgramDate }) => revisedProgramDate === null,
    );
    const movedWorkout = confirmation.scheduledSessions.find(
      ({ revisedProgramDate }) => revisedProgramDate !== null,
    );
    assert.ok(removedWorkout);
    assert.equal(movedWorkout.revisedProgramDate, removedWorkout.scheduledDate);
    assert.equal(
      (await remove({ ...confirmation, scheduledSessions: [] })).structuredContent.status,
      400,
    );

    const sessions = admin.collection("paideuo_scheduled_sessions");
    await sessions.update(removedWorkout.id, { status: "completed" });
    assert.equal((await remove(await readPreview())).structuredContent.status, 400);
    await sessions.update(removedWorkout.id, { status: "planned" });

    assert.deepEqual(
      await mcp("delete_program_block", { ...ids, confirmation: await readPreview() }),
      {
        id: first.id,
        deleted: true,
      },
    );
    const { blocks } = await send(root);
    assert.deepEqual(
      blocks.map(({ id, position }) => [id, position]),
      [[secondId, 1]],
    );
    await assert.rejects(
      admin.collection("paideuo_session_prescriptions").getOne(confirmation.prescriptionIds[0]),
      { status: 404 },
    );
    const pending = await mcp("preview_program_calendar_changes", { programId });
    assert.deepEqual(pending.changes.map(({ kind }) => kind).sort(), ["remove", "update"]);
    await mcp("apply_program_calendar_changes", {
      programId,
      revision: pending.revision,
      changeIds: pending.changes.map(({ id }) => id),
      operationId: crypto.randomUUID(),
    });
    const remaining = await sessions.getFullList({
      filter: admin.filter("schedule = {:schedule} && deleted = false", { schedule: schedule.id }),
    });
    assert.deepEqual(
      remaining.map(({ id, scheduled_date }) => [id, scheduled_date]),
      [[movedWorkout.id, movedWorkout.revisedProgramDate]],
    );
  });
});

test("updating the collections export restores native MCP protocol edits after a schema rollback", async () => {
  await withPocketBase(
    async ({ admin, baseUrl }) => {
      const { client } = await createAuthedUser(admin, baseUrl, "missing-aerobic-schema");
      const document = makeProgramDocument();
      const preview = await previewImport(client, document);
      const {
        rows: { programId },
      } = await commitImport(client, document, preview.previewToken);
      const root = "/api/paideuo/programs/" + programId;
      const {
        blocks: [block],
      } = await client.send(root);
      const blockPath = root + "/blocks/" + block.id;
      const {
        weeks: [week],
        slots: [slot],
      } = await client.send(blockPath);
      const workoutPath = `${blockPath}/weeks/${week.id}/cells/${slot.id}`;
      const schema = await admin.collections.getOne("paideuo_training_components");
      await admin.collections.update(schema.id, {
        fields: schema.fields.filter(({ name }) => name !== "classification"),
      });
      const before = await client.send(workoutPath);
      const [{ key, name, instructions, durationMin }] = before.prescription.components;
      await assert.rejects(
        client.send(workoutPath, {
          method: "PATCH",
          body: {
            revision: before.revision,
            notes: "These notes must roll back with the rejected component edit",
            components: [
              {
                key,
                name,
                instructions,
                durationMin,
                classification: "aerobic",
                samplingProtocol: { kind: "cycling_continuous" },
              },
            ],
          },
        }),
        (error) =>
          error.status === 409 &&
          /classification and sampling_protocol/.test(error.response.message),
      );
      assert.deepEqual(await client.send(workoutPath), before);

      const exportPath = path.join(repoRoot, "services", "backend", "paideuo-collections.json");
      await admin.collections.import(JSON.parse(fs.readFileSync(exportPath, "utf8")), false);
      const repaired = await client.send(workoutPath);
      const protocol = { kind: "cycling_continuous" };
      const { plaintextToken } = await client.send("/api/paideuo/v1/service-credentials/issue", {
        method: "POST",
        body: { label: "Schema repair", scopes: ["programs:read", "programs:write"] },
      });
      const { result } = await serviceImportRequest(
        baseUrl,
        "/api/paideuo/v1/service/mcp",
        plaintextToken,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "edit_program_workout",
            arguments: {
              programId,
              blockId: block.id,
              weekId: week.id,
              slotId: slot.id,
              revision: repaired.revision,
              components: [
                {
                  key,
                  name,
                  instructions,
                  durationMin,
                  classification: "aerobic",
                  samplingProtocol: protocol,
                },
              ],
            },
          },
        },
      );
      assert.equal(result.isError, false, JSON.stringify(result));
      const after = await client.send(workoutPath);
      assert.notEqual(after.revision, repaired.revision);
      assert.equal(after.revision, result.structuredContent.revision);
      assert.equal(after.prescription.components[0].classification, "aerobic");
      assert.deepEqual(after.prescription.components[0].samplingProtocol, protocol);
    },
    { useCollectionsExport: true },
  );
});

test("Health Connect import is owner-scoped, idempotent and preserves richer recordings", async () => {
  const { assertResponse } = await import("../../../packages/contracts/validate-response.mjs");
  await withPocketBase(async ({ baseUrl, admin }) => {
    const { client: athlete } = await createAuthedUser(admin, baseUrl, "hc-owner");
    const { client: stranger } = await createAuthedUser(admin, baseUrl, "hc-stranger");
    const date = "2026-12-05";
    const start = Date.parse("2026-12-05T15:54:00Z");
    const stop = Date.parse("2026-12-05T17:00:00Z");
    const calendar = "/api/paideuo/calendar";
    const { id } = await athlete.send(calendar + "/sessions", {
      method: "POST",
      body: {
        scheduledDate: date,
        timezone: "UTC",
        operationId: crypto.randomUUID(),
        prescription: { title: "Wahoo test", sessionType: "strength", components: [] },
      },
    });
    const windowPath = `/api/paideuo/v1/health-connect/workouts/${id}/window`;
    const uploadPath = `/api/paideuo/v1/health-connect/workouts/${id}/recording`;
    const recordedPath = `/api/paideuo/v1/google-health/workouts/${id}/recording`;
    await assert.rejects(athlete.send(windowPath), { status: 400 });
    await assert.rejects(stranger.send(windowPath), { status: 404 });
    await assert.rejects(stranger.send(uploadPath, { method: "POST", body: {} }), { status: 404 });

    const [session] = await athlete.send(`${calendar}?start=${date}&end=${date}`);
    await athlete.send(`${calendar}/sessions/${id}/execution`, {
      method: "PATCH",
      body: {
        revision: session.revision,
        action: "complete",
        completion: {
          completedDate: date,
          timing: { startedAt: start, stoppedAt: stop, sections: [] },
        },
      },
    });
    const window = await athlete.send(windowPath);
    assert.deepEqual(window, { startedAt: start, stoppedAt: stop });
    assertResponse("/api/paideuo/v1/health-connect/workouts/{id}/window", "GET", 200, window);
    const payload = {
      ...window,
      sources: [
        {
          packageName: "com.wahoofitness.fitness",
          samples: [
            [start + 1000, 120],
            [start + 2000, 130],
            [start + 1000, 120],
          ],
        },
      ],
    };
    await assert.rejects(
      athlete.send(uploadPath, {
        method: "POST",
        body: { ...payload, stoppedAt: stop + 1000 },
      }),
      { status: 400 },
    );
    await assert.rejects(
      athlete.send(uploadPath, {
        method: "POST",
        body: { ...payload, sources: [{ ...payload.sources[0], samples: [[stop, 120]] }] },
      }),
      { status: 400 },
    );
    const imported = await athlete.send(uploadPath, { method: "POST", body: payload });
    assert.equal(imported.status, "created");
    assert.equal(imported.recording.provider, "health-connect");
    assert.equal(imported.recording.sampleCount, 2);
    assertResponse("/api/paideuo/v1/health-connect/workouts/{id}/recording", "POST", 200, imported);
    const replay = await athlete.send(uploadPath, { method: "POST", body: payload });
    assert.equal(replay.status, "unchanged");
    assert.deepEqual(replay.recording.series, imported.recording.series);
    const recording = await athlete.send(recordedPath);
    assert.equal(recording.sampleCount, 2);
    assert.equal(recording.provider, "health-connect");
    assert.deepEqual(recording.series[0].samples, [
      [start + 1000, 120],
      [start + 2000, 130],
    ]);
    assertResponse("/api/paideuo/v1/google-health/workouts/{id}/recording", "GET", 200, recording);
    // A Health Connect-only recording must support range attribution through the same
    // selected recording GET path (previously range context only read Google Health).
    const rangesPath = `/api/paideuo/v1/google-health/workouts/${id}/component-ranges`;
    const emptyRanges = await athlete.send(rangesPath);
    assert.equal(emptyRanges.current, true);
    assert.deepEqual(emptyRanges.basis, { startedAt: start, stoppedAt: stop, exerciseId: null });
    const rangesSaved = await athlete.send(rangesPath, {
      method: "PATCH",
      body: {
        action: "save",
        basis: emptyRanges.basis,
        revision: null,
        ranges: [],
      },
    });
    assert.equal(rangesSaved.saved.ranges.length, 0);
    assert.ok(rangesSaved.saved.revision);
    await assert.rejects(
      athlete.send(rangesPath, {
        method: "PATCH",
        body: { action: "save", basis: emptyRanges.basis, revision: null, ranges: [] },
      }),
      { status: 409 },
    );
    await assert.rejects(stranger.send(rangesPath), { status: 404 });
    const richer = {
      ...payload,
      sources: [
        {
          ...payload.sources[0],
          samples: [
            [start + 1000, 120],
            [start + 2000, 130],
            [start + 3000, 125],
          ],
        },
      ],
    };
    assert.equal(
      (await athlete.send(uploadPath, { method: "POST", body: richer })).status,
      "updated",
    );
    await assert.rejects(athlete.send(uploadPath, { method: "POST", body: payload }), {
      status: 409,
    });
    assert.equal((await athlete.send(recordedPath)).sampleCount, 3);
    await assert.rejects(stranger.send(recordedPath), { status: 404 });
    await athlete.send(recordedPath, { method: "DELETE" });
    await assert.rejects(athlete.send(recordedPath), { status: 404 });
  });
});

test("Plan-authored measurement protocols are recordable and queryable through the shared API", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client: athlete } = await createAuthedUser(admin, baseUrl, "shared-measurement-owner");
    const { client: other } = await createAuthedUser(admin, baseUrl, "shared-measurement-other");
    const base = "/api/paideuo/v1/performance-measurements";
    const draft = await athlete.send(base + "/definitions", {
      method: "POST",
      body: {
        slug: "custom_repeat_test",
        name: "Repeat test",
        category: "climbing",
        fields: [
          { key: "reps", label: "Reps", type: "number", required: true, min: 1 },
          { key: "duration", label: "Duration", type: "duration", required: true, min: 1 },
          { key: "grip", label: "Grip", type: "enum", required: true, choices: ["open", "half"] },
          { key: "context", label: "Context", type: "text", required: false },
        ],
      },
    });
    assert.equal(draft.status, "draft");
    const published = await athlete.send(base + "/definitions/" + draft.id + "/publish", {
      method: "POST",
    });
    assert.equal(published.status, "published");
    const listed = await athlete.send(base + "/definitions");
    assert.ok(listed.definitions.some((definition) => definition.id === published.id));
    assert.equal(
      (await other.send(base + "/definitions")).definitions.some(({ id }) => id === published.id),
      false,
    );

    const write = {
      definitionId: published.id,
      recordedAt: "2026-12-08T18:10:00Z",
      localDate: "2026-12-08",
      values: { reps: 6, duration: 18, grip: "open", context: "Controlled" },
      operationId: "dfb64a34-9e83-4bf5-8bc1-a547a5bfc329",
    };
    const first = await athlete.send(base + "/records", { method: "POST", body: write });
    const replay = await athlete.send(base + "/records", { method: "POST", body: write });
    assert.equal(first.id, replay.id);
    assert.deepEqual(first.values, write.values);
    assert.equal(first.definitionSnapshot.id, published.id);
    const history = await athlete.send(base + "/records?definitionId=" + published.id);
    assert.deepEqual(
      history.records.map(({ id }) => id),
      [first.id],
    );
    assert.deepEqual(
      (await athlete.send(base + "/records/latest?definitionId=" + published.id)).record,
      first,
    );
    assert.deepEqual(
      (await other.send(base + "/records?definitionId=" + published.id)).records,
      [],
    );
  });
});

test("planning attention keeps historical decisions until source resolution and isolates owners", async () => {
  const { attentionFeed } = await import("../../../apps/web/src/features/overview/attention.ts");
  const { selectedCalendarSession } =
    await import("../../../apps/web/src/features/calendar/session-links.ts");
  const { assertResponse } = await import("../../../packages/contracts/validate-response.mjs");
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client: athlete } = await createAuthedUser(admin, baseUrl, "attention-owner");
    const { client: stranger } = await createAuthedUser(admin, baseUrl, "attention-other");
    const calendar = "/api/paideuo/calendar";
    const date = "2020-01-01";
    const create = (client, title, prescription = {}, scheduledDate = date) =>
      client.send(calendar + "/sessions", {
        method: "POST",
        body: {
          scheduledDate,
          timezone: "UTC",
          operationId: crypto.randomUUID(),
          prescription: { title, sessionType: "strength", components: [], ...prescription },
        },
      });
    const overdue = await create(athlete, "Historical overdue");
    const incomplete = await create(athlete, "Historical incomplete", {
      requiredMeasurements: ["rpe"],
    });
    const uncertain = await create(athlete, "Unknown eligibility", {
      sessionType: "conditioning",
      components: [
        {
          key: "bike",
          name: "Bike",
          instructions: "",
          durationMin: 30,
          classification: "aerobic",
          samplingProtocol: { kind: "cycling_endurance", requiredCueMeasurements: ["watts"] },
        },
      ],
    });
    await create(athlete, "Optional", { optional: true });
    await create(athlete, "Future", {}, "2099-01-01");
    const other = await create(stranger, "Foreign");
    const readDate = (d) => athlete.send(calendar + "?start=" + d + "&end=" + d);
    const execute = async (id, action, completion) => {
      const row = (await readDate(date)).find((s) => s.id === id);
      return athlete.send(calendar + "/sessions/" + id + "/execution", {
        method: "PATCH",
        body: { revision: row.revision, action, ...(completion ? { completion } : {}) },
      });
    };
    await execute(incomplete.id, "complete", { completedDate: date });
    await execute(uncertain.id, "complete", { completedDate: date });
    const read = async () => {
      const sessions = await athlete.send(calendar + "/attention");
      assertResponse("/api/paideuo/calendar/attention", "GET", 200, sessions);
      return attentionFeed({
        scope: { status: "ready", programId: null },
        calendar: { status: "ready", sessions },
        revisions: { status: "ready", pending: false },
        now: new Date(),
      });
    };
    const feed = await read();
    assert.deepEqual(
      feed.decisions.map((d) => d.sourceIds[0]),
      [incomplete.id, overdue.id],
    );
    assert.deepEqual(
      feed.indeterminate.map((d) => d.sessionId),
      [uncertain.id],
    );
    assert.deepEqual(
      (await stranger.send(calendar + "/attention")).map((s) => s.id),
      [other.id],
    );
    assert.deepEqual(await athlete.send(calendar + "/attention?program=nonexistent"), []);
    // Follow the actual action URL through calendar selection and logging mode.
    for (const decision of feed.decisions) {
      const url = new URL(decision.to, baseUrl);
      assert.equal(url.pathname, "/schedule");
      const sessions = await readDate(url.searchParams.get("date"));
      assert.equal(selectedCalendarSession(sessions, url.searchParams).id, decision.sourceIds[0]);
      assert.equal(
        url.searchParams.get("log") === "true",
        decision.kind === "incomplete-required-record",
      );
    }
    await execute(overdue.id, "skip");
    await execute(incomplete.id, "edit-completion", {
      completedDate: date,
      unavailableMeasurements: [
        { measurement: { scope: "session", field: "rpe" }, reason: "Cannot recover" },
      ],
    });
    assert.deepEqual((await read()).decisions, []);
    await execute(incomplete.id, "edit-completion", {
      completedDate: date,
      unavailableMeasurements: [],
    });
    assert.deepEqual(
      (await read()).decisions.map((d) => d.sourceIds[0]),
      [incomplete.id],
    );
    await execute(incomplete.id, "edit-completion", { completedDate: date, sessionRpe: 5 });
    assert.deepEqual((await read()).decisions, []);
  });
});

test("analysis evidence follows metrics owner and date scope and preserves unavailable coverage", async () => {
  await withPocketBase(async ({ admin, baseUrl }) => {
    const { client: athlete } = await createAuthedUser(admin, baseUrl, "analysis-owner");
    const { client: other } = await createAuthedUser(admin, baseUrl, "analysis-other");
    const date = "2020-01-01";
    const calendar = "/api/paideuo/calendar";
    const create = (client, title, scheduledDate = date) =>
      client.send(calendar + "/sessions", {
        method: "POST",
        body: {
          scheduledDate,
          timezone: "UTC",
          operationId: crypto.randomUUID(),
          prescription: {
            title,
            sessionType: "strength",
            requiredMeasurements: ["rpe"],
            components: [],
          },
        },
      });
    const workout = await create(athlete, "Own workout");
    await create(other, "Foreign workout");
    await create(athlete, "Outside range", "2020-02-01");
    const [row] = await athlete.send(calendar + "?start=" + date + "&end=" + date);
    await athlete.send(calendar + "/sessions/" + workout.id + "/execution", {
      method: "PATCH",
      body: {
        revision: row.revision,
        action: "complete",
        completion: {
          completedDate: date,
          unavailableMeasurements: [
            { measurement: { scope: "session", field: "rpe" }, reason: "Not recorded" },
          ],
        },
      },
    });
    const url = "/api/paideuo/v1/metrics?view=custom&start=" + date + "&end=" + date;
    const report = await athlete.send(url + "&analysis=true");
    assert.equal(report.total.compliance.completed, 1);
    assert.equal(report.total.averageRpe, null);
    assert.deepEqual(report.analysis.counts, {
      eligible: 1,
      recorded: 0,
      missing: 0,
      unavailable: 1,
      indeterminate: 0,
    });
    assert.deepEqual(
      report.analysis.rows.map((r) => r.id),
      [workout.id],
    );
    assert.equal(report.analysis.rows[0].completeness.outcomes[0].reason, "Not recorded");
    assert.equal((await athlete.send(url)).analysis, undefined);
    const strength = await athlete.send(url + "&analysis=true&focus=strength");
    assert.equal(strength.total.compliance.completed, 1);
    assert.equal(strength.analysisFocus, "strength");
    const aerobic = await athlete.send(url + "&analysis=true&focus=aerobic");
    assert.equal(aerobic.total.compliance.completed, 0);
    assert.deepEqual(aerobic.analysis.rows, []);
    assert.equal(
      aerobic.periods.every((p) => p.compliance.completed === 0),
      true,
    );
    assert.deepEqual((await other.send(url + "&analysis=true")).analysis.rows, []);
  });
});

for (const useCollectionsExport of [false, true]) {
  test(`Google Health recovery and weight sync (${useCollectionsExport ? "collections export" : "migrations"})`, async () => {
    const health = "/api/paideuo/v1/google-health";
    const key = "0123456789abcdefghijklmnopqrstuv";
    const start = "2026-10-31";
    const end = "2026-11-02";
    const checkins = "/api/paideuo/check-ins";
    const metricsScope =
      "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly";
    const activityScope =
      "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly";
    const sleepScope = "https://www.googleapis.com/auth/googlehealth.sleep.readonly";
    const writeScope =
      "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.writeonly";
    const observations = "paideuo_google_health_recovery";
    const exports = "paideuo_google_health_weight_exports";
    const remoteName = "users/health-owner/dataTypes/weight/dataPoints/created";
    let statePath;

    await withPocketBase(
      async ({ admin, baseUrl }) => {
        const { client, userId } = await createAuthedUser(admin, baseUrl, "recovery-owner");
        const { client: other } = await createAuthedUser(admin, baseUrl, "recovery-other");
        const auth = async (body, code) => {
          const attempt = await client.send(health + "/start", { method: "POST", body });
          await client.send(health + "/complete", {
            method: "POST",
            body: { state: attempt.state, code },
          });
          return new URL(attempt.authorizationUrl).searchParams.get("scope");
        };
        const range = (first = start, last = end) =>
          client.send(health + "/recovery?" + new URLSearchParams({ start: first, end: last }));
        const put = (date, body) => client.send(checkins + "/" + date, { method: "PUT", body });
        const setting = (category, enabled) =>
          client.send(health + "/recovery/settings", {
            method: "PATCH",
            body: { category, enabled, timezone: "America/New_York" },
          });
        const sync = (first = start, last = end) =>
          client.send(health + "/recovery/sync", {
            method: "POST",
            body: { start: first, end: last },
          });
        const outbox = () => admin.collection(exports).getFullList();
        const process = async () => {
          await admin.send("/api/test/process-weight-export", { method: "POST" });
          return JSON.parse(fs.readFileSync(statePath, "utf8"));
        };

        await auth({}, "baseline");
        await put(start, { morningWeightKg: 68, fatigue: 4 });
        await put("2026-11-01", { restingHeartRate: 63, readiness: 2 });
        await assert.rejects(setting("sleep", true), { status: 403 });
        assert.ok(
          (
            await auth(
              { reconnect: true, category: "sleep", timezone: "America/New_York" },
              "baseline",
            )
          ).includes(sleepScope),
        );
        assert.equal((await sync()).categories.sleep.state, "permission_denied");
        assert.ok(
          (
            await auth(
              { reconnect: true, category: "weightExport", timezone: "America/New_York" },
              "expanded",
            )
          ).includes(writeScope),
        );
        await setting("restingHeartRate", true);
        await setting("hrv", true);
        await setting("weightImport", true);
        assert.equal((await sync()).categories.sleep.state, "success");
        assert.equal((await outbox()).length, 0, "opt-in never backfills");
        const day = (await range()).days["2026-11-01"];
        assert.equal(day.readings.find(({ category }) => category === "sleep").value, 480);
        assert.equal(
          day.readings.find(({ category }) => category === "sleep").stageMinutes.LIGHT,
          480,
        );
        assert.equal(
          day.readings.find(({ category }) => category === "sleep").source.device,
          "Fitbit test",
        );
        assert.equal(
          day.readings.find(({ category }) => category === "restingHeartRate").value,
          51,
        );
        assert.equal(day.readings.find(({ category }) => category === "hrv").value, 38.5);
        assert.equal(day.weightSuggestion.value, 70.25);
        assert.equal((await range()).days[start].availability.sleep, "no_reading");
        const saved = await client.send(checkins + "?start=" + start + "&end=" + end);
        assert.equal(saved[1].restingHeartRate, 63);
        assert.equal(saved[1].readiness, 2);
        assert.equal(saved[0].fatigue, 4);
        const foreign = await other.send(health + "/recovery?start=" + start + "&end=" + end);
        assert.deepEqual(foreign.days["2026-11-01"].readings, []);
        assert.equal(foreign.days["2026-11-01"].weightSuggestion, null);
        await assert.rejects(other.collection(observations).getList(), { status: 403 });
        await assert.rejects(
          put("2026-11-01", { morningWeightKg: 15, googleHealthWeightId: day.weightSuggestion.id }),
          { status: 400 },
        );
        const accepted = await put("2026-11-01", {
          morningWeightKg: 70.25,
          googleHealthWeightId: day.weightSuggestion.id,
        });
        assert.equal(accepted.weightSource.readingId, day.weightSuggestion.id);
        assert.equal((await outbox()).length, 0, "accepting a suggestion never exports");

        const before = (await admin.collection(observations).getFullList()).length;
        const mock = JSON.parse(fs.readFileSync(statePath, "utf8"));
        fs.writeFileSync(statePath, JSON.stringify({ ...mock, sleepMode: "incomplete" }));
        assert.equal((await sync()).categories.sleep.state, "incomplete");
        assert.equal((await admin.collection(observations).getFullList()).length, before);
        assert.equal(
          (await range()).days["2026-11-01"].readings.find(({ category }) => category === "sleep")
            .value,
          480,
        );
        fs.writeFileSync(statePath, JSON.stringify({ ...mock, sleepMode: "corrected" }));
        await sync();
        assert.equal(
          (await range()).days["2026-11-01"].readings.find(({ category }) => category === "sleep")
            .value,
          470,
        );
        assert.equal((await admin.collection(observations).getFullList()).length, before);

        await put(end, { morningWeightKg: 72 });
        await setting("weightExport", false);
        await put(end, { morningWeightKg: 72.25 });
        await setting("weightExport", true);
        assert.equal((await process()).creates, 0, "re-enabling never sends a superseded weight");
        await put(end, { morningWeightKg: 72.5 });
        let queued = (await outbox())[0];
        assert.equal(queued.owner, userId);
        assert.equal(queued.delivery.sampleTime.physicalTime, "2026-11-02T17:00:00Z");
        assert.equal(queued.delivery.sampleTime.utcOffset, "-18000s");
        const failedCreate = await process();
        assert.equal(failedCreate.creates, 1);
        queued = (await outbox())[0];
        assert.equal(queued.delivery.state, "confirming_create");
        await admin.collection(exports).update(queued.id, { next_at: Date.now() - 1 });
        const reconciled = await process();
        assert.equal(reconciled.creates, 1);
        assert.equal((await outbox())[0].delivery.remoteName, remoteName);
        await put(end, { morningWeightKg: 73 });
        assert.equal((await process()).remote.weight.weightGrams, 73000);
        assert.equal((await process()).creates, 1);
        await sync();
        assert.equal((await range()).days[end].weightSuggestion, null, "own writes are excluded");
        await put(end, { morningWeightKg: null });
        assert.equal((await process()).remote, null);
        assert.equal((await outbox()).length, 0);

        await sync("2026-03-07", "2026-03-08");
        const spring = await range("2026-03-07", "2026-03-08");
        assert.equal(spring.days["2026-03-07"].availability.sleep, "no_reading");
        assert.equal(
          spring.days["2026-03-08"].readings.find(({ category }) => category === "sleep").value,
          420,
        );

        await setting("weightImport", false);
        assert.equal((await range()).days["2026-11-01"].weightSuggestion, null);
        const disconnect = (deleteImportedData) =>
          client.send(health + "/disconnect", {
            method: "POST",
            body: { deleteImportedData },
          });
        assert.deepEqual(await disconnect(false), { connected: false, revoked: true });
        const retained = (await range()).days["2026-11-01"];
        assert.equal(
          retained.readings.find(({ category }) => category === "sleep").source.device,
          "Fitbit test",
        );
        assert.equal(retained.weightSuggestion, null);
        await auth({}, "baseline");
        assert.deepEqual(await disconnect(true), { connected: false, revoked: true });
        assert.equal((await admin.collection(observations).getFullList()).length, 0);
        const remaining = await client.send(checkins + "?start=" + start + "&end=" + end);
        assert.equal(remaining[1].morningWeightKg, null);
        assert.equal(remaining[1].readiness, 2);
        assert.equal(remaining[0].morningWeightKg, 68);
      },
      {
        useCollectionsExport,
        env: {
          PAIDEUO_GOOGLE_HEALTH_ORIGIN: "https://paideuo.example.com",
          PAIDEUO_GOOGLE_HEALTH_CLIENT_ID: "test-client",
          PAIDEUO_GOOGLE_HEALTH_CLIENT_SECRET: "test-secret",
          PAIDEUO_GOOGLE_HEALTH_ENCRYPTION_KEY: key,
          PAIDEUO_GOOGLE_HEALTH_HRV_VALIDATED: "true",
        },
        prepareHooks: (hooksDir) => {
          // This fixture drives recovery sync and weight export explicitly. Disable the
          // copied periodic callbacks so a minute boundary cannot replace the requested
          // coverage range or consume a queued export before the assertions.
          const healthHook = path.join(hooksDir, "google-health.pb.js");
          let healthSource = fs.readFileSync(healthHook, "utf8");
          for (const moduleName of [
            "google-health-recovery.js",
            "google-health-weight-export.js",
          ]) {
            const callback = `require(__hooks + "/${moduleName}").runDue($app);`;
            assert.ok(healthSource.includes(callback), `Expected periodic callback: ${moduleName}`);
            healthSource = healthSource.replace(callback, "// Driven explicitly by this fixture.");
          }
          fs.writeFileSync(healthHook, healthSource);
          statePath = path.join(hooksDir, "mock-recovery-state.json");
          fs.writeFileSync(
            statePath,
            JSON.stringify({ remote: null, creates: 0, sleepMode: "normal" }),
          );
          const oauth = path.join(hooksDir, "google-health.js");
          fs.writeFileSync(
            oauth,
            fs
              .readFileSync(oauth, "utf8")
              .replace("$http.send({ ...request, timeout: 10 })", "mockOAuth(request)") +
              `
const mockOAuth = ({ url, body }) => {
  if (url.endsWith("/identity")) return { statusCode: 200, json: { healthUserId: "health-owner" } };
  if (url.endsWith("/revoke")) return { statusCode: 200 };
  const scopes = ["${activityScope}", "${metricsScope}"];
  if (body.includes("code=expanded")) scopes.push("${sleepScope}", "${writeScope}");
  return { statusCode: 200, json: { access_token: "access", refresh_token: "refresh", scope: scopes.join(" ") } };
};
`,
          );
          const recovery = path.join(hooksDir, "google-health-recovery.js");
          fs.writeFileSync(
            recovery,
            fs
              .readFileSync(recovery, "utf8")
              .replace("$http.send(options)", "mockProvider(options)") +
              `
const mockProvider = ({ url, method, body }) => {
  const file = ${JSON.stringify(statePath)};
  const state = JSON.parse(toString($os.readFile(file)));
  const save = () => $os.writeFile(file, JSON.stringify(state), 384);
  const ok = (dataPoints, nextPageToken) => ({ statusCode: 200, json: { dataPoints, nextPageToken } });
  const point = (type, id, payload) => ({
    name: "users/health-owner/dataTypes/" + type + "/dataPoints/" + id,
    dataSource: { device: { model: "Fitbit test" } },
    ...payload,
  });
  if (url.endsWith("/token")) return { statusCode: 200, json: { access_token: "access" } };
  if (url.includes("/sleep/dataPoints")) {
    const spring = url.includes("2026-03-07");
    const id = spring ? "spring" : "sleep1";
    if (!url.includes(":reconcile")) {
      if (url.includes("dataSourceFamily=")) return { statusCode: 400 };
      return ok([point("sleep", id, {})]);
    }
    if (!decodeURIComponent(url).includes("users/me/dataSourceFamilies/google-wearables")) return { statusCode: 400 };
    if (url.includes("pageToken=")) return { statusCode: 400 };
    const endTime = spring ? "2026-03-08T11:00:00Z"
      : state.sleepMode === "corrected" ? "2026-11-01T10:50:00Z" : "2026-11-01T11:00:00Z";
    const startTime = spring ? "2026-03-08T04:00:00Z" : "2026-11-01T03:00:00Z";
    return ok([{ dataPointName: "users/health-owner/dataTypes/sleep/dataPoints/" + id, sleep: {
      interval: { startTime, endTime, startUtcOffset: spring ? "-18000s" : "-14400s",
        endUtcOffset: spring ? "-14400s" : "-18000s" },
      stages: [{ type: "LIGHT", startTime, endTime }],
      metadata: { mainSleep: true },
    } }], state.sleepMode === "incomplete" ? "page2" : undefined);
  }
  const date = { year: 2026, month: 11, day: 1 };
  if (url.includes("/daily-resting-heart-rate/")) return ok([point("daily-resting-heart-rate", "rhr1", { dailyRestingHeartRate: { date, beatsPerMinute: "51" } })]);
  if (url.includes("/daily-heart-rate-variability/")) return ok([point("daily-heart-rate-variability", "hrv1", { dailyHeartRateVariability: { date, averageHeartRateVariabilityMilliseconds: 38.5 } })]);
  if (method === "PATCH") {
    state.remote = JSON.parse(body);
    save();
    return { statusCode: 200, json: { done: true, response: state.remote } };
  }
  if (url.endsWith(":batchDelete")) {
    state.remote = null;
    save();
    return { statusCode: 200, json: { done: true } };
  }
  if (method === "POST") {
    state.creates++;
    state.remote = { name: "${remoteName}", ...JSON.parse(body) };
    save();
    throw new Error("Connection lost after accepting create");
  }
  if (decodeURIComponent(url).includes("self-sources")) return ok(state.remote ? [state.remote] : []);
  return ok([
    ...[["early", "11", 70500], ["later", "12", 70250]].map(([id, hour, weightGrams]) =>
      point("weight", id, { weight: { weightGrams, sampleTime: { physicalTime: "2026-11-01T" + hour + ":00:00Z", utcOffset: "-18000s" } } })),
    ...(state.remote ? [state.remote] : []),
  ]);
};
`,
          );
          fs.writeFileSync(
            path.join(hooksDir, "zz_recovery_test.pb.js"),
            `
routerAdd("POST", "/api/test/process-weight-export", (event) => {
  require(__hooks + "/google-health-weight-export.js").runDue(event.app);
  return event.noContent(204);
}, $apis.requireSuperuserAuth());
`,
          );
        },
      },
    );
  });
}

test("component lifecycle migration, REST, import and MCP preserve independent evidence", async () => {
  await withPocketBase(
    async ({ admin, baseUrl, upgrade }) => {
      const owner = await createAuthedUser(admin, baseUrl, "lifecycle-owner");
      const foreign = await createAuthedUser(admin, baseUrl, "lifecycle-foreign");
      const date = "2026-01-05";
      const resolvedAt = Date.parse(date + "T12:00:00Z");
      const components = [
        {
          key: "first-round",
          name: "Pull up",
          instructions: "",
          durationMin: null,
          classification: "strength",
        },
        {
          key: "second-round",
          name: "Pull up",
          instructions: "",
          durationMin: null,
          classification: "strength",
        },
        { key: "optional", name: "Mobility", instructions: "", durationMin: null, optional: true },
        { key: "cooldown", name: "Cool down", instructions: "", durationMin: null },
      ];
      const create = (operationId, snapshot = {}, scheduledDate = date) =>
        admin.collection("paideuo_scheduled_sessions").create({
          owner: owner.userId,
          timezone: "UTC",
          operation_id: operationId,
          scheduled_date: scheduledDate,
          original_date: scheduledDate,
          slot_position: 1,
          prescription_snapshot: {
            title: "Lifecycle",
            sessionType: "strength",
            notes: "",
            description: "",
            components,
            ...snapshot,
          },
          status: "planned",
        });
      const calendar = (day = date) =>
        owner.client.send(`/api/paideuo/calendar?start=${day}&end=${day}`);
      const read = async (id, day = date) => (await calendar(day)).find((row) => row.id === id);
      const completion = {
        completedDate: date,
        actualDurationMin: 20,
        sessionRpe: 7,
        notes: "Recorded workout",
      };
      const actual = [{ componentKey: "first-round", sets: 2, reps: "5", rpe: 7 }];
      const patch = (current, changes = {}) =>
        owner.client.send(`/api/paideuo/calendar/sessions/${current.id}/execution`, {
          method: "PATCH",
          body: { action: "complete", revision: current.revision, completion, ...changes },
        });
      const legacy = await create("lifecycle-legacy");
      const before = await patch(await read(legacy.id), { componentResults: actual });
      assert.equal(before.componentExecutions, undefined);
      await upgrade();
      const historical = await read(legacy.id);
      assert.equal(historical.revision, before.revision);
      assert.equal(historical.componentExecutions, undefined);
      assert.deepEqual(historical.componentResults, before.componentResults);

      const planned = await read((await create("lifecycle-new")).id);
      const outcomes = [
        { componentKey: "first-round", status: "modified", resolvedAt, reason: "Reduced reps" },
        { componentKey: "second-round", status: "completed_as_prescribed", resolvedAt },
        { componentKey: "optional", status: "skipped", resolvedAt, reason: "Time" },
        { componentKey: "cooldown", status: "unresolved", resolvedAt: null },
      ];
      for (const componentExecutions of [
        outcomes.slice(1),
        [outcomes[0], ...outcomes],
        [{ ...outcomes[0], componentKey: "foreign" }, ...outcomes.slice(1)],
        [{ ...outcomes[0], resolvedAt: null }, ...outcomes.slice(1)],
      ])
        await assert.rejects(() => patch(planned, { componentExecutions }), { status: 400 });
      await assert.rejects(
        () => patch(planned, { action: "skip", componentExecutions: outcomes }),
        { status: 400 },
      );
      const saved = await patch(planned, {
        componentExecutions: [...outcomes].reverse(),
        componentResults: actual,
      });
      assert.deepEqual(saved.componentExecutions, outcomes);
      assert.deepEqual(
        await patch(planned, { componentExecutions: outcomes, componentResults: actual }),
        saved,
      );
      assert.equal((await read(planned.id)).revision, saved.revision);
      assert.deepEqual((await read(planned.id)).componentExecutions, outcomes);

      const metricsUrl = `/api/paideuo/metrics?view=custom&start=${date}&end=${date}&analysis=true`;
      const initialMetrics = await owner.client.send(metricsUrl);
      const componentsMetric = initialMetrics.total.componentAdherence;
      assert.equal(componentsMetric.due, 6);
      assert.equal(componentsMetric.resolved, 2);
      assert.equal(componentsMetric.declared, 3);
      assert.equal(componentsMetric.unknown, 3);
      assert.equal(componentsMetric.unresolved, 1);
      assert.equal(componentsMetric.participation, 1);
      assert.equal(componentsMetric.adherence, 0.5);
      assert.equal(componentsMetric.statusCoverage, 0.5);
      assert.equal(
        componentsMetric.sources
          .find((s) => s.sessionId === legacy.id)
          .components.every((c) => c.status === "unknown"),
        true,
      );
      assert.equal((await foreign.client.send(metricsUrl)).total.componentAdherence.due, 0);
      const corrected = [...outcomes];
      corrected[0] = { componentKey: "first-round", status: "unresolved", resolvedAt: null };
      await assert.rejects(
        () => patch(planned, { componentExecutions: corrected, componentResults: actual }),
        { status: 409 },
      );
      await assert.rejects(
        () =>
          patch(
            { ...saved, id: planned.id },
            {
              action: "edit-completion",
              componentExecutions: corrected,
              componentResults: [{ componentKey: "first-round", notes: injectedFailureMarker }],
            },
          ),
        { status: 400 },
      );
      assert.equal((await read(planned.id)).revision, saved.revision);
      assert.deepEqual((await read(planned.id)).componentExecutions, outcomes);
      const edited = await patch(
        { ...saved, id: planned.id },
        { action: "edit-completion", componentExecutions: corrected },
      );
      assert.notEqual(edited.revision, saved.revision);
      assert.deepEqual(edited.componentResults, saved.componentResults);
      assert.deepEqual(edited.measurementCompleteness, saved.measurementCompleteness);
      const olderClient = await patch(
        { ...edited, id: planned.id },
        { action: "edit-completion", completion: { ...completion, notes: "Old client" } },
      );
      assert.deepEqual(olderClient.componentExecutions, corrected);

      const editedMetrics = await owner.client.send(metricsUrl);
      assert.equal(editedMetrics.total.componentAdherence.resolved, 1);
      assert.equal(editedMetrics.total.componentAdherence.adherence, 1);
      assert.equal(editedMetrics.total.componentAdherence.unresolved, 2);
      assert.deepEqual(editedMetrics.total.compliance, initialMetrics.total.compliance);
      assert.deepEqual(editedMetrics.analysis.counts, initialMetrics.analysis.counts);

      const issue = async (account, scopes, allowHistoryRewrite = false) =>
        (
          await account.client.send("/api/paideuo/v1/service-credentials/issue", {
            method: "POST",
            body: { label: "lifecycle", scopes, allowHistoryRewrite },
          })
        ).plaintextToken;
      const scopes = ["workouts:read", "workouts:write", "imports:commit"];
      const writer = await issue(owner, scopes, true);
      const noHistory = await issue(owner, scopes);
      const intruder = await issue(foreign, scopes, true);
      const call = async (token, name, args) =>
        (
          await serviceImportRequest(baseUrl, "/api/paideuo/v1/service/mcp", token, {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          })
        ).result;
      const metricsReader = await issue(owner, ["metrics:read"]);
      const mcpReport = await call(metricsReader, "fetch_metrics", {
        view: "custom",
        start: date,
        end: date,
      });
      assert.equal(mcpReport.isError, false, JSON.stringify(mcpReport));
      assert.deepEqual(
        mcpReport.structuredContent.total.componentAdherence,
        editedMetrics.total.componentAdherence,
      );
      const correction = {
        id: planned.id,
        revision: olderClient.revision,
        componentExecutions: [outcomes[0]],
      };
      const denied = await call(noHistory, "correct_workout_component_executions", correction);
      assert.equal(denied.structuredContent.status, 403);
      const wrongOwner = await call(intruder, "correct_workout_component_executions", correction);
      assert.equal(wrongOwner.structuredContent.status, 404);
      const detail = (await call(writer, "get_schedule_session", { id: planned.id, date }))
        .structuredContent;
      assert.equal(detail.revision, olderClient.revision);
      assert.deepEqual(detail.componentExecutions, corrected);
      const mcp = (await call(writer, "correct_workout_component_executions", correction))
        .structuredContent;
      assert.deepEqual(mcp.componentExecutions, correction.componentExecutions);
      assert.deepEqual(mcp.componentResults, saved.componentResults);
      assert.deepEqual(mcp.completion, olderClient.completion);
      assert.deepEqual(
        (await call(writer, "correct_workout_component_executions", correction)).structuredContent,
        mcp,
      );
      const stale = await call(writer, "correct_workout_component_executions", {
        ...correction,
        componentExecutions: [],
      });
      assert.equal(stale.structuredContent.status, 409);
      const cleared = (
        await call(writer, "correct_workout_component_executions", {
          ...correction,
          revision: mcp.revision,
          componentExecutions: [],
        })
      ).structuredContent;
      assert.equal(cleared.componentExecutions, undefined);
      assert.deepEqual(cleared.componentResults, saved.componentResults);
      assert.equal((await read(planned.id)).componentExecutions, undefined);

      const clearedMetrics = await owner.client.send(metricsUrl);
      assert.equal(clearedMetrics.total.componentAdherence.resolved, 0);
      assert.equal(clearedMetrics.total.componentAdherence.unknown, 6);
      assert.equal(clearedMetrics.total.componentAdherence.adherence, null);
      assert.deepEqual(clearedMetrics.total.compliance, initialMetrics.total.compliance);

      // Import and MCP share the same explicit status envelope and operation
      // receipts. A legacy completion flag never invents a lifecycle.
      const imported = await create("lifecycle-import");
      const data = {
        sourceSessionId: imported.id,
        sourceWorkoutKey: "lifecycle-import",
        ...completion,
        components: [
          { key: "first-round", plannedPosition: 1, name: "Pull up", completed: true, rpe: 7 },
        ],
        componentExecutions: outcomes,
      };
      const invalid = await call(writer, "record_workout", {
        data: {
          ...data,
          componentExecutions: [{ ...outcomes[0], componentKey: "unknown" }, ...outcomes.slice(1)],
        },
      });
      assert.equal(invalid.structuredContent.status, 409);
      const importedResult = await call(writer, "record_workout", {
        data,
        operationId: "lifecycle-import-once",
      });
      assert.equal(importedResult.isError, false, JSON.stringify(importedResult));
      assert.deepEqual(
        (await call(writer, "record_workout", { data, operationId: "lifecycle-import-once" }))
          .structuredContent,
        importedResult.structuredContent,
      );
      const conflicting = await call(writer, "record_workout", {
        data: { ...data, componentExecutions: corrected },
        operationId: "lifecycle-import-once",
      });
      assert.equal(conflicting.structuredContent.status, 409);
      assert.deepEqual((await read(imported.id)).componentExecutions, outcomes);
      const noChange = await call(noHistory, "record_workout", {
        data,
        operationId: "lifecycle-same-new-operation",
      });
      assert.equal(noChange.isError, false, JSON.stringify(noChange));
      assert.equal(noChange.structuredContent.skipped, 1);

      const { componentExecutions: _omitted, ...oldData } = data;
      const legacyEdit = await call(writer, "record_workout", {
        data: { ...oldData, notes: "Older importer" },
        replaceExistingCompletion: true,
        operationId: "lifecycle-legacy-edit",
      });
      assert.equal(legacyEdit.isError, false, JSON.stringify(legacyEdit));
      assert.deepEqual((await read(imported.id)).componentExecutions, outcomes);
      assert.deepEqual(
        (await call(writer, "get_workout", { id: imported.id })).structuredContent
          .componentExecutions,
        outcomes,
      );

      const previewed = await create("lifecycle-preview-import");
      const document = {
        schema: "paideuo",
        version: 1,
        kind: "workout-component-results",
        data: {
          ...data,
          sourceSessionId: previewed.id,
          sourceWorkoutKey: "lifecycle-preview-import",
        },
      };
      const preview = await previewImport(owner.client, document);
      assert.equal(preview.items[0].status, "create");
      await commitImport(owner.client, document, preview.previewToken, {
        operationId: "lifecycle-preview-commit",
      });
      assert.deepEqual((await read(previewed.id)).componentExecutions, outcomes);
      const rest = await read(
        (await create("lifecycle-rest", { sessionType: "rest", rest: true })).id,
      );
      await assert.rejects(() => patch(rest, { componentExecutions: outcomes }), { status: 400 });
      const skip = await read((await create("lifecycle-skip")).id);
      const skipped = await patch(skip, { action: "skip" });
      assert.equal(skipped.componentExecutions, undefined);
      const futureDate = "2099-01-05";
      const future = await read((await create("lifecycle-restore", {}, futureDate)).id, futureDate);
      const futureSkipped = await patch(future, { action: "skip" });
      const restored = await patch({ ...futureSkipped, id: future.id }, { action: "restore" });
      assert.equal(restored.status, "planned");
      assert.equal(restored.componentExecutions, undefined);
    },
    { pendingMigration: "1760000220_component_execution_lifecycle.js" },
  );
});

test("component lifecycle works on a fresh collections-export installation", async () => {
  await withPocketBase(
    async ({ admin, baseUrl }) => {
      const { client, userId } = await createAuthedUser(admin, baseUrl, "lifecycle-export");
      const date = "2026-01-05";
      const row = await admin.collection("paideuo_scheduled_sessions").create({
        owner: userId,
        timezone: "UTC",
        scheduled_date: date,
        original_date: date,
        slot_position: 1,
        prescription_snapshot: {
          title: "Export lifecycle",
          sessionType: "strength",
          components: [{ key: "lift", name: "Lift", instructions: "", durationMin: null }],
        },
        status: "planned",
        operation_id: "lifecycle-export",
      });
      const calendar = `/api/paideuo/calendar?start=${date}&end=${date}`;
      const [planned] = await client.send(calendar);
      const componentExecutions = [
        {
          componentKey: "lift",
          status: "completed_as_prescribed",
          resolvedAt: Date.parse(date + "T12:00:00Z"),
        },
      ];
      const saved = await client.send(`/api/paideuo/calendar/sessions/${row.id}/execution`, {
        method: "PATCH",
        body: {
          action: "complete",
          revision: planned.revision,
          completion: { completedDate: date, actualDurationMin: 15, sessionRpe: null, notes: "" },
          componentExecutions,
        },
      });
      assert.deepEqual(saved.componentExecutions, componentExecutions);
      const [recorded] = await client.send(calendar);
      assert.deepEqual(recorded.componentExecutions, componentExecutions);
      assert.equal(recorded.revision, saved.revision);
      assert.deepEqual(recorded.componentResults, []);
    },
    { useCollectionsExport: true },
  );
});
