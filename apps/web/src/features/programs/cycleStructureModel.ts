export type CycleStructureCommand = {
  mesocycleKey: string;
  macrocycleKey: string | null;
  microcyclesPerMesocycle?: number;
};
export type CycleStructurePreview = {
  programId: string;
  previewHash: string;
  durationDays: number;
  microcycleCount: number;
  mesocycleCount?: number;
  microcyclesPerMesocycle?: number;
  cycles: { key: string; kind: "macro" | "meso" | "micro"; durationDays: number }[];
  command: CycleStructureCommand;
};
export const cycleKey = (value: string) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value);
export const cycleStructureCommand = (
  meso: string,
  macro: string,
  existing: string,
  per?: number,
  repeats?: number,
): CycleStructureCommand | undefined => {
  const mesocycleKey = meso.trim(),
    macrocycleKey = macro.trim() || null;
  if (
    !cycleKey(mesocycleKey) ||
    mesocycleKey === existing ||
    (macrocycleKey !== null &&
      (!cycleKey(macrocycleKey) || macrocycleKey === existing || macrocycleKey === mesocycleKey))
  )
    return;
  if (
    per !== undefined &&
    (!Number.isSafeInteger(per) ||
      per < 1 ||
      per > 520 ||
      (repeats !== undefined && repeats % per !== 0))
  )
    return;
  return {
    mesocycleKey,
    macrocycleKey,
    ...(per === undefined ? {} : { microcyclesPerMesocycle: per }),
  };
};
export const inspectCycleStructure = (
  value: unknown,
  programId: string,
  command: CycleStructureCommand,
  expectedRepeats?: number,
): CycleStructurePreview => {
  if (!value || typeof value !== "object") throw Error("Invalid cycle hierarchy preview.");
  const p = value as CycleStructurePreview;
  if (
    p.programId !== programId ||
    typeof p.previewHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(p.previewHash) ||
    !Number.isSafeInteger(p.durationDays) ||
    p.durationDays < 1 ||
    p.durationDays > 3650 ||
    !Number.isSafeInteger(p.microcycleCount) ||
    p.microcycleCount < 1 ||
    p.microcycleCount > 520 ||
    (expectedRepeats !== undefined && p.microcycleCount !== expectedRepeats) ||
    p.command?.microcyclesPerMesocycle !== command.microcyclesPerMesocycle ||
    p.command?.mesocycleKey !== command.mesocycleKey ||
    p.command?.macrocycleKey !== command.macrocycleKey ||
    !Array.isArray(p.cycles) ||
    p.cycles.length !== (command.macrocycleKey ? 3 : 2)
  )
    throw Error("Invalid cycle hierarchy preview.");
  const micro = p.cycles.find((c) => c?.kind === "micro"),
    meso = p.cycles.find((c) => c?.kind === "meso"),
    macro = p.cycles.find((c) => c?.kind === "macro");
  const per = command.microcyclesPerMesocycle ?? p.microcycleCount;
  const groupCount = p.microcycleCount / per;
  if (
    !Number.isSafeInteger(per) ||
    per < 1 ||
    !Number.isSafeInteger(groupCount) ||
    (p.microcyclesPerMesocycle ?? (command.microcyclesPerMesocycle === undefined ? per : 0)) !==
      per ||
    (p.mesocycleCount ?? (command.microcyclesPerMesocycle === undefined ? groupCount : 0)) !==
      groupCount ||
    !micro ||
    !cycleKey(micro.key) ||
    !Number.isSafeInteger(micro.durationDays) ||
    micro.durationDays * p.microcycleCount !== p.durationDays ||
    meso?.key !== command.mesocycleKey ||
    meso.durationDays !== micro.durationDays * per ||
    (command.macrocycleKey !== null &&
      (macro?.key !== command.macrocycleKey || macro.durationDays !== p.durationDays)) ||
    new Set(p.cycles.map((c) => c.key)).size !== p.cycles.length
  )
    throw Error("Cycle hierarchy preview does not match the requested structure.");
  return p;
};
