import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";
import { buildShadow, inspectShadow } from "./pmv2-shadow.mjs";
import { buildAuthoringShadow, currentPrescriptionSnapshot } from "./pmv2-shadow-authoring.mjs";
import { compareShadow, buildIdentityLedger, persistIdentityLedger, verifyIdentityLedger,parseArgs } from "./pmv2-shadow-reconcile.mjs";

const id=n=>String(n).padStart(15,"0");
const hash=x=>createHash("sha256").update(domain.serialize(x)).digest("hex");
const fixture=()=>{
  const program={id:id(1),owner:id(2),name:"GPP"};
  const schedule={id:id(3),program:id(1),start_date:"2026-11-30",timezone:"America/New_York"};
  const blocks=[{id:id(4),program:id(1),position:1,duration_weeks:1}];
  const weeks=[{id:id(5),block:id(4),position:1,week_type:"normal"}];
  const slots=[
    {id:id(6),block:id(4),weekday:1,position:1},
    {id:id(14),block:id(4),weekday:1,position:2},
    {id:id(7),block:id(4),weekday:3,position:1},
  ];
  const base={program_week:id(5),slot:id(6),title:"Strength",session_type:"strength",
    optional:0,required_measurements:'["heart_rate"]',description:"Strength day",notes:"",
    planned_duration_min:0,duration_specified:1,planned_duration_max:60,duration_max_specified:1,
    planned_rpe_min:0,planned_rpe_max:8,planned_intensity:"moderate",source_template_id:""};
  const prescriptions=[{...base,id:id(8)},{...base,id:id(9),slot:id(7),title:"Rest",session_type:"rest"},
    {...base,id:id(15),slot:id(14),title:"Mobility",session_type:"mobility"}];
  const component={id:id(10),prescription:id(8),position:1,external_key:"squat",
    name:"Squat",exercise_id:id(20),instructions:"3 sets",duration_min:0,duration_specified:0,
    duration_max:0,duration_max_specified:0,classification:"strength",optional:0,
    targets:'{"sets":3}',sampling_protocol:"null",routine:"null"};
  const components=[component];
  const r={schedule:id(3),source_prescription_id:id(8),
    source_attribution:JSON.stringify({blockId:id(4),weekId:id(5)}),
    original_date:"2026-11-30",program_date:"2026-11-30",scheduled_date:"2026-12-01",
    slot_position:1,status:"completed",deleted:0,manually_moved:1,manually_edited:0,
    source_removal_acknowledged:0,
    prescription_snapshot:JSON.stringify({title:"Historical squat",sessionType:"strength",components:[]})};
  const sessions=[{...r,id:id(11)},
    {...r,id:id(12),source_prescription_id:id(9),original_date:"2026-12-02",program_date:"2026-12-02",
      scheduled_date:"2026-12-02",status:"planned",manually_moved:0,
      prescription_snapshot:JSON.stringify(currentPrescriptionSnapshot(prescriptions[1],[]))},
    {...r,id:id(16),source_prescription_id:id(15),scheduled_date:"2026-11-30",
      slot_position:2,status:"planned",manually_moved:0,deleted:1,
      prescription_snapshot:JSON.stringify(currentPrescriptionSnapshot(prescriptions[2],[]))},
    {...r,id:id(13),source_prescription_id:id(98),status:"skipped",source_removal_acknowledged:1}];
  return {program,schedule,blocks,weeks,slots,prescriptions,components,sessions};
};
test("current authoring uses canonical week-relative bindings and preserves historical snapshots separately",()=>{
  const f=fixture(), shadow=buildShadow(f), a=buildAuthoringShadow(shadow);
  assert.equal(domain.validateModelGraph(a.model),true);
  assert.deepEqual(a.conflicts,[]);
  assert.equal(a.model.tracks.length,1);
  assert.equal(a.model.tracks[0].temporalBasis,"cycle_relative");
  assert.equal(a.model.relativeDays.length,2);
  assert.equal(a.model.relativeDays.find(d=>d.dayIndex===3).kind,"rest");
  assert.equal(a.model.relativeDays.find(d=>d.dayIndex===3).protectedRest,false);
  assert.equal(a.model.relativeDays.find(d=>d.dayIndex===1).prescriptions.length,2);
  assert.equal(a.model.contributions.length,0);
  assert.equal(a.sourceMappings[0].componentKeys[0].sourceComponentId,id(10));
  assert.equal(a.sourceMappings[0].componentKeys[0].componentKey,"squat");
  assert.equal(a.model.tracks[0].prescriptionRules[0].snapshot.plannedDurationMin,0);
  assert.equal(shadow.model.contributions[0].prescriptionSnapshot.title,"Historical squat");
  assert.equal(a.relations.find(x=>x.executionId===id(11)).snapshotEqual,false);
  assert.equal(a.relations.find(x=>x.executionId===id(16)).disposition,"historical_or_tombstone");
  assert.equal(compareShadow(shadow,shadow).report.identityLedgerEligible,true);
});
test("resealed artifacts, omitted records and source field drift cannot pass reconciliation",()=>{
  const f=fixture(),fresh=buildShadow(f);
  const forged=structuredClone(fresh);
  forged.mappings.sessions[0].executionId=id(99);
  const {shadowHash:_,...body}=forged;
  forged.shadowHash=hash(body);
  assert.equal(compareShadow(fresh,forged).report.artifactMatches,false);
  assert.throws(()=>buildIdentityLedger(fresh,forged),/prohibit/);
  const missing=structuredClone(fresh);
  missing.source.sessions.pop();
  assert.equal(compareShadow(fresh,missing).report.differences[0].code,"missing_source_row");
  const changed=buildShadow({...f,sessions:f.sessions.map(r=>r.id===id(11)?
    {...r,scheduled_date:"2026-12-03"}:r)});
  const report=compareShadow(changed,fresh).report;
  assert.equal(report.sourceRowParity,false);
  assert.deepEqual(report.differences.find(d=>d.identity===id(11)).fields,["scheduled_date"]);
});
test("unexplained current planned drift and missing authored occurrences block persistence",()=>{
  const f=fixture();
  f.sessions[1].prescription_snapshot='{"title":"Unacknowledged edit"}';
  let shadow=buildShadow(f), report=compareShadow(shadow,shadow).report;
  assert.ok(report.conflicts.some(c=>c.code==="planned_source_snapshot_drift"));
  assert.equal(report.identityLedgerEligible,false);
  f.sessions[1].manually_edited=1;
  shadow=buildShadow(f);
  assert.equal(compareShadow(shadow,shadow).report.identityLedgerEligible,true);
  f.sessions.pop();f.sessions.pop(); // remove the current mobility row, leaving its source
  shadow=buildShadow(f); report=compareShadow(shadow,shadow).report;
  assert.ok(report.conflicts.some(c=>c.code==="current_prescription_without_dated_row"));
  assert.equal(report.identityLedgerEligible,false);
});
test("separate SQLite ledger persists exact identities, is immutable by default and fails reread on tampering",()=>{
  const dir=mkdtempSync(join(tmpdir(),"pmv2-ledger-")),path=join(dir,"ledger.db");
  try{
    const f=fixture(),shadow=buildShadow(f),expected=buildIdentityLedger(shadow,shadow);
    const written=persistIdentityLedger(path,expected);
    assert.equal(written.ledgerVerified,true);
    assert.equal(written.productionCutoverAllowed,false);
    if(process.platform!=="win32")assert.equal(statSync(path).mode&0o777,0o600);
    const before=readFileSync(path);
    assert.throws(()=>persistIdentityLedger(path,expected),/EEXIST/);
    assert.deepEqual(readFileSync(path),before);
    if(process.platform!=="win32"){
      const link=join(dir,"link.db");symlinkSync(path,link);
      assert.throws(()=>persistIdentityLedger(link,expected),/EEXIST/);
    }
    assert.deepEqual(verifyIdentityLedger(path,expected),written);
    const db=new DatabaseSync(path);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ledger_records WHERE kind='session_mapping'").get().n,f.sessions.length);
    const tombstone=JSON.parse(db.prepare("SELECT payload FROM ledger_records WHERE kind='session_mapping' AND identity=?").get(id(16)).payload);
    assert.equal(tombstone.executionId,id(16));
    assert.equal(tombstone.contributionIdentity,null);
    db.prepare("DELETE FROM ledger_records WHERE kind='session_mapping' AND identity=?").run(id(16));
    db.close();
    assert.throws(()=>verifyIdentityLedger(path,expected),/record set/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test("full disposable source-to-ledger rehearsal preserves source bytes and rejects stale copies",()=>{
  const dir=mkdtempSync(join(tmpdir(),"pmv2-reconcile-")),path=join(dir,"source.db"),ledger=join(dir,"ledger.db");
  const f=fixture(),db=new DatabaseSync(path);
  try{
    const tables={programs:[f.program],program_schedules:[f.schedule],blocks:f.blocks,
      program_weeks:f.weeks,session_slots:f.slots,session_prescriptions:f.prescriptions,
      training_components:f.components,scheduled_sessions:f.sessions};
    for(const [table,records] of Object.entries(tables)){
      const keys=Object.keys(records[0]);
      db.exec(`CREATE TABLE paideuo_${table} (${keys.map(k=>k==="id"?"id TEXT PRIMARY KEY":k).join(",")})`);
      const insert=db.prepare(`INSERT INTO paideuo_${table} VALUES (${keys.map(()=>"?").join(",")})`);
      for(const row of records)insert.run(...keys.map(k=>row[k]));
    }
    db.close();
    const before=readFileSync(path),fresh=inspectShadow(path,id(1));
    const expected=buildIdentityLedger(fresh,fresh);
    assert.throws(()=>persistIdentityLedger(path,expected),/EEXIST/);
    persistIdentityLedger(ledger,expected);
    assert.deepEqual(readFileSync(path),before);
    const changedDb=new DatabaseSync(path);
    changedDb.prepare("UPDATE paideuo_scheduled_sessions SET scheduled_date=? WHERE id=?").run("2026-12-03",id(11));
    changedDb.close();
    const changed=inspectShadow(path,id(1));
    assert.equal(compareShadow(changed,fresh).report.identityLedgerEligible,false);
    assert.throws(()=>verifyIdentityLedger(ledger,buildIdentityLedger(changed,changed)),/manifest mismatch/);
    assert.throws(()=>parseArgs(["--snapshot",path,"--program",id(1),"--shadow","shadow.json",
      "--write-ledger",ledger,"--verify-ledger",ledger]),/Usage/);
  }finally{if(db.isOpen)db.close();rmSync(dir,{recursive:true,force:true});}
});
