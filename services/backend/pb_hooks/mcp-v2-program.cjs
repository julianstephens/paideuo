/* oxlint-disable import/no-commonjs */
// Explicit V2 MCP operations. Never route a V2 graph through V1 block/week tools.
const id={type:"string",pattern:"^[A-Za-z0-9]{15}$"};
const operationId={type:"string",minLength:1,maxLength:120,
  pattern:"^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$"};
const contract=(name,description,properties,required,readOnly)=>({
  name,description,
  annotations:{readOnlyHint:readOnly,destructiveHint:!readOnly,
    openWorldHint:false},
  inputSchema:{type:"object",properties,required,additionalProperties:false},
});
const tools=[
  contract("get_v2_program_graph",
    "Read the canonical V2 model graph for an owned program. Does not flatten cycles or tracks into V1 weeks.",
    {programId:id},["programId"],true),
  contract("export_v2_program_revision_transfer",
    "Export a portable audited initial V2 graph, server anchor, and confirmed reschedule history. Rejects unsupported publication, availability or composition evidence.",
    {programId:id},["programId"],true),
  contract("import_v2_program_revision_transfer",
    "Atomically import a V2 initial graph, schedule anchor, and provenance-preserving reschedule history into a new owned target draft. Does not enable execution.",
    {programId:id,operationId,document:{type:"object",additionalProperties:true}},
    ["programId","operationId","document"],false),
  contract("export_v2_program_revision_state",
    "Read an audited current V2 draft graph plus confirmed revision evidence; intentionally not importable or executable.",
    {programId:id},["programId"],true),
  contract("export_v2_program_draft",
    "Export an unchanged initial V2 draft as a versioned, hashed graph. Revised drafts and published programs are not exportable.",
    {programId:id},["programId"],true),
  contract("import_v2_program_draft",
    "Import a versioned V2 source graph into an owned program as its first V2 draft. Does not publish workouts or overwrite existing V2 edits.",
    {programId:id,operationId,
      document:{type:"object",additionalProperties:true}},
    ["programId","operationId","document"],false),
];
const readOnly=new Set(["get_v2_program_graph","export_v2_program_draft","export_v2_program_revision_state","export_v2_program_revision_transfer"]);
const names=new Set(tools.map(t=>t.name));
const validId=value=>typeof value==="string"&&/^[A-Za-z0-9]{15}$/.test(value);
const validOperation=value=>typeof value==="string"&&
  /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(value);
const run=(event,principal,name,args)=>{
  if(!names.has(name))throw new BadRequestError("Unknown V2 MCP operation.");
  const expected=["import_v2_program_draft","import_v2_program_revision_transfer"].includes(name)?
    ["programId","operationId","document"]:["programId"];
  if(!args||typeof args!=="object"||Array.isArray(args)||
    Object.keys(args).some(key=>!expected.includes(key))||
    !validId(args.programId)||
    (["import_v2_program_draft","import_v2_program_revision_transfer"].includes(name)&&
      (!validOperation(args.operationId)||!args.document||
        typeof args.document!=="object"||Array.isArray(args.document))))
    throw new BadRequestError("Invalid V2 MCP program arguments.");
  const request={
    app:event.app,auth:{id:principal.ownerId},
    request:{pathValue:()=>args.programId},
    requestInfo:()=>({body:{
      operationId:args.operationId,document:args.document,
    }}),
    json:(status,value)=>({status,value}),
  };
  if(name==="export_v2_program_revision_transfer")
    return require(__hooks+"/program-model-v2-revision-transfer.cjs").exportTransfer(request);
  if(name==="import_v2_program_revision_transfer")
    return require(__hooks+"/program-model-v2-revision-transfer.cjs").importTransfer(request);
  if(name==="export_v2_program_revision_state")
    return require(__hooks+"/program-model-v2-revision-export.cjs").read(request);
  if(name==="get_v2_program_graph")
    return require(__hooks+"/program-model-v2.cjs").read(request);
  const interchange=require(__hooks+"/program-model-v2-interchange.cjs");
  return name==="export_v2_program_draft"?
    interchange.exportDraft(request):interchange.importDraft(request);
};
module.exports={tools,readOnly,names,run};
