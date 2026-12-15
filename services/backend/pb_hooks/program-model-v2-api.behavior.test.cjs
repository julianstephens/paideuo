/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");

global.__hooks = __dirname;
global.$security = { sha256: (s) => createHash("sha256").update(s).digest("hex") };
global.BadRequestError = class BadRequestError extends Error { constructor(message) { super(message); this.status = 400; } };
global.NotFoundError = class NotFoundError extends Error { constructor(message) { super(message); this.status = 404; } };
global.ApiError = class ApiError extends Error { constructor(status, message) { super(message); this.status = status; } };

let nextId = 0;
global.Record = class Record {
  constructor(collection, values) {
    this.collection = collection.name;
    this.values = { ...values };
    this.id = String(++nextId).padStart(15, "0");
  }
  get(key) { return this.values[key]; }
  getString(key) {
    const v = this.values[key];
    return v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  }
  getInt(key) { return Number(this.values[key] ?? 0); }
  set(key, value) { this.values[key] = value; }
};

const { read, draft, preview } = require("./program-model-v2.cjs");
const { create:createAnchor, read:readAnchor }=require("./program-model-v2-anchor.cjs");

const makeApp = () => {
  const tables = new Map();
  const operations = [];
  const getTable = (name) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };
  const app = {
    tables, operations,
    findCollectionByNameOrId: (name) => ({ name }),
    findRecordsByFilter: (table, _filter, _sort, _limit, _offset, params = {}) =>
      getTable(table).filter((record) => {
        if (params.programId && table === "paideuo_programs" && record.id !== params.programId) return false;
        if (params.programId && table !== "paideuo_programs" && record.get("program") !== params.programId) return false;
        if (params.owner && record.get("owner") !== params.owner) return false;
        if (params.compositionId && record.get("composition") !== params.compositionId) return false;
        return true;
      }),
    save: (record) => {
      const table = getTable(record.collection);
      if (!table.includes(record)) table.push(record);
      operations.push({ table: record.collection, id: record.id });
    },
    runInTransaction: (fn) => fn(app),
  };
  return app;
};
const programId = "program12345678";
const makeEvent = (app, user = "owner123456789", model = null, operationId = "draft-one") => ({
  app, auth: { id: user },
  request: { pathValue: () => programId },
  requestInfo: () => ({ body: { operationId, model } }),
  json: (status, data) => ({ status, data }),
});
const graph = () => ({
  modelVersion: 2, programKey: programId, timezone: "America/New_York",
  cycles: [{ key: "nine-day", kind: "micro", durationDays: 9, position: 1 }],
  instances: [{ key: "nine-day-1", cycleKey: "nine-day", ordinal: 1,
    startRelativeDay: 1, endRelativeDayExclusive: 10 }],
  relativeDays: [
    { cycleKey: "nine-day", dayIndex: 3, kind: "rest", protectedRest: true },
    { cycleKey: "nine-day", dayIndex: 6, kind: "training",
      prescriptions: [{ key: "climbing", type: "workout" },
        { key: "strength", type: "workout" }] },
  ],
  tracks: [
    { key: "primary", temporalBasis: "cycle_relative", scopeCycleKey: "nine-day",
      recurrence: { kind: "each_cycle_instance", dayIndices: [1, 2, 4, 6, 8] } },
    { key: "sat", temporalBasis: "calendar_relative",
      recurrence: { kind: "weekly", weekdays: [6] },
      compositionRule: { kind: "attach_to_explicit_host" } },
  ],
  contributions: [{ trackKey: "primary", ruleKey: "climb", ordinal: 1,
    cycleInstanceKey: "nine-day-1", relativeDayIndex: 6, prescriptionVersion: 1,
    prescriptionSnapshot: { title: "Primary climbing" } }],
});
const setup = () => {
  const app = makeApp();
  const p = new Record({ name: "paideuo_programs" },
    { owner: "owner123456789", status: "active" });
  p.id = programId;
  app.save(p);
  const original = new Record({ name: "paideuo_scheduled_sessions" },
    { scheduled_date: "2026-12-07", status: "completed" });
  app.save(original);
  return { app, original };
};

