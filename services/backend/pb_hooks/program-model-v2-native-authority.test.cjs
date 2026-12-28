/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { serialize } = require("./program-model-v2-domain.cjs");
const { inspect } = require("./program-model-v2-native-authority.cjs");

const setup = (timerReady = false, options = {}) => {
  const digest = (value) => createHash("sha256").update(value).digest("hex");
  const hash = (value) => digest(serialize(value));
  const record = (id, fields) => ({
    id,
    fields,
    getString: (key) =>
      typeof fields[key] === "object" ? JSON.stringify(fields[key]) : (fields[key] ?? ""),
    getInt: (key) => fields[key] ?? 0,
    getBool: (key) => fields[key] === true,
  });
  const member = (key, order) => ({
    contributionIdentity: key,
    componentKey: "v2-member:" + key,
    trackKey: "track-" + order,
    sourceRuleKey: key,
    recurrenceOrdinal: 1,
    prescriptionVersion: 1,
    prescriptionSnapshot: {
      title: key,
      sessionType: "strength",
      ...(timerReady === "invalid" ? {} : { description: "" }),
      notes: "",
      plannedDurationMin: 20,
      plannedIntensity: null,
      components: [
        {
          key: "shared",
          name: "Pull up",
          instructions: "",
          durationMin: null,
          classification: "strength",
          targets: { sets: 1, reps: "5" },
          ...(!timerReady ? { routine: { id: "routine", name: "Routine", round: 1 } } : {}),
        },
      ],
    },
    order,
    required: true,
  });
  const snapshot = (n) => ({
    schemaVersion: 2,
    kind: "v2_published_execution",
    state: "published",
    programId: "program1",
    executionId: "execution" + n,
    stagingId: "stage" + n,
    logicalKey: "host:" + (options.count ? String(n).padStart(3, "0") : n),
    hostIdentity: options.explicitHost ? "climb-" + n : "host-" + n,
    plannedLocalDate: options.sameDate
      ? "2027-01-01"
      : new Date(Date.UTC(2027, 0, n)).toISOString().slice(0, 10),
    timezone: "America/New_York",
    revision: 1,
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
    members: [member("climb-" + n, 0), member("strength-" + n, 1)],
  });
  const snapshots = Array.from({ length: options.count ?? 2 }, (_, i) => snapshot(i + 1));
  const fingerprint = hash(
    snapshots.map((s) => ({
      reservationId: s.executionId,
      executionKey: "reserved:" + s.stagingId,
      snapshot: s,
    })),
  );
  const owner = "owner1",
    program = "program1",
    operationId = "publish-1";
  const published = snapshots.map((s, i) => ({
    publicationId: "publication" + (i + 1),
    executionId: s.executionId,
    logicalKey: s.logicalKey,
  }));
  const tables = {
    paideuo_programs: [
      record(program, { owner, status: "draft" }),
      record("other", { owner: "owner2", status: "draft" }),
    ],
    paideuo_program_schedules: [],
    paideuo_v2_cutover_authority: [],
    paideuo_v2_legacy_execution_identities: [],
    paideuo_v2_legacy_history: [],
    paideuo_v2_execution_results: [],
    paideuo_v2_component_corrections: [],
    paideuo_v2_recorded_workouts: [],
    paideuo_v2_execution_staging: snapshots.map((s) =>
      record(s.stagingId, {
        owner,
        program,
        logical_key: s.logicalKey,
        host_identity: s.hostIdentity,
        planned_local_date: s.plannedLocalDate,
        timezone: s.timezone,
      }),
    ),
    paideuo_v2_execution_reservations: snapshots.map((s) =>
      record(s.executionId, {
        owner,
        program,
        staging: s.stagingId,
        logical_key: s.logicalKey,
        execution_key: "reserved:" + s.stagingId,
      }),
    ),
    paideuo_v2_published_executions: snapshots.map((s, i) =>
      record(published[i].publicationId, {
        owner,
        program,
        reservation: s.executionId,
        logical_key: s.logicalKey,
        execution_key: "reserved:" + s.stagingId,
        revision: 1,
        snapshot: s,
        snapshot_hash: hash(s),
        operation_id: operationId,
      }),
    ),
    paideuo_v2_revisions: [
      record("receipt1", {
        owner,
        program,
        kind: "publish",
        operation_id: operationId,
        request_hash: hash({ operationId, expectedFingerprint: fingerprint }),
        before_state: { fingerprint, publishedCount: 0 },
        affected_ids: published.map((p) => p.publicationId),
        after_state: {
          publicationResult: {
            kind: "v2_publication",
            status: "published",
            programId: program,
            publicationFingerprint: fingerprint,
            publishedCount: published.length,
            published,
            executionEnabled: false,
            completionEnabled: false,
            offlineSyncAuthority: "unverified",
            v1CalendarChanged: false,
          },
        },
      }),
    ],
  };
  const db = {
    findRecordsByFilter: (table, filter, sort, limit, offset, params) => {
      assert.ok(tables[table], "Unavailable table: " + table);
      return tables[table].filter((row) => {
        const id = table === "paideuo_programs" ? row.id : row.getString("program");
        return (
          (!params.programId || id === params.programId) &&
          (!params.id || row.id === params.id) &&
          (!params.operationId || row.getString("operation_id") === params.operationId) &&
          (!params.executionId ||
            row.getString("execution") === params.executionId ||
            row.getString("reservation") === params.executionId) &&
          (!filter.includes("owner =") ||
            row.getString("owner") === params.owner ||
            (filter.includes("program.owner") &&
              tables.paideuo_programs.some(
                (p) => p.id === id && p.getString("owner") === params.owner,
              )))
        );
      });
    },
  };
  global.$security = { sha256: digest };
  global.ApiError = class extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  };
  global.NotFoundError = class extends Error {};
  return {
    tables,
    db,
    record,
    fingerprint,
    receipt: tables.paideuo_v2_revisions[0].fields,
    inspect: () => inspect(db, program, owner),
  };
};
test("initial native activation basis binds a complete multi-member publication without granting authority", () => {
  const f = setup();
  const before = JSON.stringify(f.tables);
  const basis = f.inspect();
  assert.equal(basis.publishedCount, 2);
  assert.equal(basis.receiptId, "receipt1");
  assert.equal(basis.publicationFingerprint, f.fingerprint);
  assert.equal(basis.activationEnabled, false);
  assert.equal(basis.executionEnabled, false);
  assert.equal(basis.completionEnabled, false);
  assert.equal(basis.offlineSyncAuthority, "unverified");
  assert.match(basis.basisHash, /^[a-f0-9]{64}$/);
  assert.equal(f.inspect().basisHash, basis.basisHash);
  assert.equal(JSON.stringify(f.tables), before);
  f.tables.paideuo_programs[0].fields.status = "active";
  assert.notEqual(f.inspect().basisHash, basis.basisHash);
});
test("ownership is checked before evidence and unrelated program state does not block native inspection", () => {
  const f = setup();
  assert.throws(() => inspect(f.db, "program1", "owner2"), /Program not found/);
  f.tables.paideuo_v2_cutover_authority.push(
    f.record("foreign", { program: "other", owner: "owner2" }),
  );
  assert.equal(f.inspect().publishedCount, 2);
  f.tables.paideuo_v2_execution_staging.push(
    f.record("bad", { program: "program1", owner: "owner2" }),
  );
  assert.throws(f.inspect, /reconciliation/);
});
test("existing V1 schedules, migrated authority, legacy evidence and completion records block initial activation", () => {
  for (const table of [
    "paideuo_program_schedules",
    "paideuo_v2_cutover_authority",
    "paideuo_v2_legacy_execution_identities",
    "paideuo_v2_legacy_history",
    "paideuo_v2_execution_results",
  ]) {
    const f = setup();
    f.tables[table].push(f.record("unexpected", { program: "program1", owner: "owner2" }));
    assert.throws(f.inspect, /reconciliation/, table);
  }
  const f = setup();
  delete f.tables.paideuo_v2_execution_results;
  assert.throws(f.inspect, /Unavailable table/);
});
test("missing, altered, duplicate or mismatched publication evidence cannot authorize a basis", () => {
  for (const mutate of [
    (f) => f.tables.paideuo_v2_revisions.push(f.tables.paideuo_v2_revisions[0]),
    (f) => f.tables.paideuo_v2_published_executions.pop(),
    (f) =>
      f.tables.paideuo_v2_execution_staging.push(
        f.record("surplus", { program: "program1", owner: "owner1" }),
      ),
    (f) => {
      f.tables.paideuo_v2_published_executions[0].fields.revision = 2;
    },
    (f) => {
      f.receipt.request_hash = "bad";
    },
    (f) => {
      f.receipt.before_state.publishedCount = 1;
    },
    (f) => {
      f.receipt.affected_ids.reverse();
    },
    (f) => {
      f.receipt.after_state.publicationResult.published[0].logicalKey = "other";
    },
    (f) => {
      f.receipt.after_state.publicationResult.executionEnabled = true;
    },
    (f) => {
      f.tables.paideuo_v2_published_executions[0].fields.snapshot.members[0].prescriptionVersion = 2;
    },
    (f) => {
      f.tables.paideuo_programs[0].fields.status = "archived";
    },
  ]) {
    const f = setup();
    mutate(f);
    assert.throws(f.inspect, /reconciliation|receipt/);
  }
});

