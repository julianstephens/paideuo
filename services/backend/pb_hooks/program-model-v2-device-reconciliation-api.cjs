/* oxlint-disable import/no-commonjs */
const registry=require(__hooks+"/program-model-v2-device-registry.cjs");
const sync=require(__hooks+"/program-model-v2-device-sync-api.cjs");
const {explain}=require(__hooks+"/program-model-v2-device-reconciliation.cjs");
const select=(db,table,filter,params)=>db.findRecordsByFilter(
  table,filter,"id",0,0,params);
const diagnostics=event=>{
  const programId=event.request.pathValue("programId"),owner=event.auth.id;
  const registered=registry.context(event.app,programId,owner);
  const {fingerprint,reports}=sync.context(event.app,programId,owner);
  const observed=sync.summary(fingerprint,reports);
  const inventory={
    programId,
    devices:registered.declarations.map(row=>({
      deviceKey:row.getString("device_key"),
    })),
  };
  const receipts=select(event.app,"paideuo_v2_execution_results",
    "program = {:programId} && owner = {:owner}",{programId,owner});
  const confirmed=receipts.map(row=>
    row.getString("execution")+":"+row.getString("attempt_id"));
  const lifecycle=select(event.app,"paideuo_v2_device_lifecycle",
    "program = {:programId} && owner = {:owner}",{programId,owner})
    .map(row=>({
      deviceKey:row.getString("device_key"),
      disposition:row.getString("disposition"),
      replacementDeviceKey:row.getString("replacement_device_key")||null,
    }));
  return event.json(200,explain(inventory,observed,confirmed,lifecycle));
};
module.exports={diagnostics};