test("initial V2 draft persists a nine-day cycle, protected rest, two prescriptions and independent tracks", () => {
  const { app, original } = setup();
  const input = graph();
  const created = draft(makeEvent(app, undefined, input));
  assert.equal(created.status, 201);
  assert.deepEqual(created.data.counts, {
    cycles: 1, instances: 1, days: 2, tracks: 2, contributions: 1,
  });
  const loaded = read(makeEvent(app));
  assert.equal(loaded.status, 200);
  assert.equal(loaded.data.cycles[0].duration_days, 9);
  assert.equal(loaded.data.tracks.length, 2);
  assert.equal(loaded.data.relative_days.find(d => d.day_index === 6).prescriptions.length, 2);
  assert.equal(loaded.data.relative_days.find(d => d.day_index === 3).protected_rest, true);
  assert.ok(loaded.data.relative_days.every(d => d.program === programId),
    "relative days must be program-scoped for authorized reads");
  assert.deepEqual(loaded.data.contributions[0].prescription_snapshot, { title: "Primary climbing" });
  assert.equal(loaded.data.revisions.length, 1);
  assert.equal(app.tables.get("paideuo_scheduled_sessions")[0], original);
  assert.equal(original.get("status"), "completed");
});

test("duplicate operation is idempotent; mismatched replay and non-revision edits conflict", () => {
  const { app } = setup();
  const input = graph();
  const original = draft(makeEvent(app, undefined, input, "same"));
  const count = app.operations.length;
  const replay = draft(makeEvent(app, undefined, input, "same"));
  assert.equal(replay.status, 200);
  assert.equal(replay.data.replayed, true);
  assert.equal(app.operations.length, count);
  const changed = graph(); changed.cycles[0].durationDays = 10;
  changed.instances[0].endRelativeDayExclusive = 11;
  assert.throws(() => draft(makeEvent(app, undefined, changed, "same")),
    e => e.status === 409);
  assert.throws(() => draft(makeEvent(app, undefined, graph(), "different")),
    e => e.status === 409);
  assert.equal(original.data.operationId, "same");
});

test("cross-owner read/write is rejected without V2 record leakage", () => {
  const { app } = setup();
  draft(makeEvent(app, undefined, graph()));
  assert.throws(() => read(makeEvent(app, "otherowner12345")),
    e => e.status === 404);
  assert.throws(() => draft(makeEvent(app, "otherowner12345", graph(), "evil")),
    e => e.status === 404);
  assert.equal(app.tables.get("paideuo_v2_revisions").length, 1);
});

test("invalid graph is rejected before entering a transaction", () => {
  const { app } = setup();
  const bad = graph();
  bad.relativeDays[0].prescriptions = [{ key: "bad", type: "workout" }];
  assert.throws(() => draft(makeEvent(app, undefined, bad)),
    e => e.status === 400 && /protected rest/.test(e.message));
  assert.equal(app.tables.has("paideuo_v2_cycles"), false);
});

test("program key and lifecycle are enforced", () => {
  const { app } = setup();
  const invalid = graph(); invalid.programKey = "another-program";
  assert.throws(() => draft(makeEvent(app, undefined, invalid)),
    e => e.status === 400);
  const program = app.tables.get("paideuo_programs")[0];
  program.set("status", "archived");
  assert.throws(() => draft(makeEvent(app, undefined, graph())),
    e => e.status === 400);
});

test("read-only V2 preview hydrates owned records and leaves completed sessions intact", () => {
  const { app, original } = setup();
  draft(makeEvent(app, undefined, graph()));
  const before = app.operations.length;
  const event = makeEvent(app);
  event.requestInfo = () => ({ body: { program: {
    startLocalDate: "2027-01-01", endLocalDate: "2027-01-09",
    timezone: "America/New_York",
  } } });
  const result = preview(event);
  assert.equal(result.status, 200);
  assert.equal(result.data.draft, true);
  assert.equal(result.data.occurrences.filter(x => x.trackKey === "primary").length, 5);
  assert.deepEqual(result.data.occurrences.filter(x => x.trackKey === "sat")
    .map(x => x.plannedLocalDate), ["2027-01-02", "2027-01-09"]);
  assert.equal(app.operations.length, before);
  assert.equal(app.tables.get("paideuo_scheduled_sessions")[0], original);
  assert.equal(original.get("status"), "completed");
  assert.throws(() => preview({ ...event, auth: { id: "otherowner12345" } }),
    e => e.status === 404);
});

test("cycle policy and explicit track fixed override survive draft persistence", () => {
  const { app } = setup();
  const model = graph();
  model.cycles[0].schedulingPolicy = "sequential";
  model.tracks[1].schedulingPolicy = "fixed";
  draft(makeEvent(app, undefined, model));
  const source = read(makeEvent(app)).data;
  assert.deepEqual(source.cycles[0].policy_overrides, { schedulingPolicy: "sequential" });
  assert.deepEqual(source.tracks.find(t => t.track_key === "sat").policy_overrides,
    { schedulingPolicy: "fixed" });
  assert.deepEqual(source.tracks.find(t => t.track_key === "primary").policy_overrides, {});
  const { hydrateV2Graph } = require("./program-model-v2-hydrate.cjs");
  const restored = hydrateV2Graph(source, programId);
  assert.equal(restored.cycles[0].schedulingPolicy, "sequential");
  assert.equal(restored.tracks.find(t => t.key === "primary").schedulingPolicy, undefined);
  assert.equal(restored.tracks.find(t => t.key === "sat").schedulingPolicy, "fixed");
});

