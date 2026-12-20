import { Badge, Box, Button, Dialog, Flex, Grid, Heading, Input, Portal, Stack, Table, Text, Textarea } from "@chakra-ui/react";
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
import { canvasDays, canAuthorWorkout, dayDate } from "./microcycleCanvasModel";

type Edit = {kind:"days";command:RelativeDayCommand}|{kind:"workouts";command:WorkoutCommand};
type Review = ({kind:"days";preview:RelativeDayPreview}|{kind:"workouts";preview:WorkoutPreview})&{operationId:string};
type Props = { programId:string;cycleKey:string;durationDays:number;initialDays:DayClassification[];
  workouts:TrackWorkout[];tracks:TrackDraft[];dayEditable:boolean;workoutsEditable:boolean;
  hierarchyEditable:boolean;selectedDay:number;onSelectDay:(day:number)=>void;column?:MatrixColumn;
  repeatCount:number;onConfirmed:()=>Promise<unknown>;onManageTracks?:()=>void;onManagePhase?:()=>void;
  onPreviousCycle?:()=>void;onNextCycle?:()=>void };
const dayColor=(kind:DayChoice)=>kind==="protected_rest"?"orange":kind==="rest"?"gray":kind==="unspecified"?"gray":"teal";
const displayKind=(kind:DayChoice)=>kind==="unspecified"?"Unplanned":dayOptions.find(o=>o.value===kind)?.label??kind;

