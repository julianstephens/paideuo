/* oxlint-disable import/no-commonjs */
const test=require("node:test");
const assert=require("node:assert/strict");
const {explain}=require("./program-model-v2-device-reconciliation.cjs");
const base=()=>({
  schemaVersion:2,kind:"v2_device_cutover_preflight",
  publicationHash:"a".repeat(64),ready:false,
  devices:[],offlineSyncAuthority:"unverified",
});
test("empty self-reported inventory is never treated as verification",()=>{
  const r=explain({programId:"p",devices:[]},base(),[]);
  assert.equal(r.ready,false);
  assert.equal(r.enrolledDeviceSetVerified,false);
  assert.ok(r.issues.some(x=>x.code==="complete_device_enrollment_cannot_be_inferred"));
});
test("detects missing declarations, unknown reports, stale fingerprints and offline evidence",()=>{
  const p=base();
  p.devices=[
    {deviceKey:"android:a",stale:true,pendingAttemptIds:["execution:attempt"]},
    {deviceKey:"android:orphan",stale:false,pendingAttemptIds:[]},
  ];
  const r=explain({
    programId:"p",devices:[{deviceKey:"android:a"},{deviceKey:"android:missing"}],
  },p,[]);
  assert.deepEqual(r.missingDeviceKeys,["android:missing"]);
  assert.deepEqual(r.unknownReportKeys,["android:orphan"]);
  assert.deepEqual(r.staleDeviceKeys,["android:a"]);
  assert.equal(r.pendingAttemptCount,1);
  assert.deepEqual(r.unreceiptedEvidence,[{
    deviceKey:"android:a",attemptIdentity:"execution:attempt",
  }]);
  assert.equal(r.executionEnabled,false);
});
test("a confirmed server receipt is not equivalent to a drained local queue",()=>{
  const p=base();p.devices=[{
    deviceKey:"android:a",stale:false,pendingAttemptIds:["exec:attempt"],
  }];
  const r=explain({programId:"p",devices:[{deviceKey:"android:a"}]},
    p,["exec:attempt"]);
  assert.equal(r.unreceiptedEvidence.length,0);
  assert.equal(r.pendingAttemptCount,1);
  assert.equal(r.ready,false);
  assert.ok(r.issues.some(x=>
    x.code==="reported_pending_evidence_requires_device_reconciliation"));
});