test("persisted hybrid windows return alternatives and respect protected rest", () => {
  const { app, original } = setup();
  const model = graph();
  model.tracks[0].schedulingPolicy = "hybrid";
  model.tracks[0].constraints = {
    hybridWindow: { earliestOffsetDays: -1, latestOffsetDays: 1 },
  };
  draft(makeEvent(app, undefined, model));
  const stored = read(makeEvent(app)).data;
  assert.deepEqual(stored.tracks.find(t => t.track_key === "primary")
    .policy_overrides.constraints, model.tracks[0].constraints);
  const count = app.operations.length;
  const event = makeEvent(app);
  event.requestInfo = () => ({ body: { program: {
    startLocalDate: "2027-01-01", endLocalDate: "2027-01-09",
    timezone: "America/New_York",
  } } });
  const result = preview(event);
  assert.equal(result.status, 200);
  const day2 = result.data.occurrences.find(x => x.trackKey === "primary" &&
    x.relativeDayIndex === 2);
  assert.deepEqual(result.data.alternatives[day2.identity],
    ["2027-01-01","2027-01-02"]);
  assert.equal(result.data.occurrences.find(x => x.identity === day2.identity)
    .plannedLocalDate, "2027-01-02");
  assert.equal(app.operations.length, count);
  assert.equal(app.tables.get("paideuo_scheduled_sessions")[0], original);
});

test("read-only draft preview attributes two prescriptions to one cycle day", () => {
  const { app, original } = setup();
  const model=graph();
  model.tracks[0].prescriptionRules=[
    {key:"climb",version:1,when:{dayIndex:6},snapshot:{title:"Primary climbing"}},
    {key:"supplement",version:1,when:{dayIndex:6},snapshot:{title:"Supplement"}},
  ];
  draft(makeEvent(app,undefined,model));
  const writes=app.operations.length;
  const event=makeEvent(app);
  event.requestInfo=()=>({body:{program:{
    startLocalDate:"2027-01-01",endLocalDate:"2027-01-09",timezone:"America/New_York",
  }}});
  const response=preview(event);
  assert.equal(response.status,200);
  const attributed=response.data.prescriptionContributions.filter(c=>
    c.relativeDayIndex===6 && c.trackKey==="primary");
  assert.deepEqual(attributed.map(c=>c.sourceRuleKey),["climb","supplement"]);
  assert.equal(attributed[0].prescriptionSnapshot.title,"Primary climbing");
  assert.equal(attributed[0].persistedContributionId!=null,true);
  assert.equal(app.operations.length,writes);
  assert.equal(app.tables.get("paideuo_scheduled_sessions")[0],original);
});

test("relative-day bindings persist across mock API round-trip and preview deterministically",()=>{
  const {app,original}=setup();
  const model=graph();
  const day=model.relativeDays.find(d=>d.dayIndex===6);
  day.prescriptions[0].binding={trackKey:"primary",ruleKey:"climb"};
  day.prescriptions[1].binding={trackKey:"primary",ruleKey:"strength"};
  model.tracks[0].prescriptionRules=[
    {key:"climb",version:1,when:{dayIndex:6},snapshot:{title:"Primary climbing"}},
    {key:"strength",version:1,when:{dayIndex:6},snapshot:{title:"Strength"}},
  ];
  draft(makeEvent(app,undefined,model));
  const stored=read(makeEvent(app)).data;
  assert.deepEqual(stored.relative_days.find(d=>d.day_index===6).prescriptions,
    day.prescriptions);
  const initial=app.operations.length;
  const event=makeEvent(app);
  event.requestInfo=()=>({body:{program:{
    startLocalDate:"2027-01-01",endLocalDate:"2027-01-09",
    timezone:"America/New_York",
  }}});
  const result=preview(event);
  assert.equal(result.status,200);
  assert.deepEqual(result.data.relativeDayBindings.map(b=>b.contributionIdentity),
    ["primary:climb:1","primary:strength:1"]);
  assert.ok(!result.data.conflicts.some(c=>c.code.startsWith("unbound_relative_day") ||
    c.code.startsWith("missing_bound_contribution")));
  assert.equal(preview(event).data.revisionHash,result.data.revisionHash);
  assert.equal(app.operations.length,initial);
  assert.equal(app.tables.get("paideuo_scheduled_sessions")[0],original);
});
test("unbound V2 relative-day drafts report hard conflicts rather than guessing ownership",()=>{
  const {app}=setup();const model=graph();
  draft(makeEvent(app,undefined,model));
  const event=makeEvent(app);
  event.requestInfo=()=>({body:{program:{
    startLocalDate:"2027-01-01",endLocalDate:"2027-01-09",
    timezone:"America/New_York",
  }}});
  const result=preview(event);
  assert.equal(result.data.conflicts.filter(c=>
    c.code==="unbound_relative_day_prescription").length,2);
  assert.deepEqual(result.data.relativeDayBindings,[]);
});
test("cross-track or wrong-day relative prescription bindings fail before writes",()=>{
  const {app}=setup();const model=graph();
  model.relativeDays[1].prescriptions[0].binding={
    trackKey:"sat",ruleKey:"climb",
  };
  assert.throws(()=>draft(makeEvent(app,undefined,model)),
    e=>e.status===400 && /cycle-relative track scoped/.test(e.message));
  assert.equal(app.tables.has("paideuo_v2_cycles"),false);
});

