/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
global.__hooks = __dirname;
global.$security = { sha256: (value) => createHash("sha256").update(value).digest("hex") };
global.BadRequestError = class extends Error { constructor(message) { super(message); this.status = 400; } };
global.ApiError = class extends Error { constructor(status, message) { super(message); this.status = status; } };
global.NotFoundError = class extends Error {};
let next = 0;
global.Record = class {
  constructor(collection, values) {
    this.collection = collection.name;
    this.values = { ...values };
    this.id = String(++next).padStart(15, "0");
  }
  get(key) { return this.values[key]; }
  getString(key) {
    const value = this.get(key);
    return value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  }
  getInt(key) { return Number(this.get(key) ?? 0); }
  set(key, value) { this.values[key] = value; }
};
const { create, isNativeCreated } = require("./program-model-v2-native-create.cjs");
const input = {
  name: "Winter Capacity", objective: "Build capacity",
  startLocalDate: "2027-01-01", timezone: "America/New_York",
  microcycleDays: 9, repeatCount: 2, operationId: "00000000-0000-4000-8000-000000000001",
};
const setup = () => {
  const tables = new Map();
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };
  const app = {
    hasTable: () => true,
    findCollectionByNameOrId: (name) => ({ name }),
    findRecordsByFilter: (name, _filter, _sort, _limit, _offset, params) => table(name).filter((row) =>
      (!params.owner || row.getString("owner") === params.owner) &&
      (!params.programId || (name === "paideuo_programs" ? row.id : row.getString("program")) === params.programId) &&
      (!params.operationId || row.getString("operation_id") === params.operationId)),
    findRecordById: (name,id) => table(name).find(row=>row.id===id),
    delete(row) { tables.set(row.collection,table(row.collection).filter(r=>r!==row)); },
    save(row) {
      if (row.collection === app.failTable) throw Error("injected save failure");
      if (!table(row.collection).includes(row)) table(row.collection).push(row);
    },
    runInTransaction(fn) {
      const backup = new Map([...tables].map(([name, rows]) => [name, [...rows]]));
      const values = new Map([...tables.values()].flat().map(row=>[row,structuredClone(row.values)]));
      try { fn(app); } catch (error) {
        for (const [row,fields] of values) row.values=fields;
        tables.clear();
        for (const [name, rows] of backup) tables.set(name, rows);
        throw error;
      }
    },
  };
  const call = (body = input, owner = "owner1") => create({
    app, auth: { id: owner }, requestInfo: () => ({ body }),
    json: (status, data) => ({ status, data }),
  });
  return { app, table, call };
};
test("native creation atomically creates only a real repeated microcycle and authoritative horizon", () => {
  const f = setup(), created = f.call();
  assert.equal(created.status, 201);
  const id = created.data.id;
  assert.equal(created.data.anchor.startLocalDate, "2027-01-01");
  assert.equal(created.data.anchor.endLocalDate, "2027-01-18");
  assert.equal(created.data.anchor.revision, 1);
  assert.equal(f.table("paideuo_programs")[0].getString("status"), "draft");
  assert.equal(f.table("paideuo_v2_cycles")[0].getInt("duration_days"), 9);
  assert.deepEqual(f.table("paideuo_v2_cycle_instances").map(row => [
    row.getInt("start_relative_day"), row.getInt("end_relative_day_exclusive"),
  ]), [[1, 10], [10, 19]]);
  for (const name of ["paideuo_v2_tracks", "paideuo_v2_relative_days", "paideuo_v2_contributions",
    "paideuo_program_schedules", "paideuo_scheduled_sessions", "paideuo_v2_published_executions",
    "paideuo_v2_native_authority", "paideuo_v2_execution_results"])
    assert.equal(f.table(name).length, 0, name);
  assert.equal(isNativeCreated(f.app, id, "owner1"), true);
  assert.equal(isNativeCreated(f.app, id, "owner2"), false);
});
test("identical retry returns original ID, changed request conflicts, and owners are independent", () => {
  const f = setup(), first = f.call();
  const replay = f.call();
  assert.equal(replay.status, 200);
  assert.equal(replay.data.id, first.data.id);
  assert.equal(replay.data.replayed, true);
  assert.equal(f.table("paideuo_programs").length, 1);
  assert.throws(() => f.call({ ...input, objective: "different" }), { status: 409 });
  assert.throws(() => f.call({ ...input, name: " winter capacity ", operationId: "00000000-0000-4000-8000-000000000002" }), { status: 400 });
  assert.notEqual(f.call(input, "owner2").data.id, first.data.id);
  assert.equal(f.table("paideuo_programs").length, 2);
});
test("invalid civil dates, timezone, horizon, metadata or operation identity leave no records", () => {
  const f = setup();
  for (const patch of [
    { name: " " }, { startLocalDate: "2027-02-29" }, { timezone: "Invalid/Timezone" },
    { timezone: "Local" }, { microcycleDays: 0 }, { repeatCount: 520, microcycleDays: 365 },
    { operationId: "bad" }, { owner: "owner2" }, { startLocalDate: "9999-12-31" },
  ]) assert.throws(() => f.call({ ...input, ...patch }), { status: 400 });
  assert.equal(f.table("paideuo_programs").length, 0);
});
test("anchor write or source write failure rolls back the entire native program", () => {
  for (const name of ["paideuo_v2_cycle_instances", "paideuo_v2_schedule_anchors"]) {
    const f = setup();
    f.app.failTable = name;
    assert.throws(() => f.call(), /injected save failure/);
    for (const table of ["paideuo_programs", "paideuo_v2_cycles", "paideuo_v2_cycle_instances", "paideuo_v2_revisions", "paideuo_v2_schedule_anchors"])
      assert.equal(f.table(table).length, 0);
    f.app.failTable = "";
    assert.equal(f.call().status, 201);
  }
});
test("native creation never treats a malformed or changed receipt as a fresh request", () => {
  const f = setup(), first = f.call();
  f.table("paideuo_v2_revisions")[0].set("request_hash", "corrupt");
  assert.throws(() => f.call(), { status: 409 });
  assert.equal(f.table("paideuo_programs").length, 1);
  assert.equal(isNativeCreated(f.app, first.data.id, "owner1"), true);
});

