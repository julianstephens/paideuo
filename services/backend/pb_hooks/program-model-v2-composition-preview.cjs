/* oxlint-disable import/no-commonjs */
const {composeProjectedWorkouts}=require("./program-model-v2-composition.cjs");
const {addCivilDays}=require("./program-model-v2-projection.cjs");

// Assemble a read-only composition from server-owned authored model,
// projected contributions, and versioned binding decisions. A projected
// contribution remains distinct from its future executable session identity.
const protectedRestDates=({model,programStartLocalDate,range})=>{
  const dates=new Set();
  for(const day of model.relativeDays??[]){
    if(!day.protectedRest)continue;
    for(const instance of model.instances??[]){
      if(instance.cycleKey!==day.cycleKey)continue;
      const date=addCivilDays(programStartLocalDate,
        instance.startRelativeDay+day.dayIndex-2);
      if(date>=range.start&&date<=range.end)dates.add(date);
    }
  }
  return [...dates].sort();
};
const previewComposition=({model,plan,programStartLocalDate,availability,
  storedBindings=null,revision=null})=>{
  if(!plan||!Array.isArray(plan.prescriptionContributions))
    throw Error("A projected prescription plan is required");
  const bindings=storedBindings??[];
  if(!Array.isArray(bindings))throw Error("Stored composition bindings must be an array");
  // An authenticated draft may already contain confirmed reschedules.
  // The persisted planned date is authoritative over the source recurrence.
  const contributions=plan.prescriptionContributions.map(c=>({
    ...c,plannedLocalDate:c.persistedPlannedLocalDate??c.plannedLocalDate,
  }));
  const rest=protectedRestDates({model,programStartLocalDate,range:plan.range});
  const assessment=composeProjectedWorkouts({
    contributions,bindings,availability,protectedDates:rest,
  });
  const status=storedBindings===null?"unconfigured":"configured";
  const unknown=[...assessment.unknown];
  if(status==="unconfigured"&&contributions.length===0)
    unknown.push({code:"composition_unconfigured",severity:"unknown"});
  const conflicts=[...assessment.conflicts];
  // A composable plan is not publishable while underlying projection
  // diagnostics remain unresolved. Do not conflate this with publication.
  const ready=status==="configured"&&assessment.ready&&
    plan.conflicts.length===0&&plan.unknown.length===0;
  return {status,revision,ready,publishEnabled:false,
    workouts:assessment.workouts,conflicts,warnings:assessment.warnings,
    unknown,protectedDates:rest};
};
module.exports={previewComposition,protectedRestDates};
