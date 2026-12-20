import { inspectWorkouts } from "./workoutAuthoringModel.ts";
import type { DraftWorkout } from "./workoutAuthoringModel.ts";
export type TrackDraft={key:string;name:string;workoutKeys:string[]};
export type TrackWorkout=DraftWorkout&{dayIndex:number};
export type TrackCommand={cycleKey:string;tracks:TrackDraft[]};
export type TrackPreview={programId:string;command:TrackCommand;previewHash:string;before:TrackDraft[];after:TrackDraft[];boundWorkouts:number;unboundWorkouts:number;repeatCount:number};
const key=/^track-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const object=(v:unknown):Record<string,unknown>=>{
  if(!v||typeof v!=="object"||Array.isArray(v))throw Error("Invalid programming track data.");
  return v as Record<string,unknown>;
};
const array=(v:unknown)=>{
  if(!Array.isArray(v))throw Error("Invalid programming track list.");
  return v.map(object);
};
export const sameTracks=(a:TrackDraft[],b:TrackDraft[])=>JSON.stringify(a)===JSON.stringify(b);
export function normalizeTracks(value:unknown,workouts:TrackWorkout[]):TrackDraft[]{
  const list=array(value),known=new Set(workouts.map(w=>w.key));
  if(list.length>24)throw Error("At most 24 tracks are supported.");
  const result=list.map(t=>{
    if(Object.keys(t).sort().join(",")!=="key,name,workoutKeys"||typeof t.key!=="string"||!key.test(t.key)||
      typeof t.name!=="string"||!t.name.trim()||t.name.trim().length>100||!Array.isArray(t.workoutKeys)||
      !t.workoutKeys.length||t.workoutKeys.some(k=>typeof k!=="string"||!known.has(k)))
      throw Error("Every track needs a distinct name and at least one workout.");
    return {key:t.key,name:t.name.trim(),workoutKeys:[...t.workoutKeys as string[]].sort()};
  }).sort((a,b)=>a.key.localeCompare(b.key));
  const assigned=result.flatMap(t=>t.workoutKeys);
  if(new Set(result.map(t=>t.key)).size!==result.length||new Set(result.map(t=>t.name.toLowerCase())).size!==result.length||
    new Set(assigned).size!==assigned.length)throw Error("Tracks and workout assignments must be unique.");
  return result;
}
export function inspectTrackDraft(rawTracks:unknown,rawDays:unknown,cycleKey:string){
  const workouts:TrackWorkout[]=[],assigned=new Map<string,string>();
  for(const day of array(rawDays)){
    if(day.cycleKey!==cycleKey||!Number.isSafeInteger(day.dayIndex)||day.recoveryAssignment!=null)throw Error("Unsupported track source.");
    const prescriptions=array(day.prescriptions??[]);
    if(prescriptions.length&&(day.protectedRest===true||!["training","mixed"].includes(String(day.kind))))throw Error("Workout on a rest day.");
    for(const p of prescriptions){
      const {binding,...intention}=p;
      const w=inspectWorkouts([intention])[0];
      if(binding!=null){
        const b=object(binding);
        if(Object.keys(b).sort().join(",")!=="ruleKey,trackKey"||b.ruleKey!==w.key||typeof b.trackKey!=="string")
          throw Error("Unsupported workout binding.");
        assigned.set(w.key,b.trackKey);
      }
      workouts.push({...w,dayIndex:day.dayIndex as number});
    }
  }
  if(new Set(workouts.map(w=>w.key)).size!==workouts.length)throw Error("Duplicate workout identity.");
  const raw=array(rawTracks);
  const tracks=normalizeTracks(raw.map(t=>({key:t.key,name:t.name,workoutKeys:workouts.filter(w=>assigned.get(w.key)===t.key).map(w=>w.key)})),workouts);
  for(const t of tracks){
    const r=raw.find(x=>x.key===t.key)!;
    const entries=workouts.filter(w=>t.workoutKeys.includes(w.key));
    const recurrence=object(r.recurrence),days=[...new Set(entries.map(w=>w.dayIndex))].sort((a,b)=>a-b);
    const rules=array(r.prescriptionRules);
    if(r.temporalBasis!=="cycle_relative"||r.scopeCycleKey!==cycleKey||object(r.range).mode!=="inherit"||
      recurrence.kind!=="each_cycle_instance"||JSON.stringify(recurrence.dayIndices)!==JSON.stringify(days)||
      rules.length!==entries.length||entries.some(w=>{
        const rule=rules.find(x=>x.key===w.key);
        if(!rule)return true;
        const when=object(rule.when),snapshot=object(rule.snapshot);
        return rule.version!==1||Object.keys(when).join(",")!=="dayIndex"||when.dayIndex!==w.dayIndex||
          Object.keys(snapshot).sort().join(",")!=="notes,title"||snapshot.title!==w.title||snapshot.notes!==w.notes;
      }))throw Error("Track rules do not match the bound workouts.");
  }
  if([...assigned.values()].some(k=>!tracks.some(t=>t.key===k)))throw Error("Workout references an unknown track.");
  return {tracks,workouts:workouts.sort((a,b)=>a.dayIndex-b.dayIndex)};
}
export function inspectTrackPreview(value:unknown,programId:string,command:TrackCommand,before:TrackDraft[],workouts:TrackWorkout[]):TrackPreview{
  const p=object(value) as TrackPreview;
  const bound=command.tracks.reduce((n,t)=>n+t.workoutKeys.length,0);
  if(p.programId!==programId||p.command?.cycleKey!==command.cycleKey||typeof p.previewHash!=="string"||!/^[a-f0-9]{64}$/.test(p.previewHash)||
    !Number.isSafeInteger(p.repeatCount)||p.repeatCount<1||p.repeatCount>520||
    p.boundWorkouts!==bound||p.unboundWorkouts!==workouts.length-bound||
    !sameTracks(normalizeTracks(p.command.tracks,workouts),command.tracks)||
    !sameTracks(normalizeTracks(p.before,workouts),before)||
    !sameTracks(normalizeTracks(p.after,workouts),command.tracks)||sameTracks(before,command.tracks))
    throw Error("The track preview does not match the reviewed draft.");
  return p;
}