test("V1-only schema repair remains writable but partial V2 schemas fail closed", () => {
  const f = setup();
  f.app.hasTable = () => false;
  f.app.findRecordsByFilter = () => { throw Error("missing table must not be queried"); };
  assert.equal(isNativeCreated(f.app, "legacy", "owner1"), false);
  f.app.hasTable = (name) => name === "paideuo_v2_revisions";
  assert.throws(() => isNativeCreated(f.app, "legacy", "owner1"), { status: 409 });
  f.app.hasTable = (name) => name === "paideuo_v2_schedule_anchors";
  assert.throws(() => isNativeCreated(f.app, "legacy", "owner1"), { status: 409 });
  f.app.hasTable = () => true;
  assert.throws(() => isNativeCreated(f.app, "legacy", "owner1"), /missing table/);
});

const hierarchy=require("./program-model-v2-cycle-structure.cjs");
const {snapshot}=require("./program-model-v2.cjs");
const {audit}=require("./program-model-v2-revision-export.cjs");
const hierarchyEvent=(f,id,body,owner="owner1")=>({app:f.app,auth:{id:owner},
  request:{pathValue:()=>id},requestInfo:()=>({body}),json:(status,data)=>({status,data})});
const hierarchyCommand={mesocycleKey:"capacity",macrocycleKey:"season"};
test("native hierarchy preview and atomic confirmation preserve existing identities and anchor",()=>{
  const f=setup(),id=f.call().data.id,initial=snapshot(f.app,id,"owner1");
  const preview=hierarchy.preview(hierarchyEvent(f,id,hierarchyCommand)).data;
  assert.equal(preview.durationDays,18);
  assert.deepEqual(snapshot(f.app,id,"owner1"),initial);
  const request={...hierarchyCommand,previewHash:preview.previewHash,operationId:"hierarchy:00000000-0000-4000-8000-000000000001"};
  assert.throws(()=>hierarchy.confirm(hierarchyEvent(f,id,{...request,previewHash:"0".repeat(64)})),{status:409});
  assert.throws(()=>hierarchy.preview(hierarchyEvent(f,id,hierarchyCommand,"owner2")),NotFoundError);
  const confirmed=hierarchy.confirm(hierarchyEvent(f,id,request));
  assert.equal(confirmed.status,200);
  const current=snapshot(f.app,id,"owner1");
  const read=audit(current,id);
  assert.equal(read.revisionCount,2);
  assert.equal(read.model.cycles.find(c=>c.kind==="micro").parentKey,"capacity");
  assert.equal(read.model.cycles.find(c=>c.kind==="meso").parentKey,"season");
  assert.deepEqual(current.cycle_instances.filter(i=>initial.cycle_instances.some(r=>r.id===i.id))
    .map(i=>[i.id,i.start_relative_day,i.end_relative_day_exclusive]),initial.cycle_instances.map(i=>[i.id,i.start_relative_day,i.end_relative_day_exclusive]));
  assert.equal(current.cycles.find(c=>c.kind==="micro").id,initial.cycles[0].id);
  assert.equal(hierarchy.confirm(hierarchyEvent(f,id,request)).data.replayed,true);
  assert.throws(()=>hierarchy.confirm(hierarchyEvent(f,id,{...request,mesocycleKey:"different"})),{status:409});
  assert.throws(()=>hierarchy.preview(hierarchyEvent(f,id,hierarchyCommand)),{status:409});
});
test("cycle hierarchy rollback and tampering are rejected",()=>{
  const f=setup(),id=f.call().data.id,initial=snapshot(f.app,id,"owner1");
  const preview=hierarchy.preview(hierarchyEvent(f,id,{mesocycleKey:"capacity"})).data;
  const request={mesocycleKey:"capacity",previewHash:preview.previewHash,operationId:"hierarchy:00000000-0000-4000-8000-000000000002"};
  f.app.failTable="paideuo_v2_revisions";
  assert.throws(()=>hierarchy.confirm(hierarchyEvent(f,id,request)),/injected save failure/);
  assert.deepEqual(snapshot(f.app,id,"owner1"),initial);
  f.app.failTable="";
  hierarchy.confirm(hierarchyEvent(f,id,request));
  f.table("paideuo_v2_cycle_instances")[0].set("parent_instance","");
  assert.throws(()=>audit(snapshot(f.app,id,"owner1"),id),{status:409});
});

