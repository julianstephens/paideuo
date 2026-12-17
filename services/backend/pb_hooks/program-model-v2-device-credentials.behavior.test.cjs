/* oxlint-disable import/no-commonjs */
const test=require("node:test");
const assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
global.__hooks=__dirname;
global.$security={sha256:s=>createHash("sha256").update(s).digest("hex")};
global.BadRequestError=class extends Error{constructor(m){super(m);this.status=400;}};
global.NotFoundError=class extends Error{constructor(m){super(m);this.status=404;}};
global.ApiError=class extends Error{constructor(s,m){super(m);this.status=s;}};
let counter=0;
global.Record=class Record{
  constructor(collection,data){
    this.collection=collection.name;
    this.values={...data};
    this.id=String(++counter).padStart(15,"0");
  }
  getString(k){return String(this.values[k]??"");}
  set(k,v){this.values[k]=v;}
};
const {enroll,prove}=require("./program-model-v2-device-credentials.cjs");
const setup=()=>{
  const owner="owner",programId="program",deviceKey="android:one";
  const records=new Map([
    ["paideuo_programs",[{id:programId,getString:k=>k==="owner"?owner:""}]],
    ["paideuo_program_schedules",[]],
    ["paideuo_v2_published_executions",[
      new Record({name:"paideuo_v2_published_executions"},{
        owner,program:programId,
      }),
    ]],
    ["paideuo_v2_device_registry",[
      new Record({name:"paideuo_v2_device_registry"},{
        owner,program:programId,device_key:deviceKey,
      }),
    ]],
    ["paideuo_v2_device_sync_reports",[]],
    ["paideuo_v2_device_lifecycle",[]],
    ["paideuo_v2_device_credentials",[]],
  ]);
  const app={
    findRecordsByFilter:(table,_filter,_sort,_limit,_offset,params={})=>
      (records.get(table)||[]).filter(row=>
        (!params.programId||(
          table==="paideuo_programs"?row.id===params.programId:
            row.getString("program")===params.programId))&&
        (!params.owner||row.getString("owner")===params.owner)),
    runInTransaction:fn=>fn(app),
    findCollectionByNameOrId:name=>({name}),
    save:row=>{const rows=records.get(row.collection)||[];if(!rows.includes(row))rows.push(row);records.set(row.collection,rows);},
  };
  const event=body=>({
    app,auth:{id:owner},request:{pathValue:()=>programId},
    requestInfo:()=>({body}),json:(status,data)=>({status,data}),
  });
  const secret="b".repeat(64);
  const enrollment={
    schemaVersion:2,kind:"v2_installation_credential_enrollment",
    deviceKey,operationId:"cred:android-one",
    credentialHash:global.$security.sha256(secret),
  };
  const proof={
    schemaVersion:2,kind:"v2_installation_credential_proof",
    deviceKey,credential:secret,
  };
  return {records,app,event,enrollment,proof,owner,programId,deviceKey};
};
test("a declared installation can enroll only a digest and prove possession",()=>{
  const x=setup();
  const first=enroll(x.event(x.enrollment));
  assert.equal(first.status,201);
  assert.equal(first.data.credentialObserved,false);
  assert.equal(first.data.installationVerified,false);
  assert.equal(first.data.canExecute,false);
  assert.equal(first.data.enrolledDeviceSetVerified,false);
  const saved=x.records.get("paideuo_v2_device_credentials");
  assert.equal(saved.length,1);
  assert.equal(saved[0].getString("credential_hash"),x.enrollment.credentialHash);
  assert.ok(!JSON.stringify(saved).includes(x.proof.credential));
  const repeat=enroll(x.event(x.enrollment));
  assert.equal(repeat.status,200);
  assert.equal(repeat.data.replayed,true);
  assert.equal(saved.length,1);
  const observed=prove(x.event(x.proof));
  assert.equal(observed.status,200);
  assert.equal(observed.data.credentialObserved,true);
  assert.equal(observed.data.offlineSyncAuthority,"unverified");
  assert.equal(observed.data.completionEnabled,false);
});
test("credential proofs reject wrong secrets, foreign users and undeclared keys",()=>{
  const x=setup();
  enroll(x.event(x.enrollment));
  assert.throws(()=>prove(x.event({...x.proof,credential:"a".repeat(64)})),
    error=>error.status===403);
  assert.throws(()=>prove(x.event({...x.proof,deviceKey:"android:unknown"})),
    error=>error.status===409);
  assert.throws(()=>prove({...x.event(x.proof),auth:{id:"intruder"}}),
    error=>error.status===404);
});
test("credential enrollment refuses replacement and contradictory retry",()=>{
  const x=setup();
  enroll(x.event(x.enrollment));
  assert.throws(()=>enroll(x.event({
    ...x.enrollment,credentialHash:"a".repeat(64),
  })),error=>error.status===409);
  x.records.get("paideuo_v2_device_lifecycle").push(
    new Record({name:"paideuo_v2_device_lifecycle"},{
      owner:x.owner,program:x.programId,device_key:x.deviceKey,
      disposition:"lost",
    }),
  );
  assert.throws(()=>prove(x.event(x.proof)),error=>error.status===409);
});
