import { ProgramLifecycleDialog } from "./ProgramLifecycleDialog";
import { Badge, Button, Dialog, Flex, Heading, Portal, Stack, Text } from "@chakra-ui/react";
import { useState, type ReactNode } from "react";
import { Link as RouterLink, useNavigate, useSearchParams } from "react-router";
import { PeriodReviewWorkspace } from "../reviews/PeriodReviewWorkspace";
import { ProgressionRules } from "../reviews/ProgressionRules";
import { GoalBindings } from "../annual-plan/GoalBindings";
import { Notice, Panel } from "../../components/ui";
import { todayInTimezone } from "../calendar/dates";
import { PhaseCalendarReview } from "./PhaseCalendarReview";
import type { PhasePlan } from "./PhaseProgramWorkspace";
import {
  ProgramWorkspaceActions,
  ProgramWorkspaceHeader,
  WorkspaceViewTabs,
  type WorkspaceCommand,
} from "./ProgramWorkspaceChrome";
import type { PublishedWorkout } from "./v2PublishedPlanModel";
import { V2PublishedPlan } from "./V2PublishedPlan";
import type { Program } from "./programs";
import {
  Action,
  CycleList,
  SourceMatrix,
  CycleGrid,
  duration,
  span,
  type Path,
} from "./StructuralPatternInspection";
import { DraftCopy, DraftReview } from "./StructuralDraftPanel";
import {
  civilOffset,
  draftIsCurrent,
  instanceDates,
  futureBoundaries,
  instanceName,
  mesocycles,
  microcycles,
  sourceAnchor,
  sourceDays,
  workspacePath,
  type StructuralWorkspace,
} from "./structuralWorkspaceModel";
export const CanonicalProgramWorkspace = ({
  program,
  ownerId,
  workspace,
  status,
  settings,
  onSettings,
  canReviseSchedule,
  canReadHistory,
  supplementary,
  compatibilityPlan,
  compatibilityBuilder,
  workouts,
  completedIds,
  onRefresh,
  onActivate,
}: {
  program: Program;
  ownerId: string;
  workspace: StructuralWorkspace;
  status: string;
  settings?: ReactNode;
  onSettings: () => void;
  canReviseSchedule: boolean;
  canReadHistory: boolean;
  supplementary?: ReactNode;
  compatibilityPlan?: PhasePlan;
  compatibilityBuilder?: ReactNode;
  workouts: PublishedWorkout[];
  completedIds: string[];
  onRefresh: () => Promise<unknown>;
  onActivate?: () => void;
}) => {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [lifecycleDialog, setLifecycleDialog] = useState<"reuse" | "terminate" | null>(null);
  const [revision, setRevision] = useState<"edit" | "history" | null>(null);
  const [goalsOpen, setGoalsOpen] = useState(false);
  const [draftsOpen, setDraftsOpen] = useState(false);
  const [supplementaryOpen, setSupplementaryOpen] = useState(false);
  const selectedId = params.get("draft");
  const draft = workspace.drafts.find((d) => d.draftId === selectedId);
  const requestedPhase = params.get("phase"),
    requestedCycle = params.get("cycle");
  const requestedView =
    params.get("view") ?? (requestedCycle ? "microcycle" : requestedPhase ? "phase" : "matrix");
  // Old workspace links now land in the canonical editor whenever this
  // authority is available; the compatibility path is only a fallback.
  let view =
    requestedView === "builder"
      ? "copy"
      : ["home", "drafts", "history"].includes(requestedView)
        ? "matrix"
        : requestedView;
  const path: Path = (selection = {}) =>
    workspacePath(program.id, { ...(draft ? { draft: draft.draftId } : {}), ...selection });
  const basePath: Path = (selection = {}) => workspacePath(program.id, selection);
  const model = draft?.model ?? workspace.model;
  const anchor = draft ? sourceAnchor(workspace, draft) : workspace.anchor;
  const cycles = microcycles(model),
    phases = mesocycles(model);
  const cycle =
    cycles.find((c) => c.key === requestedCycle) ??
    (!requestedCycle && view === "microcycle" ? cycles[0] : undefined);
  const phase = phases.find((p) => p.key === (requestedPhase ?? cycle?.parentKey));
  const isPublished = workspace.publicationVersion > 0 && !draft;
  const closed = program.status === "completed" || program.status === "archived";
  const writable = !closed && (!draft || draftIsCurrent(workspace, draft));
  const blockedEdit =
    (view === "copy" && !writable) || (view === "review" && (!draft || !writable));
  if (
    blockedEdit ||
    ![
      "matrix",
      "phase",
      "microcycle",
      "calendar",
      "reviews",
      "progression",
      "copy",
      "review",
    ].includes(view)
  )
    view = "matrix";
  const today = todayInTimezone(anchor.timezone);
  const current = cycles.find((c) => {
    const dates = instanceDates(anchor, c);
    return dates.start <= today && today <= dates.end;
  });
  const displayStatus =
    view === "copy" && writable
      ? "Working draft"
      : draft
        ? writable
          ? "Working draft"
          : "Historical draft · Read only"
        : isPublished
          ? (status === "Published" ? "Published v" : status + " · Published v") +
            workspace.publicationVersion
          : "Unpublished · Draft revision " + (workspace.draftRevision ?? 0);
  const missing =
    (!!selectedId && !draft) ||
    (view !== "reviews" && ((!!requestedPhase && !phase) || (!!requestedCycle && !cycle)));
  const calendarPlan = compatibilityPlan ?? {
    programId: program.id,
    revision: workspace.draftRevision ?? 0,
    stateHash: workspace.authorityBasis,
    startLocalDate: workspace.anchor.startLocalDate,
    endLocalDate: workspace.anchor.endLocalDate,
    cycleCount: microcycles(workspace.model).length,
  };
  const inspection = !missing && !["copy", "review"].includes(view);
  const editPath = path({
    view: "copy",
    phase: requestedPhase ?? undefined,
    cycle: requestedCycle ?? undefined,
    day: params.get("day") ?? undefined,
  });
  const planView = isPublished && ["matrix", "microcycle", "calendar"].includes(view);
  const structuralView = ["matrix", "microcycle", "phase"].includes(view);
  const changeView = (selection: Parameters<Path>[0]) => {
    setRevision(null);
    void navigate(path(selection));
  };
  const commands: WorkspaceCommand[] = [];
  if (inspection) {
    if (
      writable &&
      !draft &&
      ((isPublished && (view !== "phase" || onActivate)) || (!isPublished && !structuralView))
    )
      commands.push({
        label: "Edit structure (draft copy)",
        onSelect: () => void navigate(editPath),
      });
    if (!closed || workspace.drafts.length)
      commands.push({ label: "Working drafts", onSelect: () => setDraftsOpen(true) });
    commands.push({ label: "Linked goals", onSelect: () => setGoalsOpen(true) });
    if (!draft && (!closed || isPublished))
      commands.push({
        label: "Progression criteria",
        onSelect: () => void navigate(basePath({ view: "progression" })),
      });
    if (isPublished && canReadHistory)
      commands.push({
        label: "Publication history",
        onSelect: () => {
          if (planView) setRevision("history");
          else void navigate(basePath({ view: "history" }));
        },
      });
    if (draft && writable)
      commands.push({ label: "Edit draft copy", onSelect: () => void navigate(editPath) });
    if (draft)
      commands.push({
        label: workspace.publicationVersion ? "Open published plan" : "Open current draft",
        onSelect: () => void navigate(basePath()),
      });
    if (!draft) {
      commands.push({ label: "Program settings", onSelect: onSettings });
      if (!closed)
        commands.push({ label: "Reuse program", onSelect: () => setLifecycleDialog("reuse") });
      if (canReviseSchedule)
        commands.push({
          label: "End program early",
          onSelect: () => setLifecycleDialog("terminate"),
        });
    }
    if (!draft && supplementary)
      commands.push({
        label: "Program analysis and nutrition",
        onSelect: () => setSupplementaryOpen(true),
      });
  }
  const closeDrafts = () => {
    setDraftsOpen(false);
    if (requestedView === "drafts") void navigate(basePath());
  };
  return (
    <Stack gap={{ base: "3", md: "2" }} minW="0" data-canonical-program-workspace>
      {view !== "copy" && (phase || cycle) && (
        <Flex
          gap="2"
          wrap="wrap"
          align="center"
          fontSize="sm"
          color="fg.muted"
          aria-label="Workspace breadcrumb"
          as="nav"
        >
          <RouterLink to={path()}>{program.name}</RouterLink>
          {phase && (
            <>
              <Text>/</Text>
              <RouterLink to={path({ phase: phase.key })}>{instanceName(model, phase)}</RouterLink>
            </>
          )}
          {cycle && (
            <>
              <Text>/</Text>
              <Text>Cycle {cycles.indexOf(cycle) + 1}</Text>
            </>
          )}
        </Flex>
      )}
      {(view !== "copy" || missing) && (
        <ProgramWorkspaceHeader
          name={view === "phase" && phase ? instanceName(model, phase) : program.name}
          status={program.endedEarly && !draft ? "Completed · Ended early" : displayStatus}
          dates={
            view === "phase" && phase
              ? span(anchor, phase) + " · " + duration(phase) + " days · " + anchor.timezone
              : anchor.startLocalDate +
                (anchor.endLocalDate ? " – " + anchor.endLocalDate : " · End date not set") +
                " · " +
                phases.length +
                " mesocycles · " +
                cycles.length +
                " microcycles · " +
                anchor.timezone
          }
          settings={
            inspection && (
              <Flex gap="2" wrap="wrap" align="center">
                {closed && !draft ? (
                  <Button size="sm" colorPalette="teal" onClick={() => setLifecycleDialog("reuse")}>
                    Reuse program
                  </Button>
                ) : onActivate && !draft ? (
                  <Button size="sm" colorPalette="teal" onClick={onActivate}>
                    Activate program
                  </Button>
                ) : planView && canReviseSchedule ? (
                  <Button size="sm" colorPalette="teal" onClick={() => setRevision("edit")}>
                    Edit schedule
                  </Button>
                ) : writable && !isPublished && !draft && structuralView ? (
                  <Action primary to={editPath}>
                    Edit structure
                  </Action>
                ) : writable && view === "phase" && isPublished ? (
                  <Action primary to={editPath}>
                    Edit draft copy
                  </Action>
                ) : writable && draft ? (
                  <Action primary to={path({ view: "review" })}>
                    Review proposed changes
                  </Action>
                ) : null}
                {!!commands.length && <ProgramWorkspaceActions commands={commands} />}
              </Flex>
            )
          }
        />
      )}
      {!draft && settings}
      {lifecycleDialog && (
        <ProgramLifecycleDialog
          program={program}
          ownerId={ownerId}
          mode={lifecycleDialog}
          onClose={() => setLifecycleDialog(null)}
        />
      )}
      {blockedEdit && (
        <Notice role="alert">
          This version is not editable. Its retained plan remains available for inspection.
        </Notice>
      )}
      {draft && inspection && (
        <Text fontSize="sm" color="fg.muted">
          Based on{" "}
          {draft.expectedPublicationVersion
            ? "publication v" + draft.expectedPublicationVersion
            : "unpublished plan"}
          {" · Effective " + draft.effectiveLocalDate + " · "}
          {writable ? "Not applied to the current plan." : "Inspection only."}
        </Text>
      )}
      {inspection && (
        <WorkspaceViewTabs
          active={
            view === "microcycle"
              ? "Microcycle"
              : view === "calendar"
                ? "Calendar"
                : view === "reviews" || (view === "progression" && isPublished)
                  ? "Reviews"
                  : "Program"
          }
          tabs={[
            { label: "Program", onSelect: () => changeView({ view: "matrix" }) },
            {
              label: "Microcycle",
              disabled: !cycles.length,
              onSelect: () => {
                const key = cycle?.key ?? current?.key ?? cycles[0]?.key;
                if (key) changeView({ cycle: key });
              },
            },
            ...(!draft
              ? [{ label: "Calendar", onSelect: () => changeView({ view: "calendar" }) }]
              : []),
            ...(isPublished
              ? [
                  {
                    label: "Reviews",
                    onSelect: () =>
                      changeView({
                        view: "reviews",
                        ...(requestedCycle
                          ? { cycle: requestedCycle }
                          : requestedPhase
                            ? { phase: requestedPhase }
                            : {}),
                      }),
                  },
                ]
              : []),
          ]}
        />
      )}
      <Dialog.Root
        lazyMount
        unmountOnExit
        open={goalsOpen}
        onOpenChange={(event) => setGoalsOpen(event.open)}
        size="lg"
        scrollBehavior="inside"
      >
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content>
              <Dialog.Header>
                <Dialog.Title>Linked goals</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                {program.objective && (
                  <Text mb="3" fontSize="sm" whiteSpace="pre-wrap">
                    {program.objective}
                  </Text>
                )}
                <GoalBindings
                  model={model}
                  cycleKey={
                    view === "phase"
                      ? phase?.cycleKey
                      : view === "microcycle"
                        ? cycle?.cycleKey
                        : undefined
                  }
                />
              </Dialog.Body>
              <Dialog.Footer>
                <Button onClick={() => setGoalsOpen(false)}>Close</Button>
              </Dialog.Footer>
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
      <Dialog.Root
        lazyMount
        unmountOnExit
        open={draftsOpen || requestedView === "drafts"}
        onOpenChange={(event) => {
          if (!event.open) closeDrafts();
        }}
        size="lg"
        scrollBehavior="inside"
      >
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content>
              <Dialog.Header>
                <Dialog.Title>Working drafts</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Stack gap="3">
                  <Text fontSize="sm" color="fg.muted">
                    Drafts do not change the current plan until applied.
                  </Text>
                  {!workspace.drafts.length && <Notice>No saved structural proposals.</Notice>}
                  {workspace.drafts.map((d) => {
                    const available = !closed && draftIsCurrent(workspace, d);
                    return (
                      <Flex
                        key={d.draftId}
                        gap="3"
                        borderBottomWidth="1px"
                        py="3"
                        align="center"
                        justify="space-between"
                        wrap="wrap"
                      >
                        <Stack gap="1" minW="0">
                          <Text fontWeight="medium">Effective {d.effectiveLocalDate}</Text>
                          <Text fontSize="sm" color="fg.muted">
                            {d.expectedPublicationVersion
                              ? "Publication v" + d.expectedPublicationVersion
                              : "Unpublished plan"}
                            {" · " + microcycles(d.model).length + " microcycles"}
                          </Text>
                          <Badge alignSelf="start" colorPalette={available ? "teal" : "gray"}>
                            {available ? "Available" : "Stale · Read only"}
                          </Badge>
                        </Stack>
                        <Button
                          size="sm"
                          variant={available ? "solid" : "outline"}
                          colorPalette={available ? "teal" : "gray"}
                          onClick={() => {
                            setDraftsOpen(false);
                            void navigate(
                              basePath({
                                draft: d.draftId,
                                ...(available ? { view: "copy" } : {}),
                              }),
                            );
                          }}
                        >
                          {available ? "Resume draft" : "Inspect"}
                        </Button>
                      </Flex>
                    );
                  })}
                </Stack>
              </Dialog.Body>
              <Dialog.Footer>
                <Button variant="outline" onClick={closeDrafts}>
                  Close
                </Button>
                {!closed && (
                  <Button
                    colorPalette="teal"
                    onClick={() => {
                      setDraftsOpen(false);
                      void navigate(basePath({ view: "copy" }));
                    }}
                  >
                    Create draft copy
                  </Button>
                )}
              </Dialog.Footer>
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
      {supplementary && (
        <Dialog.Root
          lazyMount
          unmountOnExit
          open={supplementaryOpen}
          onOpenChange={(event) => setSupplementaryOpen(event.open)}
          size="xl"
          scrollBehavior="inside"
        >
          <Portal>
            <Dialog.Backdrop />
            <Dialog.Positioner>
              <Dialog.Content>
                <Dialog.Header>
                  <Dialog.Title>Program analysis and nutrition</Dialog.Title>
                </Dialog.Header>
                <Dialog.Body>{supplementary}</Dialog.Body>
                <Dialog.Footer>
                  <Button onClick={() => setSupplementaryOpen(false)}>Close</Button>
                </Dialog.Footer>
              </Dialog.Content>
            </Dialog.Positioner>
          </Portal>
        </Dialog.Root>
      )}
      {missing ? (
        <Panel>
          <Notice role="alert">
            The selected phase, cycle or draft is no longer available in this version.
          </Notice>
          <Action to={basePath()}>Back to program matrix</Action>
        </Panel>
      ) : view === "reviews" && isPublished ? (
        <PeriodReviewWorkspace
          key={program.id + ":" + (requestedCycle ?? requestedPhase ?? "")}
          owner={ownerId}
          programId={program.id}
          workspace={workspace}
          workouts={workouts}
          completed={completedIds}
          closed={closed}
          cycle={requestedCycle}
          phase={requestedPhase}
          today={today}
          onRefresh={onRefresh}
        />
      ) : view === "progression" && !draft ? (
        <ProgressionRules owner={ownerId} programId={program.id} closed={closed} />
      ) : view === "copy" && writable ? (
        <DraftCopy
          key={draft?.draftId ?? workspace.authorityBasis}
          workspace={workspace}
          programName={program.name}
          draft={draft}
          today={today}
          initialCycle={
            cycle?.key ?? (phase ? cycles.find((c) => c.parentKey === phase.key)?.key : undefined)
          }
          initialDay={params.get("day")}
          initialPhase={!!requestedPhase && !requestedCycle}
          onSaved={async (id, review) => {
            await onRefresh();
            void navigate(basePath({ draft: id, ...(review ? { view: "review" } : {}) }));
          }}
          onCancel={() => void navigate(path())}
          onOpenDrafts={() => void navigate(basePath({ view: "drafts" }))}
          onOpenCurrentPlan={() => void navigate(basePath())}
          onOpenProgression={() => void navigate(basePath({ view: "progression" }))}
        />
      ) : view === "review" && draft && writable ? (
        <DraftReview
          retiresCompatibilityBuilder={!!compatibilityBuilder}
          key={draft.draftId + workspace.authorityBasis}
          workspace={workspace}
          draft={draft}
          onCommitted={async () => {
            await onRefresh();
            void navigate(basePath());
          }}
        />
      ) : view === "calendar" && !draft && workspace.publicationVersion === 0 ? (
        <PhaseCalendarReview
          plan={calendarPlan}
          onBack={() => void navigate(basePath())}
          onRefreshDraft={onRefresh}
        />
      ) : planView ? (
        <V2PublishedPlan
          programId={program.id}
          ownerId={ownerId}
          initialView={
            view === "calendar" ? "Calendar" : view === "microcycle" ? "Microcycle" : "Program"
          }
          revisionMode={
            canReadHistory && (requestedView === "history" || revision === "history")
              ? "history"
              : canReviseSchedule && revision === "edit"
                ? "edit"
                : null
          }
          onRevisionClose={() => {
            setRevision(null);
            if (requestedView === "history") void navigate(basePath({ view: "matrix" }));
          }}
          readOnly={closed}
          navigationPath={basePath}
          sourceDay={(date) => {
            const occurrence = cycles.find((c) => {
              const range = instanceDates(anchor, c);
              return range.start <= date && date <= range.end;
            });
            if (!occurrence) return undefined;
            const day = sourceDays(model, occurrence).find(
              (d) =>
                civilOffset(anchor.startLocalDate, occurrence.startRelativeDay + d.index - 2) ===
                date,
            );
            if (!day) return undefined;
            const bounds = futureBoundaries(workspace, today);
            const eligible =
              writable &&
              cycles
                .filter((c) => c.cycleKey === occurrence.cycleKey)
                .every((c) => bounds.includes(instanceDates(anchor, c).start));
            return {
              label: instanceName(model, occurrence) + " · Day " + day.index,
              ...(eligible
                ? {
                    edit: basePath({ view: "copy", cycle: occurrence.key, day: String(day.index) }),
                  }
                : {}),
            };
          }}
        />
      ) : phase && view === "phase" ? (
        <Panel gap="4">
          <Heading size="sm">Training emphasis</Heading>
          <Text color="fg.muted">
            {model.cycles
              .find((c) => c.key === phase.cycleKey)
              ?.objectives?.filter((x) => typeof x === "string")
              .join(" · ") || "No objectives specified."}
          </Text>
          <Heading size="sm">Microcycles</Heading>
          <CycleList
            cycles={cycles.filter((c) => c.parentKey === phase.key)}
            all={cycles}
            model={model}
            anchor={anchor}
            path={path}
          />
          <Text color="fg.muted" fontSize="sm">
            {isPublished
              ? "Source pattern counts; inspect the published matrix for actual scheduled occurrences."
              : "Source pattern assignments."}
          </Text>
        </Panel>
      ) : cycle && view === "microcycle" ? (
        <CycleGrid
          key={cycle.key}
          model={model}
          cycle={cycle}
          cycles={cycles}
          anchor={anchor}
          path={path}
          day={params.get("day")}
          session={params.get("session")}
        />
      ) : (
        <SourceMatrix model={model} anchor={anchor} cycles={cycles} path={path} />
      )}
    </Stack>
  );
};