test("authoritative anchor is owner-scoped, immutable, and idempotent",()=>{
  const {app,original}=setup();
  assert.throws(()=>createAnchor(makeEvent(app)),e=>e.status===400);
  draft(makeEvent(app,undefined,graph()));
  const event=makeEvent(app);
  event.requestInfo=()=>({body:{
    operationId:"anchor-first",startLocalDate:"2027-01-01",
    endLocalDate:"2027-01-09",timezone:"America/New_York",
  }});
  const created=createAnchor(event);
  assert.equal(created.status,201);
  assert.equal(created.data.revision,1);
  assert.equal(readAnchor(event).data.startLocalDate,"2027-01-01");
  const writes=app.operations.length;
  assert.equal(createAnchor(event).data.replayed,true);
  assert.equal(app.operations.length,writes);
  assert.throws(()=>createAnchor({...event,auth:{id:"another-owner"}}),e=>e.status===404);
  assert.throws(()=>readAnchor({...event,auth:{id:"another-owner"}}),e=>e.status===404);
  const amended={...event,requestInfo:()=>({body:{
    operationId:"anchor-second",startLocalDate:"2027-01-02",
    endLocalDate:"2027-01-10",timezone:"America/New_York",
  }})};
  assert.throws(()=>createAnchor(amended),e=>e.status===409);
  const previewEvent={...event,requestInfo:()=>({body:{}})};
  const projected=preview(previewEvent);
  assert.equal(projected.status,200);
  assert.equal(projected.data.authoritativeAnchor,true);
  assert.equal(projected.data.commitEnabled,false);
  assert.equal(projected.data.range.start,"2027-01-01");
  assert.equal(preview(previewEvent).data.revisionHash,projected.data.revisionHash);
  const spoof={...event,requestInfo:()=>({body:{program:{
    startLocalDate:"2027-01-02",endLocalDate:"2027-01-10",
    timezone:"America/New_York",
  }}})};
  assert.throws(()=>preview(spoof),e=>e.status===409);
  assert.equal(app.tables.get("paideuo_scheduled_sessions")[0],original);
});
test("schedule anchor enforces model timezone, complete cycle horizon and civil dates",()=>{
  const {app}=setup();draft(makeEvent(app,undefined,graph()));
  const request=(body)=>{
    const event=makeEvent(app);event.requestInfo=()=>({body});
    return ()=>createAnchor(event);
  };
  const good={operationId:"anchor",startLocalDate:"2027-01-01",
    endLocalDate:"2027-01-09",timezone:"America/New_York"};
  assert.throws(request({...good,timezone:"Europe/London"}),e=>e.status===400);
  assert.throws(request({...good,endLocalDate:"2027-01-07"}),e=>e.status===400);
  assert.throws(request({...good,startLocalDate:"2027-02-30"}),e=>e.status===400);
  assert.equal(app.tables.get("paideuo_v2_schedule_anchors")?.length ?? 0, 0);
  assert.equal(request(good)().status,201);
});

test("initial anchor refuses to backfill a published or composed V2 state",()=>{
  const {app}=setup();draft(makeEvent(app,undefined,graph()));
  const originalContribution=app.tables.get("paideuo_v2_contributions")[0];
  originalContribution.set("state","published");
  const event=makeEvent(app);
  event.requestInfo=()=>({body:{operationId:"anchor",startLocalDate:"2027-01-01",
    endLocalDate:"2027-01-09",timezone:"America/New_York"}});
  assert.throws(()=>createAnchor(event),e=>e.status===409 &&
    /audited anchor reconciliation/.test(e.message));
  assert.equal(app.tables.get("paideuo_v2_schedule_anchors")?.length??0,0);
});
