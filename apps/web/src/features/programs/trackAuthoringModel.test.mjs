import test from "node:test";
import assert from "node:assert/strict";
import {inspectTrackDraft,normalizeTracks,inspectTrackPreview} from "./trackAuthoringModel.ts";
const a={key:"session-00000000-0000-4000-8000-000000000001",type:"workout",title:"Climb",notes:""};
const b={key:"session-00000000-0000-4000-8000-000000000002",type:"workout",title:"Strength",notes:""};
const key="track-00000000-0000-4000-8000-000000000001";
const command={cycleKey:"micro",tracks:[{key,name:"Climbing",workoutKeys:[a.key]}]};
const days=[{cycleKey:"micro",dayIndex:2,kind:"training",prescriptions:[{...a,binding:{trackKey:key,ruleKey:a.key}},b]}];
const raw=[{key,name:"Climbing",temporalBasis:"cycle_relative",scopeCycleKey:"micro",range:{mode:"inherit"},
  recurrence:{kind:"each_cycle_instance",dayIndices:[2]},prescriptionRules:[{key:a.key,version:1,when:{dayIndex:2},snapshot:{title:a.title,notes:a.notes}}]}];
test("track draft preserves workout identity and verifies explicit source rules",()=>{
  const result=inspectTrackDraft(raw,days,"micro");
  assert.deepEqual(result.tracks,command.tracks);
  assert.equal(result.workouts.length,2);
  assert.throws(()=>inspectTrackDraft([],days,"micro"));
  assert.throws(()=>inspectTrackDraft([{...raw[0],recurrence:{kind:"each_cycle_instance",dayIndices:[3]}}],days,"micro"));
  assert.throws(()=>normalizeTracks([{...command.tracks[0],workoutKeys:[a.key,a.key]}],result.workouts));
});
test("review rejects stale or forged bindings and mismatched counts",()=>{
  const {workouts}=inspectTrackDraft(raw,days,"micro");
  const valid={programId:"p",command,previewHash:"a".repeat(64),before:[],after:command.tracks,boundWorkouts:1,unboundWorkouts:1,repeatCount:2};
  assert.equal(inspectTrackPreview(valid,"p",command,[],workouts).repeatCount,2);
  for(const bad of [{...valid,programId:"foreign"},{...valid,boundWorkouts:2},{...valid,after:[]},{...valid,repeatCount:0}])
    assert.throws(()=>inspectTrackPreview(bad,"p",command,[],workouts));
});
