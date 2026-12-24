import { Badge, Button, Flex, Grid, Heading, Stack, Text } from "@chakra-ui/react";
import type { ReactNode } from "react";
import { Link as RouterLink, useNavigate, useSearchParams } from "react-router";
import { PeriodReviewWorkspace } from "../reviews/PeriodReviewWorkspace";
import { ProgressionRules } from "../reviews/ProgressionRules";
import { GoalBindings } from "../annual-plan/GoalBindings";
import { Notice, Panel } from "../../components/ui";
import { todayInTimezone } from "../calendar/dates";
import { PhaseCalendarReview } from "./PhaseCalendarReview";
import type { PhasePlan } from "./PhaseProgramWorkspace";
import { ProgramWorkspaceHeader } from "./ProgramWorkspaceChrome";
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
  compatibilityPlan,
  compatibilityBuilder,
  active,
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
  compatibilityPlan?: PhasePlan;
  compatibilityBuilder?: ReactNode;
  active: boolean;
  workouts: PublishedWorkout[];
  completedIds: string[];
  onRefresh: () => Promise<unknown>;
  onActivate?: () => void;
}) => {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const selectedId = params.get("draft");
  const draft = workspace.drafts.find((d) => d.draftId === selectedId);
  const requestedPhase = params.get("phase"),
    requestedCycle = params.get("cycle");
  const requestedView =
    params.get("view") ?? (requestedCycle ? "microcycle" : requestedPhase ? "phase" : "home");
  // Old workspace links now land in the canonical editor whenever this
  // authority is available; the compatibility path is only a fallback.
  const view = requestedView === "builder" ? "copy" : requestedView;
  const path: Path = (selection = {}) =>
    workspacePath(program.id, { ...(draft ? { draft: draft.draftId } : {}), ...selection });
  const basePath: Path = (selection = {}) => workspacePath(program.id, selection);
  const model = draft?.model ?? workspace.model;
  const anchor = draft ? sourceAnchor(workspace, draft) : workspace.anchor;
  const cycles = microcycles(model),
    phases = mesocycles(model);
  const cycle = cycles.find((c) => c.key === requestedCycle);
  const phase = phases.find((p) => p.key === (requestedPhase ?? cycle?.parentKey));
  const isPublished = workspace.publicationVersion > 0 && !draft;
  const closed = program.status === "completed" || program.status === "archived";
  const writable = !closed && (!draft || draftIsCurrent(workspace, draft));
  const currentDrafts = workspace.drafts.filter((d) => draftIsCurrent(workspace, d));
  const today = todayInTimezone(anchor.timezone);
  const current = cycles.find((c) => {
    const dates = instanceDates(anchor, c);
    return dates.start <= today && today <= dates.end;
  });
  const nextRest = cycles
    .flatMap((c) =>
      sourceDays(model, c)
        .filter((d) => d.kind === "rest")
        .map((d) => ({
          date: civilOffset(anchor.startLocalDate, c.startRelativeDay + d.index - 2),
          protectedRest: d.protectedRest,
        })),
    )
    .find((d) => d.date >= today);
  const currentWorkouts =
    isPublished && current
      ? workouts.filter((w) => {
          const dates = instanceDates(anchor, current);
          return (
            dates.start <= w.plannedLocalDate &&
            w.plannedLocalDate <= dates.end &&
            w.members.some((m) => m.required && m.activity !== "rest")
          );
        })
      : [];
  const done = currentWorkouts.filter((w) => completedIds.includes(w.executionId)).length;
  const displayStatus = draft
    ? "Working draft"
    : isPublished
      ? status + " · Published v" + workspace.publicationVersion
      : "Draft";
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
  return (
    <Stack gap="4" minW="0">
      <Flex
        gap="2"
        wrap="wrap"
        align="center"
        fontSize="sm"
        color="fg.muted"
        aria-label="Workspace breadcrumb"
        as="nav"
      >
        <RouterLink to="/programs">Programs</RouterLink>
        <Text>/</Text>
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
            <RouterLink to={path({ cycle: cycle.key })}>
              Cycle {cycles.indexOf(cycle) + 1}
            </RouterLink>
          </>
        )}
      </Flex>
      <ProgramWorkspaceHeader
        name={program.name}
        objective={program.objective}
        status={displayStatus}
        dates={
          anchor.startLocalDate +
          (anchor.endLocalDate ? " – " + anchor.endLocalDate : " · End date not set") +
          " · " +
          phases.length +
          " mesocycles · " +
          cycles.length +
          " microcycles · " +
          anchor.timezone
        }
        settings={!draft ? settings : undefined}
      />
      <Flex gap="2" wrap="wrap" align="center">
        <Action to={path()} primary={view === "home"}>
          Overview
        </Action>
        <Action to={path({ view: "matrix" })} primary={view === "matrix" || view === "microcycle"}>
          Program matrix
        </Action>
        {!draft && (
          <Action to={path({ view: "calendar" })} primary={view === "calendar"}>
            Calendar
          </Action>
        )}
        <Action to={basePath({ view: "drafts" })} primary={view === "drafts"}>
          Drafts ({currentDrafts.length})
        </Action>
        {isPublished && (
          <Action
            to={basePath({
              view: "reviews",
              ...(requestedCycle
                ? { cycle: requestedCycle }
                : requestedPhase
                  ? { phase: requestedPhase }
                  : {}),
            })}
            primary={view === "reviews"}
          >
            Reviews
          </Action>
        )}
        {!isPublished && !draft && (
          <Action to={basePath({ view: "progression" })} primary={view === "progression"}>
            Progression
          </Action>
        )}
        {isPublished && <Action to={basePath({ view: "history" })}>History</Action>}
        {onActivate && !draft && (
          <Button size="sm" colorPalette="teal" onClick={onActivate}>
            Activate program
          </Button>
        )}
      </Flex>
      {(view === "home" || view === "phase" || view === "matrix" || view === "microcycle") && (
        <GoalBindings
          model={model}
          cycleKey={
            view === "phase" ? phase?.cycleKey : view === "microcycle" ? cycle?.cycleKey : undefined
          }
        />
      )}
      {draft && (
        <Panel gap="2">
          <Flex align="center" gap="2" wrap="wrap">
            <Badge colorPalette={writable ? "teal" : "orange"}>
              {writable ? "Saved draft" : "Historical / stale draft"}
            </Badge>
            <Text fontSize="sm">
              Based on{" "}
              {draft.expectedPublicationVersion
                ? "publication v" + draft.expectedPublicationVersion
                : "unpublished plan"}{" "}
              · Effective {draft.effectiveLocalDate}
            </Text>
          </Flex>
          <Text fontSize="sm" color="fg.muted">
            {writable
              ? "This proposal is not the current plan. Changes to it do not alter scheduled workouts."
              : "The underlying plan has changed or is closed. This snapshot is inspection only."}
          </Text>
          <Flex gap="2" wrap="wrap">
            <Action to={basePath()}>
              {workspace.publicationVersion ? "Open published plan" : "Open current draft"}
            </Action>
            {writable && (
              <Action primary to={path({ view: "review" })}>
                Review proposed changes
              </Action>
            )}
            {writable && <Action to={path({ view: "copy" })}>Edit draft copy</Action>}
          </Flex>
        </Panel>
      )}
      {!missing && writable && ["phase", "matrix", "microcycle"].includes(view) && (
        <Flex gap="2" wrap="wrap">
          <Action
            primary
            to={path({
              view: "copy",
              phase: requestedPhase ?? undefined,
              cycle: requestedCycle ?? undefined,
              day: params.get("day") ?? undefined,
            })}
          >
            {draft ? "Edit this working draft" : "Edit structural working copy"}
          </Action>
        </Flex>
      )}
      {missing ? (
        <Panel>
          <Notice role="alert">
            The selected phase, cycle or draft is no longer available in this version.
          </Notice>
          <Action to={basePath()}>Back to program overview</Action>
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
      ) : view === "drafts" ? (
        <Panel gap="3">
          <Flex justify="space-between" align="center" wrap="wrap" gap="2">
            <Heading size="md">Working drafts</Heading>
            {!closed && (
              <Action to={basePath({ view: "copy" })} primary>
                Create draft copy
              </Action>
            )}
          </Flex>
          {!workspace.drafts.length && (
            <Notice>No saved structural proposals. The current plan is unchanged.</Notice>
          )}
          {workspace.drafts.map((d) => (
            <Flex
              key={d.draftId}
              gap="3"
              borderBottomWidth="1px"
              py="3"
              align="center"
              justify="space-between"
              wrap="wrap"
            >
              <Stack gap="1">
                <Text fontWeight="medium">Effective {d.effectiveLocalDate}</Text>
                <Text fontSize="sm" color="fg.muted">
                  {d.expectedPublicationVersion
                    ? "Publication v" + d.expectedPublicationVersion
                    : "Unpublished plan"}{" "}
                  · {microcycles(d.model).length} microcycles · {d.draftId}
                </Text>
              </Stack>
              <Flex gap="2" align="center">
                <Badge colorPalette={draftIsCurrent(workspace, d) ? "teal" : "gray"}>
                  {draftIsCurrent(workspace, d) ? "Available" : "Stale / history"}
                </Badge>
                <Action to={basePath({ draft: d.draftId })}>
                  {draftIsCurrent(workspace, d) ? "Resume" : "Inspect"}
                </Action>
              </Flex>
            </Flex>
          ))}
        </Panel>
      ) : view === "copy" && writable ? (
        <DraftCopy
          key={draft?.draftId ?? workspace.authorityBasis}
          workspace={workspace}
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
      ) : isPublished && ["matrix", "microcycle", "calendar", "history"].includes(view) ? (
        <V2PublishedPlan
          key={view === "history" ? "history" : "plan"}
          programId={program.id}
          ownerId={ownerId}
          initialView={
            view === "calendar" ? "Calendar" : view === "microcycle" ? "Microcycle" : "Program"
          }
          initialHistory={view === "history"}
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
          <Flex justify="space-between" align="center" gap="2" wrap="wrap">
            <Stack gap="1">
              <Heading size="lg">{instanceName(model, phase)}</Heading>
              <Text fontSize="sm" color="fg.muted">
                {span(anchor, phase)} · {duration(phase)} days
              </Text>
            </Stack>
            <Flex gap="2" wrap="wrap">
              <Action to={path({ view: "matrix" })}>Open program matrix</Action>
              {isPublished && (
                <Action to={basePath({ view: "reviews", phase: phase.key })}>Review phase</Action>
              )}
            </Flex>
          </Flex>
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
      ) : view === "matrix" ? (
        <SourceMatrix model={model} anchor={anchor} cycles={cycles} path={path} />
      ) : (
        <>
          <Grid
            templateColumns={{
              base: "1fr",
              md: "repeat(2,minmax(0,1fr))",
              xl: "repeat(4,minmax(0,1fr))",
            }}
            gap="3"
          >
            <Panel gap="1">
              <Text color="fg.muted" fontSize="xs">
                CURRENT CYCLE
              </Text>
              <Heading size="lg">
                {current ? cycles.indexOf(current) + 1 + " / " + cycles.length : "—"}
              </Heading>
              <Text fontSize="sm">{current ? span(anchor, current) : "No cycle dated today"}</Text>
              {current && <Action to={path({ cycle: current.key })}>Open cycle</Action>}
              {current && isPublished && (
                <Action to={basePath({ view: "reviews", cycle: current.key })}>Review cycle</Action>
              )}
            </Panel>
            <Panel gap="1">
              <Text color="fg.muted" fontSize="xs">
                CURRENT CYCLE COMPLETION
              </Text>
              <Heading size="lg">
                {isPublished && active && current ? done + " / " + currentWorkouts.length : "—"}
              </Heading>
              <Text fontSize="sm">
                {isPublished && active
                  ? "Required scheduled sessions"
                  : "No active execution evidence"}
              </Text>
            </Panel>
            <Panel gap="1">
              <Text color="fg.muted" fontSize="xs">
                NEXT REST
              </Text>
              <Heading size="lg">{nextRest?.date ?? "—"}</Heading>
              <Text fontSize="sm">
                {nextRest
                  ? nextRest.protectedRest
                    ? "Protected rest"
                    : "Planned rest"
                  : "No rest day in the remaining plan"}
              </Text>
            </Panel>
            <Panel gap="1">
              <Text color="fg.muted" fontSize="xs">
                WORKING DRAFTS
              </Text>
              <Heading size="lg">{currentDrafts.length}</Heading>
              <Text fontSize="sm">Not applied to the current plan</Text>
              <Action to={basePath({ view: "drafts" })}>Manage drafts</Action>
            </Panel>
          </Grid>
          <Flex gap="2" wrap="wrap">
            <Action to={path({ view: "matrix" })} primary>
              {isPublished ? "Open published plan" : "Open draft matrix"}
            </Action>
            {writable && !draft && (
              <Action to={basePath({ view: "copy" })}>
                {isPublished ? "Edit structural working copy" : "Edit canonical structure"}
              </Action>
            )}
          </Flex>
          <Panel gap="3">
            <Heading size="md">Training phases</Heading>
            {!phases.length && !cycles.length && (
              <Notice>
                No training cycles yet. Create a structural working copy to add a mesocycle.
              </Notice>
            )}
            {phases.map((p) => (
              <Flex
                key={p.key}
                align="center"
                justify="space-between"
                gap="3"
                wrap="wrap"
                borderBottomWidth="1px"
                py="3"
              >
                <Stack gap="1">
                  <Heading size="sm">{instanceName(model, p)}</Heading>
                  <Text fontSize="sm" color="fg.muted">
                    {span(anchor, p)} · {cycles.filter((c) => c.parentKey === p.key).length}{" "}
                    microcycles
                  </Text>
                </Stack>
                <Action to={path({ phase: p.key })}>Open phase</Action>
              </Flex>
            ))}
            <CycleList
              cycles={cycles.filter((c) => !phases.some((p) => p.key === c.parentKey))}
              all={cycles}
              anchor={anchor}
              model={model}
              path={path}
            />
          </Panel>
          <Panel gap="2">
            <Heading size="md">Current authority</Heading>
            <Text fontSize="sm">
              {workspace.publicationVersion
                ? "Publication v" +
                  workspace.publicationVersion +
                  (closed ? " · " + status : active ? " · Active" : "")
                : "Unpublished · Draft revision " + (workspace.draftRevision ?? 0)}
            </Text>
            <Text color="fg.muted" fontSize="sm">
              Saved proposals do not change the current plan. Review and explicitly confirm changes
              before applying them.
            </Text>
            {isPublished && <Action to={basePath({ view: "history" })}>Publication history</Action>}
          </Panel>
        </>
      )}
    </Stack>
  );
};
