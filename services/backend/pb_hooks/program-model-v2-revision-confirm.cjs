/* oxlint-disable import/no-commonjs */
const {serialize}=require(__hooks+"/program-model-v2-domain.cjs");
const {readOnlyPreview}=require(__hooks+"/program-model-v2-revision-api.cjs");
const rows=(db,table,filter,params)=>db.findRecordsByFilter(table,filter,"id",0,0,params);
const confirmDraft=(event,todayOverride)=>{
  const owner=event.auth.id,programId=event.request.pathValue("programId");
  const input=event.requestInfo().body;
  if(!input||typeof input!=="object"||Array.isArray(input)||
      Object.keys(input).some(k=>!["operationId","command","expectedRevision","previewHash"].includes(k))||
      typeof input.operationId!=="string"||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(input.operationId)||
      typeof input.expectedRevision!=="string"||!/^[a-f0-9]{64}$/.test(input.expectedRevision)||
      typeof input.previewHash!=="string"||!/^[a-f0-9]{64}$/.test(input.previewHash)||
      !input.command||typeof input.command!=="object"||Array.isArray(input.command)||
      !["move","postpone"].includes(input.command.kind))
    throw new BadRequestError("Invalid draft confirmation request.");
  const hash=$security.sha256(serialize(input));
  let result,replayed=false;
  event.app.runInTransaction(tx=>{
    const [program]=rows(tx,"paideuo_programs",
      "id = {:programId} && owner = {:owner}",{programId,owner});
    if(!program)throw new NotFoundError("Program not found.");
    const revisions=rows(tx,"paideuo_v2_revisions",
      "program = {:programId} && owner = {:owner}",{programId,owner});
    const prior=revisions.find(r=>r.getString("operation_id")===input.operationId);
    if(prior){
      if(prior.getString("request_hash")!==hash||prior.getString("kind")!=="reschedule")
        throw new ApiError(409,"Operation ID reused with different content.");
      const saved=JSON.parse(prior.getString("after_state")||"null");
      if(!saved?.result||!Array.isArray(saved.changes))
        throw new ApiError(409,"Stored revision receipt is incomplete.");
      result=saved.result;replayed=true;return;
    }
    if(!["draft","active"].includes(program.getString("status")))
      throw new ApiError(409,"Program is not editable.");
    const request={...event,app:tx,requestInfo:()=>({body:{
      command:input.command,expectedRevision:input.expectedRevision,
    }})};
    const preview=readOnlyPreview(request,todayOverride).data;
    if(!preview.ready||preview.previewHash!==input.previewHash||
        preview.changes?.length!==1)
      throw new ApiError(409,"Preview stale, conflicted or no longer eligible.");
    const change=preview.changes[0];
    if(change.identity!==input.command.contributionIdentity||
        change.before.state!=="draft"||change.after.state!=="draft"||
        !["move","postpone"].includes(change.kind)||
        !change.after.plannedLocalDate)
      throw new ApiError(409,"Only unhosted draft moves and postponements are supported.");
    const tracks=rows(tx,"paideuo_v2_tracks",
      "program = {:programId} && owner = {:owner}",{programId,owner});
    const track=tracks.find(r=>r.getString("track_key")===change.trackKey);
    if(!track)throw new ApiError(409,"Draft track is unavailable.");
    const contributions=rows(tx,"paideuo_v2_contributions",
      "program = {:programId} && owner = {:owner}",{programId,owner});
    const row=contributions.find(r=>r.getString("track")===track.id &&
      change.identity===change.trackKey+":"+r.getString("source_rule_key")+":"+
        r.getInt("recurrence_ordinal"));
    if(!row||row.getString("state")!=="draft"||
        (row.getString("planned_local_date") &&
         row.getString("planned_local_date")!==change.before.plannedLocalDate))
      throw new ApiError(409,"Draft contribution changed.");
    const [anchor]=rows(tx,"paideuo_v2_schedule_anchors",
      "program = {:programId} && owner = {:owner}",{programId,owner});
    if(!anchor||row.getString("schedule_timezone")!==anchor.getString("timezone"))
      throw new ApiError(409,"Contribution timezone is not anchored.");
    if(rows(tx,"paideuo_v2_composition_members",
      "contribution = {:id} && owner = {:owner}",{id:row.id,owner}).length)
      throw new ApiError(409,"Composed contributions cannot be confirmed.");
    const original=row.getString("original_local_date")||
      change.before.plannedLocalDate;
    const before={recordId:row.id,identity:change.identity,
      originalLocalDate:original,plannedLocalDate:change.before.plannedLocalDate,
      state:"draft",prescriptionVersion:row.getInt("prescription_version"),
      prescriptionSnapshot:row.get("prescription_snapshot")};
    const after={...before,plannedLocalDate:change.after.plannedLocalDate};
    if(!row.getString("original_local_date"))
      row.set("original_local_date",original);
    row.set("planned_local_date",after.plannedLocalDate);
    tx.save(row);
    result={status:"committed",operationId:input.operationId,
      contributionIdentity:change.identity,plannedLocalDate:after.plannedLocalDate,
      originalLocalDate:original,kind:change.kind,previewHash:input.previewHash};
    tx.save(new Record(tx.findCollectionByNameOrId("paideuo_v2_revisions"),{
      owner,program:programId,operation_id:input.operationId,request_hash:hash,
      kind:"reschedule",reason:input.command.reason??"",
      before_state:before,
      after_state:{changes:[change],result,baseRevision:preview.baseRevision,
        previewHash:input.previewHash,after},
      affected_ids:[row.id],
    }));
  });
  return event.json(replayed?200:201,{...result,replayed});
};
module.exports={confirmDraft};
