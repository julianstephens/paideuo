/* oxlint-disable import/no-commonjs */
// Called only by an offline, generated rehearsal migration, never an HTTP route.
const {createDraft}=require("./program-model-v2.cjs");
const {validateModelGraph,serialize}=require("./program-model-v2-domain.cjs");
const assert=(ok,message)=>{if(!ok)throw Error(message);};
const table="paideuo_v2_legacy_occurrence_evidence";

const applyDisposableDraft=(db,payload)=>{
  const {programId,owner,model,occurrences,ledgerHash}=payload;
  validateModelGraph(model);
  assert(model.programKey===programId && model.contributions.length===0,"Expected current authoring draft only.");
  const program=db.findRecordById("paideuo_programs",programId);
  assert(program.getString("owner")===owner && ["active","draft"].includes(program.getString("status")),
    "Program owner or status does not permit a draft.");
  const scoped=collection=>db.findRecordsByFilter(collection,"program = {:program}","",0,0,{program:programId});
  for(const kind of ["cycles","cycle_instances","relative_days","tracks","contributions","revisions","compositions",
    "schedule_anchors","execution_staging","execution_reservations","published_executions","execution_results",
    "legacy_occurrence_evidence"]){
    assert(scoped("paideuo_v2_"+kind).length===0,"Existing V2 state prevents rehearsal: "+kind);
  }
  const schedules=scoped("paideuo_program_schedules");
  assert(schedules.length===1,"Exactly one original V1 schedule is required.");
  const dated=db.findRecordsByFilter("paideuo_scheduled_sessions","schedule = {:schedule}","",0,0,{schedule:schedules[0].id});
  const ids=new Set(dated.map(r=>r.id));
  assert(occurrences.length===ids.size && new Set(occurrences.map(o=>o.mapping.sourceId)).size===ids.size,
    "Dated identity set mismatch.");
  for(const o of occurrences){
    assert(ids.has(o.mapping.sourceId) && o.mapping.executionId===o.mapping.sourceId &&
      o.source.id===o.mapping.sourceId && o.source.sourceHash===o.mapping.sourceHash,
      "Invalid legacy occurrence evidence.");
    assert(!db.findRecordsByFilter("paideuo_v2_execution_reservations","id = {:id}","",1,0,{id:o.mapping.sourceId}).length,
      "Legacy identifier already reserved.");
  }
  const operationId="pmv2-rehearsal-"+ledgerHash;
  const result=createDraft(db,programId,owner,model,operationId,$security.sha256(serialize({model,operationId})));
  const [receipt]=scoped("paideuo_v2_revisions");
  receipt.set("after_state",{result,sourceModel:model});
  db.save(receipt);
  const collection=db.findCollectionByNameOrId(table);
  for(const o of occurrences){
    db.save(new Record(collection,{owner,program:programId,legacy_session_id:o.mapping.sourceId,ledger_hash:ledgerHash,payload:o}));
  }
  return result;
};
module.exports={applyDisposableDraft};
