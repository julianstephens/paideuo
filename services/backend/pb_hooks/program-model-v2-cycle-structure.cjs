/* oxlint-disable import/no-commonjs */
// Add a containing mesocycle and optional macrocycle to a native empty draft.
// The initial anchor, microcycle IDs, instance IDs and relative-day spans stay fixed.
const {serialize,validateModelGraph}=require("./program-model-v2-domain.cjs");
const {hydrateV2Graph}=require("./program-model-v2-hydrate.cjs");
const {snapshot}=require("./program-model-v2.cjs");
const {active,publicAnchor}=require("./program-model-v2-anchor.cjs");
const {isNativeCreated}=require("./program-model-v2-native-create.cjs");
const hash=x=>$security.sha256(serialize(x));
const conflict=()=>{throw new ApiError(409,"Cycle structure requires reconciliation or a new preview.");};
const same=(a,b)=>serialize(a)===serialize(b);
const rows=(db,table,programId,owner)=>db.findRecordsByFilter(table,
  table==="paideuo_program_schedules"||table==="paideuo_blocks"?"program = {:programId}":
    "program = {:programId} && owner = {:owner}","id",0,0,{programId,owner});
const byKey=(a,b)=>a.key.localeCompare(b.key);
const structure=source=>({
  cycles:source.cycles.map(c=>({
    id:c.id,key:c.key,kind:c.kind,parent:c.parent||"",position:c.position,
    duration:c.duration_days,offset:c.start_offset_days??0,boundary:c.boundary_policy,
    options:c.boundary_options??{},objectives:c.objectives??[],policy:c.policy_overrides??{},revision:c.revision,
  })).sort(byKey),
  instances:source.cycle_instances.map(i=>({
    id:i.id,key:i.instance_key,definition:i.definition,parent:i.parent_instance||"",
    ordinal:i.ordinal,start:i.start_relative_day,end:i.end_relative_day_exclusive,revision:i.definition_revision,
  })).sort(byKey),
});
const nativeInitial=r=>r?.kind==="structure_edit"&&
  /^[a-f0-9]{64}$/.test(r.after_state?.nativeCreationHash??"")&&
  !!r.after_state?.sourceModel;
const eligible=source=>source.revisions.length===1&&nativeInitial(source.revisions[0])&&
  source.cycles.length===1&&source.cycles[0].kind==="micro"&&!source.cycles[0].parent&&
  source.cycle_instances.length>0&&["relative_days","tracks","contributions","compositions"].every(k=>Array.isArray(source[k])&&source[k].length===0);
const cycleKey=x=>typeof x==="string"&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(x);
const command=raw=>{
  if(!raw||typeof raw!=="object"||Array.isArray(raw)||
    Object.keys(raw).some(k=>!["mesocycleKey","macrocycleKey","operationId","previewHash"].includes(k))||
    !cycleKey(raw.mesocycleKey)||(raw.macrocycleKey!=null&&!cycleKey(raw.macrocycleKey))||
    raw.mesocycleKey===raw.macrocycleKey)
    throw new BadRequestError("Choose distinct valid cycle keys (letters, numbers, dot, underscore or hyphen).");
  return {mesocycleKey:raw.mesocycleKey,macrocycleKey:raw.macrocycleKey??null};
};
const horizon=anchor=>Math.round((Date.parse(anchor.endLocalDate+"T00:00:00Z")-
  Date.parse(anchor.startLocalDate+"T00:00:00Z"))/86400000)+1;
