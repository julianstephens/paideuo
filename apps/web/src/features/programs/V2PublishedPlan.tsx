import { schedulePeriods, trainingPeriodLabel } from "../calendar/trainingPeriod";
import {
  Badge,
  Box,
  Button,
  Flex,
  Grid,
  Heading,
  NativeSelect,
  Stack,
  Text,
} from "@chakra-ui/react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import type { workspacePath } from "./structuralWorkspaceModel";
import { Notice, Panel } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { dateKey, localToday } from "../calendar/dates";
import { sessionCalendarUrl } from "../calendar/session-links";
import { ProgramWorkspaceTabs, type ProgramWorkspaceView } from "./ProgramWorkspaceChrome";
import {
  PublishedProgramMatrix,
  inspectPublishedWorkspace,
  type PublishedWorkspace,
} from "./PublishedProgramMatrix";
import type { PublishedPlanFilter, PublishedWorkout } from "./v2PublishedPlanModel";
import {
  inspectV2PublishedPlan,
  publishedPlanPage,
  publishedWorkspaceIdentity,
  publishedWorkoutPeriod,
  publishedPlannedMinutes,
  canAdjustPublishedOccurrence,
  publishedCivilToday,
} from "./v2PublishedPlanModel";
import { V2RevisionEditor } from "./V2RevisionEditor";

export const useV2RuntimeAccess = (programId: string, ownerId: string) =>
  useQuery({
    queryKey: ["programs", ownerId, "v2-runtime", programId],
    queryFn: ({ signal }) =>
      apiRequest<{
        programId: string;
        enabled: boolean;
        completedExecutionIds: string[];
        authorityVersion?: number;
        basisHash?: string;
      }>(
        `/api/paideuo/programs/${encodeURIComponent(programId)}/v2/runtime`,
        "GET",
        undefined,
        signal,
      ),
    retry: false,
  });

export const useV2PublishedPlan = (programId: string, ownerId: string) =>
  useQuery({
    queryKey: ["programs", ownerId, "v2-published", programId],
    queryFn: async ({ signal }) =>
      inspectV2PublishedPlan(
        await apiRequest<unknown>(
          `/api/paideuo/programs/${encodeURIComponent(programId)}/v2/published-executions`,
          "GET",
          undefined,
          signal,
        ),
        programId,
      ),
    retry: false,
  });

const WorkoutDetails = ({ workout }: { workout: PublishedWorkout }) => (
  <Stack gap="2" p="3" bg="bg.subtle" borderRadius="md">
    {workout.members.map((member) => (
      <Stack key={member.componentKey} gap="1">
        <Flex justify="space-between" gap="2" wrap="wrap">
          <Text fontWeight="medium">{member.title}</Text>
          <Badge colorPalette="gray">{member.required ? "Required" : "Optional"}</Badge>
        </Flex>
        <Text fontSize="xs" color="fg.muted">
          {member.trackKey} · Prescription v{member.prescriptionVersion}
        </Text>
        {Array.isArray(member.prescriptionSnapshot.components) && (
          <Stack gap="1">
            {member.prescriptionSnapshot.components.map((value: unknown, index: number) => {
              if (!value || typeof value !== "object" || Array.isArray(value)) return null;
              const component = value as Record<string, unknown>;
              const targets =
                component.targets &&
                typeof component.targets === "object" &&
                !Array.isArray(component.targets)
                  ? (component.targets as Record<string, unknown>)
                  : undefined;
              if (typeof component.name !== "string" || !component.name.trim()) return null;
              const sets = typeof targets?.sets === "number" ? String(targets.sets) : "";
              const reps =
                typeof targets?.reps === "string" || typeof targets?.reps === "number"
                  ? String(targets.reps)
                  : "";
              const duration =
                typeof component.durationMin === "number" ? component.durationMin + " min" : "";
              const dose = [
                sets && reps ? sets + " × " + reps : sets ? sets + " sets" : reps,
                duration,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <Flex
                  key={index}
                  justify="space-between"
                  align="baseline"
                  gap="2"
                  wrap="wrap"
                  fontSize="sm"
                >
                  <Text>{component.name}</Text>
                  <Text color="fg.muted" fontSize="xs">
                    {dose}
                  </Text>
                </Flex>
              );
            })}
          </Stack>
        )}
        {member.activity !== "unclassified" && (
          <Text fontSize="sm">
            {member.activity === "recovery"
              ? "Recovery"
              : member.activity === "rest"
                ? "Rest"
                : "Training"}
          </Text>
        )}
        {member.recoveryAssignment && (
          <Text fontSize="sm">
            Recovery assignment: {member.recoveryAssignment === "one_off" ? "One-off" : "Reusable"}
          </Text>
        )}
      </Stack>
    ))}
    <Text fontSize="xs" color="fg.muted" overflowWrap="anywhere">
      {workout.timezone} · Revision {workout.revision} · Execution: {workout.executionId}
    </Text>
  </Stack>
);