const {
  preview,
  confirm,
  statements,
  selectionStatements,
} = require("./program-model-v2-native-activation.cjs");
const { access } = require("./program-model-v2-runtime.cjs");
const activationSetup = (timerReady = false, options) => {
  const f = setup(timerReady, options);
  const table = "paideuo_v2_native_authority",
    receipts = "paideuo_v2_activation_receipts";
  const selections = "paideuo_v2_publication_selections";
  f.tables[table] = [];
  f.tables[receipts] = [];
  f.tables[selections] = [];
  const triggerSql = new Map(
    [...statements(), ...selectionStatements()].map((sql) => [sql.split(" ")[2], sql]),
  );
  global.DynamicModel = class {
    constructor(fields) {
      Object.assign(this, fields);
    }
  };
  global.BadRequestError = class extends Error {};
  global.Record = class {
    constructor(collection, fields) {
      this.collectionName = collection.name;
      this.fields = fields;
    }
    set(key, value) {
      if (key === "id") this.id = value;
      else this.fields[key] = value;
    }
    getString(key) {
      const value = this.fields[key];
      return typeof value === "object" ? JSON.stringify(value) : (value ?? "");
    }
    getInt(key) {
      return Number(this.fields[key] ?? 0);
    }
  };
  let nextId = 0;
  f.db.findCollectionByNameOrId = (name) => ({ name });
  global.arrayOf = () => [];
  f.fenceQueries = 0;
  f.db.db = () => ({
    newQuery: (sql) => ({
      all: (rows) => {
        assert.equal(sql, "SELECT name, sql FROM sqlite_schema WHERE type='trigger'");
        f.fenceQueries++;
        rows.push(...Array.from(triggerSql, ([name, sql]) => ({ name, sql })));
      },
    }),
  });
  f.db.runInTransaction = (fn) => {
    const backup = Object.fromEntries(
      Object.entries(f.tables).map(([name, items]) => [name, [...items]]),
    );
    try {
      fn(f.db);
    } catch (error) {
      Object.assign(f.tables, backup);
      throw error;
    }
  };
  f.db.save = (row) => {
    if (
      (row.collectionName === table && f.failSave) ||
      (row.collectionName === selections && f.failSelectionSave)
    )
      throw Error("injected authority save failure");
    row.id ||= "new" + ++nextId;
    f.tables[row.collectionName].push(f.record(row.id, row.fields));
  };
  const event = (body = {}, owner = "owner1") => ({
    app: f.db,
    auth: { id: owner },
    request: { pathValue: () => "program1" },
    requestInfo: () => ({ body }),
    json: (status, value) => ({ status, value }),
  });
  const input = () => ({
    operationId: "activate-1",
    expectedBasisHash: preview(event()).value.basisHash,
    expectedAuthorityVersion: 0,
  });
  return Object.assign(f, { event, input, table, receipts, selections, triggerSql });
};
test("native selection atomically stores an exact receipt and replays without granting runtime permission", () => {
  const f = activationSetup("invalid"),
    input = f.input();
  assert.equal(confirm(f.event(input)).status, 201);
  const receipt = f.tables[f.receipts][0],
    authority = f.tables[f.table][0];
  assert.equal(authority.getString("activation_receipt"), receipt.id);
  assert.equal(authority.getInt("version"), 1);
  const replay = confirm(f.event(input));
  assert.equal(replay.status, 200);
  assert.equal(replay.value.replayed, true);
  assert.equal(replay.value.activationReceiptId, receipt.id);
  assert.equal(replay.value.executionEnabled, false);
  assert.equal(preview(f.event()).value.status, "selected");
  assert.equal(f.tables[f.table].length, 1);
  assert.equal(f.tables[f.receipts].length, 1);
  assert.throws(() => confirm(f.event({ ...input, operationId: "other" })), /already selected/);
  global.__hooks = __dirname;
  global.$os = { getenv: (key) => (key.endsWith("PROGRAM") ? "program1" : "owner1") };
  try {
    assert.equal(access(f.db, "program1", "owner1").enabled, false);
  } finally {
    delete global.$os;
    delete global.__hooks;
  }
});
test("initial activation rechecks owner, input, basis, fences, and existing state before writing", () => {
  const f = activationSetup(),
    input = f.input();
  assert.throws(() => confirm(f.event(input, "owner2")), /Program not found/);
  assert.throws(() => confirm(f.event({ ...input, executionEnabled: true })), /Invalid initial/);
  assert.throws(() => confirm(f.event({ ...input, expectedBasisHash: "f".repeat(64) })), /stale/);
  assert.throws(() => confirm(f.event({ ...input, operationId: "publish-1" })), /already belongs/);
  const name = f.triggerSql.keys().next().value,
    sql = f.triggerSql.get(name);
  f.triggerSql.delete(name);
  assert.throws(() => confirm(f.event(input)), /fences/);
  f.triggerSql.set(name, sql + " ");
  assert.throws(() => confirm(f.event(input)), /fences/);
  f.triggerSql.set(name, sql);
  f.failSave = true;
  assert.throws(() => confirm(f.event(input)), /injected/);
  assert.equal(f.tables[f.receipts].length, 0);
  assert.equal(f.tables[f.table].length, 0);
  f.failSave = false;
  assert.equal(confirm(f.event(input)).status, 201);
  f.tables[f.receipts][0].fields.request_hash = "bad";
  assert.throws(() => confirm(f.event(input)), /reconciliation/);
});
test("native selection rejects incomplete persisted state and disposable runtime opt-in", () => {
  const f = activationSetup(),
    input = f.input();
  global.$os = { getenv: (key) => (key.endsWith("PROGRAM") ? "program1" : "owner1") };
  try {
    assert.throws(() => confirm(f.event(input)), /opt-in/);
  } finally {
    delete global.$os;
  }
  f.tables[f.receipts].push(f.record("orphan", { program: "program1", owner: "owner1" }));
  assert.throws(() => confirm(f.event(input)), /reconciliation/);
});

const nativeRead = require("./program-model-v2-native-read.cjs");
const { project } = require("./program-model-v2-native-projection.cjs");
const { acknowledgement } = require("./program-model-v2-result-integrity.cjs");
const completedFixture = (timerReady = false, options) => {
  const f = activationSetup(timerReady, options),
    input = f.input();
  assert.equal(confirm(f.event(input)).status, 201);
  const plan = nativeRead.read(f.db, "program1", "owner1").plan;
  const published = plan.items[0],
    snapshotHash = plan.seals.find((s) => s.executionId === published.executionId).snapshotHash;
  const digest = (value) => createHash("sha256").update(serialize(value)).digest("hex");
  const start = Date.parse("2027-01-01T12:00:00Z"),
    stop = start + 120000;
  const evidence = published.members.map((member, i) => {
    const result = {
      kind: "v2_workout_member_result",
      components: [
        {
          componentKey: "shared",
          status: "completed",
          actual: {
            componentKey: "shared",
            sets: 1,
            reps: String(5 - i),
            strengthSets: [
              { setNumber: 1, reps: String(5 - i), load: { value: 15 + 5 * i, unit: "lb" } },
            ],
          },
        },
      ],
      completion: {
        completedDate: "2027-01-01",
        notes: "one composed workout",
        sessionRpe: 8,
        aerobicMeasurements: timerReady
          ? []
          : [{ componentKey: "shared", protocol: {}, samples: [{ value: i }] }],
        unavailableMeasurements: [
          { measurement: { scope: "session", field: "rpe" }, reason: "unavailable" },
          {
            measurement: { scope: "component", componentKey: "shared", field: "load" },
            reason: "unavailable",
          },
        ],
        timing: {
          startedAt: start,
          stoppedAt: stop,
          activeDurationMs: 120000,
          sections: [
            {
              startedAt: start + i * 60000,
              stoppedAt: start + (i + 1) * 60000,
              activeDurationMs: 60000,
              label: "Pull up",
              target: { kind: "component", key: "shared" },
            },
          ],
        },
      },
    };
    return {
      componentKey: member.componentKey,
      contributionIdentity: member.contributionIdentity,
      result,
      resultHash: digest(result),
    };
  });
  // Result array order is independent of publication member order.
  const attempt = {
    schemaVersion: 2,
    kind: "v2_completion_attempt",
    programId: "program1",
    executionId: published.executionId,
    logicalKey: published.logicalKey,
    executionRevision: 1,
    attemptId: "attempt-1",
    operationId: "complete:attempt-1",
    state: "finished",
    snapshotHash,
    finishedAt: new Date(stop).toISOString(),
    elapsedMs: 120000,
    componentResults: evidence.reverse(),
  };
  const fields = {
    owner: "owner1",
    program: "program1",
    execution: published.executionId,
    publication: "publication1",
    attempt_id: attempt.attemptId,
    operation_id: attempt.operationId,
    execution_revision: 1,
    snapshot_hash: snapshotHash,
    evidence: attempt,
    request_hash: digest(attempt),
    acknowledgement: acknowledgement(attempt, "result1", "accepted"),
  };
  f.tables.paideuo_v2_execution_results.push(f.record("result1", fields));
  return Object.assign(f, { published, attempt, fields, digest });
};
test("selected publication revalidates authority and retained results without initial activation eligibility", () => {
  const f = completedFixture();
  assert.throws(f.inspect, /reconciliation/);
  const selected = nativeRead.read(f.db, "program1", "owner1");
  assert.equal(selected.completed.size, 1);
  assert.equal(preview(f.event()).value.status, "selected");
  const replay = confirm(
    f.event({
      operationId: "activate-1",
      expectedAuthorityVersion: 0,
      expectedBasisHash: selected.basis.basisHash,
    }),
  );
  assert.equal(replay.status, 200);
  assert.equal(replay.value.replayed, true);
  assert.deepEqual(selected.completed.get(f.published.executionId), f.attempt);
  assert.throws(() => nativeRead.read(f.db, "program1", "owner2"), /not found/);
  const sessions = nativeRead.sessions(selected, "Native program");
  assert.equal(sessions.length, 2);
  const completed = sessions[0],
    next = sessions[1];
  assert.equal(completed.id, "v2-runtime:" + f.published.executionId);
  assert.equal(completed.status, "completed");
  assert.equal(next.status, "planned");
  assert.equal(next.completion, null);
  assert.equal(completed.completion.actualDurationMin, 2);
  assert.equal(completed.completion.sessionRpe, 8);
  assert.equal(completed.prescription.plannedDurationMin, 40);
  assert.equal(completed.prescription.title, "climb-1 / strength-1");
  assert.deepEqual(
    completed.prescription.components.map((c) => c.key),
    ["v2-component:0", "v2-component:1"],
  );
  assert.deepEqual(
    completed.prescription.components.map((c) => c.routine.id),
    ["v2-routine:0:routine", "v2-routine:1:routine"],
  );
  assert.deepEqual(
    completed.componentResults.map((c) => c.reps),
    ["5", "4"],
  );
  assert.deepEqual(
    completed.componentResults.map((c) => c.strengthSets[0].load.value),
    [15, 20],
  );
  assert.deepEqual(
    completed.completion.aerobicMeasurements.map((c) => c.componentKey),
    ["v2-component:0", "v2-component:1"],
  );
  assert.deepEqual(
    completed.completion.timing.sections.map((c) => c.target.key),
    ["v2-component:0", "v2-component:1"],
  );
  assert.equal(completed.completion.unavailableMeasurements.length, 3);
  assert.equal(f.published.members[0].prescriptionSnapshot.components[0].key, "shared");
  assert.equal(f.attempt.componentResults[0].result.components[0].componentKey, "shared");
});
test("native read fails closed on incomplete selection, corrupt fences, foreign or tampered completion receipts", () => {
  for (const mutate of [
    (f) => f.tables[f.receipts].pop(),
    (f) => {
      f.tables[f.table][0].fields.publication_receipt = "wrong";
    },
    (f) => f.triggerSql.delete(f.triggerSql.keys().next().value),
    (f) => {
      f.fields.owner = "foreign";
    },
    (f) => {
      f.fields.publication = "other";
    },
    (f) => {
      f.fields.execution_revision = 2;
    },
    (f) => {
      f.fields.request_hash = "bad";
    },
    (f) => {
      f.fields.acknowledgement.receiptId = "other";
    },
    (f) => f.tables.paideuo_v2_execution_results.push(f.record("duplicate", f.fields)),
  ]) {
    const f = completedFixture();
    mutate(f);
    assert.throws(() => nativeRead.read(f.db, "program1", "owner1"), /reconciliation|fences/);
  }
});
test("projection refuses incomplete timer prescriptions and globally overlapping member intervals", () => {
  const f = completedFixture();
  const bad = structuredClone(f.published);
  delete bad.members[0].prescriptionSnapshot.components;
  assert.throws(() => project(bad), /reconciliation/);
  const overlap = structuredClone(f.attempt);
  overlap.componentResults[0].result.completion.timing.sections[0].startedAt -= 30000;
  assert.throws(() => project(f.published, overlap), /reconciliation/);
});

