/* oxlint-disable import/no-commonjs */
const {serialize}=require("./program-model-v2-domain.cjs");
const {validatePublishedExecution}=require(
  "./program-model-v2-published-execution-contract.cjs");

// All published V2 records are historical snapshots, not executable
// sessions. The server must verify each record's sealed contents against
// its reservation and original staged identity before exposing it.
const publishedSnapshot=(row,reservation,stage,digest)=>{
  let snapshot;
  try{snapshot=JSON.parse(row.getString("snapshot")||"null");}
  catch{throw Error("Malformed published execution snapshot");}
  validatePublishedExecution(snapshot);
  if(
    row.getString("state")|| // publications do not have a mutable state column
    row.getString("reservation")!==reservation.id||
    reservation.getString("staging")!==stage.id||
    row.getString("program")!==reservation.getString("program")||
    row.getString("owner")!==reservation.getString("owner")||
    stage.getString("program")!==row.getString("program")||
    stage.getString("owner")!==row.getString("owner")||
    snapshot.programId!==row.getString("program")||
    snapshot.executionId!==reservation.id||
    snapshot.stagingId!==stage.id||
    snapshot.logicalKey!==row.getString("logical_key")||
    snapshot.logicalKey!==reservation.getString("logical_key")||
    snapshot.logicalKey!==stage.getString("logical_key")||
    snapshot.hostIdentity!==stage.getString("host_identity")||
    snapshot.plannedLocalDate!==stage.getString("planned_local_date")||
    snapshot.timezone!==stage.getString("timezone")||
    row.getString("execution_key")!==reservation.getString("execution_key")||
    row.getInt("revision")!==snapshot.revision||
    digest(serialize(snapshot))!==row.getString("snapshot_hash")
  ) throw Error("Published V2 snapshot identity or checksum mismatch");
  return snapshot;
};
const read=event=>{
  const programId=event.request.pathValue("programId"),owner=event.auth.id;
  const db=event.app;
  const query=(table,filter,params)=>db.findRecordsByFilter(
    table,filter,"id",0,0,params);
  const params={programId,owner};
  if(!query("paideuo_programs",
      "id = {:programId} && owner = {:owner}",params).length)
    throw new NotFoundError("Program not found.");
  const publications=query("paideuo_v2_published_executions",
    "program = {:programId} && owner = {:owner}",params);
  const reservations=query("paideuo_v2_execution_reservations",
    "program = {:programId} && owner = {:owner}",params);
  const stages=query("paideuo_v2_execution_staging",
    "program = {:programId} && owner = {:owner}",params);
  const revisions=query("paideuo_v2_revisions",
    "program = {:programId} && owner = {:owner}",params);
  const reservationById=new Map(reservations.map(r=>[r.id,r]));
  const stageById=new Map(stages.map(s=>[s.id,s]));
  const unique=new Set();
  const items=publications.map(row=>{
    const reservation=reservationById.get(row.getString("reservation"));
    const stage=reservation&&stageById.get(reservation.getString("staging"));
    if(!reservation||!stage||unique.has(reservation.id))
      throw new ApiError(409,"Published V2 execution mapping requires reconciliation.");
    unique.add(reservation.id);
    const receipt=revisions.find(r=>r.getString("kind")==="publish"&&
      r.getString("operation_id")===row.getString("operation_id"));
    let record;
    try{record=JSON.parse(receipt?.getString("after_state")||"null");}
    catch{record=null;}
    if(!record?.publicationResult?.published?.some(p=>
      p.publicationId===row.id&&p.executionId===reservation.id))
      throw new ApiError(409,"Published execution lacks authoritative publication receipt.");
    try{return publishedSnapshot(row,reservation,stage,value=>$security.sha256(value));}
    catch{throw new ApiError(409,"Published V2 snapshot requires reconciliation.");}
  }).sort((a,b)=>a.plannedLocalDate.localeCompare(b.plannedLocalDate)||
    a.logicalKey.localeCompare(b.logicalKey));
  return event.json(200,{
    schemaVersion:2,kind:"v2_published_execution_collection",programId,
    executionEnabled:false,completionEnabled:false,
    offlineSyncAuthority:"unverified",items,
  });
};
module.exports={read,publishedSnapshot};