const workoutTitle = (w: PublishedWorkout) => w.members.map((m) => m.title).join(" · ");
const dateLabel = (date: string) =>
  new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(date + "T00:00:00Z"));

const PublishedDay = ({
  date,
  dates,
  workspace,
  workouts,
  completed,
  enabled,
  readOnly,
  today,
  publicationVersion,
  onDate,
  onBack,
  onCycle,
  onAdjust,
  canAdjust,
  source,
}: {
  date: string;
  dates: string[];
  workspace?: PublishedWorkspace;
  workouts: PublishedWorkout[];
  completed: Set<string>;
  enabled: boolean;
  readOnly: boolean;
  today: string;
  publicationVersion?: number;
  onDate: (date: string) => void;
  onBack: () => void;
  onCycle: (key: string) => void;
  onAdjust: (w: PublishedWorkout) => void;
  canAdjust: boolean;
  source?: { label: string; edit?: string };
}) => {
  const cycle = workspace?.cycles.find((c) => c.days.some((d) => d.date === date));
  const dayIndex = cycle?.days.findIndex((d) => d.date === date) ?? -1;
  const day = cycle?.days[dayIndex];
  const rest = workspace?.cycles
    .flatMap((c) => c.days)
    .find((d) => d.date > date && d.protectedRest);
  const sessions = workouts.filter((w) => w.plannedLocalDate === date);
  const index = dates.indexOf(date);
  const [open, setOpen] = useState<string>();
  const duration = publishedPlannedMinutes(sessions);
  const groups = schedulePeriods
    .map((period) => ({
      period,
      sessions: sessions.filter((w) => publishedWorkoutPeriod(w) === period),
    }))
    .filter((g) => g.sessions.length);
  const eligible = (w: PublishedWorkout) =>
    canAdjustPublishedOccurrence(w, { canAdjust, readOnly, enabled, completed, today });
  return (
    <Stack gap="2" minW="0">
      <Flex gap="2" align="center" justify="space-between" wrap="wrap">
        <Stack gap="1">
          <Button size="xs" variant="ghost" alignSelf="start" onClick={onBack}>
            ‹ Published plan
          </Button>
          <Heading size="xl">{dateLabel(date)}</Heading>
          <Text fontSize="sm" color="fg.muted">
            {cycle?.phaseName ? cycle.phaseName + " · " : ""}
            {cycle && workspace
              ? "Cycle " +
                (workspace.cycles.indexOf(cycle) + 1) +
                " · Day " +
                (dayIndex + 1) +
                " of " +
                cycle.days.length
              : "Published date"}
            {publicationVersion != null ? " · Publication v" + publicationVersion : ""}
          </Text>
        </Stack>
        <Flex gap="2" wrap="wrap">
          <Button
            variant="outline"
            size="sm"
            disabled={index <= 0}
            onClick={() => onDate(dates[index - 1])}
          >
            Previous day
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={index < 0 || index >= dates.length - 1}
            onClick={() => onDate(dates[index + 1])}
          >
            Next day
          </Button>
          {cycle && (
            <Button size="sm" variant="outline" onClick={() => onCycle(cycle.key)}>
              Open cycle
            </Button>
          )}
        </Flex>
      </Flex>
      <Grid
        gap="2"
        templateColumns={{ base: "minmax(0,1fr)", lg: "minmax(0,2fr) minmax(0,1fr)" }}
        alignItems="start"
      >
        <Panel p="3" gap="3" borderRadius="md">
          <Heading size="md">Training plan</Heading>
          {!sessions.length && (
            <Notice>
              {day?.protectedRest
                ? "Protected rest — no published training."
                : "No published sessions for this date."}
            </Notice>
          )}
          {groups.map((group) => (
            <Stack key={group.period} gap="2">
              {groups.length > 1 && (
                <Text fontSize="sm" fontWeight="medium" color="teal.fg">
                  {trainingPeriodLabel(group.period)}
                </Text>
              )}
              {group.sessions.map((w) => {
                const done = enabled && completed.has(w.executionId);
                const status = done
                  ? "Completed"
                  : !enabled
                    ? "Published"
                    : date < today
                      ? "Not completed"
                      : "Upcoming";
                const minutes = publishedPlannedMinutes([w]);
                return (
                  <Box key={w.executionId} borderWidth="1px" borderRadius="sm" bg="bg.subtle" p="2">
                    <Flex gap="2" justify="space-between" align="start" wrap="wrap">
                      <Stack gap="1" minW="0">
                        <Text fontWeight="medium">{workoutTitle(w)}</Text>
                        <Text fontSize="xs" color="fg.muted">
                          {minutes == null ? "Duration unspecified" : minutes + " min planned"} ·{" "}
                          {w.members.length}{" "}
                          {w.members.length === 1 ? "contribution" : "contributions"}
                        </Text>
                      </Stack>
                      <Badge colorPalette={done ? "teal" : "gray"}>{status}</Badge>
                    </Flex>
                    <Flex gap="2" wrap="wrap" mt="2">
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-expanded={open === w.executionId}
                        onClick={() => setOpen(open === w.executionId ? undefined : w.executionId)}
                      >
                        {open === w.executionId ? "Hide prescription" : "View prescription"}
                      </Button>
                      {enabled && (
                        <Button asChild size="sm" variant="ghost">
                          <Link to={sessionCalendarUrl(date, "v2-runtime:" + w.executionId)}>
                            {done ? "Review execution" : "Open in schedule"}
                          </Link>
                        </Button>
                      )}
                      {eligible(w) && (
                        <Button size="sm" variant="outline" onClick={() => onAdjust(w)}>
                          Adjust schedule
                        </Button>
                      )}
                    </Flex>
                    {open === w.executionId && <WorkoutDetails workout={w} />}
                  </Box>
                );
              })}
            </Stack>
          ))}
        </Panel>
        <Panel p="3" gap="3" borderRadius="md">
          <Heading size="md">Day context</Heading>
          <Stack gap="1">
            <Text fontSize="xs" color="fg.muted">
              Relative day
            </Text>
            <Text>
              {day
                ? "Day " +
                  (dayIndex + 1) +
                  " of " +
                  cycle!.days.length +
                  " · " +
                  (day.protectedRest ? "Protected rest" : day.kind)
                : "Cycle boundaries not verified"}
            </Text>
            {source && (
              <Text fontSize="xs" color="fg.muted">
                Source · {source.label}
              </Text>
            )}
          </Stack>
          <Stack gap="1">
            <Text fontSize="xs" color="fg.muted">
              Planned duration
            </Text>
            <Heading size="lg">{duration == null ? "Unspecified" : duration + " min"}</Heading>
          </Stack>
          {rest && (
            <Stack gap="1" borderTopWidth="1px" pt="2">
              <Text fontWeight="medium" fontSize="sm">
                Upcoming protected rest
              </Text>
              <Text fontSize="sm" color="fg.muted">
                {dateLabel(rest.date)}
              </Text>
            </Stack>
          )}
          <Box borderTopWidth="1px" pt="2">
            <Text fontSize="sm" fontWeight="medium">
              Published identity
            </Text>
            <Text fontSize="xs" color="fg.muted">
              Completed and historical records retain their original execution identity. Future
              changes require an authoritative revision preview.
            </Text>
          </Box>
        </Panel>
      </Grid>
    </Stack>
  );
};