const nativeCalendar = require("./program-model-v2-native-calendar.cjs");
test("ordinary native runtime and dated consumers agree without disposable opt-in", () => {
  const f = completedFixture(true);
  const selection = nativeRead.read(f.db, "program1", "owner1");
  const sessions = nativeRead.ready(selection, "Native program");
  assert.ok(sessions, "fully formed timer-compatible plan must become executable");
  global.__hooks = __dirname;
  try {
    assert.deepEqual(access(f.db, "program1", "owner1"), {
      programId: "program1",
      enabled: true,
      completedExecutionIds: ["execution1"],
      authorityVersion: 1,
      basisHash: selection.basis.basisHash,
      publicationReceiptId: selection.basis.receiptId,
      native: true,
    });
  } finally {
    delete global.__hooks;
  }
  assert.equal(
    nativeCalendar.read(f.db, { owner: "owner1", start: "2027-01-01", end: "2027-01-01" }).length,
    1,
  );
  const next = nativeCalendar.read(f.db, {
    owner: "owner1",
    programId: "program1",
    start: "2027-01-02",
    end: "2027-01-02",
  });
  assert.deepEqual(
    next.map((s) => [s.id, s.status]),
    [["v2-runtime:execution2", "planned"]],
  );
  assert.deepEqual(nativeCalendar.read(f.db, { owner: "owner2" }), []);
  assert.deepEqual(
    nativeCalendar.attention(next, () => "2027-01-03").map((s) => s.id),
    ["v2-runtime:execution2"],
  );
  nativeRead.assertResult(f.published, f.attempt);
  const invalid = structuredClone(f.attempt);
  delete invalid.componentResults[0].result.completion.timing.sections[0].label;
  assert.doesNotThrow(() => nativeRead.assertResult(f.published, invalid));
  invalid.componentResults[0].result.completion.timing.sections[0].target.key = "foreign";
  assert.throws(() => nativeRead.assertResult(f.published, invalid), /reconciliation/);
});
test("six-month native plan returns only the selected week after one complete fence audit", () => {
  const f = activationSetup(true, { count: 180 });
  confirm(f.event(f.input()));
  const owner = "owner1";
  const full = nativeCalendar.read(f.db, { owner });
  assert.equal(full.length, 180);
  const start = "2027-03-01";
  const end = "2027-03-07";
  f.fenceQueries = 0;
  const week = nativeCalendar.inspect(f.db, { owner, start, end });
  assert.equal(f.fenceQueries, 1);
  assert.deepEqual(
    week.sessions,
    full.filter((session) => session.scheduledDate >= start && session.scheduledDate <= end),
  );
  assert.equal(week.sessions.length, 7);
  assert.equal(week.represented.get("program1").plan.items.length, 180);
  const outside = nativeCalendar.inspect(f.db, {
    owner,
    start: "2028-01-01",
    end: "2028-01-07",
  });
  assert.deepEqual(outside.sessions, []);
  assert.deepEqual([...outside.represented.keys()], ["program1"]);
  assert.equal(nativeCalendar.inspect(f.db, { owner: "owner2" }).represented.size, 0);
  // Damage a seal on an execution outside the requested week. Never optimize
  // away the complete selection audit.
  f.tables.paideuo_v2_published_executions[0].fields.snapshot_hash = "tampered";
  assert.throws(() => nativeCalendar.inspect(f.db, { owner, start, end }), /reconciliation/);
});

test("bounded REST and MCP calendar reads batch fence queries and retain all evidence checks", () => {
  const f = completedFixture(true);
  const owner = "owner1";
  const selection = nativeRead.read(f.db, "program1", owner);
  const history = {
    ...nativeRead.ready(selection, "Native program")[0],
    id: "recorded",
    owner,
    scheduledDate: "2027-01-03",
    originalDate: "2027-01-03",
  };
  f.tables.paideuo_v2_recorded_workouts.push(
    f.record(history.id, {
      owner,
      program: "program1",
      record: history,
      record_hash: $security.sha256(serialize(history)),
    }),
  );

  // Use the actual HTTP route and MCP dispatch. PocketBase's JSVM loads
  // hook .js files as CommonJS, so mirror that loader in Node.
  const Module = require("node:module");
  const fs = require("node:fs");
  const path = require("node:path");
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
      return { in: () => ({ format: () => "2027-01-01" }) };
    }
  };
  f.db.expandRecords = () => {};
  for (const table of [
    "paideuo_scheduled_sessions",
    "paideuo_session_completions",
    "paideuo_workout_component_results",
    "paideuo_program_display_metadata",
  ])
    f.tables[table] = [];
  f.db.hasTable = (table) => Object.hasOwn(f.tables, table);
  const queries = new Map();
  const find = f.db.findRecordsByFilter;
  f.db.findRecordsByFilter = (table, ...args) => {
    queries.set(table, (queries.get(table) ?? 0) + 1);
    return find(table, ...args);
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
    const mcp = load(path.join(__dirname, "mcp-tools.js"));
    const principal = { type: "service", ownerId: owner, scopes: new Set(["workouts:read"]) };
    const event = (args) => ({
      app: f.db,
      auth: { id: owner },
      request: {
        pathValue: (key) => args[key],
        url: { query: () => ({ get: (key) => args[key] ?? null }) },
      },
      response: { header: () => ({ set: () => {} }) },
      json: (status, value) => ({ status, value }),
    });
    const rest = (args) => routes.get("GET /api/paideuo/calendar")(event(args)).value;
    const call = (args) => mcp.callTool(event(args), principal, "list_workouts", args);
    const verifyWork = (fn) => {
      f.fenceQueries = 0;
      queries.clear();
      const value = fn();
      assert.equal(f.fenceQueries, 1, "one schema query for every native fence");
      // One full evidence audit, not a query for each dated session.
      assert.equal(queries.get("paideuo_v2_execution_results"), 1);
      assert.equal(queries.get("paideuo_program_display_metadata"), 1);
      return value;
    };
    const full = { start: "2027-01-01", end: "2027-01-03" };
    const restFull = verifyWork(() => rest(full));
    const mcpFull = verifyWork(() => call(full));
    assert.deepEqual(
      restFull.map((session) => [session.id, session.status]),
      [
        ["v2-runtime:execution1", "completed"],
        ["v2-runtime:execution2", "planned"],
        ["v2-runtime:recorded", "completed"],
      ],
    );
    for (const [i, session] of mcpFull.entries()) {
      const { sessionLoad: _load, measurementCompleteness: _completeness, ...http } = restFull[i];
      assert.deepEqual(session, {
        ...http,
        completedDate: http.completion?.completedDate ?? null,
        actualDurationMin: http.completion?.actualDurationMin ?? null,
        sessionRpe: http.completion?.sessionRpe ?? null,
        completionNotes: http.completion?.notes ?? null,
      });
    }
    // Exact details, including recorded history, are the same canonical
    // objects in the overview's separate detail endpoint and MCP tool.
    for (const session of restFull) {
      const args = { id: session.id, date: session.scheduledDate };
      assert.deepEqual(
        verifyWork(() => routes.get("GET /api/paideuo/calendar/sessions/{id}")(event(args)).value),
        session,
      );
      assert.deepEqual(
        verifyWork(() => mcp.callTool(event(args), principal, "get_schedule_session", args)),
        session,
      );
    }
    const narrow = { start: "2027-01-02", end: "2027-01-02" };
    assert.deepEqual(
      verifyWork(() => rest(narrow)),
      restFull.slice(1, 2),
    );
    assert.deepEqual(
      verifyWork(() => call(narrow)),
      mcpFull.slice(1, 2),
    );
    const empty = { start: "2027-02-01", end: "2027-02-07" };
    assert.deepEqual(
      verifyWork(() => rest(empty)),
      [],
    );
    assert.deepEqual(
      verifyWork(() => call(empty)),
      [],
    );

    // An out-of-window recorded workout and completion must still be verified.
    const record = f.tables.paideuo_v2_recorded_workouts[0];
    const hash = record.fields.record_hash;
    record.fields.record_hash = "tampered";
    assert.throws(() => rest(narrow), /reconciliation/);
    assert.throws(() => call(narrow), /reconciliation/);
    record.fields.record_hash = hash;
    f.fields.request_hash = "tampered";
    assert.throws(() => rest(narrow), /reconciliation/);
    assert.throws(() => call(narrow), /reconciliation/);
    // No cross-request cache can hide a changed fence.
    f.triggerSql.delete(f.triggerSql.keys().next().value);
    assert.throws(() => rest(narrow), /fences/);
    assert.throws(() => call(narrow), /fences/);
  } finally {
    for (const filename of loaded) delete require.cache[filename];
    for (const name of ["__hooks", "routerAdd", "$apis", "Timezone", "DateTime"])
      delete global[name];
  }
});