export const MicrocycleCanvas=({programId,cycleKey,durationDays,initialDays,workouts,tracks,
  dayEditable,workoutsEditable,selectedDay,onSelectDay,column,repeatCount,onConfirmed,onManageTracks,onPreviousCycle,onNextCycle}:Props)=>{
  const [choices,setChoices]=useState<Record<number,DayChoice>>(()=>Object.fromEntries(initialDays.map(d=>[d.dayIndex,choiceFor(d)])));
  const [local,setLocal]=useState<{day:number;list:DraftWorkout[]}>();
  const day=Math.min(Math.max(local?.day??selectedDay,1),durationDays);
  const [activeKey,setActiveKey]=useState<string>();
  const [editor,setEditor]=useState<"closed"|"day"|"session">("closed");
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
  const selectedCard=cards[day-1];
  const openDay=(index:number)=>{if(locked||(dirty&&index!==day))return;select(index);setEditor("day");};
  const openSession=(index:number,key:string)=>{if(locked||(dirty&&index!==day))return;select(index);setActiveKey(key);setEditor("session");};
  const addSession=(index:number)=>{
    if(locked||(dirty&&index!==day)||!workoutsEditable||patternChanges.length)return;
    const target=initialDays.find(d=>d.dayIndex===index);
    if(!canAuthorWorkout(target,workoutsEditable,false))return;
    const before=index===day?list:beforeFor(index);
    if(before.length>=12)return;
    const w:DraftWorkout={key:"session-"+crypto.randomUUID(),type:"workout",title:"",notes:""};
    setLocal({day:index,list:[...before,w]});onSelectDay(index);setActiveKey(w.key);setEditor("session");
  };
  const assignedKeys=new Set(tracks.flatMap(t=>t.workoutKeys));
  const trackColors=["teal","purple","orange","blue","pink"] as const;
  const tone=(key:string)=>trackColors[Math.max(0,tracks.findIndex(t=>t.key===key))%trackColors.length];
  const rows=[...tracks.map(t=>({key:t.key,name:t.name,workoutKeys:new Set(t.workoutKeys)})),
    {key:"unassigned",name:"Unassigned sessions",workoutKeys:new Set(workouts.filter(w=>!assignedKeys.has(w.key)).map(w=>w.key))}];
  const canAddOn=(index:number)=>workoutsEditable&&!patternChanges.length&&
    canAuthorWorkout(initialDays.find(d=>d.dayIndex===index),true,false);
  const showReview=!!review;
  const dialogOpen=editor!=="closed"||showReview;
  const closeEditor=()=>{
    if(busy||uncertain)return;
    if(review){setReview(undefined);preview.reset();confirm.reset();}
    setEditor("closed");
  };
  const reviewChanges=()=>{
    if(patternChanges.length)preview.mutate({kind:"days",command});
    else if(dirty&&workoutCommand)preview.mutate({kind:"workouts",command:workoutCommand});
  };
  const savePattern=()=>{
    const edit:Edit|undefined=patternChanges.length?{kind:"days",command}:
      dirty&&workoutCommand?{kind:"workouts",command:workoutCommand}:undefined;
    if(edit)preview.mutate(edit,{onSuccess:validated=>confirm.mutate(validated)});
  };
  const renderCell=(index:number,row:{key:string;name:string;workoutKeys:Set<string>})=>{
    const c=cards[index-1];
    if(c.kind==="protected_rest"||c.kind==="rest")return <Flex minH="72px" align="center" justify="center" bg="bg.muted" borderRadius="sm"><Text fontSize="sm" color="fg.muted">Rest</Text></Flex>;
    const placed=c.workouts.filter(w=>row.key==="unassigned"?
      !tracks.some(t=>t.workoutKeys.includes(w.key)):row.workoutKeys.has(w.key));
    return <Stack gap="1" minW="0">
      {placed.map(w=><Button key={w.key} size="sm" variant="subtle" colorPalette={w.omitted?"gray":tone(row.key)}
        width="100%" minH="72px" height="auto" px="2" py="2" justifyContent="start" textAlign="start"
        whiteSpace="normal" disabled={locked||(dirty&&index!==day)}
        onClick={()=>openSession(index,w.key)} aria-label={"Edit "+w.title+" on day "+index}>
          <Text overflowWrap="anywhere" fontSize="xs">{w.title||"Untitled session"}{w.omitted?" · Omitted":""}</Text>
        </Button>)}
      {row.key==="unassigned"&&canAddOn(index)&&<Button size="xs" variant="outline" width="100%" minH="72px"
        disabled={locked||(dirty&&index!==day)||c.workouts.length>=12}
        onClick={()=>addSession(index)}>+ Add</Button>}
      {!placed.length&&row.key!=="unassigned"&&<Text fontSize="xs" color="fg.muted" textAlign="center">—</Text>}
    </Stack>;
  };
  const editorBody=review?<Stack gap="3">
    <Text fontSize="sm" color="fg.muted">Review the changes before saving them to the draft.</Text>
    {review.kind==="days"?<>
      <Text fontWeight="medium">{review.preview.affectedOccurrences} affected dates across {repeatCount} repeats</Text>
      {review.preview.changes.map(c=><Text key={c.dayIndex} fontSize="sm">Day {c.dayIndex}: {labelFor(c.before)} → {labelFor(c.after)}</Text>)}
    </>:<>
      <Text fontWeight="medium">Day {review.preview.command.dayIndex} · {repeatCount} repeats</Text>
      <Text fontSize="sm">Before: {review.preview.before.map(w=>w.title).join(", ")||"No sessions"}</Text>
      <Text fontSize="sm">After: {review.preview.after.map(w=>w.title).join(", ")||"No sessions"}</Text>
    </>}
    {confirm.isError&&<Notice role="alert">{uncertain?"Save outcome is unknown. Retry the same confirmation.":errorMessage(confirm.error,"Unable to save draft changes.")}</Notice>}
    <Flex gap="2" justify="end">
      <Button size="sm" variant="outline" disabled={busy||uncertain} onClick={closeEditor}>Back</Button>
      <Button size="sm" colorPalette="teal" disabled={busy} loading={confirm.isPending} onClick={()=>confirm.mutate(review)}>
        {uncertain?"Retry save":review.kind==="days"?"Save day pattern":"Save sessions"}
      </Button>
    </Flex>
  </Stack>:editor==="day"?<Stack gap="3">
    <Text fontSize="sm" color="fg.muted">Set the day type for the shared pattern. Protected rest prevents session placement.</Text>
    <Flex gap="2" wrap="wrap">{dayOptions.map(o=><Button key={o.value} size="sm"
      variant={selectedCard.kind===o.value?"solid":"outline"} colorPalette={dayColor(o.value)}
      aria-pressed={selectedCard.kind===o.value} disabled={locked||dirty||!dayEditable}
      onClick={()=>setChoices(old=>({...old,[day]:o.value}))}>
      {o.value==="unspecified"?"Unplanned":o.label}
    </Button>)}</Flex>
    {patternChanges.length>0&&<Text color="fg.muted" fontSize="sm">{patternChanges.length} unsaved day changes</Text>}
    {preview.isError&&<Notice role="alert">{errorMessage(preview.error,"Unable to review day changes.")}</Notice>}
    <Flex gap="2" justify="end">
      <Button size="sm" variant="outline" disabled={busy} onClick={closeEditor}>Close</Button>
      <Button size="sm" colorPalette="teal" disabled={!patternChanges.length||busy} loading={preview.isPending}
        onClick={()=>preview.mutate({kind:"days",command})}>Review day changes</Button>
    </Flex>
  </Stack>:<Stack gap="3">
    <Text color="fg.muted" fontSize="sm">Day {day} · Shared training pattern · {repeatCount} repeats</Text>
    {list.map(w=><Button key={w.key} size="sm" variant={activeKey===w.key?"solid":"outline"}
      colorPalette="teal" justifyContent="start" disabled={locked}
      onClick={()=>setActiveKey(w.key)}>{w.title||"Untitled session"}</Button>)}
    {active&&<>
      <FormField>Session name<Input value={active.title} maxLength={100} disabled={locked||!allowWorkout}
        onChange={e=>patch({title:e.target.value})}/></FormField>
      <FormField>Planning notes<Textarea value={active.notes} rows={3} maxLength={1000} disabled={locked||!allowWorkout}
        onChange={e=>patch({notes:e.target.value})}/></FormField>
      <Text fontSize="xs" color="fg.muted">Training track and components are configured separately until session composition is supported.</Text>
      {allowWorkout&&<Flex gap="2">
        <Button size="xs" variant="outline" disabled={locked||list[0]?.key===activeKey} onClick={()=>move(-1)}>Earlier</Button>
        <Button size="xs" variant="outline" disabled={locked||list[list.length-1]?.key===activeKey} onClick={()=>move(1)}>Later</Button>
        <Button size="xs" variant="outline" colorPalette="red" disabled={locked} onClick={()=>{setList(list.filter(w=>w.key!==activeKey));setActiveKey(undefined);}}>Remove</Button>
      </Flex>}
    </>}
    {allowWorkout&&<Button size="xs" variant="outline" alignSelf="start" disabled={locked||list.length>=12} onClick={add}>+ Add workout</Button>}
    {preview.isError&&<Notice role="alert">{errorMessage(preview.error,"Unable to review session changes.")}</Notice>}
    <Flex gap="2" justify="end">
      <Button size="sm" variant="outline" disabled={busy} onClick={closeEditor}>Close</Button>
      <Button size="sm" colorPalette="teal" disabled={!dirty||!workoutCommand||!allowWorkout||busy}
        loading={preview.isPending} onClick={()=>{if(workoutCommand)preview.mutate({kind:"workouts",command:workoutCommand});}}>
        Review workout changes
      </Button>
    </Flex>
  </Stack>;
  return <Stack gap="3" minW="0">
    <Flex justify="space-between" align="center" gap="2" wrap="wrap">
      <Stack gap="1">
        <Heading as="h4" size="md">{column?(column.mesocycle?column.mesocycle.replace(/[-_]/g," ")+" · ":"")+"Microcycle "+column.ordinal:"Microcycle pattern"}</Heading>
        <Text fontSize="sm" color="fg.muted">{column?column.start+" – "+column.end:durationDays+" days"} · {repeatCount} repeats · Shared day pattern</Text>
      </Stack>
      <Flex gap="2">
        {column&&<Button size="sm" variant="outline" disabled={!onPreviousCycle||locked||dirty||!!patternChanges.length} onClick={onPreviousCycle}>‹ Previous</Button>}
        {column&&<Button size="sm" variant="outline" disabled={!onNextCycle||locked||dirty||!!patternChanges.length} onClick={onNextCycle}>Next cycle ›</Button>}
      </Flex>
    </Flex>
    <Text fontSize="sm" color="fg.muted">Select a day header to change its type. Protected rest prevents training placement.</Text>
    <Box display={{base:"none",md:"block"}} borderWidth="1px" borderRadius="md" overflowX="auto" maxW="100%" aria-label="Microcycle day grid">
      <Table.Root size="sm" aria-label="Microcycle day grid" style={{minWidth:Math.max(760,durationDays*140+187)}}>
        <Table.Header><Table.Row>
          <Table.ColumnHeader position="sticky" left="0" zIndex={2} minW="187px" bg="bg.panel">Training track</Table.ColumnHeader>
          {cards.map(c=><Table.ColumnHeader key={c.day} minW="134px" textAlign="center" bg="bg.panel" cursor="pointer"
            onClick={event=>{if((event.target as HTMLElement).closest("button"))return;openDay(c.day);}}>
            <Button variant="ghost" size="sm" display="flex" mx="auto" colorPalette="teal"
              aria-label={"Edit day "+c.day} aria-pressed={c.day===day}
              disabled={locked||(dirty&&c.day!==day)} onClick={()=>openDay(c.day)}>Day {c.day} ▾</Button>
            <Text fontSize="xs" color="fg.muted">{dayDate(column?.start,c.day)?.slice(5)??"Day "+c.day}</Text>
            <Badge colorPalette={dayColor(c.kind)}>{displayKind(c.kind)}</Badge>
          </Table.ColumnHeader>)}
        </Table.Row></Table.Header>
        <Table.Body>
          {rows.map(row=><Table.Row key={row.key}>
            <Table.Cell position="sticky" left="0" zIndex={1} bg="bg.panel" minW="187px">
              <Flex gap="2" align="center"><Box w="2" h="2" bg={row.key==="unassigned"?"gray.500":tone(row.key)+".500"} borderRadius="sm"/><Text fontWeight="semibold">{row.name}</Text></Flex>
              {row.key==="unassigned"&&<Text fontSize="xs" color="fg.muted">Assign via tracks</Text>}
            </Table.Cell>
            {cards.map(c=><Table.Cell key={c.day} verticalAlign="middle" minW="134px" minH="90px">
              {renderCell(c.day,row)}
            </Table.Cell>)}
          </Table.Row>)}
        </Table.Body>
      </Table.Root>
    </Box>
    <Stack display={{base:"flex",md:"none"}} gap="3" role="group" aria-label="Focused day planner">
      <Grid templateColumns="repeat(4,minmax(0,1fr))" gap="1">
        {cards.map(c=><Button key={c.day} size="sm" variant={c.day===day?"solid":"outline"}
          colorPalette={c.day===day?"teal":"gray"} aria-pressed={c.day===day}
          aria-label={"Select day "+c.day} disabled={locked||(dirty&&c.day!==day)}
          onClick={()=>select(c.day)}>Day {c.day}</Button>)}
      </Grid>
      <Flex align="center" justify="space-between" gap="2">
        <Heading as="h5" size="sm">Day {day} · {dayDate(column?.start,day)??"Relative day"}</Heading>
        <Button size="sm" variant="outline" aria-label={"Edit day "+day}
          disabled={locked||!dayEditable} onClick={()=>openDay(day)}>{displayKind(selectedCard.kind)} ▾</Button>
      </Flex>
      {rows.map(row=><Box key={row.key} borderWidth="1px" borderRadius="md" p="3" bg="bg.panel">
        <Flex gap="2" align="center" mb="2"><Box w="2" h="2" bg={row.key==="unassigned"?"gray.500":tone(row.key)+".500"} borderRadius="sm"/><Text fontSize="sm" fontWeight="semibold">{row.name}</Text></Flex>
        {renderCell(day,row)}
      </Box>)}
    </Stack>
    {onManageTracks&&<Button size="sm" colorPalette="teal" variant="ghost" alignSelf="start" onClick={onManageTracks} disabled={locked||dirty||!!patternChanges.length}>+ Add training track</Button>}
    {workoutsEditable&&<Text fontSize="xs" color="fg.muted">Save session intentions before assigning them to tracks. A session without a track is not counted in the timeline.</Text>}
    {preview.isError&&!dialogOpen&&<Notice role="alert">{errorMessage(preview.error,"Unable to preview draft changes.")}</Notice>}
    <Flex position="sticky" bottom="0" bg="bg.panel" py="3" px="3" borderTopWidth="1px" justify="space-between" align="center" gap="3" wrap="wrap" zIndex={3}>
      <Text fontSize="sm" color="fg.muted">{patternChanges.length||dirty?"Unsaved draft changes":"Editing shared pattern · "+repeatCount+" repeats"}</Text>
      <Flex gap="2">
        {dayEditable&&command.days.length<durationDays&&<Button size="sm" variant="outline" disabled={locked||dirty}
          onClick={()=>setChoices(old=>({...old,...Object.fromEntries(cards.filter(c=>c.kind==="unspecified").map(c=>[c.day,"training" as const]))}))}>Mark remaining days training</Button>}
        {(patternChanges.length>0||dirty)&&<Button size="sm" variant="outline" disabled={busy}
          onClick={()=>{setLocal(undefined);setActiveKey(undefined);setChoices(Object.fromEntries(initialDays.map(d=>[d.dayIndex,choiceFor(d)])));setEditor("closed");}}>Discard changes</Button>}
        <Button size="sm" variant="outline" disabled={busy||(!patternChanges.length&&!dirty)||(!patternChanges.length&&!workoutCommand)} onClick={reviewChanges}>Preview impact</Button>
        <Button size="sm" colorPalette="teal" disabled={busy||(!patternChanges.length&&!dirty)||(!patternChanges.length&&!workoutCommand)}
          loading={preview.isPending||confirm.isPending} onClick={savePattern}>Save pattern</Button>
      </Flex>
    </Flex>
    <Dialog.Root open={dialogOpen} onOpenChange={event=>{if(!event.open)closeEditor();}} closeOnEscape={!busy&&!uncertain}
      closeOnInteractOutside={false} size="lg" scrollBehavior="inside">
      <Portal><Dialog.Backdrop/><Dialog.Positioner justifyContent={editor==="session"&&!showReview?"flex-end":"center"}><Dialog.Content maxW="100vw" w={editor==="session"&&!showReview?"440px":undefined} minH={editor==="session"&&!showReview?"100dvh":undefined} borderRadius={editor==="session"&&!showReview?"0":undefined}>
        <Dialog.Header><Dialog.Title>{showReview?"Review draft changes":editor==="day"?"Day "+day+" · Day type":active?.title||"Session editor"}</Dialog.Title></Dialog.Header>
        <Dialog.Body><Stack gap="3">{editorBody}</Stack></Dialog.Body>
      </Dialog.Content></Dialog.Positioner></Portal>
    </Dialog.Root>
  </Stack>;
};
