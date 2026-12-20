import { Badge, Box, Button, Flex, Grid, Heading, Input, Stack, Text, Textarea } from "@chakra-ui/react";
import { useMutation } from "@tanstack/react-query";
import { ClientResponseError } from "pocketbase";
import { useState } from "react";
import { FormField, Notice } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { errorMessage } from "./programs";
import { choiceFor, commandFor, dayChanges, dayOptions, inspectRelativeDayPreview, labelFor } from "./relativeDayModel";
import type { DayChoice, DayClassification, RelativeDayCommand, RelativeDayPreview } from "./relativeDayModel";
import { inspectWorkoutPreview, normalizedWorkouts, sameWorkouts } from "./workoutAuthoringModel";
import type { DraftWorkout, WorkoutCommand, WorkoutPreview } from "./workoutAuthoringModel";
import type { TrackDraft, TrackWorkout } from "./trackAuthoringModel";
import type { MatrixColumn } from "./programMatrixModel";
import { canvasDays, canAuthorWorkout, dayDate, dayPage } from "./microcycleCanvasModel";

type Edit = {kind:"days";command:RelativeDayCommand}|{kind:"workouts";command:WorkoutCommand};
type Review = ({kind:"days";preview:RelativeDayPreview}|{kind:"workouts";preview:WorkoutPreview})&{operationId:string};
type Props = { programId:string;cycleKey:string;durationDays:number;initialDays:DayClassification[];
  workouts:TrackWorkout[];tracks:TrackDraft[];dayEditable:boolean;workoutsEditable:boolean;
  hierarchyEditable:boolean;selectedDay:number;onSelectDay:(day:number)=>void;column?:MatrixColumn;
  repeatCount:number;onConfirmed:()=>Promise<unknown>;onManageTracks?:()=>void;onManagePhase?:()=>void };
const dayColor=(kind:DayChoice)=>kind==="protected_rest"?"orange":kind==="rest"?"gray":kind==="unspecified"?"gray":"teal";
const displayKind=(kind:DayChoice)=>kind==="unspecified"?"Unplanned":dayOptions.find(o=>o.value===kind)?.label??kind;
const pageSize=8;

