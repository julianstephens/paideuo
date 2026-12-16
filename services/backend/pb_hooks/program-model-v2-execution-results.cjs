/* oxlint-disable import/no-commonjs */
const {serialize}=require(__hooks+"/program-model-v2-domain.cjs");
const {validAttempt,validateAck}=require(
  __hooks+"/program-model-v2-completion-protocol.cjs");
const {validatePublishedExecution}=require(
  __hooks+"/program-model-v2-published-execution-contract.cjs");
const read=(db,table,filter,params)=>db.findRecordsByFilter(
  table,filter,"id",0,0,params);
const checksum=value=>$security.sha256(serialize(value));
const verifiedEvidence=(request,published,snapshotHash)=>{
  validAttempt(request,published);
  if(request.snapshotHash!==snapshotHash||
     checksum(published)!==snapshotHash)
    throw new ApiError(409,"Published snapshot fingerprint has changed.");
  for(const component of request.componentResults){
    if(!component.result||typeof component.result!=="object"||
       Array.isArray(component.result)||
       checksum(component.result)!==component.resultHash)
      throw new BadRequestError("Component evidence checksum mismatch.");
  }
  return request;
};
const acknowledgement=(attempt,receiptId,status)=>({
  schemaVersion:2,kind:"v2_completion_ack",
  programId:attempt.programId,executionId:attempt.executionId,
  executionRevision:attempt.executionRevision,
  attemptId:attempt.attemptId,operationId:attempt.operationId,
  snapshotHash:attempt.snapshotHash,status,receiptId,
  confirmedComponents:attempt.componentResults.map(c=>({
    componentKey:c.componentKey,resultHash:c.resultHash,
  })),
});
// Preparing an immutable receipt is deliberately distinct from activating
// execution. This handler has NO enablement option and NO client-supplied
// authority override. Current V2 publications always have disabled authority.
const submit=event=>{
  const programId=event.request.pathValue("programId"),
    executionId=event.request.pathValue("executionId"),
    owner=event.auth.id,input=event.requestInfo().body;
  let result,replayed=false;
  event.app.runInTransaction(tx=>{
    const params={programId,owner};
    if(!read(tx,"paideuo_programs",
       "id = {:programId} && owner = {:owner}",params).length)
      throw new NotFoundError("Program not found.");
    if(read(tx,"paideuo_program_schedules",
       "program = {:programId}",{programId}).length)
      throw new ApiError(409,"V1 schedule blocks V2 result submissions.");
    const [reservation]=read(tx,"paideuo_v2_execution_reservations",
      "id = {:executionId} && program = {:programId} && owner = {:owner}",
      {...params,executionId});
    const [publication]=read(tx,"paideuo_v2_published_executions",
      "reservation = {:executionId} && program = {:programId} && owner = {:owner}",
      {...params,executionId});
    if(!reservation||!publication)
      throw new NotFoundError("Published execution not found.");
    let snapshot;
    try{snapshot=JSON.parse(publication.getString("snapshot")||"null");}
    catch{throw new ApiError(409,"Published execution requires reconciliation.");}
    validatePublishedExecution(snapshot);
    if(snapshot.executionId!==executionId||
       snapshot.programId!==programId||
       publication.getString("snapshot_hash")!==checksum(snapshot)||
       reservation.getString("staging")!==snapshot.stagingId)
      throw new ApiError(409,"Published execution provenance requires reconciliation.");
    // Fail closed before checking idempotency or accepting any evidence:
    // old receipts cannot bypass revoked authorization in a future cutover.
    if(snapshot.executionEnabled!==true||
       snapshot.completionEnabled!==true||
       snapshot.offlineSyncAuthority!=="verified")
      throw new ApiError(409,"V2 completion is disabled pending offline sync cutover.");
    verifiedEvidence(input,snapshot,publication.getString("snapshot_hash"));
    const inputHash=checksum(input);
    const existing=read(tx,"paideuo_v2_execution_results",
      "program = {:programId} && owner = {:owner}",params);
    const sameOperation=existing.find(r=>
      r.getString("operation_id")===input.operationId);
    if(sameOperation){
      if(sameOperation.getString("request_hash")!==inputHash||
         sameOperation.getString("attempt_id")!==input.attemptId||
         sameOperation.getString("execution")!==executionId)
        throw new ApiError(409,"Operation ID reused with different attempt evidence.");
      const original=JSON.parse(sameOperation.getString("acknowledgement")||"null");
      result={...original,status:"replayed"};
      validateAck(input,result,snapshot);
      replayed=true;return;
    }
    if(existing.some(r=>r.getString("execution")===executionId&&
      r.getString("attempt_id")===input.attemptId))
      throw new ApiError(409,"Attempt ID is already associated with different evidence.");
    const record=new Record(tx.findCollectionByNameOrId(
      "paideuo_v2_execution_results"),{
        owner,program:programId,execution:executionId,
        publication:publication.id,
        attempt_id:input.attemptId,operation_id:input.operationId,
        request_hash:inputHash,snapshot_hash:input.snapshotHash,
        evidence:input,acknowledgement:{},execution_revision:input.executionRevision,
      });
    // The generated record ID is stable before saving and is the durable receipt ID.
    result=acknowledgement(input,record.id,"accepted");
    validateAck(input,result,snapshot);
    record.set("acknowledgement",result);
    tx.save(record);
  });
  return event.json(replayed?200:201,result);
};
module.exports={submit,verifiedEvidence,acknowledgement};