test("grouped routines and mixed optional members enter ordinary consumers; invalid prescriptions fail closed", () => {
  const f = activationSetup(),
    input = f.input();
  assert.equal(confirm(f.event(input)).status, 201);
  const selection = nativeRead.read(f.db, "program1", "owner1");
  assert.equal(nativeRead.ready(selection, "Native program").length, 2);
  assert.equal(nativeCalendar.read(f.db, { owner: "owner1" }).length, 2);
  const p = structuredClone(selection);
  p.plan.items[0].members[0].prescriptionSnapshot.optional = true;
  assert.equal(nativeRead.ready(p, "Native program")[0].prescription.optional, false);
  delete p.plan.items[1].members[0].prescriptionSnapshot.description;
  assert.equal(nativeRead.ready(p, "Native program"), null);
});

test("routine rounds map to each sealed member and labels derive from the prescription", () => {
  const f = completedFixture();
  for (const evidence of f.attempt.componentResults) {
    const section = evidence.result.completion.timing.sections[0];
    section.target = { kind: "routine", id: "routine", round: 1 };
    delete section.label;
  }
  const projected = project(f.published, f.attempt);
  assert.deepEqual(
    projected.completion.timing.sections.map((s) => [s.target.id, s.target.round, s.label]),
    [
      ["v2-routine:0:routine", 1, "Routine · Round 1"],
      ["v2-routine:1:routine", 1, "Routine · Round 1"],
    ],
  );
  const wrong = structuredClone(f.attempt);
  wrong.componentResults[0].result.completion.timing.sections[0].target.round = 2;
  assert.throws(() => project(f.published, wrong), /reconciliation/);
});

const revisionPublication = require("./program-model-v2-revision-publication.cjs");
test("native revision impact protects every member of a composed execution and treats missing receipts as unknown offline state", () => {
  const f = activationSetup(true);
  confirm(f.event(f.input()));
  const before = JSON.stringify(f.tables);
  const publication = revisionPublication.inspect(f.db, "program1", "owner1");
  const impact = revisionPublication.impact(publication, "strength-1");
  assert.equal(impact.authorityVersion, 1);
  assert.equal(impact.affectedExecution.executionId, "execution1");
  assert.deepEqual(impact.affectedExecution.memberIdentities, ["climb-1", "strength-1"]);
  assert.equal(impact.affectedExecution.completionStatus, "not_received");
  assert.deepEqual(
    impact.conflicts.map((c) => c.code),
    [
      "published_revision_transaction_required",
      "offline_execution_evidence_unverified",
      "sealed_composition_impact_review_required",
    ],
  );
  const historical = {
    evidence: ["climb-1", "strength-1", "climb-2", "strength-2", "unsealed"].map((identity) => ({
      identity,
      state: "draft",
    })),
    versionRows: [],
    unverified: [],
  };
  const assessed = revisionPublication.apply(historical, publication);
  assert.deepEqual(
    assessed.evidence.map((r) => r.state),
    ["planned", "planned", "planned", "planned", "unverified"],
  );
  assert.throws(() => revisionPublication.assertDraftOnly(f.db, "program1"), /Published V2/);
  assert.doesNotThrow(() => revisionPublication.assertDraftOnly(f.db, "other"));
  assert.equal(JSON.stringify(f.tables), before);
});
test("native completion changes the revision basis and remains protected without exposing actuals", () => {
  const f = completedFixture();
  const publication = revisionPublication.inspect(f.db, "program1", "owner1");
  const impact = revisionPublication.impact(publication, "strength-1");
  assert.equal(impact.affectedExecution.completionStatus, "completed");
  assert.ok(impact.conflicts.some((c) => c.code === "sealed_execution_completed"));
  assert.ok(!JSON.stringify(impact).includes("strengthSets"));
  const withResult = serialize(publication.versionRows);
  f.tables.paideuo_v2_execution_results.pop();
  const withoutResult = revisionPublication.inspect(f.db, "program1", "owner1");
  assert.notEqual(serialize(withoutResult.versionRows), withResult);
  f.tables[f.receipts].pop();
  assert.throws(() => revisionPublication.inspect(f.db, "program1", "owner1"), /reconciliation/);
});
test("even unselected or incompletely persisted publications prevent new draft confirmations", () => {
  const f = activationSetup();
  assert.equal(
    revisionPublication.inspect(f.db, "program1", "owner1").kind,
    "published_unselected",
  );
  f.tables.paideuo_v2_published_executions = [];
  assert.throws(() => revisionPublication.assertDraftOnly(f.db, "program1"), /Published V2/);
  f.tables.paideuo_v2_revisions = [];
  assert.doesNotThrow(() => revisionPublication.assertDraftOnly(f.db, "program1"));
});

test("versioned ledger genesis is atomic and identical replay does not append", () => {
  const f = activationSetup(true),
    input = f.input();
  f.failSelectionSave = true;
  assert.throws(() => confirm(f.event(input)), /injected/);
  for (const name of [f.table, f.receipts, f.selections]) assert.equal(f.tables[name].length, 0);
  f.failSelectionSave = false;
  assert.equal(confirm(f.event(input)).status, 201);
  const selection = f.tables[f.selections][0];
  assert.equal(selection.getInt("version"), 1);
  assert.equal(selection.getString("authority"), f.tables[f.table][0].id);
  assert.equal(selection.getString("publication_receipt"), "receipt1");
  assert.equal(confirm(f.event(input)).status, 200);
  assert.equal(f.tables[f.selections].length, 1);
  assert.equal(nativeRead.read(f.db, "program1", "owner1").selectionId, selection.id);
});
test("absent, foreign, corrupt or unsupported successors fail closed without altering results", () => {
  for (const mutate of [
    (f) => f.tables[f.selections].pop(),
    (f) => {
      f.tables[f.selections][0].fields.owner = "owner2";
    },
    (f) => {
      f.tables[f.selections][0].fields.previous_selection = "unexpected";
    },
    (f) => {
      f.tables[f.selections][0].fields.request_hash = "bad";
    },
    (f) => {
      f.tables[f.selections][0].fields.version = 2;
    },
    (f) =>
      f.tables[f.selections].push(
        f.record("successor", { ...f.tables[f.selections][0].fields, version: 2 }),
      ),
  ]) {
    const f = activationSetup(true),
      input = f.input();
    confirm(f.event(input));
    const results = JSON.stringify(f.tables.paideuo_v2_execution_results);
    mutate(f);
    assert.throws(() => nativeRead.read(f.db, "program1", "owner1"), /reconciliation/);
    assert.throws(() => confirm(f.event(input)), /reconciliation/);
    assert.equal(JSON.stringify(f.tables.paideuo_v2_execution_results), results);
  }
});

const {
  assess: assessSuccessorRevision,
  commit: commitSuccessorRevision,
  list: listSuccessorRevisions,
} = require("./program-model-v2-successor-revision.cjs");
const {
  assessSuccessor,
  requireSealedExecution,
} = require("./program-model-v2-successor-assessment.cjs");

test("successor preview moves one eligible execution and protects completed or downloaded work", () => {
  const f = completedFixture(true);
  f.tables.paideuo_v2_download_authority = [];
  const selection = nativeRead.read(f.db, "program1", "owner1");
  const command = {
    commandId: "revision:move",
    scope: "occurrence",
    kind: "move",
    contributionIdentity: "strength-2",
    toLocalDate: "2027-01-05",
  };
  const preview = () =>
    assessSuccessorRevision(
      f.db,
      "program1",
      "owner1",
      {
        commands: [command],
        expectedPublicationVersion: 1,
        expectedAuthorityBasis: selection.basis.basisHash,
      },
      "2027-01-01",
      () => [],
    );
  const moved = preview();
  assert.equal(moved.ready, true);
  assert.equal(moved.changes.length, 2);
  assert.equal(moved.candidateItems.find((item) => item.executionId === "execution2").revision, 2);
  assert.equal(
    moved.candidateItems.find((item) => item.executionId === "execution2").plannedLocalDate,
    "2027-01-05",
  );
  f.tables.paideuo_v2_download_authority.push(
    f.record("download", {
      owner: "owner1",
      program: "program1",
      publication: "publication2",
      device_key: "android:one",
      execution_id: "execution2",
      publication_version: 1,
      snapshot_hash: selection.plan.seals.find((seal) => seal.executionId === "execution2")
        .snapshotHash,
      operation_id: "download:one",
      request_hash: f.digest({
        operationId: "download:one",
        deviceKey: "android:one",
        executionId: "execution2",
        publicationVersion: 1,
        snapshotHash: selection.plan.seals.find((seal) => seal.executionId === "execution2")
          .snapshotHash,
      }),
      event: "downloaded",
      sequence: 1,
    }),
  );
  assert.ok(preview().conflicts.some((item) => item.code === "downloaded_unreconciled"));
  const released = {
    ...f.tables.paideuo_v2_download_authority[0].fields,
    operation_id: "release:one",
    event: "released",
    sequence: 2,
  };
  f.tables.paideuo_v2_download_authority.push(f.record("release", released));
  assert.throws(preview, /download authority requires reconciliation/);
  released.request_hash = f.digest({
    operationId: "release:one",
    deviceKey: "android:one",
    executionId: "execution2",
    publicationVersion: 1,
    snapshotHash: released.snapshot_hash,
    downloadSequence: 1,
  });
  assert.equal(preview().ready, true);
  const completed = assessSuccessorRevision(
    f.db,
    "program1",
    "owner1",
    {
      commands: [
        { ...command, commandId: "revision:completed", contributionIdentity: "strength-1" },
      ],
      expectedPublicationVersion: 1,
      expectedAuthorityBasis: selection.basis.basisHash,
    },
    "2027-01-01",
    () => [],
  );
  assert.ok(completed.conflicts.some((item) => item.code === "completed"));
});

