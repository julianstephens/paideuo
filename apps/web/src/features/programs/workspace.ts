import type { Block, ProgramSummary, ProgramStatus } from "./programs";

// Native runtime discovery is independent of the legacy lifecycle/status field.
export const displayProgramStatus = (program: ProgramSummary): ProgramStatus =>
  program.nativeRuntime === true && program.status === "draft" ? "active" : program.status;

export const selectedProgramId = (visible: ProgramSummary[], requested?: string) =>
  requested ?? (visible.find((p) => displayProgramStatus(p) === "active") ?? visible[0])?.id;

export const blockWeekSpans = (blocks: Block[]) => {
  let next = 1;
  return blocks.map((block) => {
    const start = next;
    next += block.durationWeeks;
    return { block, start, end: next - 1 };
  });
};