export const MicrocycleCanvas=({programId,cycleKey,durationDays,initialDays,workouts,tracks,
  dayEditable,workoutsEditable,hierarchyEditable,selectedDay,onSelectDay,column,repeatCount,onConfirmed,onManageTracks,onManagePhase}:Props)=>{
  const [choices,setChoices]=useState<Record<number,DayChoice>>(()=>Object.fromEntries(initialDays.map(d=>[d.dayIndex,choiceFor(d)])));
  const [local,setLocal]=useState<{day:number;list:DraftWorkout[]}>();
  const day=Math.min(Math.max(local?.day??selectedDay,1),durationDays);
  const [activeKey,setActiveKey]=useState<string>();
  const [review,setReview]=useState<Review>();
  const [finished,setFinished]=useState(false),[uncertain,setUncertain]=useState(false);
  const command=commandFor(cycleKey,durationDays,choices);
  const patternChanges=dayChanges(initialDays,command.days);
  const saved=workouts.filter(w=>w.dayIndex===day).map(({key,type,title,notes})=>({key,type,title,notes}));
  const list=local?.day===day?local.list:saved;
  const dirty=!sameWorkouts(saved,list);
  const selected=initialDays.find(d=>d.dayIndex===day);
  const allowWorkout=canAuthorWorkout(selected,workoutsEditable,!!patternChanges.length);
  const url="/api/paideuo/programs/"+encodeURIComponent(programId)+"/v2";
  const beforeFor=(index:number)=>workouts.filter(w=>w.dayIndex===index).map(({key,type,title,notes})=>({key,type,title,notes}));
  const preview=useMutation({retry:false,mutationFn:async(edit:Edit):Promise<Review>=>{
    if(edit.kind==="days"){
      const p=inspectRelativeDayPreview(await apiRequest<unknown>(url+"/relative-days/preview","POST",edit.command),programId,durationDays,edit.command,initialDays);
      if(p.instanceCount!==repeatCount)throw Error("The reviewed repeat count changed.");
      return {kind:"days",preview:p,operationId:"relative-days:"+crypto.randomUUID()};
    }
    const p=inspectWorkoutPreview(await apiRequest<unknown>(url+"/workouts/preview","POST",edit.command),programId,edit.command,beforeFor(edit.command.dayIndex));
    if(p.repeatCount!==repeatCount)throw Error("The reviewed repeat count changed.");
    return {kind:"workouts",preview:p,operationId:"workouts:"+crypto.randomUUID()};
  },onSuccess:p=>{setReview(p);setUncertain(false);}});
  const confirm=useMutation({retry:false,mutationFn:async(r:Review)=>{
    const p=r.preview;
    const payload={...p.command,previewHash:p.previewHash,operationId:r.operationId};
    if(r.kind==="days"){
      const result=inspectRelativeDayPreview(await apiRequest<unknown>(url+"/relative-days/confirm","POST",payload),programId,durationDays,r.preview.command,initialDays);
      if(result.previewHash!==p.previewHash||result.instanceCount!==repeatCount)throw Error("Confirmation did not match the reviewed day pattern.");
    }else{
      const result=inspectWorkoutPreview(await apiRequest<unknown>(url+"/workouts/confirm","POST",payload),programId,r.preview.command,beforeFor(r.preview.command.dayIndex));
      if(result.previewHash!==p.previewHash||result.repeatCount!==repeatCount)throw Error("Confirmation did not match the reviewed workouts.");
    }
  },onSuccess:async()=>{setFinished(true);setUncertain(false);await onConfirmed();},
    onError:e=>setUncertain(!(e instanceof ClientResponseError&&e.status>=400&&e.status<500&&e.status!==408&&e.status!==429))});
  const busy=preview.isPending||confirm.isPending||finished,locked=busy||!!review;
  const select=(index:number)=>{if(!locked&&!dirty){onSelectDay(index);setLocal(undefined);setActiveKey(undefined);}};
  const setList=(next:DraftWorkout[])=>setLocal({day,list:next});
  const add=()=>{if(!allowWorkout||locked||list.length>=12)return;
    const w:DraftWorkout={key:"session-"+crypto.randomUUID(),type:"workout",title:"",notes:""};
    setList([...list,w]);setActiveKey(w.key);};
  const active=list.find(w=>w.key===activeKey);
  const patch=(p:Partial<DraftWorkout>)=>setList(list.map(w=>w.key===activeKey?{...w,...p}:w));
  const move=(delta:number)=>{
    const i=list.findIndex(w=>w.key===activeKey),j=i+delta;
    if(i<0||j<0||j>=list.length)return;
    const next=[...list];[next[i],next[j]]=[next[j],next[i]];setList(next);
  };
  let workoutCommand:WorkoutCommand|undefined;
  try{const normalized=normalizedWorkouts(list);if(!sameWorkouts(normalized,saved))workoutCommand={cycleKey,dayIndex:day,workouts:normalized};}
  catch{ /* An empty title is an unsaved draft, never a server command. */ }
  const cards=canvasDays(durationDays,initialDays,workouts,tracks,choices,day,local?.day===day?list:undefined,column?.ordinal);
  const page=dayPage(day,pageSize),visible=cards.slice(page*pageSize,(page+1)*pageSize);
  const selectedCard=cards[day-1];
  const goPage=(delta:number)=>select(Math.min(durationDays,Math.max(1,(page+delta)*pageSize+1)));
  return <Stack gap="4" minW="0">
    <Flex justify="space-between" align="center" gap="2" wrap="wrap">
      <Stack gap="0">
        <Heading as="h4" size="md">{column?"Microcycle "+column.ordinal:"Training pattern"}</Heading>
        <Text fontSize="sm" color="fg.muted">{column?column.start+" – "+column.end:durationDays+" days"} · {repeatCount} repeats</Text>
      </Stack>
      {onManageTracks&&<Button variant="outline" size="sm" disabled={locked||dirty||!!patternChanges.length} onClick={onManageTracks}>Manage tracks</Button>}
    </Flex>
    {hierarchyEditable&&onManagePhase&&<Flex p="3" borderWidth="1px" borderRadius="md" gap="2" align="center" wrap="wrap">
      <Text fontSize="sm" flex="1">Want to group these cycles into phases? Do that before saving your first day pattern.</Text>
      <Button size="sm" variant="outline" disabled={locked||dirty||!!patternChanges.length} onClick={onManagePhase}>Configure phases</Button>
    </Flex>}
    {!dayEditable&&initialDays.length===0&&<Text fontSize="sm" color="fg.muted">No classified days.</Text>}
    <Flex gap="2" align="center" justify="space-between" wrap="wrap">
      <Text fontSize="sm" color="fg.muted">{command.days.length} / {durationDays} days planned · {workouts.length} saved workouts</Text>
      {dayEditable&&command.days.length<durationDays&&<Button size="xs" variant="outline" disabled={locked||dirty} onClick={()=>setChoices(old=>({...old,...Object.fromEntries(cards.filter(c=>c.kind==="unspecified").map(c=>[c.day,"training" as const]))}))}>Mark unplanned days as training</Button>}
      {durationDays>pageSize&&<Flex align="center" gap="2">
        <Button size="xs" variant="outline" disabled={page===0||locked||dirty} onClick={()=>goPage(-1)}>Previous days</Button>
        <Text fontSize="xs">{visible[0].day}–{visible[visible.length-1].day}</Text>
        <Button size="xs" variant="outline" disabled={(page+1)*pageSize>=durationDays||locked||dirty} onClick={()=>goPage(1)}>Next days</Button>
      </Flex>}
    </Flex>
    <Grid templateColumns={{base:"minmax(0, 1fr)",xl:"minmax(0, 1fr) minmax(260px, 320px)"}} gap="3" alignItems="start">
      <Grid templateColumns={{base:"repeat(2,minmax(0,1fr))",md:"repeat(4,minmax(0,1fr))"}} gap="2" aria-label="Microcycle day canvas">
        {visible.map(c=><Box key={c.day} p="2" minW="0" borderWidth="1px" borderColor={c.day===day?"teal.500":"border"} borderRadius="lg"
          bg={c.day===day?"bg.subtle":"bg.panel"} cursor="pointer"
          onClick={event=>{if((event.target as HTMLElement).closest("button"))return;select(c.day);}}>
          <Button variant="ghost" width="100%" justifyContent="space-between" size="sm" px="1" aria-pressed={c.day===day}
            aria-label={"Edit day "+c.day} disabled={(dirty||locked)&&c.day!==day} onClick={()=>select(c.day)}>
            <Text fontWeight="semibold">Day {c.day}</Text><Text fontSize="xs" color="fg.muted">{dayDate(column?.start,c.day)?.slice(5)}</Text>
          </Button>
          <Stack gap="2" minH="104px" pt="1">
            <Badge alignSelf="start" colorPalette={dayColor(c.kind)}>{displayKind(c.kind)}</Badge>
            {c.workouts.length?c.workouts.map(w=><Button key={w.key} size="sm" variant="subtle" colorPalette={w.omitted?"gray":"teal"}
              height="auto" minH="9" whiteSpace="normal" textAlign="start" justifyContent="start" p="2"
              disabled={(dirty||locked)&&c.day!==day} onClick={()=>{select(c.day);setActiveKey(w.key);}}>
              <Stack gap="0" minW="0"><Text overflowWrap="anywhere">{w.title||"Untitled workout"}</Text>
                {w.omitted&&<Text fontSize="xs">Omitted this cycle</Text>}{w.track&&<Text fontSize="xs" color="fg.muted">{w.track}</Text>}</Stack>
            </Button>):<Text fontSize="xs" color="fg.muted">{c.kind==="unspecified"?"Choose day type":c.kind==="training"||c.kind==="mixed"?"No workouts":"Recovery"}</Text>}
            {workoutsEditable&&(c.kind==="training"||c.kind==="mixed")&&<Button size="xs" variant="outline" disabled={locked||!!patternChanges.length||c.workouts.length>=12||(dirty&&day!==c.day)}
              onClick={()=>{if(c.day===day)add();else {select(c.day);const w:DraftWorkout={key:"session-"+crypto.randomUUID(),type:"workout",title:"",notes:""};setLocal({day:c.day,list:[...beforeFor(c.day),w]});setActiveKey(w.key);}}}>+ Workout</Button>}
          </Stack>
        </Box>)}
      </Grid>
      <Stack borderWidth="1px" borderRadius="lg" p="3" bg="bg.panel" gap="3" minW="0" aria-label={"Day "+day+" editor"}>
        <Flex justify="space-between" align="center"><Heading as="h5" size="sm">Day {day}</Heading>
          <Badge colorPalette={dayColor(selectedCard.kind)}>{displayKind(selectedCard.kind)}</Badge></Flex>
        {dayEditable&&<>
          <Text fontSize="sm" fontWeight="medium">Day type</Text>
          <Flex wrap="wrap" gap="1">{dayOptions.map(o=><Button key={o.value} size="xs" variant={selectedCard.kind===o.value?"solid":"outline"}
            aria-pressed={selectedCard.kind===o.value} colorPalette={dayColor(o.value)} disabled={locked||dirty} onClick={()=>setChoices(old=>({...old,[day]:o.value}))}>{o.value==="unspecified"?"Unplanned":o.label}</Button>)}</Flex>
          {patternChanges.length>0&&!review&&<Stack gap="2">
            <Text fontSize="sm">{patternChanges.length} unsaved day changes</Text>
            <Button size="sm" colorPalette="teal" disabled={busy} onClick={()=>preview.mutate({kind:"days",command})}>Review day changes</Button>
            <Button size="xs" variant="ghost" disabled={busy} onClick={()=>setChoices(Object.fromEntries(initialDays.map(d=>[d.dayIndex,choiceFor(d)])))}>Discard day changes</Button>
          </Stack>}
          <Text fontSize="xs" color="fg.muted">Finish planning day types before saving the first workout. Day types then become read only.</Text>
        </>}
        <Heading as="h6" size="xs">Workouts</Heading>
        {list.map(w=><Button key={w.key} size="sm" variant={activeKey===w.key?"solid":"outline"} colorPalette="teal" height="auto" whiteSpace="normal" justifyContent="start"
          onClick={()=>setActiveKey(w.key)} disabled={locked}>{w.title||"Untitled workout"}</Button>)}
        {allowWorkout&&<Button size="sm" variant="outline" disabled={locked||list.length>=12} onClick={add}>+ Add workout</Button>}
        {!allowWorkout&&list.length===0&&<Text fontSize="sm" color="fg.muted">{patternChanges.length?"Save day changes to edit workouts.":selectedCard.kind==="unspecified"?"Plan this day before adding workouts.":selectedCard.kind==="training"||selectedCard.kind==="mixed"?"No editable workouts":"No training planned"}</Text>}
        {active&&allowWorkout&&<Stack gap="2">
          <FormField>Workout title<Input value={active.title} maxLength={100} disabled={locked} onChange={e=>patch({title:e.target.value})}/></FormField>
          <FormField>Planning notes<Textarea value={active.notes} maxLength={1000} rows={3} disabled={locked} onChange={e=>patch({notes:e.target.value})}/></FormField>
          <Flex gap="1" wrap="wrap">
            <Button size="xs" variant="outline" disabled={locked||list[0]?.key===activeKey} onClick={()=>move(-1)}>Earlier</Button>
            <Button size="xs" variant="outline" disabled={locked||list[list.length-1]?.key===activeKey} onClick={()=>move(1)}>Later</Button>
            <Button size="xs" variant="outline" colorPalette="red" disabled={locked} onClick={()=>{setList(list.filter(w=>w.key!==activeKey));setActiveKey(undefined);}}>Remove</Button>
          </Flex>
        </Stack>}
        {active&&!allowWorkout&&active.notes&&<Text fontSize="sm" whiteSpace="pre-wrap">{active.notes}</Text>}
        {dirty&&!review&&<Stack gap="1">
          <Button size="sm" colorPalette="teal" disabled={busy||!workoutCommand||!allowWorkout} onClick={()=>{if(workoutCommand)preview.mutate({kind:"workouts",command:workoutCommand});}}>Review workout changes</Button>
          <Button size="xs" variant="ghost" disabled={busy} onClick={()=>{setLocal(undefined);setActiveKey(undefined);}}>Discard workout changes</Button>
        </Stack>}
        {preview.isError&&<Notice role="alert">{errorMessage(preview.error,"Unable to review changes.")}</Notice>}
        {review&&<Stack borderWidth="1px" borderRadius="md" p="2" gap="2">
          <Heading as="h6" size="xs">Review changes</Heading>
          {review.kind==="days"?<>
            <Text fontSize="sm">{review.preview.affectedOccurrences} affected dates across {repeatCount} repeats</Text>
            {review.preview.changes.map(c=><Text key={c.dayIndex} fontSize="xs">Day {c.dayIndex}: {labelFor(c.before)} → {labelFor(c.after)}</Text>)}
          </>:<>
            <Text fontSize="sm">Day {review.preview.command.dayIndex} · {repeatCount} repeats</Text>
            <Text fontSize="xs">Before: {review.preview.before.map(w=>w.title).join(", ")||"No workouts"}</Text>
            <Text fontSize="xs">After: {review.preview.after.map(w=>w.title).join(", ")||"No workouts"}</Text>
          </>}
          {confirm.isError&&<Notice role="alert">{uncertain?"The outcome is unknown. Retry the same confirmation.":errorMessage(confirm.error,"Unable to save changes.")}</Notice>}
          <Button size="sm" colorPalette="teal" disabled={busy} loading={confirm.isPending} onClick={()=>confirm.mutate(review)}>{uncertain?"Retry confirmation":review.kind==="days"?"Save day pattern":"Save workouts"}</Button>
          <Button size="xs" variant="ghost" disabled={busy||uncertain} onClick={()=>{setReview(undefined);setUncertain(false);preview.reset();confirm.reset();}}>Cancel review</Button>
        </Stack>}
      </Stack>
    </Grid>
  </Stack>;
};