test("successor preview inserts and replaces with new prescription identities", () => {
  const f = completedFixture(true);
  f.tables.paideuo_v2_download_authority = [];
  f.tables.paideuo_session_templates = [
    f.record("template-strength", {
      owner: "owner1",
      name: "Replacement strength",
      description: "A revised prescription",
      session_type: "strength",
      optional: false,
      required_measurements: [],
      planned_duration_min: 30,
      planned_duration_max: 40,
      planned_rpe_min: 5,
      planned_rpe_max: 7,
      planned_intensity: "moderate",
      components: [
        {
          key: "template-component",
          name: "Press",
          instructions: "Controlled reps",
          durationMin: 20,
          classification: "strength",
          targets: { sets: 3, reps: "8" },
        },
      ],
      updated: "2027-01-01 00:00:00.000Z",
    }),
  ];
  const selection = nativeRead.read(f.db, "program1", "owner1");
  const input = (commands) => ({
    commands,
    expectedPublicationVersion: 1,
    expectedAuthorityBasis: selection.basis.basisHash,
  });
  const inserted = assessSuccessorRevision(
    f.db,
    "program1",
    "owner1",
    input([
      {
        commandId: "revision:insert",
        scope: "occurrence",
        kind: "insert",
        targetIdentity: "strength-2",
        localDate: "2027-01-05",
        prescriptionSourceId: "template-strength",
      },
    ]),
    "2027-01-01",
    () => [],
  );
  assert.equal(inserted.ready, true, JSON.stringify(inserted.conflicts));
  assert.equal(inserted.candidateItems.length, 3);
  assert.equal(inserted.additions.size, 1);
  const insertedItem = [...inserted.additions.values()][0];
  assert.notEqual(insertedItem.executionId, "execution2");
  assert.equal(insertedItem.members[0].prescriptionSnapshot.title, "Replacement strength");
  const replaced = assessSuccessorRevision(
    f.db,
    "program1",
    "owner1",
    input([
      {
        commandId: "revision:replace",
        scope: "occurrence",
        kind: "replace-prescription",
        targetIdentity: "strength-2",
        prescriptionSourceId: "template-strength",
      },
    ]),
    "2027-01-01",
    () => [],
  );
  assert.equal(replaced.ready, true, JSON.stringify(replaced.conflicts));
  assert.equal(replaced.candidateItems.length, 2);
  assert.equal(replaced.removed.has("execution2"), true);
  assert.equal(replaced.additions.size, 1);
  assert.ok(
    [...replaced.additions.values()].some((item) =>
      item.members.some((member) => member.prescriptionSnapshot.title === "Replacement strength"),
    ),
  );
  const sourceEdit = assessSuccessorRevision(
    f.db,
    "program1",
    "owner1",
    input([
      {
        commandId: "revision:edit-source",
        scope: "source-prescription",
        kind: "edit-source",
        sourcePrescriptionId: "template-strength",
        futureOccurrenceIds: ["strength-2"],
      },
    ]),
    "2027-01-01",
    () => [],
  );
  assert.equal(sourceEdit.ready, true, JSON.stringify(sourceEdit.conflicts));
  assert.equal(sourceEdit.changes[0].kind, "replace-prescription");
});

test("cycle resize requires an explicit versioned structural draft", () => {
  const f = completedFixture(true);
  f.tables.paideuo_v2_download_authority = [];
  f.tables.paideuo_v2_cycles = [
    f.record("cycle", {
      owner: "owner1",
      program: "program1",
      key: "microcycle",
      duration_days: 9,
    }),
  ];
  f.tables.paideuo_v2_cycle_instances = [
    f.record("instance1", {
      owner: "owner1",
      program: "program1",
      definition: "cycle",
      ordinal: 1,
      start_relative_day: 1,
    }),
    f.record("instance2", {
      owner: "owner1",
      program: "program1",
      definition: "cycle",
      ordinal: 2,
      start_relative_day: 10,
    }),
  ];
  f.tables.paideuo_v2_tracks = [
    f.record("track2", {
      owner: "owner1",
      program: "program1",
      track_key: "track-1",
    }),
  ];
  f.tables.paideuo_v2_contributions = [
    f.record("contribution2", {
      owner: "owner1",
      program: "program1",
      track: "track2",
      cycle_instance: "instance2",
      source_rule_key: "strength-2",
      recurrence_ordinal: 1,
      relative_day_index: 1,
    }),
  ];
  const selection = nativeRead.read(f.db, "program1", "owner1");
  const preview = assessSuccessorRevision(
    f.db,
    "program1",
    "owner1",
    {
      commands: [
        {
          commandId: "revision:resize-cycle",
          scope: "cycle",
          kind: "resize-cycle",
          cycleId: "cycle",
          newDayCount: 10,
        },
      ],
      expectedPublicationVersion: 1,
      expectedAuthorityBasis: selection.basis.basisHash,
    },
    "2027-01-01",
    () => [],
  );
  assert.equal(preview.ready, false);
  assert.equal(preview.changes.length, 0);
  assert.ok(preview.conflicts.some((item) => item.code === "cycle_revision_not_supported"));
});

test("successor commit materializes prescription replacement as a fresh execution", () => {
  const f = completedFixture(true);
  f.tables.paideuo_v2_download_authority = [];
  f.tables.paideuo_session_templates = [
    f.record("template-replacement", {
      owner: "owner1",
      name: "Replacement strength",
      description: "A revised prescription",
      session_type: "strength",
      optional: false,
      required_measurements: [],
      planned_duration_min: 30,
      planned_duration_max: 40,
      planned_rpe_min: 5,
      planned_rpe_max: 7,
      planned_intensity: "moderate",
      components: [
        {
          key: "template-component",
          name: "Press",
          instructions: "Controlled reps",
          durationMin: 20,
          classification: "strength",
          targets: { sets: 3, reps: "8" },
        },
      ],
      updated: "2027-01-01 00:00:00.000Z",
    }),
  ];
  const selection = nativeRead.read(f.db, "program1", "owner1");
  const commands = [
    {
      commandId: "revision:replace",
      scope: "occurrence",
      kind: "replace-prescription",
      targetIdentity: "strength-2",
      prescriptionSourceId: "template-replacement",
    },
  ];
  const assessed = assessSuccessorRevision(
    f.db,
    "program1",
    "owner1",
    {
      commands,
      expectedPublicationVersion: 1,
      expectedAuthorityBasis: selection.basis.basisHash,
    },
    "2027-01-01",
    () => [],
  );
  const previousRandom = global.$security.randomStringWithAlphabet;
  global.$security.randomStringWithAlphabet = () => "replacementreceipt";
  try {
    const committed = commitSuccessorRevision(
      f.event({
        operationId: "publish-replacement-2",
        previewId: assessed.previewId,
        previewHash: assessed.previewHash,
        expectedPublicationVersion: 1,
        expectedAuthorityBasis: selection.basis.basisHash,
        commands,
      }),
      "2027-01-01",
      () => [],
    );
    assert.equal(committed.status, 201);
    assert.equal(f.tables.paideuo_v2_execution_staging.length, 3);
    assert.equal(f.tables.paideuo_v2_execution_reservations.length, 3);
    assert.equal(f.tables.paideuo_v2_published_executions.length, 3);
    const current = nativeRead.read(f.db, "program1", "owner1");
    assert.equal(current.authorityVersion, 2);
    assert.equal(current.plan.items.length, 2);
    assert.equal(
      current.plan.items.some((item) => item.executionId === "execution2"),
      false,
    );
    const replacement = current.plan.items.find((item) =>
      item.members.some((member) => member.prescriptionSnapshot.title === "Replacement strength"),
    );
    assert.ok(replacement);
    assert.equal(
      f.tables.paideuo_v2_published_executions.filter(
        (row) => row.getString("reservation") === "execution2",
      ).length,
      1,
    );
  } finally {
    global.$security.randomStringWithAlphabet = previousRandom;
  }
});

