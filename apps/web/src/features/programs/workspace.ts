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

// Explicit program routes open a focused workspace. The browser remains available
// without unmounting the selected editor; creation never hides its retry state.
export const showProgramBrowser = (
  requested: string | undefined,
  expanded: boolean,
  creating: boolean,
) => !requested || expanded || creating;

export const programWorkspaceStatus = (
  status: ProgramStatus,
  mode: "active" | "sealed" | "legacy" | "loading" | "unavailable",
) => {
  if (mode === "loading" || mode === "unavailable") return "Status unavailable";
  if (status === "completed") return "Completed";
  if (status === "archived") return "Archived";
  if (mode === "active") return "Active";
  if (mode === "sealed") return "Published";
  return status === "active" ? "Active" : "Draft";
};
