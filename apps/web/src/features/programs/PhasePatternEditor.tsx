import { Badge, Box, Button, Dialog, Flex, Heading, Input, NativeSelect, Portal, Stack, Table, Text, Textarea, useBreakpointValue } from "@chakra-ui/react";
import { useMutation } from "@tanstack/react-query";
import { ClientResponseError } from "pocketbase";
import { useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { cellEquals, selectMatrixCell, matrixRows, copyMatrixCells, pasteMatrixCells } from "./phaseMatrixClipboard";
import type { MatrixCell, MatrixSelection, MatrixClipboard } from "./phaseMatrixClipboard";
import { moveTrack, orderedTracks } from "./phaseTrackOrder";
import { colorForTrack, trackColorMap, unassignedColor } from "./phaseTrackColors";
import { FormField, Notice } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { errorMessage } from "./programs";
import type { Phase, PhasePlan } from "./PhaseProgramWorkspace";

export type PhaseWorkout={key:string;type:"workout";title:string;notes:string};
export type PhaseDay={dayIndex:number;kind:"training"|"mixed"|"rest";protectedRest:boolean;workouts:PhaseWorkout[]};
export type PhaseTrack={key:string;name:string;workoutKeys:string[];repeatAssignments?:{workoutKey:string;ordinals:number[]}[]};
export type PhasePattern={days:PhaseDay[];tracks:PhaseTrack[];trackOrder?:string[]};
type Command=PhasePattern&{phaseKey:string};
const emptyPattern:PhasePattern={days:[],tracks:[]};
const dayLabel=(d:PhaseDay|undefined)=>!d?"Unplanned":d.protectedRest?"Protected rest":d.kind==="rest"?"Rest":d.kind==="mixed"?"Mixed":"Training";
export const PhasePatternEditor=({plan,phase,ordinal,clipboard,onCopy,onConfirmed,onBack}:{plan:PhasePlan;phase:Phase;ordinal:number;clipboard?:MatrixClipboard;onCopy:(value:MatrixClipboard)=>void;onConfirmed:()=>Promise<unknown>;onBack:()=>void})=>{
  const current=plan.patterns[phase.key]??emptyPattern;
  const [draft,setDraft]=useState<PhasePattern>(current);
  const [dialog,setDialog]=useState<"day"|"track"|"session"|"paste"|"reorder"|null>(null);
  const [selection,setSelection]=useState<MatrixSelection>();
  const [matrixMessage,setMatrixMessage]=useState("");
  const [pasteCount,setPasteCount]=useState(0);
  const gridRef=useRef<HTMLDivElement>(null);
  const dragKey=useRef<string|undefined>(undefined);
  const [dropTarget,setDropTarget]=useState<{key:string;after:boolean}>();
  const [selectedDay,setSelectedDay]=useState(1);
  const [activeKey,setActiveKey]=useState("");
  const [repeatText,setRepeatText]=useState("");
  const [pending,setPending]=useState<(Command&{operationId:string;previewHash:string})>();
  const [uncertain,setUncertain]=useState(false);
  const root="/api/paideuo/programs/"+encodeURIComponent(plan.programId)+"/v2/phase-pattern";
  const save=useMutation({retry:false,mutationFn:async(orderedDraft?:PhasePattern)=>{
    let request=pending;
    if(!request){
      const submitted=orderedDraft??draft;
      const order=orderedDraft||dialog==="reorder"?submitted.trackOrder:undefined;
      const command:Command={phaseKey:phase.key,days:submitted.days,...(order?{trackOrder:order}:{}),tracks:submitted.tracks.map(t=>{
        const {repeatAssignments,...rest}=t;
        const selection=(repeatAssignments??[]).filter(r=>t.workoutKeys.includes(r.workoutKey)&&r.workoutKey!==activeKey);
        if(!orderedDraft&&dialog==="session"&&t.workoutKeys.includes(activeKey)&&repeatText.trim())selection.push({workoutKey:activeKey,ordinals:repeatText.split(",").map(x=>Number(x.trim()))});
        else if(orderedDraft||dialog!=="session")return t;
        return {...rest,...(selection.length?{repeatAssignments:selection}:{})};
      })};
      const preview=await apiRequest<{command:Command;previewHash:string;repeatCount:number}>(root+"/preview","POST",command);
      if(preview.command.phaseKey!==phase.key||preview.repeatCount!==phase.repeatCount||! /^[a-f0-9]{64}$/.test(preview.previewHash))
        throw Error("Phase changed; refresh and try again.");
      request={...preview.command,operationId:"phase-pattern:"+crypto.randomUUID(),previewHash:preview.previewHash};setPending(request);
    }
    const result=await apiRequest<PhasePlan>(root+"/confirm","POST",request);
    if(result.programId!==plan.programId||!result.patterns?.[phase.key]||(request.trackOrder&&JSON.stringify(result.patterns[phase.key].trackOrder)!==JSON.stringify(request.trackOrder)))throw Error("Saved phase could not be verified.");
    return result;
  },onSuccess:async()=>{await onConfirmed();setDialog(null);setPending(undefined);setUncertain(false);setMatrixMessage("");},
  onError:(e,orderedDraft)=>{if(orderedDraft)setDialog("reorder");const rejected=e instanceof ClientResponseError&&e.status>=400&&e.status<500&&e.status!==408&&e.status!==429;
    setUncertain(!rejected);if(rejected)setPending(undefined);}});
  const locked=save.isPending||uncertain;
  const day=draft.days.find(d=>d.dayIndex===selectedDay);
  const active=day?.workouts.find(w=>w.key===activeKey);
  const track=draft.tracks.find(t=>t.key===activeKey);
  const open=(kind:typeof dialog,index=1,key="")=>{if(locked)return;setDraft(current);setSelectedDay(index);setActiveKey(key);setRepeatText(current.tracks.flatMap(t=>t.repeatAssignments??[]).find(r=>r.workoutKey===key)?.ordinals.join(", ")??"");setDialog(kind);save.reset();};
  const close=()=>{if(!locked){setDialog(null);setDraft(current);setPending(undefined);save.reset();}};
  const changeDay=(choice:string)=>{
    if(day?.workouts.length&&["rest","protected","unplanned"].includes(choice))return;
    setDraft(old=>({...old,days:[...old.days.filter(d=>d.dayIndex!==selectedDay),...(choice==="unplanned"?[]:[{dayIndex:selectedDay,
      kind:(choice==="protected"?"rest":choice) as PhaseDay["kind"],protectedRest:choice==="protected",workouts:day?.workouts??[]}])].sort((a,b)=>a.dayIndex-b.dayIndex)}));
  };
  const addSession=(index:number,trackKey="")=>{
    if(locked)return;
    const w:PhaseWorkout={key:"session-"+crypto.randomUUID(),type:"workout",title:"",notes:""};
    const d=current.days.find(x=>x.dayIndex===index)??{dayIndex:index,kind:"training" as const,protectedRest:false,workouts:[]};
    setDraft({...current,days:[...current.days.filter(x=>x.dayIndex!==index),{...d,workouts:[...d.workouts,w]}].sort((a,b)=>a.dayIndex-b.dayIndex),
      tracks:current.tracks.map(t=>t.key===trackKey?{...t,workoutKeys:[...t.workoutKeys,w.key]}:t)});
    setSelectedDay(index);setActiveKey(w.key);setRepeatText("");setDialog("session");save.reset();
  };
  const patchSession=(patch:Partial<PhaseWorkout>)=>setDraft(old=>({...old,days:old.days.map(d=>d.dayIndex===selectedDay?{...d,workouts:d.workouts.map(w=>w.key===activeKey?{...w,...patch}:w)}:d)}));
  const removeSession=()=>{setDraft(old=>({...old,days:old.days.map(d=>({...d,workouts:d.workouts.filter(w=>w.key!==activeKey)})),
    tracks:old.tracks.map(t=>({...t,workoutKeys:t.workoutKeys.filter(k=>k!==activeKey),repeatAssignments:t.repeatAssignments?.filter(r=>r.workoutKey!==activeKey)}))}));setActiveKey("");};
  const addTrack=()=>{if(locked)return;const t:PhaseTrack={key:"track-"+crypto.randomUUID(),name:"",workoutKeys:[]};setDraft({...current,tracks:[...current.tracks,t]});
    setActiveKey(t.key);setDialog("track");save.reset();};
  const rows=matrixRows(current);
  const reorder=(source:string,target:string,after:boolean)=>{
    if(locked||dialog)return;
    const keys=orderedTracks(current).map(t=>t.key),next=moveTrack(keys,source,target,after);
    if(next===keys)return;
    const updated={...current,trackOrder:next};
    setDraft(updated);setSelection(undefined);setActiveKey("");setRepeatText("");setMatrixMessage("Saving track order…");save.reset();save.mutate(updated);
  };
  const palette=trackColorMap(plan.phases.flatMap(p=>(plan.patterns[p.key]?.tracks??[]).map(t=>t.name)));
  const repeatValues=repeatText.trim()?repeatText.split(",").map(x=>Number(x.trim())):[];
  const valid=repeatValues.every(n=>Number.isSafeInteger(n)&&n>=1&&n<=phase.repeatCount)&&new Set(repeatValues).size===repeatValues.length&&draft.days.every(d=>d.workouts.every(w=>w.title.trim()))&&draft.tracks.every(t=>t.name.trim())&&
    new Set(draft.tracks.map(t=>t.name.trim().toLowerCase())).size===draft.tracks.length;
  const [dayOffset,setDayOffset]=useState(0);
  const pageSize=useBreakpointValue({base:1,md:8})??1;
  const dayIndices=Array.from({length:Math.min(pageSize,phase.microcycleDays-dayOffset)},(_,i)=>dayOffset+i+1);
  const select=(cell:MatrixCell,shift=false,toggle=false)=>{
    if(locked)return;
    setSelection(old=>selectMatrixCell(old,cell,shift,toggle));setMatrixMessage("");
  };
  const copy=()=>{
    const value=copyMatrixCells(current,selection?.cells??[]);
    if(!value.count){setMatrixMessage("No sessions in the selected cells.");return;}
    onCopy(value);setMatrixMessage(value.count+" session"+(value.count===1?"":"s")+" copied.");
  };
  const paste=()=>{
    if(!clipboard)return;
    try{
      const result=pasteMatrixCells(current,clipboard,selection?.cells??[],phase.microcycleDays,phase.repeatCount,()=>"session-"+crypto.randomUUID());
      setDraft(result.pattern);setPasteCount(result.count);setActiveKey("");setRepeatText("");setMatrixMessage("");setDialog("paste");save.reset();
    }catch(e){setMatrixMessage(e instanceof Error?e.message:"Cannot paste into the selected cells.");}
  };
  const keyboard=(e:KeyboardEvent<HTMLDivElement>)=>{
    if(dialog||locked||e.altKey)return;
    if((e.ctrlKey||e.metaKey)&&["c","v"].includes(e.key.toLowerCase())){
      if(e.key.toLowerCase()==="c"&&selection?.cells.length){e.preventDefault();copy();}
      if(e.key.toLowerCase()==="v"&&clipboard?.count&&selection?.cells.length){e.preventDefault();paste();}
    }
    if(e.key==="Escape"){setSelection(undefined);setMatrixMessage("");}
  };
  return <Stack gap="3" minW="0">
    <Flex justify="space-between" align="center" wrap="wrap" gap="2"><Stack gap="1"><Heading size="md">{phase.name} · Microcycle {ordinal}</Heading>
      <Text fontSize="sm" color="fg.muted">{phase.microcycleDays} days · {phase.repeatCount===1?"1 repeat":phase.repeatCount+" repeats"} · Shared phase pattern</Text></Stack>
      <Flex gap="2" wrap="wrap"><Button variant="outline" disabled={locked} onClick={onBack}>Program timeline</Button><Button colorPalette="teal" disabled={locked} onClick={addTrack}>+ Add training track</Button></Flex></Flex>
    <Text fontSize="sm" color="fg.muted">Click a cell to select it; Shift-click or Ctrl/⌘-click for multiple cells. Use + Add to create a session. Drag track handles to reorder.</Text>
    {phase.microcycleDays>pageSize&&<Flex gap="2"><Button size="xs" disabled={!dayOffset} onClick={()=>setDayOffset(Math.max(0,dayOffset-pageSize))}>Previous days</Button>
      <Button size="xs" disabled={dayOffset+pageSize>=phase.microcycleDays} onClick={()=>setDayOffset(dayOffset+pageSize)}>Next days</Button></Flex>}
    <Flex align="center" gap="2" wrap="wrap">
      <Button size="xs" variant="outline" disabled={!selection?.cells.length||locked} onClick={copy}>Copy</Button>
      <Button size="xs" variant="outline" disabled={!clipboard?.count||!selection?.cells.length||locked} onClick={paste}>Paste</Button>
      <Button size="xs" variant="ghost" disabled={!selection?.cells.length||locked} onClick={()=>{setSelection(undefined);setMatrixMessage("");}}>Clear selection</Button>
      <Text fontSize="xs" color="fg.muted" role="status">{selection?.cells.length??0} selected{clipboard?.count?" · "+clipboard.count+" copied":""}{matrixMessage?" · "+matrixMessage:""}</Text>
    </Flex>
    <Box ref={gridRef} onKeyDown={keyboard} overflowX="auto" borderWidth="1px" borderRadius="md" maxW="100%">
      <Table.Root size="sm" role="grid" tableLayout="fixed" style={{minWidth:180+dayIndices.length*126}} aria-label="Microcycle matrix">
        <Table.Header><Table.Row><Table.ColumnHeader w="180px" px="3" py="3" fontSize="xs">Training track</Table.ColumnHeader>
          {dayIndices.map(i=><Table.ColumnHeader key={i} px="1" py="1" textAlign="center"><Stack align="center" justify="center" gap="1" h="16" borderRadius="md" bg="bg.muted">
            <Button size="xs" variant="ghost" h="auto" minH="6" px="2" fontWeight="semibold" color="fg" onClick={()=>open("day",i)}>Day {i}</Button>
            <Badge colorPalette={current.days.find(d=>d.dayIndex===i)?.kind==="rest"?"gray":"teal"} fontSize="xs">{dayLabel(current.days.find(d=>d.dayIndex===i))}</Badge>
          </Stack></Table.ColumnHeader>)}</Table.Row></Table.Header>
        <Table.Body>{rows.map((t,row)=>{const color=t.key?colorForTrack(palette,t.name):unassignedColor;return <Table.Row key={t.key} data-track-key={t.key}
          onDragOver={e=>{if(!t.key||!dragKey.current||dragKey.current===t.key||locked)return;e.preventDefault();e.dataTransfer.dropEffect="move";
            const bounds=e.currentTarget.getBoundingClientRect();setDropTarget({key:t.key,after:e.clientY>bounds.top+bounds.height/2});}}
          onDrop={e=>{if(!t.key||!dragKey.current||locked)return;e.preventDefault();const source=dragKey.current;dragKey.current=undefined;setDropTarget(undefined);
            const bounds=e.currentTarget.getBoundingClientRect();reorder(source,t.key,e.clientY>bounds.top+bounds.height/2);}}
          style={dropTarget?.key===t.key?{boxShadow:dropTarget.after?"inset 0 -2px #77D9CA":"inset 0 2px #77D9CA"}:undefined}>
          <Table.Cell px="3" py="2" verticalAlign="top">{t.key?<Flex align="start" gap="1"><Button size="xs" variant="ghost" minW="6" boxSize="6" p="0" mt="1" color="fg.muted" cursor="grab" disabled={locked||current.tracks.length<2}
              draggable={!locked&&current.tracks.length>1} aria-label={"Reorder "+t.name} title="Drag to reorder, or press Up/Down while focused"
              onDragStart={e=>{dragKey.current=t.key;e.dataTransfer.effectAllowed="move";e.dataTransfer.setData("text/plain",t.key);}}
              onDragEnd={()=>{dragKey.current=undefined;setDropTarget(undefined);}}
              onKeyDown={e=>{if(e.key!=="ArrowUp"&&e.key!=="ArrowDown")return;e.preventDefault();e.stopPropagation();
                const next=rows[row+(e.key==="ArrowUp"?-1:1)];if(next?.key)reorder(t.key,next.key,e.key==="ArrowDown");}}>⠿</Button><Button variant="ghost" size="sm" h="auto" minH="8" px="0" py="1" w="full" gap="2" justifyContent="flex-start" textAlign="left" whiteSpace="normal" overflowWrap="anywhere" lineHeight="short" color="fg" onClick={()=>open("track",1,t.key)}><Box aria-hidden="true" flexShrink={0} boxSize="2" borderRadius="full" bg={color.accent} _dark={{bg:color.darkAccent}}/><Text as="span">{t.name}</Text></Button></Flex>:<Text fontSize="sm" py="2" color="fg.muted">{t.name}</Text>}</Table.Cell>
          {dayIndices.map(i=>{const d=current.days.find(x=>x.dayIndex===i),items=d?.workouts.filter(w=>t.workoutKeys.includes(w.key))??[],cell={row,day:i};
            const selected=selection?.cells.some(c=>cellEquals(c,cell))??false;
            return <Table.Cell key={i} role="gridcell" aria-label={t.name+" · Day "+i} aria-selected={selected} data-matrix-cell={row+":"+i} tabIndex={0}
              px="1" py="1" verticalAlign="top" borderLeftWidth="1px" bg={selected?"teal.subtle":undefined} outline={selected?"2px solid":"none"} outlineColor={selected?"teal.focusRing":undefined} outlineOffset="-2px"
              _focusVisible={{outline:"2px solid",outlineColor:"teal.focusRing",outlineOffset:"-2px"}} cursor="cell"
              onClickCapture={e=>{if(e.shiftKey||e.ctrlKey||e.metaKey){e.preventDefault();e.stopPropagation();e.currentTarget.focus();select(cell,e.shiftKey,e.ctrlKey||e.metaKey);}}}
              onClick={e=>{e.currentTarget.focus();select(cell);}}
              onKeyDown={e=>{
                if(e.target!==e.currentTarget)return;
                if(e.key===" "||e.key==="Enter"){e.preventDefault();select(cell,e.shiftKey,e.ctrlKey||e.metaKey);return;}
                const moves:Record<string,[number,number]>={ArrowLeft:[0,-1],ArrowRight:[0,1],ArrowUp:[-1,0],ArrowDown:[1,0]};
                const move=moves[e.key];if(!move)return;
                const next={row:row+move[0],day:i+move[1]};
                if(next.row<0||next.row>=rows.length||!dayIndices.includes(next.day))return;
                e.preventDefault();select(next,e.shiftKey,e.ctrlKey||e.metaKey);
                gridRef.current?.querySelector<HTMLElement>('[data-matrix-cell="'+next.row+":"+next.day+'"]')?.focus();
              }}><Stack gap="1" minW="0" position="relative">
                {items.map((w,index)=><Button key={w.key} variant="plain" data-track-color={color.id} data-matrix-tile="session" w="full" h="20" minH="20" px="2" pt="2" pb={index===items.length-1?"6":"2"} borderRadius="md" bg={color.light} _dark={{bg:color.dark}} color="fg" borderWidth="1px" borderColor="transparent" _hover={{borderColor:color.accent,_dark:{borderColor:color.darkAccent}}} alignItems="flex-start" justifyContent="flex-start" textAlign="left" whiteSpace="normal" onClick={e=>{e.stopPropagation();open("session",i,w.key);}} title={w.title}>
                  <Text as="span" fontSize="xs" fontWeight="semibold" lineHeight="1.2" lineClamp={3} overflowWrap="anywhere">{w.title}</Text>
                </Button>)}
                {d?.kind==="rest"?<Flex data-matrix-tile="rest" h="20" borderWidth="1px" borderRadius="md" bg="bg.muted" align="center" justify="center" color="fg.muted" fontSize="xs">Rest</Flex>:
                  items.length?<Button aria-label="+ Add session" title="Add session" size="xs" variant="ghost" position="absolute" bottom="1" right="1" minW="6" boxSize="6" p="0" color="fg" disabled={(d?.workouts.length??0)>=12} onClick={e=>{e.stopPropagation();addSession(i,t.key);}}>+</Button>:
                  <Flex data-matrix-tile="empty" h="20" w="full" borderWidth="1px" borderRadius="md" bg={selected?"teal.subtle":"bg"} align="flex-end" justify="flex-end" p="1" cursor="cell"><Button aria-label="+ Add session" size="xs" variant="ghost" minH="6" h="6" px="2" color="fg.muted" disabled={(d?.workouts.length??0)>=12} onClick={e=>{e.stopPropagation();addSession(i,t.key);}}>+ Add</Button></Flex>}
              </Stack></Table.Cell>;})}
        </Table.Row>;})}</Table.Body>
      </Table.Root>
    </Box>
    <Dialog.Root open={dialog!==null} onOpenChange={e=>{if(!e.open)close();}} closeOnEscape={!locked} closeOnInteractOutside={false} size="lg" scrollBehavior="inside">
      <Portal><Dialog.Backdrop/><Dialog.Positioner><Dialog.Content>
        <Dialog.Header><Dialog.Title>{dialog==="day"?"Day "+selectedDay+" · Day type":dialog==="track"?"Training track":dialog==="paste"?"Paste sessions":dialog==="reorder"?"Reorder tracks":"Session editor"}</Dialog.Title></Dialog.Header>
        <Dialog.Body><Stack gap="3">
          {dialog==="reorder"&&<Text>The track order could not be saved. Retry or cancel the change.</Text>}
          {dialog==="paste"&&<Text>Add {pasteCount} copied {pasteCount===1?"session":"sessions"} to the selected destinations. Existing sessions remain unchanged.</Text>}
          {dialog==="day"&&<FormField htmlFor="phase-day-type">Day type<NativeSelect.Root disabled={locked}><NativeSelect.Field id="phase-day-type"
            value={!day?"unplanned":day.protectedRest?"protected":day.kind} onChange={e=>changeDay(e.target.value)}>
            <option value="unplanned" disabled={!!day?.workouts.length}>Unplanned</option><option value="training">Training</option><option value="mixed">Mixed</option>
            <option value="rest" disabled={!!day?.workouts.length}>Rest</option><option value="protected" disabled={!!day?.workouts.length}>Protected rest</option>
          </NativeSelect.Field><NativeSelect.Indicator/></NativeSelect.Root></FormField>}
          {dialog==="session"&&active&&<>
            <FormField htmlFor="phase-session-title">Session name<Input id="phase-session-title" value={active.title} onChange={e=>patchSession({title:e.target.value})} maxLength={100} disabled={locked}/></FormField>
            <FormField htmlFor="phase-session-notes">Planning notes<Textarea id="phase-session-notes" value={active.notes} onChange={e=>patchSession({notes:e.target.value})} maxLength={1000} disabled={locked}/></FormField>
            <FormField htmlFor="phase-session-track">Training track<NativeSelect.Root disabled={locked}><NativeSelect.Field id="phase-session-track"
              value={draft.tracks.find(t=>t.workoutKeys.includes(active.key))?.key??""} onChange={e=>setDraft(old=>({...old,tracks:old.tracks.map(t=>({...t,
                workoutKeys:[...t.workoutKeys.filter(k=>k!==active.key),...(t.key===e.target.value?[active.key]:[])]}))}))}>
              <option value="">Unassigned</option>{draft.tracks.map(t=><option key={t.key} value={t.key}>{t.name}</option>)}
            </NativeSelect.Field><NativeSelect.Indicator/></NativeSelect.Root></FormField>
            {phase.repeatCount>1&&draft.tracks.some(t=>t.workoutKeys.includes(active.key))&&<FormField htmlFor="phase-session-repeats">Include in repeats
              <Input id="phase-session-repeats" value={repeatText} placeholder="All repeats" onChange={e=>setRepeatText(e.target.value)} disabled={locked}/>
              <Text fontSize="xs" color="fg.muted">Leave blank for all repeats, or enter cycle numbers separated by commas (1–{phase.repeatCount}).</Text>
            </FormField>}
            <Button alignSelf="start" variant="outline" colorPalette="red" disabled={locked} onClick={removeSession}>Remove session</Button>
          </>}
          {dialog==="session"&&!active&&<Text>Session will be removed when you save.</Text>}
          {dialog==="track"&&track&&<>
            <FormField htmlFor="phase-track-name">Track name<Input id="phase-track-name" value={track.name} disabled={locked} maxLength={100}
              onChange={e=>setDraft(old=>({...old,tracks:old.tracks.map(t=>t.key===activeKey?{...t,name:e.target.value}:t)}))}/></FormField>
            <Text fontSize="sm" color="fg.muted">Tracks group related sessions in this phase.</Text>
            <Button alignSelf="start" variant="outline" colorPalette="red" disabled={locked} onClick={()=>setDraft(old=>({...old,tracks:old.tracks.filter(t=>t.key!==activeKey)}))}>Remove track</Button>
          </>}
          {dialog==="track"&&!track&&<Text>Sessions in this track will become unassigned.</Text>}
          {save.isError&&<Notice role="alert">{uncertain?"The save outcome is unknown. Retry without changing the pattern.":errorMessage(save.error,"Unable to save the pattern.")}</Notice>}
        </Stack></Dialog.Body>
        <Dialog.Footer><Button variant="outline" onClick={close} disabled={locked}>Cancel</Button><Button colorPalette="teal"
          loading={save.isPending} disabled={!valid||save.isPending||(!uncertain&&JSON.stringify(draft)===JSON.stringify(current)&&repeatText===(current.tracks.flatMap(t=>t.repeatAssignments??[]).find(r=>r.workoutKey===activeKey)?.ordinals.join(", ")??""))} onClick={()=>save.mutate(undefined)}>{uncertain?"Retry save":"Save changes"}</Button></Dialog.Footer>
      </Dialog.Content></Dialog.Positioner></Portal>
    </Dialog.Root>
  </Stack>;
};