test("successor commit atomically selects R2 and preserves R1 history", () => {
  const f = completedFixture(true);
  f.tables.paideuo_v2_download_authority = [];
  const selection = nativeRead.read(f.db, "program1", "owner1");
  const commands = [
    {
      commandId: "revision:move",
      scope: "occurrence",
      kind: "move",
      contributionIdentity: "strength-2",
      toLocalDate: "2027-01-05",
    },
  ];
  const previewInput = {
    commands,
    expectedPublicationVersion: 1,
    expectedAuthorityBasis: selection.basis.basisHash,
  };
  const assessed = assessSuccessorRevision(
    f.db,
    "program1",
    "owner1",
    previewInput,
    "2027-01-01",
    () => [],
  );
  const commitInput = {
    operationId: "publish-revision-2",
    previewId: assessed.previewId,
    previewHash: assessed.previewHash,
    expectedPublicationVersion: 1,
    expectedAuthorityBasis: selection.basis.basisHash,
    commands,
  };
  const random = global.$security.randomStringWithAlphabet;
  let receiptNumber = 2;
  global.$security.randomStringWithAlphabet = () => "revisionreceipt" + receiptNumber;
  try {
    const first = commitSuccessorRevision(f.event(commitInput), "2027-01-01", () => []);
    assert.equal(first.status, 201);
    assert.equal(first.value.publicationVersion, 2);
    assert.deepEqual(
      listSuccessorRevisions(f.event()).value.map((revision) => [
        revision.publicationVersion,
        revision.changeCount,
        revision.kinds,
      ]),
      [[2, 2, ["move"]]],
    );
    assert.equal(f.tables[f.selections].length, 2);
    assert.equal(f.tables.paideuo_v2_published_executions.length, 3);
    const current = nativeRead.read(f.db, "program1", "owner1");
    assert.equal(current.authorityVersion, 2);
    assert.equal(current.completed.size, 1);
    assert.equal(
      current.plan.items.find((item) => item.executionId === "execution2").plannedLocalDate,
      "2027-01-05",
    );
    assert.equal(
      f.tables.paideuo_v2_published_executions
        .find((row) => row.id === "publication2" && row.getInt("revision") === 1)
        .getString("snapshot_hash").length,
      64,
    );
    assert.equal(commitSuccessorRevision(f.event(commitInput), "2027-01-01", () => []).status, 200);
    assert.equal(f.tables[f.selections].length, 2);
    assert.equal(f.tables.paideuo_v2_published_executions.length, 3);
    const r2 = nativeRead.read(f.db, "program1", "owner1");
    const compensation = assessSuccessorRevision(
      f.db,
      "program1",
      "owner1",
      {
        commands: [
          {
            commandId: "revision:compensate",
            scope: "occurrence",
            kind: "compensate",
            revisionReceiptId: "revisionreceipt2",
          },
        ],
        expectedPublicationVersion: 2,
        expectedAuthorityBasis: r2.basis.basisHash,
      },
      "2027-01-01",
      () => [],
    );
    assert.equal(compensation.ready, true, JSON.stringify(compensation.conflicts));
    assert.equal(
      compensation.candidateItems.find((item) => item.executionId === "execution2")
        .plannedLocalDate,
      "2027-01-02",
    );
    const r3Commands = [
      {
        commandId: "revision:move-again",
        scope: "occurrence",
        kind: "postpone",
        contributionIdentity: "strength-2",
        postponeDays: 1,
      },
    ];
    const r3Preview = assessSuccessorRevision(
      f.db,
      "program1",
      "owner1",
      {
        commands: r3Commands,
        expectedPublicationVersion: 2,
        expectedAuthorityBasis: r2.basis.basisHash,
      },
      "2027-01-01",
      () => [],
    );
    receiptNumber = 3;
    const r3 = commitSuccessorRevision(
      f.event({
        operationId: "publish-revision-3",
        previewId: r3Preview.previewId,
        previewHash: r3Preview.previewHash,
        expectedPublicationVersion: 2,
        expectedAuthorityBasis: r2.basis.basisHash,
        commands: r3Commands,
      }),
      "2027-01-01",
      () => [],
    );
    assert.equal(r3.status, 201);
    assert.equal(r3.value.publicationVersion, 3);
    assert.equal(f.tables[f.selections].length, 3);
    assert.equal(f.tables.paideuo_v2_published_executions.length, 4);
    const r3Current = nativeRead.read(f.db, "program1", "owner1");
    assert.equal(r3Current.authorityVersion, 3);
    assert.equal(
      r3Current.plan.items.find((item) => item.executionId === "execution2").plannedLocalDate,
      "2027-01-06",
    );
  } finally {
    global.$security.randomStringWithAlphabet = random;
  }
});

const successorFixture = () => {
  const f = completedFixture(true),
    selection = nativeRead.read(f.db, "program1", "owner1");
  const candidate = structuredClone(selection.plan);
  const newItem = structuredClone(candidate.items[1]);
  Object.assign(newItem, {
    executionId: "new-execution",
    stagingId: "new-stage",
    logicalKey: "new-logical",
    hostIdentity: "new-host",
    plannedLocalDate: "2027-01-03",
    revision: 2,
  });
  for (const [i, member] of newItem.members.entries()) {
    member.contributionIdentity = "new-contribution-" + i;
    member.componentKey = "new-component-" + i;
  }
  const seal = (item) => ({ executionId: item.executionId, snapshotHash: f.digest(item) });
  candidate.items.push(newItem);
  candidate.seals.push(seal(newItem));
  const assess = () =>
    assessSuccessor({
      selection,
      candidate,
      expectedAuthorityVersion: 1,
      expectedSelectionId: selection.selectionId,
      todayLocalDate: "2027-01-01",
    });
  return { f, selection, candidate, newItem, seal, assess };
};
test("successor evidence gate permits additive future membership only, without write permission", () => {
  const { selection, candidate, assess } = successorFixture();
  const original = serialize(candidate),
    result = assess();
  assert.equal(result.evidenceEligible, true);
  assert.equal(result.commitEnabled, false);
  assert.equal(result.offlineSyncStatus, "unverified");
  assert.equal(result.successorVersion, 2);
  assert.deepEqual(
    result.retained.map((r) => [r.executionId, r.completionStatus]),
    [
      ["execution1", "completed"],
      ["execution2", "not_received"],
    ],
  );
  assert.deepEqual(
    result.added.map((r) => r.executionId),
    ["new-execution"],
  );
  assert.equal(serialize(candidate), original);
  assert.equal(assess().evidenceHash, result.evidenceHash);
  assert.ok(!serialize(result).includes("one composed workout"));
  selection.completed.clear();
  assert.notEqual(assess().evidenceHash, result.evidenceHash);
  assert.throws(
    () =>
      assessSuccessor({
        selection,
        candidate,
        expectedAuthorityVersion: 0,
        expectedSelectionId: selection.selectionId,
        todayLocalDate: "2027-01-01",
      }),
    /stale/,
  );
});
test("successor evidence gate blocks removal of completed and unconfirmed offline executions", () => {
  for (const id of ["execution1", "execution2"]) {
    const { candidate, assess } = successorFixture();
    candidate.items = candidate.items.filter((i) => i.executionId !== id);
    candidate.seals = candidate.seals.filter((i) => i.executionId !== id);
    const result = assess();
    assert.equal(result.evidenceEligible, false);
    assert.ok(
      result.conflicts.some(
        (c) =>
          c.executionId === id &&
          c.code ===
            (id === "execution1"
              ? "sealed_execution_completed"
              : "offline_execution_evidence_unverified"),
      ),
    );
  }
});
test("successor evidence gate rejects old identity reuse, resealed changes, duplicate members and nonfuture additions", () => {
  const code = (change, expected) => {
    const x = successorFixture();
    change(x);
    assert.ok(
      x.assess().conflicts.some((c) => c.code === expected),
      expected,
    );
  };
  code(({ candidate, seal }) => {
    candidate.items[1].plannedLocalDate = "2027-01-04";
    candidate.seals[1] = seal(candidate.items[1]);
  }, "sealed_execution_identity_reused");
  code(({ candidate, newItem, seal }) => {
    // A replacement with a different execution ID still cannot reuse member identity.
    const removed = candidate.items[1];
    newItem.members[0].contributionIdentity = removed.members[0].contributionIdentity;
    candidate.items.splice(1, 1);
    candidate.seals.splice(1, 1);
    candidate.seals[1] = seal(newItem);
  }, "historical_identity_reused");
  code(({ candidate, newItem, seal }) => {
    newItem.plannedLocalDate = "2027-01-01";
    candidate.seals[2] = seal(newItem);
  }, "new_execution_not_future");
  code(({ candidate, newItem, seal }) => {
    newItem.revision = 1;
    candidate.seals[2] = seal(newItem);
  }, "successor_execution_revision_invalid");
  const x = successorFixture();
  x.newItem.members[0].contributionIdentity = x.candidate.items[0].members[0].contributionIdentity;
  x.candidate.seals[2] = x.seal(x.newItem);
  assert.throws(x.assess, /reconciliation/);
});
test("runtime completion authority requires exact selected snapshot and seal before accepting or replaying", () => {
  const { f, selection, newItem, seal } = successorFixture();
  const snapshot = selection.plan.items[0],
    snapshotHash = selection.plan.seals.find(
      (s) => s.executionId === snapshot.executionId,
    ).snapshotHash;
  assert.deepEqual(requireSealedExecution(selection.plan, snapshot, snapshotHash), snapshot);
  global.__hooks = __dirname;
  try {
    assert.equal(access(f.db, "program1", "owner1", { snapshot, snapshotHash }).enabled, true);
    assert.throws(
      () =>
        access(f.db, "program1", "owner1", {
          snapshot: newItem,
          snapshotHash: seal(newItem).snapshotHash,
        }),
      /not authorized/,
    );
    const changed = structuredClone(snapshot);
    changed.plannedLocalDate = "2027-01-02";
    assert.throws(
      () =>
        access(f.db, "program1", "owner1", {
          snapshot: changed,
          snapshotHash: seal(changed).snapshotHash,
        }),
      /not authorized/,
    );
    assert.throws(
      () => access(f.db, "program1", "owner2", { snapshot, snapshotHash }),
      /not found/,
    );
  } finally {
    delete global.__hooks;
  }
});

test("activation preview reports candidate compatibility without granting or writing authority", () => {
  for (const compatible of [true, false]) {
    const f = activationSetup(compatible ? true : "invalid"),
      before = JSON.stringify(f.tables);
    const result = preview(f.event()).value;
    assert.equal(result.status, "ready");
    assert.equal(result.runtimeCompatible, compatible);
    assert.equal(result.executionEnabled, false);
    assert.equal(result.completionEnabled, false);
    assert.equal(JSON.stringify(f.tables), before);
    assert.throws(() => preview(f.event({}, "owner2")), /Program not found/);
  }
});

