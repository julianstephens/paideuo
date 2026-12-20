/* oxlint-disable import/no-commonjs */
const test=require("node:test");
const assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const {serialize}=require("./program-model-v2-domain.cjs");
const {inspect}=require("./program-model-v2-native-authority.cjs");

const setup=()=>{
  const digest=value=>createHash("sha256").update(value).digest("hex");
  const hash=value=>digest(serialize(value));
  const record=(id,fields)=>({id,fields,getString:key=>typeof fields[key]==="object"?
    JSON.stringify(fields[key]):fields[key]??"",getInt:key=>fields[key]??0});
  const member=(key,order)=>({contributionIdentity:key,componentKey:"v2-member:"+key,
    trackKey:"track-"+order,sourceRuleKey:key,recurrenceOrdinal:1,prescriptionVersion:1,
    prescriptionSnapshot:{title:key},order,required:true});
  const snapshot=(n)=>({schemaVersion:2,kind:"v2_published_execution",state:"published",
    programId:"program1",executionId:"execution"+n,stagingId:"stage"+n,
    logicalKey:"host:"+n,hostIdentity:"host-"+n,plannedLocalDate:"2027-01-0"+n,
    timezone:"America/New_York",revision:1,executionEnabled:false,completionEnabled:false,
    offlineSyncAuthority:"unverified",members:[member("climb-"+n,0),member("strength-"+n,1)]});
  const snapshots=[snapshot(1),snapshot(2)];
  const fingerprint=hash(snapshots.map(s=>({reservationId:s.executionId,
    executionKey:"reserved:"+s.stagingId,snapshot:s})));
  const owner="owner1",program="program1",operationId="publish-1";
  const published=snapshots.map((s,i)=>({publicationId:"publication"+(i+1),
    executionId:s.executionId,logicalKey:s.logicalKey}));
  const tables={
    paideuo_programs:[record(program,{owner,status:"draft"}),record("other",{owner:"owner2",status:"draft"})],
    paideuo_program_schedules:[],paideuo_v2_cutover_authority:[],
    paideuo_v2_legacy_execution_identities:[],paideuo_v2_legacy_history:[],paideuo_v2_execution_results:[],
    paideuo_v2_execution_staging:snapshots.map(s=>record(s.stagingId,{
      owner,program,logical_key:s.logicalKey,host_identity:s.hostIdentity,
      planned_local_date:s.plannedLocalDate,timezone:s.timezone})),
    paideuo_v2_execution_reservations:snapshots.map(s=>record(s.executionId,{
      owner,program,staging:s.stagingId,logical_key:s.logicalKey,execution_key:"reserved:"+s.stagingId})),
    paideuo_v2_published_executions:snapshots.map((s,i)=>record(published[i].publicationId,{
      owner,program,reservation:s.executionId,logical_key:s.logicalKey,
      execution_key:"reserved:"+s.stagingId,revision:1,snapshot:s,snapshot_hash:hash(s),operation_id:operationId})),
    paideuo_v2_revisions:[record("receipt1",{owner,program,kind:"publish",operation_id:operationId,
      request_hash:hash({operationId,expectedFingerprint:fingerprint}),
      before_state:{fingerprint,publishedCount:0},affected_ids:published.map(p=>p.publicationId),
      after_state:{publicationResult:{kind:"v2_publication",status:"published",programId:program,
        publicationFingerprint:fingerprint,publishedCount:published.length,published,
        executionEnabled:false,completionEnabled:false,offlineSyncAuthority:"unverified",v1CalendarChanged:false}}})],
  };
  const db={findRecordsByFilter:(table,filter,sort,limit,offset,params)=>{
    assert.ok(tables[table],"Unavailable table: "+table);
    return tables[table].filter(row=>(table==="paideuo_programs"?row.id:row.getString("program"))===params.programId&&
      (!filter.includes("owner =")||row.getString("owner")===params.owner));
  }};
  global.$security={sha256:digest};
  global.ApiError=class extends Error{constructor(status,message){super(message);this.status=status;}};
  global.NotFoundError=class extends Error{};
  return {tables,db,record,fingerprint,receipt:tables.paideuo_v2_revisions[0].fields,
    inspect:()=>inspect(db,program,owner)};
};
test("initial native activation basis binds a complete multi-member publication without granting authority",()=>{
  const f=setup();
  const before=JSON.stringify(f.tables);
  const basis=f.inspect();
  assert.equal(basis.publishedCount,2);
  assert.equal(basis.receiptId,"receipt1");
  assert.equal(basis.publicationFingerprint,f.fingerprint);
  assert.equal(basis.activationEnabled,false);
  assert.equal(basis.executionEnabled,false);
  assert.equal(basis.completionEnabled,false);
  assert.equal(basis.offlineSyncAuthority,"unverified");
  assert.match(basis.basisHash,/^[a-f0-9]{64}$/);
  assert.equal(f.inspect().basisHash,basis.basisHash);
  assert.equal(JSON.stringify(f.tables),before);
  f.tables.paideuo_programs[0].fields.status="active";
  assert.notEqual(f.inspect().basisHash,basis.basisHash);
});
test("ownership is checked before evidence and unrelated program state does not block native inspection",()=>{
  const f=setup();
  assert.throws(()=>inspect(f.db,"program1","owner2"),/Program not found/);
  f.tables.paideuo_v2_cutover_authority.push(f.record("foreign",{program:"other",owner:"owner2"}));
  assert.equal(f.inspect().publishedCount,2);
  f.tables.paideuo_v2_execution_staging.push(f.record("bad",{program:"program1",owner:"owner2"}));
  assert.throws(f.inspect,/reconciliation/);
});
test("existing V1 schedules, migrated authority, legacy evidence and completion records block initial activation",()=>{
  for(const table of ["paideuo_program_schedules","paideuo_v2_cutover_authority",
    "paideuo_v2_legacy_execution_identities","paideuo_v2_legacy_history","paideuo_v2_execution_results"]){
    const f=setup();
    f.tables[table].push(f.record("unexpected",{program:"program1",owner:"owner2"}));
    assert.throws(f.inspect,/reconciliation/,table);
  }
  const f=setup();
  delete f.tables.paideuo_v2_execution_results;
  assert.throws(f.inspect,/Unavailable table/);
});
test("missing, altered, duplicate or mismatched publication evidence cannot authorize a basis",()=>{
  for(const mutate of [
    f=>f.tables.paideuo_v2_revisions.push(f.tables.paideuo_v2_revisions[0]),
    f=>f.tables.paideuo_v2_published_executions.pop(),
    f=>f.tables.paideuo_v2_execution_staging.push(f.record("surplus",{program:"program1",owner:"owner1"})),
    f=>{f.tables.paideuo_v2_published_executions[0].fields.revision=2;},
    f=>{f.receipt.request_hash="bad";},
    f=>{f.receipt.before_state.publishedCount=1;},
    f=>{f.receipt.affected_ids.reverse();},
    f=>{f.receipt.after_state.publicationResult.published[0].logicalKey="other";},
    f=>{f.receipt.after_state.publicationResult.executionEnabled=true;},
    f=>{f.tables.paideuo_v2_published_executions[0].fields.snapshot.members[0].prescriptionVersion=2;},
    f=>{f.tables.paideuo_programs[0].fields.status="archived";},
  ]){
    const f=setup();
    mutate(f);
    assert.throws(f.inspect,/reconciliation|receipt/);
  }
});