const dayAuthoring=require("./program-model-v2-relative-day-authoring.cjs");
const marked=(dayIndex,kind,protectedRest=false)=>({dayIndex,kind,protectedRest});
const dayBody=days=>({cycleKey:"initial-microcycle",days});
const dayRequest=(f,id,days,n)=>{
  const command=dayBody(days);
  const p=dayAuthoring.preview(hierarchyEvent(f,id,command)).data;
  return {...command,previewHash:p.previewHash,operationId:"relative-days:00000000-0000-4000-8000-"+String(n).padStart(12,"0")};
};
test("relative-day edits are versioned across repeated microcycles and preserve retained row IDs",()=>{
  const f=setup(),id=f.call().data.id;
  const hierarchyP=hierarchy.preview(hierarchyEvent(f,id,hierarchyCommand)).data;
  const hierarchyRequest={...hierarchyCommand,previewHash:hierarchyP.previewHash,operationId:"hierarchy:00000000-0000-4000-8000-000000000001"};
  hierarchy.confirm(hierarchyEvent(f,id,hierarchyRequest));
  const first=[marked(2,"training"),marked(4,"rest",true),marked(9,"mixed")];
  const preview=dayAuthoring.preview(hierarchyEvent(f,id,dayBody(first))).data;
  assert.equal(preview.affectedOccurrences,6);
  assert.equal(preview.changes[1].firstDate,"2027-01-04");
  assert.equal(preview.changes[1].lastDate,"2027-01-13");
  assert.equal(f.table("paideuo_v2_relative_days").length,0);
  const req=dayRequest(f,id,first,1);
  const competing=dayRequest(f,id,[marked(1,"training")],2);
  assert.throws(()=>dayAuthoring.confirm(hierarchyEvent(f,id,{...req,previewHash:"0".repeat(64)})),{status:409});
  assert.throws(()=>dayAuthoring.preview(hierarchyEvent(f,id,dayBody(first),"owner2")),NotFoundError);
  dayAuthoring.confirm(hierarchyEvent(f,id,req));
  const retained=f.table("paideuo_v2_relative_days").find(d=>d.getInt("day_index")===4).id;
  assert.throws(()=>dayAuthoring.confirm(hierarchyEvent(f,id,competing)),{status:409});
  const second=dayRequest(f,id,[marked(4,"rest"),marked(8,"rest",true)],3);
  dayAuthoring.confirm(hierarchyEvent(f,id,second));
  assert.equal(f.table("paideuo_v2_relative_days").find(d=>d.getInt("day_index")===4).id,retained);
  assert.equal(f.table("paideuo_v2_relative_days").length,2);
  const read=audit(snapshot(f.app,id,"owner1"),id);
  assert.equal(read.revisionCount,4);
  assert.equal(read.relativeDaysEditable,true);
  assert.equal(read.model.relativeDays.find(d=>d.dayIndex===8).protectedRest,true);
  assert.equal(dayAuthoring.confirm(hierarchyEvent(f,id,req)).data.replayed,true);
  assert.equal(hierarchy.confirm(hierarchyEvent(f,id,hierarchyRequest)).data.replayed,true);
  assert.equal(f.table("paideuo_v2_contributions").length,0);
  assert.equal(f.table("paideuo_v2_published_executions").length,0);
});
test("bare native relative day edits reject invalid types, roll back and detect forged persistence",()=>{
  const f=setup(),id=f.call().data.id;
  for(const days of [[marked(10,"rest")],[marked(2,"training",true)],[marked(2,"rest"),marked(2,"mixed")],[]]){
    assert.throws(()=>dayAuthoring.preview(hierarchyEvent(f,id,dayBody(days))),{status:400});
  }
  const request=dayRequest(f,id,[marked(1,"rest",true)],4);
  dayAuthoring.confirm(hierarchyEvent(f,id,request));
  const before=snapshot(f.app,id,"owner1");
  const remove=dayRequest(f,id,[],5);
  f.app.failTable="paideuo_v2_revisions";
  assert.throws(()=>dayAuthoring.confirm(hierarchyEvent(f,id,remove)),/injected save failure/);
  assert.deepEqual(snapshot(f.app,id,"owner1"),before);
  f.app.failTable="";
  dayAuthoring.confirm(hierarchyEvent(f,id,remove));
  assert.equal(audit(snapshot(f.app,id,"owner1"),id).model.relativeDays.length,0);
  const req=dayRequest(f,id,[marked(5,"training")],6);
  dayAuthoring.confirm(hierarchyEvent(f,id,req));
  f.table("paideuo_v2_relative_days")[0].set("day_kind","mixed");
  assert.throws(()=>audit(snapshot(f.app,id,"owner1"),id),{status:409});
});