test("runtime activation blocks incompatible publication without writing selection", () => {
  const { previewRuntime, confirmRuntime } = require("./program-model-v2-native-activation.cjs");
  const f = activationSetup("invalid");
  const before = JSON.stringify(f.tables);
  const candidate = previewRuntime(f.event()).value;
  assert.equal(candidate.status, "blocked");
  assert.equal(candidate.blocker, "execution_contract");
  assert.equal(candidate.executionEnabled, false);
  assert.throws(() => confirmRuntime(f.event(f.input())), /incompatible/);
  assert.equal(JSON.stringify(f.tables), before);
});

test("runtime activation confirms exact compatible publication and replays safely", () => {
  const { previewRuntime, confirmRuntime } = require("./program-model-v2-native-activation.cjs");
  const f = activationSetup();
  global.__hooks = __dirname;
  try {
    const input = f.input();
    assert.equal(previewRuntime(f.event()).value.status, "ready");
    assert.throws(() => confirmRuntime(f.event(input, "owner2")), /Program not found/);
    assert.throws(
      () => confirmRuntime(f.event({ ...input, expectedBasisHash: "a".repeat(64) })),
      /stale/,
    );
    assert.equal(f.tables[f.table].length, 0);
    const result = confirmRuntime(f.event(input));
    assert.equal(result.status, 201);
    assert.equal(result.value.status, "active");
    assert.equal(result.value.executionEnabled, true);
    assert.equal(result.value.completionEnabled, true);
    assert.equal(result.value.offlineSyncAuthority, "unverified");
    assert.equal(access(f.db, "program1", "owner1").enabled, true);
    assert.equal(previewRuntime(f.event()).value.status, "active");
    assert.equal(confirmRuntime(f.event(input)).value.replayed, true);
    assert.equal(f.tables[f.table].length, 1);
    assert.equal(f.tables[f.receipts].length, 1);
    assert.equal(f.tables[f.selections].length, 1);
  } finally {
    delete global.__hooks;
  }
});

test("composed sessions display an explicit period only when every sealed member agrees", () => {
  const { published } = completedFixture(true);
  const withPeriods = (values) => ({
    ...published,
    members: published.members.map((member, index) => ({
      ...member,
      prescriptionSnapshot: {
        ...member.prescriptionSnapshot,
        ...(values[index] === undefined ? {} : { trainingPeriod: values[index] }),
      },
    })),
  });
  assert.equal(project(withPeriods(["am", "am"])).prescription.trainingPeriod, "am");
  assert.equal(project(withPeriods(["midday", "midday"])).prescription.trainingPeriod, "midday");
  assert.equal(project(withPeriods(["midday", "pm"])).prescription.trainingPeriod, undefined);
  assert.equal(project(withPeriods(["am", "pm"])).prescription.trainingPeriod, undefined);
  assert.equal(project(withPeriods(["am", undefined])).prescription.trainingPeriod, undefined);
});

test("reordered successor has matching membership and fingerprint and reads back", () => {
  const f = completedFixture(true);
  f.tables.paideuo_v2_download_authority = [];
  const selection = nativeRead.read(f.db, "program1", "owner1");
  const commands = [
    {
      commandId: "reorder",
      scope: "occurrence",
      kind: "move",
      contributionIdentity: "strength-2",
      toLocalDate: "2026-12-31",
    },
  ];
  const input = {
    commands,
    expectedPublicationVersion: 1,
    expectedAuthorityBasis: selection.basis.basisHash,
  };
  const assessed = assessSuccessorRevision(
    f.db,
    "program1",
    "owner1",
    input,
    "2026-12-30",
    () => [],
  );
  assert.equal(assessed.ready, true, JSON.stringify(assessed.conflicts));
  const random = global.$security.randomStringWithAlphabet;
  global.$security.randomStringWithAlphabet = () => "reorderreceipt";
  try {
    assert.equal(
      commitSuccessorRevision(
        f.event({
          ...input,
          operationId: "reorder-publish",
          previewId: assessed.previewId,
          previewHash: assessed.previewHash,
        }),
        "2026-12-30",
        () => [],
      ).status,
      201,
    );
    const current = nativeRead.read(f.db, "program1", "owner1");
    assert.equal(current.authorityVersion, 2);
    assert.deepEqual(
      current.plan.items.map((item) => item.executionId),
      ["execution2", "execution1"],
    );
    assert.equal(current.completed.size, 1);
    const moved = nativeRead
      .sessions(current, "Program")
      .find((s) => s.id === "v2-runtime:execution2");
    assert.equal(moved.scheduledDate, "2026-12-31");
    assert.equal(
      moved.originalDate,
      selection.plan.items.find((i) => i.executionId === "execution2").plannedLocalDate,
    );
    assert.equal(moved.manuallyMoved, true);
  } finally {
    global.$security.randomStringWithAlphabet = random;
  }
});

test("empty successor is rejected before commit and leaves authority unchanged", () => {
  const f = activationSetup(true);
  assert.equal(confirm(f.event(f.input())).status, 201);
  f.tables.paideuo_v2_download_authority = [];
  const selection = nativeRead.read(f.db, "program1", "owner1");
  const commands = ["strength-1", "strength-2"].map((contributionIdentity, i) => ({
    commandId: "skip-" + i,
    scope: "occurrence",
    kind: "skip",
    contributionIdentity,
  }));
  const input = {
    commands,
    expectedPublicationVersion: 1,
    expectedAuthorityBasis: selection.basis.basisHash,
  };
  const preview = assessSuccessorRevision(
    f.db,
    "program1",
    "owner1",
    input,
    "2026-12-30",
    () => [],
  );
  assert.equal(preview.ready, false);
  assert.ok(preview.conflicts.some((item) => item.code === "empty_successor_publication"));
  assert.throws(
    () =>
      commitSuccessorRevision(
        f.event({
          ...input,
          operationId: "empty-publish",
          previewId: preview.previewId,
          previewHash: preview.previewHash,
        }),
        "2026-12-30",
        () => [],
      ),
    /conflicted/,
  );
  assert.equal(nativeRead.read(f.db, "program1", "owner1").authorityVersion, 1);
});

test("composed contribution placement requires explicit occurrence scope and previews every member", () => {
  const f = completedFixture(true);
  f.tables.paideuo_v2_download_authority = [];
  const selection = nativeRead.read(f.db, "program1", "owner1");
  const base = { expectedPublicationVersion: 1, expectedAuthorityBasis: selection.basis.basisHash };
  for (const kind of ["skip", "move", "postpone"]) {
    const command = {
      commandId: "placement-" + kind,
      scope: "contribution",
      kind,
      contributionIdentity: "strength-2",
      ...(kind === "move" ? { toLocalDate: "2027-01-05" } : {}),
      ...(kind === "postpone" ? { postponeDays: 1 } : {}),
    };
    const rejected = assessSuccessorRevision(
      f.db,
      "program1",
      "owner1",
      { ...base, commands: [command] },
      "2027-01-01",
      () => [],
    );
    assert.equal(rejected.ready, false);
    assert.ok(
      rejected.conflicts.some(
        (item) => item.code === "sealed_composition_requires_occurrence_scope",
      ),
    );
    assert.equal(rejected.candidateItems.length, 2);
    const checked = [];
    const preview = assessSuccessorRevision(
      f.db,
      "program1",
      "owner1",
      { ...base, commands: [{ ...command, scope: "occurrence" }] },
      "2027-01-01",
      (_db, _program, _owner, cmd) => {
        checked.push(cmd.contributionIdentity);
        return [];
      },
    );
    assert.equal(preview.ready, true, JSON.stringify(preview.conflicts));
    assert.deepEqual(preview.changes.map((item) => item.identity).sort(), [
      "climb-2",
      "strength-2",
    ]);
    assert.deepEqual(checked.sort(), ["climb-2", "strength-2"]);
  }
});

test("explicit non-host contribution skip and move preserve the unrelated sealed host", () => {
  for (const kind of ["skip", "move"]) {
    const f = completedFixture(true, { explicitHost: true });
    f.tables.paideuo_v2_download_authority = [];
    const selection = nativeRead.read(f.db, "program1", "owner1");
    const original = selection.plan.items.find((item) => item.executionId === "execution2");
    const commands = [
      {
        commandId: "revision:member-" + kind,
        kind,
        scope: "contribution",
        contributionIdentity: "strength-2",
        ...(kind === "move" ? { toLocalDate: "2027-01-05" } : {}),
      },
    ];
    const input = {
      commands,
      expectedPublicationVersion: 1,
      expectedAuthorityBasis: selection.basis.basisHash,
    };
    const assess = () =>
      assessSuccessorRevision(f.db, "program1", "owner1", input, "2027-01-01", () => []);
    const preview = assess();
    assert.equal(preview.ready, true, JSON.stringify(preview.conflicts));
    assert.equal(preview.changes.length, 1);
    assert.deepEqual(preview.changed.get("execution2").members, [original.members[0]]);
    if (kind === "move") {
      const detached = [...preview.additions.values()][0];
      assert.deepEqual(detached.members, [original.members[1]]);
      assert.equal(detached.hostIdentity, "strength-2");
      assert.equal(detached.plannedLocalDate, "2027-01-05");
    }
    const previousRandom = global.$security.randomStringWithAlphabet;
    global.$security.randomStringWithAlphabet = () => "memberreceipt";
    try {
      const committed = commitSuccessorRevision(
        f.event({
          ...input,
          operationId: "commit-member-" + kind,
          previewId: preview.previewId,
          previewHash: preview.previewHash,
        }),
        "2027-01-01",
        () => [],
      );
      assert.equal(committed.status, 201);
      const current = nativeRead.read(f.db, "program1", "owner1");
      assert.equal(current.completed.size, 1);
      assert.deepEqual(current.plan.items.find((e) => e.executionId === "execution2").members, [
        original.members[0],
      ]);
      assert.equal(
        current.plan.items
          .flatMap((e) => e.members)
          .filter((m) => m.contributionIdentity === "strength-2").length,
        kind === "move" ? 1 : 0,
      );
      assert.deepEqual(
        current.initialPlan.items.find((e) => e.executionId === "execution2"),
        original,
      );
    } finally {
      global.$security.randomStringWithAlphabet = previousRandom;
    }
  }
});