export const V2PublishedPlan = ({
  programId,
  ownerId,
  initialView = "Program",
  initialHistory = false,
  revisionMode,
  onRevisionClose,
  readOnly = false,
  navigationPath,
  sourceDay,
}: {
  programId: string;
  ownerId: string;
  initialView?: ProgramWorkspaceView;
  initialHistory?: boolean;
  revisionMode?: "edit" | "history" | null;
  onRevisionClose?: () => void;
  readOnly?: boolean;
  navigationPath?: (selection?: Parameters<typeof workspacePath>[1]) => string;
  sourceDay?: (date: string) => { label: string; edit?: string } | undefined;
}) => {
  const runtime = useV2RuntimeAccess(programId, ownerId);
  const plan = useV2PublishedPlan(programId, ownerId);
  const matrix = useQuery({
    queryKey: [
      "programs",
      ownerId,
      "published-workspace",
      programId,
      publishedWorkspaceIdentity(plan.data ?? [], runtime.data?.authorityVersion),
    ],
    queryFn: async ({ signal }) =>
      inspectPublishedWorkspace(
        await apiRequest<PublishedWorkspace>(
          `/api/paideuo/programs/${encodeURIComponent(programId)}/v2/published-workspace`,
          "GET",
          undefined,
          signal,
        ),
        programId,
        plan.data ?? [],
      ),
    enabled: plan.isSuccess && !!plan.data.length,
    retry: false,
  });
  const [params] = useSearchParams();
  const requestedCycle = params.get("cycle");
  const [localCycleKey, setCycleKey] = useState<string | undefined>(requestedCycle ?? undefined);
  const cycleKey = navigationPath ? (requestedCycle ?? undefined) : localCycleKey;
  const navigate = useNavigate();
  const [localView, setLocalView] = useState<ProgramWorkspaceView>(
    requestedCycle ? "Microcycle" : initialView,
  );
  const workspaceView = navigationPath ? initialView : localView;
  const setWorkspaceView = (view: ProgramWorkspaceView) => {
    if (!navigationPath) setLocalView(view);
    else if (view === "Microcycle") {
      const key = cycleKey ?? matrix.data?.cycles[0]?.key;
      if (key) void navigate(navigationPath({ cycle: key }));
    } else void navigate(navigationPath({ view: view === "Calendar" ? "calendar" : "matrix" }));
  };
  const [revisionOpen, setRevisionOpen] = useState(initialHistory);
  const [revisionHistory, setRevisionHistory] = useState(initialHistory);
  const canonical = !!navigationPath;
  const [placementTarget, setPlacementTarget] = useState<string>();
  const [localDay, setLocalDay] = useState<string>();
  const showRevision =
    !!placementTarget ||
    (canonical ? revisionMode != null : revisionOpen && (revisionHistory || !readOnly));
  const historyMode =
    !placementTarget && (canonical ? revisionMode === "history" : revisionHistory);
  const [filter, setFilter] = useState<PublishedPlanFilter>();
  const [page, setPage] = useState(0);
  const [expandedId, setExpandedId] = useState<string>();
  const timezone =
    matrix.data?.anchor.timezone ??
    (plan.data?.every((w) => w.timezone === plan.data?.[0]?.timezone)
      ? plan.data?.[0]?.timezone
      : undefined);
  const authorityToday = publishedCivilToday(timezone);
  const today = authorityToday ?? dateKey(localToday());
  const view = publishedPlanPage(plan.data ?? [], today, filter, page);
  const completed = new Set(runtime.data?.completedExecutionIds ?? []);
  const completedCount = (plan.data ?? []).filter((w) => completed.has(w.executionId)).length;
  const enabled = runtime.data?.enabled === true;
  const dates = [
    ...new Set([
      ...(matrix.data?.cycles.flatMap((c) => c.days.map((d) => d.date)) ?? []),
      ...(plan.data ?? []).map((w) => w.plannedLocalDate),
    ]),
  ].sort();
  const requestedDay = navigationPath ? params.get("day") : localDay;
  const selectedDay = requestedDay && dates.includes(requestedDay) ? requestedDay : undefined;
  const selectDay = (day?: string) => {
    setExpandedId(undefined);
    if (navigationPath) void navigate(navigationPath({ view: "calendar", day }));
    else {
      setLocalDay(day);
      setWorkspaceView("Calendar");
    }
  };
  if (plan.data?.length === 0 && !plan.isError) return null;
  return (
    <Stack gap={{ base: "3", md: "1.5" }} minW="0">
      {!canonical && (
        <Flex justify="space-between" align="center" gap="2" wrap="wrap">
          <ProgramWorkspaceTabs
            view={workspaceView}
            onChange={setWorkspaceView}
            microcycleDisabled={!!navigationPath && !matrix.data?.cycles.length}
          />
          {enabled && runtime.data?.authorityVersion && runtime.data.basisHash && (
            <Flex gap="2" wrap="wrap">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setRevisionHistory(true);
                  setRevisionOpen(true);
                }}
              >
                Publication history
              </Button>
              {!readOnly && (
                <Button
                  size="sm"
                  colorPalette="teal"
                  onClick={() => {
                    setRevisionHistory(false);
                    setRevisionOpen(true);
                  }}
                >
                  Edit schedule
                </Button>
              )}
            </Flex>
          )}
        </Flex>
      )}
      {showRevision && runtime.data?.authorityVersion && runtime.data.basisHash && (
        <V2RevisionEditor
          key={placementTarget ?? "revision"}
          programId={programId}
          ownerId={ownerId}
          publicationVersion={runtime.data.authorityVersion}
          authorityBasis={runtime.data.basisHash}
          workouts={plan.data ?? []}
          cycles={matrix.data?.cycles ?? []}
          completed={completed}
          initialHistory={historyMode || readOnly}
          initialTargetId={placementTarget}
          futureFrom={placementTarget ? authorityToday : undefined}
          readOnly={readOnly || !enabled}
          onClose={() => {
            if (placementTarget) setPlacementTarget(undefined);
            else if (canonical) onRevisionClose?.();
            else setRevisionOpen(false);
          }}
        />
      )}
      {readOnly && !canonical && (
        <Notice>
          Closed program · Published assignments and workout history remain available.
        </Notice>
      )}
      {workspaceView !== "Calendar" && matrix.isRefetchError && (
        <Flex gap="2" align="center" wrap="wrap">
          <Notice role="status">
            Could not refresh cycle boundaries. Showing the last verified matrix.
          </Notice>
          <Button size="xs" variant="outline" onClick={() => void matrix.refetch()}>
            Retry
          </Button>
        </Flex>
      )}
      {workspaceView !== "Calendar" && matrix.data ? (
        <PublishedProgramMatrix
          workspace={matrix.data}
          workouts={plan.data ?? []}
          cycleKey={cycleKey}
          mode={workspaceView}
          completed={completed}
          showStatus={!canonical}
          onPhase={
            navigationPath ? (key) => void navigate(navigationPath({ phase: key })) : undefined
          }
          onDay={selectDay}
          onCycle={(key) => {
            if (navigationPath) void navigate(navigationPath({ cycle: key }));
            else {
              setCycleKey(key);
              setWorkspaceView("Microcycle");
            }
          }}
        />
      ) : null}
      {workspaceView !== "Calendar" && !matrix.data && (
        <Panel gap="3" minW="0">
          <Heading as="h3" size="md">
            {workspaceView === "Program" ? "Program timeline" : "Microcycle"}
          </Heading>
          {plan.isError ? (
            <Notice role="alert">Published plan unavailable or inconsistent.</Notice>
          ) : plan.isPending || matrix.isPending ? (
            <Notice role="status">Loading verified cycle boundaries…</Notice>
          ) : (
            <>
              <Notice role="alert">
                Cycle boundaries could not be verified. The sealed assignments are available in
                Calendar.
              </Notice>
              <Flex gap="2" wrap="wrap">
                <Button size="sm" variant="outline" onClick={() => void matrix.refetch()}>
                  Retry boundaries
                </Button>
                <Button size="sm" variant="outline" onClick={() => setWorkspaceView("Calendar")}>
                  View published schedule
                </Button>
              </Flex>
            </>
          )}
        </Panel>
      )}
      <Box
        hidden={workspaceView !== "Calendar"}
        display={workspaceView !== "Calendar" ? "none" : undefined}
      >
        {selectedDay && workspaceView === "Calendar" ? (
          <PublishedDay
            key={selectedDay}
            date={selectedDay}
            dates={dates}
            workspace={matrix.data}
            workouts={plan.data ?? []}
            completed={completed}
            enabled={enabled}
            readOnly={readOnly}
            today={today}
            publicationVersion={runtime.data?.authorityVersion}
            onDate={selectDay}
            onBack={() => selectDay(undefined)}
            onCycle={(key) => {
              if (navigationPath) void navigate(navigationPath({ cycle: key }));
              else {
                setLocalDay(undefined);
                setCycleKey(key);
                setWorkspaceView("Microcycle");
              }
            }}
            canAdjust={
              !!authorityToday &&
              !!runtime.data?.authorityVersion &&
              !!runtime.data.basisHash &&
              enabled
            }
            onAdjust={(w) => setPlacementTarget(w.members[0].contributionIdentity)}
            source={sourceDay?.(selectedDay)}
          />
        ) : (
          <Panel gap="2" p="3" minW="0" borderRadius="md">
            <Flex align="center" justify="space-between" gap="2" wrap="wrap">
              <Heading as="h3" size="lg">
                Published plan
              </Heading>
              {!canonical && <Badge colorPalette="gray">Read only</Badge>}
            </Flex>
            {plan.isPending ? (
              <Notice role="status">Loading published plan…</Notice>
            ) : plan.isError ? (
              <Notice role="alert">
                Published plan unavailable or inconsistent. No workouts can be started.
              </Notice>
            ) : (
              <Stack gap="3">
                <Flex gap="3" wrap="wrap" align="center" fontSize="sm" color="fg.muted">
                  <Text>{view.total} sessions</Text>
                  {enabled && <Text>{completedCount} completed</Text>}
                  <Text>{view.upcomingCount} today or later</Text>
                </Flex>
                <Flex gap="2" wrap="wrap" role="group" aria-label="Published sessions filter">
                  {(
                    [
                      ["upcoming", "Today & upcoming", view.upcomingCount],
                      ["history", "History", view.historyCount],
                      ["all", "All sessions", view.total],
                    ] as const
                  ).map(([value, label, count]) => (
                    <Button
                      key={value}
                      size="sm"
                      variant={view.filter === value ? "subtle" : "outline"}
                      colorPalette={view.filter === value ? "teal" : "gray"}
                      aria-pressed={view.filter === value}
                      onClick={() => {
                        setFilter(value);
                        setPage(0);
                        setExpandedId(undefined);
                      }}
                    >
                      {label} ({count})
                    </Button>
                  ))}
                </Flex>
                <Flex align="center" gap="2" wrap="wrap">
                  <Text fontSize="sm" color="fg.muted">
                    Open a date
                  </Text>
                  <NativeSelect.Root size="sm" maxW="14rem">
                    <NativeSelect.Field
                      aria-label="Open published date"
                      value=""
                      onChange={(e) => e.target.value && selectDay(e.target.value)}
                    >
                      <option value="">Select date</option>
                      {dates.map((date) => (
                        <option key={date} value={date}>
                          {date}
                        </option>
                      ))}
                    </NativeSelect.Field>
                    <NativeSelect.Indicator />
                  </NativeSelect.Root>
                </Flex>
                {view.items.length === 0 && <Notice>No sessions in this view.</Notice>}
                <Stack gap="0" role="list" aria-label="Published sessions">
                  {view.items.map((workout, index) => {
                    const opened = expandedId === workout.executionId;
                    const isCompleted = enabled && completed.has(workout.executionId);
                    const source = opened ? sourceDay?.(workout.plannedLocalDate) : undefined;
                    const status = isCompleted
                      ? "Completed"
                      : !enabled
                        ? "Published"
                        : workout.plannedLocalDate < today
                          ? "Not completed"
                          : "Planned";
                    const title = workout.members
                      .slice(0, 2)
                      .map((member) => member.title)
                      .join(" · ");
                    return (
                      <Box key={workout.executionId} role="listitem" borderBottomWidth="1px" py="2">
                        <Grid
                          templateColumns={{
                            base: "minmax(0, 1fr) auto",
                            md: "6.5rem minmax(0, 1fr) auto auto",
                          }}
                          gap="2"
                          alignItems="center"
                        >
                          {view.items[index - 1]?.plannedLocalDate !== workout.plannedLocalDate ? (
                            <Button
                              size="xs"
                              variant="ghost"
                              justifySelf="start"
                              px="1"
                              aria-label={"Open published day " + workout.plannedLocalDate}
                              onClick={() => selectDay(workout.plannedLocalDate)}
                            >
                              {workout.plannedLocalDate}
                            </Button>
                          ) : (
                            <Text px="1" fontSize="xs" color="fg.muted">
                              {publishedWorkoutPeriod(workout) === "flexible"
                                ? ""
                                : publishedWorkoutPeriod(workout).toUpperCase()}
                            </Text>
                          )}
                          <Box gridColumn={{ base: "1", md: "auto" }} minW="0">
                            <Text fontSize="sm" fontWeight="medium" overflowWrap="anywhere">
                              {title}
                              {workout.members.length > 2
                                ? ` +${workout.members.length - 2} more`
                                : ""}
                            </Text>
                          </Box>
                          <Badge
                            colorPalette={isCompleted ? "teal" : "gray"}
                            justifySelf="start"
                            gridRow={{ base: "1", md: "auto" }}
                            gridColumn={{ base: "2", md: "auto" }}
                          >
                            {status}
                          </Badge>
                          <Button
                            size="xs"
                            variant="ghost"
                            justifySelf="end"
                            aria-expanded={opened}
                            aria-label={`${opened ? "Hide" : "Show"} details for ${title} on ${workout.plannedLocalDate}`}
                            gridColumn={{ base: "2", md: "auto" }}
                            gridRow={{ base: "2", md: "auto" }}
                            onClick={() => setExpandedId(opened ? undefined : workout.executionId)}
                          >
                            {opened ? "Hide" : "Details"}
                          </Button>
                        </Grid>
                        {opened && (
                          <Box mt="2">
                            <WorkoutDetails workout={workout} />
                            {source && (
                              <Stack gap="2" mt="3">
                                <Text fontSize="sm">Source · {source.label}</Text>
                                {source.edit && !isCompleted ? (
                                  <Button
                                    alignSelf="start"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => void navigate(source.edit!)}
                                  >
                                    Adjust future placement
                                  </Button>
                                ) : (
                                  <Text fontSize="xs" color="fg.muted">
                                    The occurrence or its shared source pattern is protected.
                                  </Text>
                                )}
                              </Stack>
                            )}
                          </Box>
                        )}
                      </Box>
                    );
                  })}
                </Stack>
                {view.filteredCount > 0 && (
                  <Flex justify="space-between" gap="2" wrap="wrap" align="center">
                    <Text role="status" fontSize="xs" color="fg.muted">
                      Showing {view.start + 1}–{view.start + view.items.length} of{" "}
                      {view.filteredCount}
                    </Text>
                    {view.pageCount > 1 && (
                      <Flex gap="2" align="center">
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={view.page === 0}
                          onClick={() => {
                            setPage(view.page - 1);
                            setExpandedId(undefined);
                          }}
                        >
                          Previous
                        </Button>
                        <Text fontSize="xs">
                          {view.page + 1} / {view.pageCount}
                        </Text>
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={view.page + 1 >= view.pageCount}
                          onClick={() => {
                            setPage(view.page + 1);
                            setExpandedId(undefined);
                          }}
                        >
                          Next
                        </Button>
                      </Flex>
                    )}
                  </Flex>
                )}
              </Stack>
            )}
          </Panel>
        )}
      </Box>
    </Stack>
  );
};
