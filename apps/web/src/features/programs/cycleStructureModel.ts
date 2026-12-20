export type CycleStructureCommand = { mesocycleKey: string; macrocycleKey: string | null };
export type CycleStructurePreview = {
  programId: string; previewHash: string; durationDays: number; microcycleCount: number;
  cycles: { key: string; kind: "macro" | "meso" | "micro"; durationDays: number }[];
  command: CycleStructureCommand;
};
export const cycleKey = (value: string) => typeof value==="string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value);
export function cycleStructureCommand(meso: string, macro: string, existing: string): CycleStructureCommand | undefined {
  const mesocycleKey=meso.trim(),macrocycleKey=macro.trim()||null;
  if(!cycleKey(mesocycleKey)||mesocycleKey===existing||
    (macrocycleKey!==null&&(!cycleKey(macrocycleKey)||macrocycleKey===existing||macrocycleKey===mesocycleKey)))return;
  return {mesocycleKey,macrocycleKey};
}
export function inspectCycleStructure(value: unknown, programId: string, command: CycleStructureCommand): CycleStructurePreview {
  if(!value||typeof value!=="object")throw Error("Invalid cycle hierarchy preview.");
  const p=value as CycleStructurePreview;
  if(p.programId!==programId||typeof p.previewHash!=="string"||!/^[a-f0-9]{64}$/.test(p.previewHash)||
    !Number.isSafeInteger(p.durationDays)||p.durationDays<1||p.durationDays>3650||
    !Number.isSafeInteger(p.microcycleCount)||p.microcycleCount<1||p.microcycleCount>520||
    p.command?.mesocycleKey!==command.mesocycleKey||p.command?.macrocycleKey!==command.macrocycleKey||
    !Array.isArray(p.cycles)||p.cycles.length!==(command.macrocycleKey?3:2))
    throw Error("Invalid cycle hierarchy preview.");
  const micro=p.cycles.find(c=>c?.kind==="micro"),meso=p.cycles.find(c=>c?.kind==="meso"),
    macro=p.cycles.find(c=>c?.kind==="macro");
  if(!micro||!cycleKey(micro.key)||!Number.isSafeInteger(micro.durationDays)||
    micro.durationDays*p.microcycleCount!==p.durationDays||meso?.key!==command.mesocycleKey||
    meso.durationDays!==p.durationDays||(command.macrocycleKey!==null&&
      (macro?.key!==command.macrocycleKey||macro.durationDays!==p.durationDays))||
    new Set(p.cycles.map(c=>c.key)).size!==p.cycles.length)
    throw Error("Cycle hierarchy preview does not match the requested structure.");
  return p;
}