test("existing independent same-day workouts do not block unrelated successor replacement", () => {
  const f = completedFixture(true, { explicitHost: true, sameDate: true });
  f.tables.paideuo_v2_download_authority = [];
  f.tables.paideuo_session_templates = [
    f.record("source", {
      owner: "owner1",
      name: "Revised",
      session_type: "strength",
      optional: false,
      required_measurements: [],
      components: [
        {
          key: "template-component",
          name: "Press",
          instructions: "",
          classification: "strength",
          durationMin: 15,
          targets: { sets: 3, reps: "8" },
        },
      ],
      updated: "2027-01-01",
    }),
  ];
  const selection = nativeRead.read(f.db, "program1", "owner1");
  const command = {
    commandId: "revision:source-batch",
    scope: "source-prescription",
    kind: "edit-source",
    sourcePrescriptionId: "source",
    futureOccurrenceIds: ["climb-2", "strength-2"],
  };
  const preview = assessSuccessorRevision(
    f.db,
    "program1",
    "owner1",
    {
      commands: [command],
      expectedPublicationVersion: 1,
      expectedAuthorityBasis: selection.basis.basisHash,
    },
    "2027-01-01",
    () => [],
  );
  assert.equal(preview.ready, true, JSON.stringify(preview.conflicts));
  assert.equal(preview.additions.size, 1);
  assert.equal(preview.changes.length, 2);
  const replacement = [...preview.additions.values()][0];
  assert.equal(replacement.members.length, 2);
  assert.equal(new Set(replacement.members.map((m) => m.contributionIdentity)).size, 2);
  assert.deepEqual(
    preview.changes.map((c) => c.after.successorContributionIdentity),
    replacement.members.map((m) => m.contributionIdentity),
  );
  assert.equal(replacement.hostIdentity, replacement.members[0].contributionIdentity);
  assert.equal(preview.candidateItems.filter((e) => e.plannedLocalDate === "2027-01-01").length, 2);
  const previousRandom = global.$security.randomStringWithAlphabet;
  global.$security.randomStringWithAlphabet = () => "batchreceipt";
  try {
    const committed = commitSuccessorRevision(
      f.event({
        commands: [command],
        expectedPublicationVersion: 1,
        expectedAuthorityBasis: selection.basis.basisHash,
        operationId: "commit-source-batch",
        previewId: preview.previewId,
        previewHash: preview.previewHash,
      }),
      "2027-01-01",
      () => [],
    );
    assert.equal(committed.status, 201);
    const current = nativeRead.read(f.db, "program1", "owner1");
    assert.equal(current.plan.items.length, 2);
    assert.equal(current.completed.size, 1);
    assert.deepEqual(
      current.plan.items.find((item) => item.executionId !== "execution1").members,
      replacement.members,
    );
    assert.deepEqual(current.initialPlan, selection.initialPlan);
    assert.equal(listSuccessorRevisions(f.event()).value[0].changeCount, 2);
  } finally {
    global.$security.randomStringWithAlphabet = previousRandom;
  }
});

test("successor scheduling projects current sealed dates and replacement lineage without mutating the original graph", () => {
  const { effectiveProjection } = require("./program-model-v2-revision-publication.cjs");
  const old = {
    identity: "original",
    trackKey: "track",
    sourceRuleKey: "rule",
    recurrenceOrdinal: 1,
    prescriptionVersion: 1,
    plannedLocalDate: "2027-01-01",
    originalLocalDate: "2027-01-01",
    prescriptionSnapshot: { title: "Old" },
  };
  const graph = { prescriptionContributions: [old] };
  const selection = {
    basis: { basisHash: "basis" },
    completed: new Map(),
    plan: {
      items: [
        {
          executionId: "new-workout",
          revision: 2,
          plannedLocalDate: "2027-01-03",
          members: [
            {
              ...old,
              contributionIdentity: "revision-contribution:new",
              prescriptionVersion: 2,
              prescriptionSnapshot: { title: "New" },
            },
          ],
        },
      ],
    },
  };
  const historical = {
    evidence: [{ identity: "original", state: "draft" }],
    hostBindings: [],
    versionRows: [],
  };
  const before = serialize(graph);
  const current = effectiveProjection(graph, historical, selection);
  assert.equal(serialize(graph), before);
  assert.deepEqual(
    current.projection.prescriptionContributions.map((c) => [
      c.identity,
      c.plannedLocalDate,
      c.prescriptionSnapshot.title,
    ]),
    [["revision-contribution:new", "2027-01-03", "New"]],
  );
  assert.deepEqual(current.historical.evidence, [
    { identity: "revision-contribution:new", state: "planned" },
  ]);
  selection.plan.items[0].members[0].sourceRuleKey = "foreign";
  assert.throws(() => effectiveProjection(graph, historical, selection), /reconciliation/);
});

test("explicit lifecycle survives sealed receipt verification without inferring legacy participation", () => {
  const f = completedFixture(true);
  const legacy = nativeRead.sessions(nativeRead.read(f.db, "program1", "owner1"), "Native")[0];
  assert.equal(legacy.componentExecutions, undefined);
  assert.equal(legacy.componentResults.length, 2);
  const resolvedAt = Date.parse(f.attempt.finishedAt) + 1000;
  // Both members use the same snapshot-local component key; their outcomes
  // must remain independently attributed even when one has measured actuals.
  const byMember = new Map(f.attempt.componentResults.map((c) => [c.componentKey, c]));
  const [first, second] = [...f.published.members].sort((a, b) => a.order - b.order);
  const a = byMember.get(first.componentKey);
  const b = byMember.get(second.componentKey);
  a.result.components[0].execution = { status: "modified", resolvedAt, reason: "Less load" };
  b.result.components[0].status = "skipped";
  b.result.components[0].execution = { status: "unresolved", resolvedAt: null };
  for (const c of [a, b]) c.resultHash = f.digest(c.result);
  f.fields.request_hash = f.digest(f.attempt);
  f.fields.acknowledgement = acknowledgement(f.attempt, "result1", "accepted");
  const selected = nativeRead.read(f.db, "program1", "owner1");
  const [session, planned] = nativeRead.sessions(selected, "Native");
  assert.deepEqual(session.componentExecutions, [
    { componentKey: "v2-component:0", status: "modified", resolvedAt, reason: "Less load" },
    { componentKey: "v2-component:1", status: "unresolved", resolvedAt: null },
  ]);
  assert.deepEqual(session.componentResults, legacy.componentResults);
  assert.equal(planned.componentExecutions, undefined);
  const completeness = require("./measurement-completeness.cjs").evaluateCompleteness;
  assert.deepEqual(completeness(session), completeness(legacy));
  // A status change is protected by the same sealed member hash and receipt.
  a.result.components[0].execution.reason = "Tampered";
  assert.throws(() => nativeRead.read(f.db, "program1", "owner1"), /reconciliation/);
});

test("explicit lifecycle submission is atomic, replayable and rejects changed retry evidence", () => {
  const f = completedFixture(true);
  f.tables.paideuo_v2_execution_results.pop();
  const find = f.db.findRecordsByFilter;
  f.db.findRecordsByFilter = (table, filter, sort, limit, offset, params) =>
    table === "paideuo_v2_execution_reservations" && params.executionId
      ? find(table, filter, sort, limit, offset, {
          ...params,
          id: params.executionId,
          executionId: undefined,
        })
      : find(table, filter, sort, limit, offset, params);
  const resolvedAt = Date.parse(f.attempt.finishedAt);
  for (const c of f.attempt.componentResults) {
    c.result.components[0].execution = { status: "completed_as_prescribed", resolvedAt };
    c.resultHash = f.digest(c.result);
  }
  global.__hooks = __dirname;
  global.$security.randomStringWithAlphabet = () => "receipt120test1";
  try {
    const { submit } = require("./program-model-v2-execution-results.cjs");
    const request = (body) => ({
      ...f.event(body),
      request: { pathValue: (key) => (key === "programId" ? "program1" : f.published.executionId) },
    });
    const malformed = structuredClone(f.attempt);
    delete malformed.componentResults[0].result.components[0].execution;
    malformed.componentResults[0].resultHash = f.digest(malformed.componentResults[0].result);
    assert.throws(() => submit(request(malformed)), { status: 409 });
    assert.equal(f.tables.paideuo_v2_execution_results.length, 0);
    const accepted = submit(request(f.attempt));
    assert.equal(accepted.status, 201);
    assert.equal(f.tables.paideuo_v2_execution_results.length, 1);
    const replay = submit(request(f.attempt));
    assert.equal(replay.status, 200);
    assert.equal(replay.value.status, "replayed");
    assert.equal(replay.value.receiptId, accepted.value.receiptId);
    const changed = structuredClone(f.attempt);
    changed.componentResults[0].result.components[0].execution = {
      status: "modified",
      resolvedAt,
      reason: "Different outcome",
    };
    changed.componentResults[0].resultHash = f.digest(changed.componentResults[0].result);
    assert.throws(() => submit(request(changed)), { status: 409 });
    assert.equal(f.tables.paideuo_v2_execution_results.length, 1);
    assert.equal(
      nativeRead.read(f.db, "program1", "owner1").completed.get(f.published.executionId)
        .componentResults[0].result.components[0].execution.status,
      "completed_as_prescribed",
    );
  } finally {
    delete global.__hooks;
  }
});