const assertInitial=(before,initial,anchor)=>{
  const model=initial.after_state.sourceModel;
  const c=before.cycles[0],m=model.cycles?.[0];
  if(!nativeInitial(initial)||initial.request_hash!==hash({model,operationId:initial.operation_id})||
    model.programKey!==anchor.programId||model.timezone!==anchor.timezone||
    before.cycles.length!==1||model.cycles?.length!==1||!c||!m||c.key!==m.key||c.kind!=="micro"||
    c.parent||c.duration!==m.durationDays||c.position!==1||c.offset!==0||c.revision!==1||
    c.boundary!=="fixed"||!same(c.options,{})||!same(c.objectives,[])||!same(c.policy,{})||
    before.instances.length!==model.instances?.length||before.instances.length*c.duration!==horizon(anchor)||
    before.instances.some(i=>{
      const src=model.instances.find(x=>x.key===i.key);
      return !src||i.definition!==c.id||i.parent||i.revision!==1||i.ordinal!==src.ordinal||
        i.start!==src.startRelativeDay||i.end!==src.endRelativeDayExclusive||
        i.start!==(i.ordinal-1)*c.duration+1||i.end!==i.start+c.duration;
    }))conflict();
};
// New container identities supplied by persistence; the old IDs are never replaced.
const transform=(before,anchor,cmd,ids)=>{
  const micro=before.cycles[0],days=horizon(anchor);
  if(!micro||cmd.mesocycleKey===micro.key||cmd.macrocycleKey===micro.key||
    before.instances.some(i=>i.key===cmd.mesocycleKey+"-1"||i.key===cmd.macrocycleKey+"-1"))
    throw new BadRequestError("Cycle key conflicts with existing structure.");
  const definition=(id,key,kind,parent)=>({id,key,kind,parent,position:1,duration:days,offset:0,
    boundary:"fixed",options:{},objectives:[],policy:{},revision:1});
  const instance=(id,key,def,parent)=>({id,key:key+"-1",definition:def,parent,ordinal:1,start:1,end:days+1,revision:1});
  const cycles=[{...micro,parent:ids.meso,revision:micro.revision+1},
    definition(ids.meso,cmd.mesocycleKey,"meso",ids.macro??"")];
  const instances=[...before.instances.map(i=>({...i,parent:ids.mesoInstance,revision:micro.revision+1})),
    instance(ids.mesoInstance,cmd.mesocycleKey,ids.meso,ids.macroInstance??"")];
  if(cmd.macrocycleKey){
    cycles.push(definition(ids.macro,cmd.macrocycleKey,"macro",""));
    instances.push(instance(ids.macroInstance,cmd.macrocycleKey,ids.macro,""));
  }
  return {cycles:cycles.sort(byKey),instances:instances.sort(byKey)};
};
const idsFor=(after,cmd)=>({
  meso:after.cycles.find(c=>c.key===cmd.mesocycleKey)?.id,
  mesoInstance:after.instances.find(i=>i.key===cmd.mesocycleKey+"-1")?.id,
  macro:cmd.macrocycleKey?after.cycles.find(c=>c.key===cmd.macrocycleKey)?.id:undefined,
  macroInstance:cmd.macrocycleKey?after.instances.find(i=>i.key===cmd.macrocycleKey+"-1")?.id:undefined,
});
const previewFor=(programId,anchor,before,cmd)=>{
  const previewHash=hash({programId,anchor,before,command:cmd});
  const p=transform(before,anchor,cmd,{meso:"preview-meso",mesoInstance:"preview-meso-instance",
    ...(cmd.macrocycleKey?{macro:"preview-macro",macroInstance:"preview-macro-instance"}:{})});
  return {programId,previewHash,durationDays:horizon(anchor),microcycleCount:before.instances.length,
    cycles:p.cycles.map(({key,kind,duration})=>({key,kind,durationDays:duration})),command:cmd};
};
const auditStructure=(source,programId)=>{
  const initial=source.revisions.find(nativeInitial);
  const edit=source.revisions.find(r=>r!==initial);
  if(!initial||source.revisions.length!==2||edit?.kind!=="structure_edit"||
    edit.after_state?.kind!=="native_cycle_hierarchy"||!edit.before_state?.structure)conflict();
  const {anchor,structure:before}=edit.before_state;
  const after=structure(source),cmd=command(edit.after_state.command);
  if(anchor?.programId!==programId||anchor.revision!==1)conflict();
  assertInitial(before,initial,anchor);
  const expected=transform(before,anchor,cmd,idsFor(after,cmd));
  const p=previewFor(programId,anchor,before,cmd);
  if(!same(after,expected)||!same(after,edit.after_state.structure)||
    edit.after_state.previewHash!==p.previewHash||edit.request_hash!==hash({operationId:edit.operation_id,previewHash:p.previewHash,command:cmd}))
    conflict();
  return {operationId:edit.operation_id,requestHash:edit.request_hash,kind:"structure_edit",
    previewHash:p.previewHash,command:cmd};
};
const owned=(db,programId,owner)=>{
  const records=db.findRecordsByFilter("paideuo_programs","id = {:programId} && owner = {:owner}","id",0,0,{programId,owner});
  if(records.length!==1)throw new NotFoundError("Program not found.");
  if(records[0].getString("status")!=="draft"||!isNativeCreated(db,programId,owner))conflict();
  for(const table of ["paideuo_blocks","paideuo_program_schedules","paideuo_v2_execution_staging",
    "paideuo_v2_execution_reservations","paideuo_v2_published_executions","paideuo_v2_availability",
    "paideuo_v2_composition_bindings","paideuo_v2_native_authority","paideuo_v2_cutover_authority"]){
    if(rows(db,table,programId,owner).length)conflict();
  }
  const anchorRow=active(db,programId,owner);
  if(!anchorRow)conflict();
  const anchor=publicAnchor(anchorRow);
  if(anchor.revision!==1)conflict();
  return {source:snapshot(db,programId,owner),anchor};
};
const beforeFor=(source,anchor)=>{
  if(!eligible(source))conflict();
  const before=structure(source);
  assertInitial(before,source.revisions[0],anchor);
  return before;
};
const preview=event=>{
  const programId=event.request.pathValue("programId"),owner=event.auth.id,cmd=command(event.requestInfo().body);
  let result;
  event.app.runInTransaction(db=>{
    const {source,anchor}=owned(db,programId,owner);
    result=previewFor(programId,anchor,beforeFor(source,anchor),cmd);
  });
  return event.json(200,result);
};
const confirm=event=>{
  const programId=event.request.pathValue("programId"),owner=event.auth.id,raw=event.requestInfo().body,cmd=command(raw);
  if(typeof raw.operationId!=="string"||!/^hierarchy:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(raw.operationId)||
    typeof raw.previewHash!=="string"||! /^[a-f0-9]{64}$/.test(raw.previewHash))throw new BadRequestError("Confirm a current preview with a stable operation ID.");
  const requestHash=hash({operationId:raw.operationId,previewHash:raw.previewHash,command:cmd});
  let result,replayed=false;
  event.app.runInTransaction(db=>{
    const {source,anchor}=owned(db,programId,owner);
    const prior=source.revisions.find(r=>r.operation_id===raw.operationId);
    if(prior){
      const receipt=source.revisions.some(r=>r.after_state?.kind==="native_relative_days")
        ?require("./program-model-v2-relative-day-authoring.cjs").auditDays(source,programId,anchor).receipts.find(r=>r.operationId===raw.operationId)
        :auditStructure(source,programId);
      if(prior.request_hash!==requestHash||receipt?.operationId!==raw.operationId||
        !same(prior.before_state.anchor,anchor))conflict();
      result=previewFor(programId,anchor,prior.before_state.structure,cmd);
      replayed=true;return;
    }
    const before=beforeFor(source,anchor),p=previewFor(programId,anchor,before,cmd);
    if(raw.previewHash!==p.previewHash)conflict();
    const save=(table,fields)=>{
      const row=new Record(db.findCollectionByNameOrId(table),{owner,program:programId,...fields});
      db.save(row);return row;
    };
    const addContainer=(key,kind,parent,parentInstance)=>{
      const cycle=save("paideuo_v2_cycles",{key,kind,parent,position:1,duration_days:p.durationDays,
        start_offset_days:0,boundary_policy:"fixed",boundary_options:{},objectives:[],policy_overrides:{},revision:1});
      const instance=save("paideuo_v2_cycle_instances",{instance_key:key+"-1",definition:cycle.id,
        parent_instance:parentInstance,ordinal:1,start_relative_day:1,end_relative_day_exclusive:p.durationDays+1,definition_revision:1});
      return {cycle:cycle.id,instance:instance.id};
    };
    const macro=cmd.macrocycleKey?addContainer(cmd.macrocycleKey,"macro","",""):null;
    const meso=addContainer(cmd.mesocycleKey,"meso",macro?.cycle??"",macro?.instance??"");
    const micro=db.findRecordById("paideuo_v2_cycles",before.cycles[0].id);
    micro.set("parent",meso.cycle);micro.set("revision",2);db.save(micro);
    for(const row of before.instances){
      const instance=db.findRecordById("paideuo_v2_cycle_instances",row.id);
      instance.set("parent_instance",meso.instance);instance.set("definition_revision",2);db.save(instance);
    }
    const current=snapshot(db,programId,owner),after=structure(current);
    validateModelGraph(hydrateV2Graph(current,programId));
    if(!same(after,transform(before,anchor,cmd,idsFor(after,cmd))))conflict();
    save("paideuo_v2_revisions",{operation_id:raw.operationId,request_hash:requestHash,kind:"structure_edit",
      before_state:{anchor,structure:before},after_state:{kind:"native_cycle_hierarchy",structure:after,command:cmd,previewHash:p.previewHash},
      affected_ids:[...after.cycles,...after.instances].map(r=>r.id),reason:"Add native cycle hierarchy"});
    auditStructure(snapshot(db,programId,owner),programId);
    result=p;
  });
  return event.json(200,{...result,replayed});
};
module.exports={preview,confirm,eligible,structure,transform,previewFor,auditStructure,command,owned,assertInitial,nativeInitial};
