import type { Block, ProgramSummary } from "./programs";

export const selectedProgramId = (visible: ProgramSummary[], requested?: string) =>
  requested ?? (visible.find((p) => p.status === "active") ?? visible[0])?.id;

export const blockWeekSpans = (blocks: Block[]) => {
  let next = 1;
  return blocks.map((block) => {
    const start = next;
    next += block.durationWeeks;
    return { block, start, end: next - 1 };
  });
};
