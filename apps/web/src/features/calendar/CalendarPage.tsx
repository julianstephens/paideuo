import { lazyWorkspace } from "../../components/LazyWorkspace";
import {
  Badge,
  Box,
  Button,
  Dialog,
  Flex,
  Grid,
  Heading,
  Input,
  Link,
  Menu,
  Portal,
  Stack,
  Text,
  useBreakpointValue,
} from "@chakra-ui/react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClientResponseError } from "pocketbase";
import { useEffect, useRef, useState } from "react";
import { Link as RouterLink, useSearchParams } from "react-router";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { Disclosure, FormField, Notice, Panel } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { useSession } from "../auth/session";
import { CalendarCompliance } from "../compliance/CalendarCompliance";
import { metricsKey } from "../compliance/metrics";
import { consumedApi, consumedKey } from "../nutrition/consumed";
import { formatPlannedDuration, formatPlannedRpe } from "../prescriptions/format";
import { workoutTypes } from "../prescriptions/workoutTypes";
import { programKeys, programsApi } from "../programs/programs";
import { workspacePath } from "../programs/structuralWorkspaceModel";
import { V2RevisionEditor } from "../programs/V2RevisionEditor";
import { colorById, unassignedColor } from "../programs/phaseTrackColors";
import {
  daySessionGroups,
  isRestSession,
  orderDaySessions,
  scheduleAdjustment,
  scheduleInsertionOptions,
  schedulePeriod,
  scheduleView,
  type ScheduleView,
} from "./schedulePlanning";
import { useScheduleContexts } from "./useScheduleContexts";
import { CheckInDialog } from "../recovery/CheckInDialog";
import { useCheckInPreferences } from "../recovery/checkInPreferences";
import {
  checkInApi,
  checkInKey,
  dailyCheckInTitle,
  defaultCalendarMacroTolerance,
  hasCheckInResponse,
} from "../recovery/recovery";
import { reviewKey } from "../reviews/reviews";
import { CalendarAction } from "./CalendarAction";
import { CalendarDayTotals } from "./CalendarDayTotals";
import { CalendarNutrition, CalendarNutritionDialog } from "./CalendarNutrition";
import {
  addDays,
  dateKey,
  formatDate,
  fullDate,
  localToday,
  monday,
  monthStart,
  parseDate,
  todayInTimezone,
} from "./dates";
import { PrescriptionSnapshot } from "./PrescriptionSnapshot";
import { RecoveryLogDisclosure, RecoveryHistoryDisclosure } from "./RecoveryLog";
import type {
  ScheduleCard,
  ScheduleOverview,
  ScheduleRecoveryAssignment,
  CalendarSession,
  SessionExecution,
  SessionExecutionState,
  ComponentExecution,
} from "./scheduling";
import { calendarKey, schedulingApi, scheduleOverviewKey, scheduleSessionKey } from "./scheduling";
import {
  adjustmentCandidate,
  overviewDayContexts,
  overviewRestDates,
  updateScheduleCard,
} from "./scheduleOverview";
import { selectedCalendarSession } from "./session-links";
import {
  CompletionForm,
  ComponentOutcomeFields,
  CompletionResults,
  clearCompletionDraft,
  completionDraftKey,
  hasStoredCompletionDraft,
} from "./SessionCompletion";
import { outcomeSubmission } from "./componentOutcomes";
import { clearTimerDraft, hasTimerDraft, timerDraftKey } from "./WorkoutTimer";
import { scheduleSummary } from "./scheduleSummary";

const HeartRateCheck = lazyWorkspace<
  Parameters<typeof import("./HeartRateCheck").HeartRateCheck>[0]
>(
  () => import("./HeartRateCheck").then((m) => ({ default: m.HeartRateCheck })),
  "Loading heart rate…",
);
const WorkoutDialog = lazyWorkspace<Parameters<typeof import("./WorkoutDialog").WorkoutDialog>[0]>(
  () => import("./WorkoutDialog").then((m) => ({ default: m.WorkoutDialog })),
  "Loading workout editor…",
);
const ScheduleRevisionReview = lazyWorkspace<
  Parameters<typeof import("./ScheduleRevisionReview").ScheduleRevisionReview>[0]
>(
  () => import("./ScheduleRevisionReview").then((m) => ({ default: m.ScheduleRevisionReview })),
  "Loading schedule revisions…",
);

const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const dayOptions = { month: "short", day: "numeric" } as const;
const sessionStatuses = {
  upcoming: { label: "Upcoming", palette: "gray" },
  overdue: { label: "Overdue", palette: "red" },
  draft: { label: "Draft results", palette: "teal" },
  completed: { label: "Completed", palette: "green" },
  skipped: { label: "Skipped", palette: "orange" },
  rest: { label: "Rest", palette: "blue" },
};
type DisplayStatus = keyof typeof sessionStatuses;

const displayStatus = (
  session: Pick<ScheduleCard, "id" | "revision" | "status" | "scheduledDate" | "timezone">,
  ownerId: string,
): DisplayStatus => {
  if (session.status !== "planned") return session.status;
  if (
    hasTimerDraft(timerDraftKey(ownerId, session.id)) ||
    hasStoredCompletionDraft(completionDraftKey(ownerId, session.id, session.revision))
  ) {
    return "draft";
  }
  return session.scheduledDate < todayInTimezone(session.timezone) ? "overdue" : "upcoming";
};

const OptionalLabel = ({
  session,
  onCard = false,
}: {
  session: ScheduleCard | CalendarSession;
  onCard?: boolean;
}) =>
  session.status !== "rest" &&
  ("prescription" in session ? session.prescription.optional : session.optional) ? (
    <Text as="span" fontSize="xs" fontWeight="medium" color={onCard ? "fg.onTrack" : "fg.muted"}>
      Optional
    </Text>
  ) : null;

const PlannedRestLabel = ({ sessions }: { sessions: ScheduleCard[] }) =>
  sessions.length > 0 && sessions.every(({ status }) => status === "rest") ? (
    <Text fontSize="xs" fontWeight="medium" color="fg.muted" px="1">
      Planned rest
    </Text>
  ) : null;

const actualSummary = (session: ScheduleCard, compact = false) => {
  const duration = session.actualDurationMin;
  const rpe = session.sessionRpe;
  return [
    duration == null ? (compact ? "— min" : "Duration unlogged") : `${duration} min`,
    rpe == null ? (compact ? "— RPE" : "RPE unlogged") : `${rpe} RPE`,
  ];
};

const calendarRange = (date: Date, view: ScheduleView) => {
  const first = monday(view === "month" ? monthStart(date) : date);
  if (view !== "month") return { first, last: addDays(first, 6) };
  const lastInMonth = new Date(date);
  lastInMonth.setUTCMonth(lastInMonth.getUTCMonth() + 1, 0);
  return { first, last: addDays(monday(lastInMonth), 6) };
};

const StatusBadge = ({ status, onCard = false }: { status: DisplayStatus; onCard?: boolean }) => {
  const { label, palette } = sessionStatuses[status];
  return (
    <Badge
      colorPalette={palette}
      variant={onCard ? "plain" : "subtle"}
      color={onCard ? "fg.onTrack" : undefined}
      px={onCard ? "0" : undefined}
      my={onCard ? undefined : "auto"}
      alignSelf="start"
      maxW="full"
      whiteSpace="normal"
      overflowWrap="anywhere"
    >
      {label}
    </Badge>
  );
};

export const CalendarPage = () => {
  const session = useSession();
  return session.status === "signed-in" ? (
    <Calendar key={session.ownerId} ownerId={session.ownerId} />
  ) : null;
};

const Calendar = ({ ownerId }: { ownerId: string }) => {
  const [params, setParams] = useSearchParams();
  const selectSession = (id?: string, editResults = false) => {
    const next = new URLSearchParams(params);
    if (id) next.set("session", id);
    else next.delete("session");
    if (id && editResults) next.set("log", "true");
    else next.delete("log");
    setParams(next, { replace: true });
  };
  const [checkInDate, setCheckInDate] = useState<string>();
  const [workoutDate, setWorkoutDate] = useState<string>();
  const [intentDate, setIntentDate] = useState<string>();
  const [draftChooser, setDraftChooser] = useState(false);
  const [scheduleEditor, setScheduleEditor] = useState<{ programId: string; date?: string }>();
  const [adjustmentId, setAdjustmentId] = useState<string>();
  const [revisionProgramId, setRevisionProgramId] = useState<string>();
  const workoutTrigger = useRef<HTMLButtonElement>(null);
  const addWorkoutButton = (date: string, compact?: boolean) => (
    <CalendarAction
      icon="plus"
      label={`Add workout for ${fullDate(date)}`}
      compact={compact}
      onClick={(event) => {
        workoutTrigger.current = event.currentTarget;
        setWorkoutDate(date);
      }}
    />
  );
  const checkInTrigger = useRef<HTMLButtonElement>(null);
  const nutritionTriggerId = useRef<string>(null);
  const calendarTodayButton = useRef<HTMLButtonElement>(null);
  const [nutritionDetails, setNutritionDetails] = useState<{
    date: string;
    open: boolean;
    quickLog: boolean;
  }>();
  const openNutrition = (date: string, trigger: HTMLButtonElement, quickLog = false) => {
    nutritionTriggerId.current = trigger.id;
    setNutritionDetails({ date, open: true, quickLog });
  };
  const logFoodButton = (date: string, compact?: boolean, preview = false) => (
    <CalendarAction
      id={`calendar-log-food-${preview ? "today" : date}`}
      icon="nutrition"
      compact={compact}
      label={preview ? "Log food" : `Log food for ${fullDate(date)}`}
      onClick={(event) => openNutrition(date, event.currentTarget, true)}
    />
  );
  const desktopWeek = useBreakpointValue({ base: false, xl: true }, { ssr: false }) === true;
  const view = scheduleView(params.get("view"));
  const focusedDay = params.get("detail") === "day";
  const today = localToday();
  const date = parseDate(params.get("date")) ?? today;
  const { first, last } = calendarRange(date, view);
  const start = dateKey(first);
  const end = dateKey(last);
  const queryClient = useQueryClient();
  const programParam = params.get("program");
  const targetsHidden = programParam === "none";
  const targetProgramId = targetsHidden ? "" : (programParam ?? "");
  const autoTargets = !programParam;
  const targetProgram = useQuery({
    queryKey: programKeys.detail(ownerId, targetProgramId),
    queryFn: ({ signal }) => programsApi.get(targetProgramId, signal),
    enabled: !!targetProgramId,
    retry: false,
  });
  const nutritionProgram = targetProgram.data?.id;
  const nutrition = useQuery({
    queryKey: [
      ...consumedKey(ownerId),
      "summary",
      "calendar",
      start,
      end,
      nutritionProgram,
      autoTargets,
    ],
    queryFn: ({ signal }) =>
      consumedApi.summaryRange(start, end, nutritionProgram, signal, autoTargets),
    retry: false,
  });
  const nutritionByDate = new Map(nutrition.data?.days.map((day) => [day.date, day]));
  const toggleTargets = () => {
    const next = new URLSearchParams(params);
    if (targetsHidden) next.delete("program");
    else next.set("program", "none");
    setParams(next);
  };
  const queryKey = scheduleOverviewKey(ownerId, start, end);
  const query = useQuery({
    queryKey,
    // A bounded, owner/range-keyed read can finish after an observer unmounts.
    // Keep the in-flight promise across StrictMode remounts and quick navigation.
    queryFn: () => schedulingApi.overview(start, end),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: false,
  });
  const checkIns = useQuery({
    queryKey: [...checkInKey(ownerId), start, end],
    queryFn: ({ signal }) => checkInApi.list(start, end, signal),
    retry: false,
  });
  const checkInsByDate = new Map(checkIns.data?.map((entry) => [entry.date, entry]));
  const checkInButton = (date: string, compact?: boolean) => {
    const complete = hasCheckInResponse(checkInsByDate.get(date));
    return (
      <CalendarAction
        icon="checkIn"
        compact={compact}
        complete={complete}
        label={
          complete
            ? `${dailyCheckInTitle} complete for ${fullDate(date)}. Edit entry`
            : `${dailyCheckInTitle} for ${fullDate(date)}`
        }
        onClick={(event) => {
          checkInTrigger.current = event.currentTarget;
          setCheckInDate(date);
        }}
      />
    );
  };
  const days = Array.from(
    { length: Math.round((last.getTime() - first.getTime()) / 86400000) + 1 },
    (_, index) => addDays(first, index),
  );
  const byDay = new Map<string, ScheduleCard[]>();
  for (const session of query.data?.sessions ?? []) {
    if (!byDay.has(session.scheduledDate)) byDay.set(session.scheduledDate, []);
    byDay.get(session.scheduledDate)?.push(session);
  }
  for (const [key, sessions] of byDay) byDay.set(key, orderDaySessions(sessions));
  const todayKey = dateKey(today);
  const selectedDate = dateKey(date);
  const selectedSessions = byDay.get(selectedDate) ?? [];
  const selectedCard = selectedCalendarSession(query.data?.sessions, params);
  const adjustedSession = query.data?.sessions.find((s) => s.id === adjustmentId);
  const requestedIds = new Set<string>();
  // Even focused day and workout detail are read-only until a deliberate
  // adjustment request. Eligibility here is only an affordance; the editor
  // must wait for exact verified runtime/publication authority.
  const canRequestAdjustment = (card: ScheduleCard) =>
    adjustmentCandidate(card, todayInTimezone(card.timezone)) &&
    query.data?.cycles.some(
      (cycle) =>
        cycle.programId === card.programId &&
        cycle.cycleKey === card.cycleKey &&
        cycle.source === "native" &&
        ["active", "draft"].includes(cycle.programStatus),
    );
  if (adjustedSession && canRequestAdjustment(adjustedSession))
    requestedIds.add(adjustedSession.programId!);
  if (intentDate) {
    for (const { cycle, day } of overviewDayContexts(query.data, intentDate)) {
      if (
        cycle.source === "native" &&
        ["active", "draft"].includes(cycle.programStatus) &&
        !day.protectedRest &&
        intentDate >= todayInTimezone(cycle.timezone)
      )
        requestedIds.add(cycle.programId);
    }
  }
  if (scheduleEditor) requestedIds.add(scheduleEditor.programId);
  const {
    contexts,
    loading: contextLoading,
    unavailable: contextUnavailable,
  } = useScheduleContexts(ownerId, [...requestedIds], draftChooser);
  const insertionOptions = intentDate ? scheduleInsertionOptions(contexts, intentDate) : [];
  const draftContexts = contexts.filter((c) => c.runtime?.authorityVersion && c.runtime.basisHash);
  const editorContext =
    scheduleEditor && draftContexts.find((c) => c.programId === scheduleEditor.programId);
  const restDates = overviewRestDates(query.data);
  const dayContexts = overviewDayContexts(query.data, selectedDate);
  const adjustment = adjustedSession && scheduleAdjustment(adjustedSession, contexts);
  const preferences = useCheckInPreferences(ownerId);
  const nutritionDisplay = {
    today: todayKey,
    tolerance: preferences.data?.calendarMacroTolerance ?? defaultCalendarMacroTolerance,
  };
  const detail = useQuery({
    queryKey: selectedCard
      ? scheduleSessionKey(ownerId, selectedCard)
      : [...calendarKey(ownerId), "session", "none"],
    queryFn: ({ signal }) =>
      schedulingApi.session(selectedCard!.id, selectedCard!.scheduledDate, signal),
    enabled: !!selectedCard,
    retry: false,
    staleTime: 0,
    // Revision changes in the overview trigger a new verified detail read.
  });
  const selected =
    selectedCard &&
    detail.data?.id === selectedCard.id &&
    detail.data.scheduledDate === selectedCard.scheduledDate
      ? detail.data
      : undefined;
  const statusFor = (session: ScheduleCard) => displayStatus(session, ownerId);
  const todaySessions = byDay.get(todayKey) ?? [];
  const leadSession =
    todaySessions.find((session) => statusFor(session) === "draft") ??
    todaySessions.find(({ status }) => status === "planned") ??
    todaySessions[0];
  const unresolved = (query.data?.sessions ?? []).filter(
    ({ status, scheduledDate, timezone }) =>
      status === "planned" && scheduledDate < todayInTimezone(timezone),
  );
  const {
    sessions: periodSessions,
    plannedCount,
    moved,
  } = scheduleSummary(
    query.data?.sessions ?? [],
    view === "month" ? dateKey(date).slice(0, 7) : undefined,
  );
  const periodProgramIds = Array.from(
    new Set([
      ...periodSessions.flatMap((s) =>
        s.programId &&
        !s.id.startsWith("v2-runtime:") &&
        !s.id.startsWith("v2-history:") &&
        !query.data?.cycles.some((c) => c.programId === s.programId && c.source === "native")
          ? [s.programId]
          : [],
      ),
      ...(query.data?.trainingWeeks ?? [])
        .filter(
          (w) =>
            !query.data?.cycles.some((c) => c.programId === w.programId && c.source === "native"),
        )
        .map((w) => w.programId),
    ]),
  );
  const programDetails = useQueries({
    queries: periodProgramIds.map((id) => ({
      queryKey: programKeys.detail(ownerId, id),
      queryFn: ({ signal }: { signal: AbortSignal }) => programsApi.get(id, signal),
      retry: false,
    })),
  });
  const pendingPrograms = programDetails.flatMap((result) =>
    result.data?.pendingScheduleChanges ? [result.data] : [],
  );
  const selectedRevision = programDetails.find((p) => p.data?.id === revisionProgramId)?.data;
  const navigate = (nextDate: Date, nextView: ScheduleView, detail = false) => {
    setCheckInDate(undefined);
    setWorkoutDate(undefined);
    setRevisionProgramId(undefined);
    setAdjustmentId(undefined);
    const next = new URLSearchParams({ date: dateKey(nextDate), view: nextView });
    if (detail) next.set("detail", "day");
    if (programParam) next.set("program", programParam);
    setParams(next);
  };
  const move = (direction: number) =>
    navigate(view === "month" ? monthStart(date, direction) : addDays(date, direction * 7), view);
  const period =
    view === "month"
      ? formatDate(date, { month: "long", year: "numeric" })
      : `${formatDate(first, { ...dayOptions, ...(first.getUTCFullYear() !== last.getUTCFullYear() ? { year: "numeric" } : {}) })} – ${formatDate(last, { ...dayOptions, year: "numeric" })}`;
  const isMonth = view === "month";
  const dayStrip = view === "week" && !desktopWeek;
  const openDay = (day: Date) => navigate(day, view, true);
  const visibleRestDays = new Set([
    ...periodSessions.filter(isRestSession).map((s) => s.scheduledDate),
    ...[...restDates].filter(
      (d) => d >= start && d <= end && (!isMonth || d.startsWith(dateKey(date).slice(0, 7))),
    ),
  ]).size;
  const periodContexts = query.data?.cycles ?? [];
  const nutritionDetailDay = nutritionDetails && nutritionByDate.get(nutritionDetails.date);

  if (selectedRevision) {
    return (
      <Stack gap="3" minW="0">
        <Button
          size="xs"
          variant="ghost"
          alignSelf="start"
          onClick={() => setRevisionProgramId(undefined)}
        >
          ‹ Schedule
        </Button>
        <Heading as="h1" size="2xl">
          Review schedule changes
        </Heading>
        <Text color="fg.muted" fontSize="sm">
          {selectedRevision.name}
        </Text>
        <ScheduleRevisionReview
          key={selectedRevision.id}
          ownerId={ownerId}
          programId={selectedRevision.id}
          close={() => setRevisionProgramId(undefined)}
        />
      </Stack>
    );
  }

  return (
    <Stack gap={{ base: "3", md: "2" }} minW="0">
      <Flex align="center" justify="space-between" gap="2" wrap="wrap">
        <Stack gap="1">
          {focusedDay && (
            <Button
              size="xs"
              variant="ghost"
              alignSelf="start"
              onClick={() => navigate(date, view)}
            >
              ‹ Schedule
            </Button>
          )}
          <Heading as="h1" size={{ base: "2xl", md: "2xl" }}>
            {focusedDay
              ? formatDate(date, { weekday: "long", month: "long", day: "numeric" })
              : "Schedule"}
          </Heading>
          <Text color="fg.muted" fontSize="sm" aria-live="polite">
            {focusedDay
              ? dayContexts.length
                ? dayContexts
                    .map(({ cycle, day }) =>
                      [
                        cycle.programName,
                        cycle.phaseName,
                        "Cycle " + cycle.cycleIndex + ", Day " + day.day,
                      ]
                        .filter(Boolean)
                        .join(" · "),
                    )
                    .join(" / ")
                : fullDate(selectedDate)
              : [period, ...new Set(periodContexts.map((cycle) => cycle.programName))].join(" · ")}
          </Text>
        </Stack>
        {focusedDay && dayContexts.length === 1 && (
          <Button asChild size="sm" variant="outline">
            <RouterLink
              to={workspacePath(dayContexts[0].cycle.programId, {
                cycle: dayContexts[0].cycle.cycleKey,
              })}
            >
              Open cycle
            </RouterLink>
          </Button>
        )}
      </Flex>
      <Box as="section" aria-label="Schedule controls">
        <Flex justify="space-between" wrap="wrap" gap="2" align="center">
          <Flex gap="2" wrap="wrap" align="center">
            <Flex gap="1" wrap="wrap" aria-label="Calendar navigation" role="group">
              <Button
                size="sm"
                variant="outline"
                onClick={() => (focusedDay ? openDay(addDays(date, -1)) : move(-1))}
              >
                {focusedDay ? "Previous day" : "Previous"}
              </Button>
              <Button
                ref={calendarTodayButton}
                size="sm"
                variant="outline"
                onClick={() => navigate(today, view, focusedDay)}
              >
                {focusedDay ? "Today" : isMonth ? "This month" : "This week"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => (focusedDay ? openDay(addDays(date, 1)) : move(1))}
              >
                {focusedDay ? "Next day" : "Next"}
              </Button>
            </Flex>
            {!focusedDay && (
              <Flex gap="1" aria-label="Calendar view" role="group">
                {(["week", "month", "agenda"] as const).map((value) => (
                  <Button
                    key={value}
                    size="sm"
                    colorPalette={view === value ? "teal" : "gray"}
                    aria-pressed={view === value}
                    variant={view === value ? "subtle" : "ghost"}
                    onClick={() => navigate(date, value)}
                    textTransform="capitalize"
                  >
                    {value[0].toUpperCase() + value.slice(1)}
                  </Button>
                ))}
              </Flex>
            )}
          </Flex>
          <Flex gap="2" wrap="wrap">
            <Button size="sm" variant="outline" onClick={() => setDraftChooser(true)}>
              Schedule drafts
            </Button>
            <Button
              size="sm"
              colorPalette="teal"
              onClick={(event) => {
                workoutTrigger.current = event.currentTarget;
                setIntentDate(selectedDate);
              }}
            >
              + Add session
            </Button>
          </Flex>
        </Flex>
      </Box>
      {query.isPending && <Notice role="status">Loading scheduled sessions…</Notice>}
      {query.isError && (
        <Flex align="center" gap="2" wrap="wrap">
          <Notice role="alert">
            {errorMessage(query.error, "Unable to load scheduled sessions.")}
          </Notice>
          <Button size="sm" onClick={() => void query.refetch()}>
            Retry
          </Button>
        </Flex>
      )}
      {query.isSuccess && params.has("session") && !selectedCard && (
        <Flex align="center" gap="2" wrap="wrap">
          <Notice>The selected session is unavailable in this calendar period.</Notice>
          <Button size="sm" onClick={() => selectSession()}>
            Dismiss
          </Button>
        </Flex>
      )}
      {focusedDay ? (
        <Grid
          templateColumns={{ base: "minmax(0,1fr)", xl: "minmax(0,2fr) minmax(0,1fr)" }}
          gap="3"
          alignItems="start"
        >
          <Panel as="section" p="3" gap="3" aria-label="Selected day training plan">
            <Flex align="baseline" justify="space-between" wrap="wrap" gap="2">
              <Heading as="h2" size="md">
                Training plan
              </Heading>
              <Text fontSize="sm" color="fg.muted">
                {selectedSessions.filter((s) => !isRestSession(s)).length} scheduled sessions
              </Text>
            </Flex>
            <ProtectedRestCards date={selectedDate} overview={query.data} />
            {query.isSuccess && !selectedSessions.length && !restDates.has(selectedDate) && (
              <Notice>No sessions scheduled for this date.</Notice>
            )}
            {daySessionGroups(selectedSessions).groups.map(({ period, sessions }, _, groups) => (
              <Stack key={period} gap="2">
                {groups.length > 1 && (
                  <Text fontWeight="semibold" fontSize="xs" color="fg.muted">
                    {period === "flexible" ? "Flexible" : period.toUpperCase()}
                  </Text>
                )}
                {sessions.map((session) => (
                  <Panel key={session.id} p="3" gap="2" borderRadius="md" bg="bg.inset">
                    <Flex gap="2" align="start" justify="space-between" wrap="wrap">
                      <Stack gap="1" minW="0">
                        <Heading as="h3" size="md">
                          {session.title}
                        </Heading>
                        <Text fontSize="xs" color="fg.muted">
                          {[
                            workoutTypes[session.sessionType].label,
                            formatPlannedDuration(
                              session.plannedDurationMin,
                              session.plannedDurationMax,
                            ) ?? "Duration unspecified",
                          ].join(" · ")}
                        </Text>
                      </Stack>
                      <StatusBadge status={statusFor(session)} />
                    </Flex>
                    {session.programName && (
                      <Text fontSize="xs" color="fg.muted">
                        {session.programName}
                      </Text>
                    )}
                    {session.status === "completed" && (
                      <Text fontSize="xs" color="fg.muted">
                        Actual: {actualSummary(session).join(" · ")}
                      </Text>
                    )}
                    <Flex gap="2" wrap="wrap">
                      <Button variant="outline" size="sm" onClick={() => selectSession(session.id)}>
                        {session.status === "completed" ? "Review execution" : "View prescription"}
                      </Button>
                      {canRequestAdjustment(session) && (
                        <Button
                          colorPalette="teal"
                          size="sm"
                          onClick={() => setAdjustmentId(session.id)}
                        >
                          Adjust schedule
                        </Button>
                      )}
                    </Flex>
                  </Panel>
                ))}
              </Stack>
            ))}
            <SessionButtons
              sessions={daySessionGroups(selectedSessions).rest}
              select={selectSession}
              statusFor={statusFor}
            />
          </Panel>
          <Panel as="section" p="3" gap="3" aria-label="Day context">
            <Heading as="h2" size="md">
              Day context
            </Heading>
            {query.isError && <Notice>Published cycle context could not be loaded.</Notice>}
            {dayContexts.map(({ cycle, day }) => {
              const nextRest = query.data?.restDays.find(
                (d) => d.programId === cycle.programId && d.date > selectedDate && d.protectedRest,
              );
              return (
                <Stack
                  key={cycle.programId + "/" + cycle.cycleKey}
                  gap="1"
                  borderBottomWidth="1px"
                  pb="2"
                >
                  <Link asChild fontWeight="semibold">
                    <RouterLink to={workspacePath(cycle.programId, { cycle: cycle.cycleKey })}>
                      {cycle.programName}
                    </RouterLink>
                  </Link>
                  <Text fontSize="sm">
                    {cycle.phaseName && cycle.phaseName + " · "}Cycle {cycle.cycleIndex}
                  </Text>
                  <Text fontSize="sm" color="fg.muted">
                    Day {day.day} of {cycle.dayCount} ·{" "}
                    {day.protectedRest ? "Protected rest" : day.kind}
                  </Text>
                  {day.recovery?.state === "assigned" && (
                    <RecoveryPrescription
                      recovery={day.recovery}
                      date={day.date}
                      ownerId={ownerId}
                    />
                  )}
                  {nextRest && (
                    <Text fontSize="sm">
                      Next protected rest in view · {fullDate(nextRest.date)}
                    </Text>
                  )}
                </Stack>
              );
            })}
            <RecoveryHistoryDisclosure
              ownerId={ownerId}
              date={selectedDate}
              assignedHashes={dayContexts.flatMap(({ day }) =>
                day.recovery?.state === "assigned" ? [day.recovery.snapshotHash] : [],
              )}
            />
            <CalendarDayTotals sessions={selectedSessions} />
            <Disclosure label="Daily details">
              <Stack gap="3">
                <CalendarNutrition
                  id={`calendar-nutrition-${selectedDate}`}
                  day={nutritionByDate.get(selectedDate)}
                  onOpen={openNutrition}
                />
                <Flex gap="2" wrap="wrap">
                  {checkInButton(selectedDate)}
                  {logFoodButton(selectedDate)}
                </Flex>
                {nutrition.isError && (
                  <Notice role="alert">
                    {errorMessage(nutrition.error, "Unable to load calendar nutrition.")}
                  </Notice>
                )}
              </Stack>
            </Disclosure>
          </Panel>
        </Grid>
      ) : (
        <Box as="section" aria-label="Scheduled sessions" minW="0">
          {dayStrip ? (
            <Stack gap="3">
              <Grid templateColumns="repeat(7,minmax(0,1fr))" gap="1" aria-label="Choose a date">
                {days.map((day) => {
                  const key = dateKey(day);
                  const count = (byDay.get(key) ?? []).filter((s) => !isRestSession(s)).length;
                  return (
                    <Button
                      key={key}
                      variant={key === selectedDate ? "subtle" : "outline"}
                      colorPalette={key === selectedDate ? "teal" : "gray"}
                      aria-label={fullDate(key)}
                      aria-pressed={key === selectedDate}
                      aria-current={key === todayKey ? "date" : undefined}
                      h="auto"
                      minW="0"
                      px="0"
                      py="2"
                      flexDir="column"
                      gap="1"
                      onClick={() => navigate(day, view)}
                    >
                      <Text fontSize="xs" color="fg.muted">
                        {formatDate(day, { weekday: "short" }).slice(0, 1)}
                      </Text>
                      <Text fontSize="md" fontWeight="semibold">
                        {day.getUTCDate()}
                      </Text>
                      <Text fontSize="2xs" color="fg.muted">
                        {count ||
                          (restDates.has(key) || (byDay.get(key) ?? []).some(isRestSession)
                            ? "Rest"
                            : "–")}
                      </Text>
                    </Button>
                  );
                })}
              </Grid>
              <Flex align="center" justify="space-between" gap="2" wrap="wrap">
                <Stack gap="0">
                  <Heading as="h2" size="md">
                    {formatDate(date, { weekday: "long", month: "short", day: "numeric" })}
                  </Heading>
                  <Text color="fg.muted" fontSize="sm">
                    {selectedSessions.filter((s) => !isRestSession(s)).length} sessions
                  </Text>
                </Stack>
                <Button size="sm" variant="outline" onClick={() => openDay(date)}>
                  Open day
                </Button>
              </Flex>
              <ProtectedRestCards date={selectedDate} overview={query.data} />
              {!selectedSessions.length && !restDates.has(selectedDate) && query.isSuccess && (
                <Notice>No sessions scheduled for this date.</Notice>
              )}
              <SessionButtons
                sessions={selectedSessions}
                select={selectSession}
                statusFor={statusFor}
              />
            </Stack>
          ) : (
            <Grid
              templateColumns={
                isMonth || view === "week" ? "repeat(7,minmax(0,1fr))" : "minmax(0,1fr)"
              }
              gap={isMonth ? "1" : "1.5"}
              aria-label={isMonth ? "Month calendar" : view === "week" ? "Week calendar" : "Agenda"}
            >
              {isMonth &&
                weekdays.map((name) => (
                  <Text
                    key={name}
                    fontSize="xs"
                    fontWeight="semibold"
                    textAlign="center"
                    color="fg.muted"
                    pb="1"
                  >
                    {name}
                  </Text>
                ))}
              {days.map((day) => {
                const key = dateKey(day);
                const sessions = byDay.get(key) ?? [];
                const trainingCount = sessions.filter((s) => !isRestSession(s)).length;
                const hasRest = restDates.has(key) || sessions.some(isRestSession);
                const current = key === todayKey;
                const outside = isMonth && day.getUTCMonth() !== date.getUTCMonth();
                return (
                  <Stack
                    as="section"
                    key={key}
                    aria-label={fullDate(key)}
                    minW="0"
                    gap="0"
                    borderWidth="1px"
                    borderColor={current ? "teal.border" : "border"}
                    borderRadius="md"
                    overflow="clip"
                    bg={outside ? "bg.subtle" : "bg.panel"}
                    minH={isMonth ? { base: "16", md: "24" } : undefined}
                    h={view === "week" ? "24rem" : undefined}
                  >
                    <Button
                      variant="ghost"
                      h="auto"
                      minW="0"
                      justifyContent="start"
                      px={isMonth ? "1.5" : "2.5"}
                      py="2"
                      flexShrink="0"
                      borderRadius="0"
                      aria-label={`Open day ${fullDate(key)}`}
                      aria-current={current ? "date" : undefined}
                      onClick={() => openDay(day)}
                    >
                      <Stack gap="0" align="start">
                        {!isMonth && (
                          <Text fontSize="xs" textTransform="uppercase" color="fg.muted">
                            {formatDate(day, { weekday: "short" })}
                          </Text>
                        )}
                        <Text
                          fontSize={isMonth ? "sm" : "lg"}
                          color={current ? "teal.fg" : outside ? "fg.muted" : "fg"}
                          fontWeight="semibold"
                        >
                          {day.getUTCDate()}
                          {view === "agenda" ? " " + formatDate(day, { month: "short" }) : ""}
                        </Text>
                      </Stack>
                      {current && !isMonth && (
                        <Badge colorPalette="teal" ms="auto">
                          Today
                        </Badge>
                      )}
                    </Button>
                    {isMonth ? (
                      <Stack gap="1" px={{ base: "1", md: "2" }} pb="2" minW="0">
                        {trainingCount > 0 && (
                          <Button
                            variant="ghost"
                            size="xs"
                            minW="0"
                            h="auto"
                            px="0"
                            whiteSpace="normal"
                            overflowWrap="anywhere"
                            justifyContent="start"
                            aria-label={`${trainingCount} sessions on ${fullDate(key)}`}
                            onClick={() => openDay(day)}
                          >
                            <Box
                              boxSize="1.5"
                              borderRadius="full"
                              bg="teal.solid"
                              flexShrink="0"
                              hideBelow="md"
                            />
                            <Text textAlign="start" fontSize={{ base: "2xs", md: "xs" }}>
                              {trainingCount} {trainingCount === 1 ? "session" : "sessions"}
                            </Text>
                          </Button>
                        )}
                        {hasRest && (
                          <Text
                            fontSize={{ base: "2xs", md: "xs" }}
                            color="fg.muted"
                            overflowWrap="anywhere"
                          >
                            {query.data?.restDays.some((d) => d.date === key && d.protectedRest)
                              ? "Protected rest"
                              : "Rest"}
                          </Text>
                        )}
                      </Stack>
                    ) : (
                      <Stack
                        gap="1.5"
                        p="1.5"
                        flex="1"
                        minH="0"
                        overflowY={view === "week" ? "auto" : undefined}
                        tabIndex={view === "week" ? 0 : undefined}
                        role={view === "week" ? "region" : undefined}
                        aria-label={
                          view === "week" ? `Sessions and details for ${fullDate(key)}` : undefined
                        }
                        css={{
                          "& > *": { flexShrink: 0 },
                          scrollbarWidth: "thin",
                          overscrollBehaviorY: "contain",
                        }}
                      >
                        <ProtectedRestCards date={key} overview={query.data} />
                        {query.isSuccess && !sessions.length && !hasRest && (
                          <Text fontSize="xs" color="fg.muted" px="1">
                            No sessions
                          </Text>
                        )}
                        <SessionButtons
                          sessions={sessions}
                          select={selectSession}
                          statusFor={statusFor}
                          compact
                        />
                      </Stack>
                    )}
                  </Stack>
                );
              })}
            </Grid>
          )}
        </Box>
      )}
      {!focusedDay && (
        <Panel as="section" p="3" gap="2" borderRadius="md" aria-label="Schedule summary">
          <Flex gap="3" align="center" justify="space-between" wrap="wrap">
            <Stack gap="1">
              <Text fontSize="sm" fontWeight="semibold">
                {plannedCount} planned {plannedCount === 1 ? "session" : "sessions"} ·{" "}
                {visibleRestDays} rest {visibleRestDays === 1 ? "day" : "days"}
              </Text>
              <Flex gap="2" wrap="wrap" fontSize="xs" color="fg.muted">
                {periodContexts.map((cycle) => (
                  <Link asChild key={cycle.programId + "/" + cycle.cycleKey}>
                    <RouterLink to={workspacePath(cycle.programId, { cycle: cycle.cycleKey })}>
                      {cycle.programName} · {cycle.phaseName ? cycle.phaseName + " · " : ""}Cycle{" "}
                      {cycle.cycleIndex}
                    </RouterLink>
                  </Link>
                ))}
                {query.data?.trainingWeeks
                  ?.filter((w) => !periodContexts.some((c) => c.programId === w.programId))
                  .map((w) => (
                    <Link asChild key={w.programId + "/" + w.startDate}>
                      <RouterLink to={workspacePath(w.programId)}>
                        {w.programName} · {w.blockName} · Week {w.week}
                      </RouterLink>
                    </Link>
                  ))}
              </Flex>
            </Stack>
            {pendingPrograms.length > 0 && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setRevisionProgramId(pendingPrograms[0].id)}
              >
                Review changes
              </Button>
            )}
          </Flex>

          {programDetails.some((p) => p.isError) && (
            <Notice role="alert">Some program changes could not be checked.</Notice>
          )}
          {pendingPrograms.length > 1 &&
            pendingPrograms.slice(1).map((program) => (
              <Flex key={program.id} align="center" justify="space-between" gap="2" wrap="wrap">
                <Text fontSize="sm">{program.name}</Text>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setRevisionProgramId(program.id)}
                >
                  Review changes
                </Button>
              </Flex>
            ))}
          {!!moved.length && (
            <Disclosure label={`Previously moved sessions (${moved.length})`}>
              <Stack gap="2">
                {moved.map((session) => (
                  <Flex key={session.id} gap="2" align="center" justify="space-between" wrap="wrap">
                    <Button
                      size="sm"
                      variant="plain"
                      px="0"
                      onClick={() => selectSession(session.id)}
                    >
                      {session.title}
                    </Button>
                    <Text fontSize="xs" color="fg.muted">
                      {fullDate(session.scheduledDate)} · Already scheduled
                    </Text>
                  </Flex>
                ))}
              </Stack>
            </Disclosure>
          )}
          {!isMonth && query.data && (
            <Disclosure label="Week compliance">
              <CalendarCompliance total={query.data.summary} week={start} />
            </Disclosure>
          )}
        </Panel>
      )}
      {adjustmentId && !adjustment && (
        <Flex gap="2" wrap="wrap">
          <Notice role="status">
            {contextLoading
              ? "Checking publication and schedule authority…"
              : "The selected session is no longer available for adjustment. Refresh the schedule before trying again."}
          </Notice>
          <Button size="sm" variant="outline" onClick={() => setAdjustmentId(undefined)}>
            Dismiss adjustment
          </Button>
        </Flex>
      )}
      {(intentDate || draftChooser) && (
        <Dialog.Root
          open
          onOpenChange={(event) => {
            if (!event.open) {
              setIntentDate(undefined);
              setDraftChooser(false);
            }
          }}
        >
          <Portal>
            <Dialog.Backdrop />
            <Dialog.Positioner>
              <Dialog.Content>
                <Dialog.Header>
                  <Dialog.Title>{draftChooser ? "Schedule drafts" : "Add session"}</Dialog.Title>
                </Dialog.Header>
                <Dialog.Body>
                  <Stack gap="3">
                    {intentDate && (
                      <>
                        <Text color="fg.muted" fontSize="sm">
                          {fullDate(intentDate)}
                        </Text>
                        <Panel gap="2" p="3">
                          <Heading size="sm">Add to published program</Heading>
                          <Text fontSize="sm" color="fg.muted">
                            Create a future program revision. Preview and confirm before the
                            schedule changes.
                          </Text>
                          {insertionOptions.map(({ context }) => (
                            <Button
                              key={context.programId}
                              variant="outline"
                              onClick={() => {
                                setScheduleEditor({
                                  programId: context.programId,
                                  date: intentDate,
                                });
                                setIntentDate(undefined);
                              }}
                            >
                              {context.name}
                            </Button>
                          ))}
                          {!insertionOptions.length && (
                            <Text fontSize="sm" color="fg.muted">
                              {contextLoading
                                ? "Checking program eligibility…"
                                : contextUnavailable
                                  ? "Program authority could not be verified."
                                  : "No eligible published program for this day (past dates, protected rest, or no future source session)."}
                            </Text>
                          )}
                        </Panel>
                        <Panel gap="2" p="3">
                          <Heading size="sm">Independent session</Heading>
                          <Text fontSize="sm" color="fg.muted">
                            Record or plan a one-off workout outside the program. It does not revise
                            program assignments.
                          </Text>
                          <Button
                            colorPalette="teal"
                            onClick={() => {
                              setWorkoutDate(intentDate);
                              setIntentDate(undefined);
                            }}
                          >
                            Add independent session
                          </Button>
                        </Panel>
                      </>
                    )}
                    {draftChooser && (
                      <>
                        <Text fontSize="sm" color="fg.muted">
                          Choose a published program to resume or inspect its saved schedule
                          revisions.
                        </Text>
                        {draftContexts.map((context) => (
                          <Button
                            key={context.programId}
                            variant="outline"
                            onClick={() => {
                              setScheduleEditor({ programId: context.programId });
                              setDraftChooser(false);
                            }}
                          >
                            {context.name}
                          </Button>
                        ))}
                        {!draftContexts.length && (
                          <Text>
                            {contextLoading
                              ? "Loading programs…"
                              : "No verified program available."}
                          </Text>
                        )}
                      </>
                    )}
                  </Stack>
                </Dialog.Body>
                <Dialog.Footer>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setIntentDate(undefined);
                      setDraftChooser(false);
                    }}
                  >
                    Cancel
                  </Button>
                </Dialog.Footer>
              </Dialog.Content>
            </Dialog.Positioner>
          </Portal>
        </Dialog.Root>
      )}
      {editorContext && scheduleEditor && (
        <V2RevisionEditor
          key={editorContext.programId + ":" + (scheduleEditor.date ?? "drafts")}
          programId={editorContext.programId}
          ownerId={ownerId}
          publicationVersion={editorContext.runtime!.authorityVersion!}
          authorityBasis={editorContext.runtime!.basisHash!}
          workouts={editorContext.workouts}
          cycles={editorContext.workspace.cycles}
          completed={new Set(editorContext.runtime!.completedExecutionIds)}
          initialDrafts={!scheduleEditor.date}
          initialOperation={scheduleEditor.date ? "insert" : undefined}
          initialDate={scheduleEditor.date}
          futureFrom={todayInTimezone(editorContext.workspace.anchor.timezone)}
          readOnly={
            !editorContext.runtime?.enabled ||
            !["active", "draft"].includes(editorContext.status ?? "")
          }
          onClose={() => setScheduleEditor(undefined)}
        />
      )}
      {adjustment && (
        <V2RevisionEditor
          key={adjustment.workout.executionId}
          programId={adjustment.context.programId}
          ownerId={ownerId}
          publicationVersion={adjustment.runtime.authorityVersion!}
          authorityBasis={adjustment.runtime.basisHash!}
          workouts={adjustment.context.workouts}
          cycles={adjustment.context.workspace.cycles}
          completed={new Set(adjustment.runtime.completedExecutionIds)}
          initialTargetId={adjustment.workout.members[0].contributionIdentity}
          futureFrom={adjustment.today}
          onClose={() => setAdjustmentId(undefined)}
        />
      )}
      <Disclosure label="Daily check-ins and workout records">
        {(targetProgramId ||
          targetsHidden ||
          nutrition.data?.days.some((day) => day.targetProgramId)) && (
          <Flex align="center" gap="2" wrap="wrap">
            {targetProgram.data && (
              <Link asChild variant="underline">
                <RouterLink to={`/programs/${targetProgramId}`}>
                  {targetProgram.data.name} nutrition targets
                </RouterLink>
              </Link>
            )}
            <Button size="sm" variant="ghost" onClick={toggleTargets}>
              {targetsHidden ? "Show nutrition targets" : "Hide nutrition targets"}
            </Button>
          </Flex>
        )}
        {nutrition.isError && (
          <Notice role="alert">
            {errorMessage(nutrition.error, "Unable to load calendar nutrition.")}
          </Notice>
        )}
        {!focusedDay && selectedDate !== todayKey && (
          <Panel p="3" gap="2">
            <Heading size="sm">{fullDate(selectedDate)}</Heading>
            <CalendarNutrition
              id={`calendar-nutrition-${selectedDate}`}
              day={nutritionByDate.get(selectedDate)}
              onOpen={openNutrition}
            />
            <Flex wrap="wrap" gap="2">
              {checkInButton(selectedDate)}
              {logFoodButton(selectedDate)}
              {addWorkoutButton(selectedDate)}
            </Flex>
          </Panel>
        )}
        {query.isSuccess && start <= todayKey && todayKey <= end && (
          <Panel as="section" gap="3">
            <Flex justify="space-between" align="baseline" gap="2" wrap="wrap">
              <Heading as="h2" size="md">
                Today
              </Heading>
              <Text fontSize="sm" color="fg.muted">
                {fullDate(todayKey)}
              </Text>
            </Flex>
            <PlannedRestLabel sessions={todaySessions} />
            <CalendarDayTotals sessions={todaySessions} />
            {leadSession ? (
              <Flex
                justify="space-between"
                gap="3"
                align={{ base: "start", sm: "center" }}
                wrap="wrap"
              >
                <Stack gap="1">
                  <Flex align="center" gap="2" wrap="wrap">
                    <Heading as="h3" size="lg">
                      {leadSession.title}
                    </Heading>
                    <StatusBadge status={statusFor(leadSession)} />
                    <OptionalLabel session={leadSession} />
                  </Flex>
                  <Text fontSize="sm" color="fg.muted">
                    {[
                      workoutTypes[leadSession.sessionType].label,
                      ...(leadSession.status === "completed"
                        ? actualSummary(leadSession)
                        : [
                            formatPlannedDuration(
                              leadSession.plannedDurationMin,
                              leadSession.plannedDurationMax,
                            ),
                            formatPlannedRpe(
                              leadSession.plannedRpeMin,
                              leadSession.plannedRpeMax,
                            ) ?? leadSession.plannedIntensity,
                          ]),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                </Stack>
                <Button size="sm" variant="outline" onClick={() => selectSession(leadSession.id)}>
                  View workout
                </Button>
              </Flex>
            ) : (
              <Text color="fg.muted">No workouts scheduled today.</Text>
            )}
            {todaySessions.length > 1 && (
              <Disclosure label={`Other workouts today (${todaySessions.length - 1})`}>
                <SessionButtons
                  sessions={todaySessions.filter(({ id }) => id !== leadSession?.id)}
                  select={selectSession}
                  statusFor={statusFor}
                />
              </Disclosure>
            )}
            <CalendarNutrition
              id="calendar-nutrition-today"
              day={nutritionByDate.get(todayKey)}
              onOpen={openNutrition}
            />
            <Flex gap="2" wrap="wrap">
              {checkInButton(todayKey)}
              {logFoodButton(todayKey, undefined, true)}
              {!leadSession && addWorkoutButton(todayKey)}
            </Flex>
          </Panel>
        )}
        {unresolved.length > 0 && (
          <Panel py="3">
            <Disclosure label={`Past workouts to resolve (${unresolved.length})`}>
              <Stack gap="2">
                {unresolved.map((session) => (
                  <Flex key={session.id} gap="2" justify="space-between" align="center" wrap="wrap">
                    <Stack gap="0">
                      <Flex align="baseline" gap="2" wrap="wrap">
                        <Text fontWeight="semibold">{session.title}</Text>
                        <StatusBadge status={statusFor(session)} />
                        <OptionalLabel session={session} />
                      </Flex>
                      <Text fontSize="sm" color="fg.muted">
                        {fullDate(session.scheduledDate)}
                      </Text>
                    </Stack>
                    <Button size="sm" variant="outline" onClick={() => selectSession(session.id)}>
                      Review workout
                    </Button>
                  </Flex>
                ))}
              </Stack>
            </Disclosure>
          </Panel>
        )}
      </Disclosure>
      {nutritionDetails && (nutritionDetails.quickLog || nutritionDetailDay) && (
        <CalendarNutritionDialog
          key={`${nutritionDetails.date}/${nutritionDetails.quickLog}`}
          day={nutritionDetails.quickLog ? undefined : nutritionDetailDay}
          date={nutritionDetails.date}
          {...nutritionDisplay}
          ownerId={ownerId}
          programId={nutritionProgram ?? nutritionDetailDay?.targetProgramId}
          timezone={
            targetProgram.data?.scheduled || nutritionDetailDay?.targetProgramId
              ? undefined
              : Intl.DateTimeFormat().resolvedOptions().timeZone
          }
          open={nutritionDetails.open}
          close={() => setNutritionDetails({ ...nutritionDetails, open: false })}
          trigger={() =>
            (nutritionTriggerId.current && document.getElementById(nutritionTriggerId.current)) ||
            calendarTodayButton.current
          }
        />
      )}
      {workoutDate && (
        <WorkoutDialog
          key={workoutDate}
          date={workoutDate}
          ownerId={ownerId}
          close={() => setWorkoutDate(undefined)}
          trigger={() => workoutTrigger.current}
        />
      )}
      {checkInDate && (
        <CheckInDialog
          key={checkInDate}
          date={checkInDate}
          isTrainingDay={
            query.data
              ? (byDay.get(checkInDate) ?? []).some(
                  ({ status }) => status === "planned" || status === "completed",
                )
              : undefined
          }
          ownerId={ownerId}
          close={() => setCheckInDate(undefined)}
          trigger={() => checkInTrigger.current}
        />
      )}
      {selectedCard && !selected && (
        <Dialog.Root
          open
          onOpenChange={({ open }) => {
            if (!open) selectSession();
          }}
        >
          <Portal>
            <Dialog.Backdrop />
            <Dialog.Positioner>
              <Dialog.Content>
                <Dialog.Header>
                  <Dialog.Title>{selectedCard.title}</Dialog.Title>
                </Dialog.Header>
                <Dialog.Body>
                  <Notice role={detail.isError ? "alert" : "status"}>
                    {detail.isError
                      ? errorMessage(detail.error, "Unable to load workout details.")
                      : "Loading workout details…"}
                  </Notice>
                </Dialog.Body>
                <Dialog.Footer>
                  <Button variant="outline" onClick={() => selectSession()}>
                    Close
                  </Button>
                  {detail.isError && (
                    <Button
                      onClick={() => {
                        void query.refetch();
                        void detail.refetch();
                      }}
                    >
                      Refresh schedule
                    </Button>
                  )}
                </Dialog.Footer>
              </Dialog.Content>
            </Dialog.Positioner>
          </Portal>
        </Dialog.Root>
      )}
      {selectedCard &&
        selected &&
        (selected.id.startsWith("v2-runtime:") || selected.id.startsWith("v2-history:") ? (
          <V2SessionDetail
            key={selected.id}
            session={selected}
            reload={async () => {
              const result = await detail.refetch();
              if (result.error) throw result.error;
            }}
            onCorrected={(state) => {
              queryClient.setQueryData<CalendarSession>(scheduleSessionKey(ownerId, selectedCard), {
                ...selected,
                ...state,
              });
              void queryClient.invalidateQueries({ queryKey: calendarKey(ownerId) });
              void queryClient.invalidateQueries({ queryKey: metricsKey(ownerId) });
              if (selected.programId)
                void queryClient.invalidateQueries({
                  queryKey: reviewKey(ownerId, selected.programId),
                });
            }}
            close={() => selectSession(undefined)}
            adjust={
              selected.status === "planned" && canRequestAdjustment(selectedCard)
                ? () => {
                    selectSession(undefined);
                    setAdjustmentId(selected.id);
                  }
                : undefined
            }
          />
        ) : (
          <SessionDetail
            key={selected.id}
            session={selected}
            editResults={params.get("log") === "true"}
            status={displayStatus(selected, ownerId)}
            onEditResultsChange={(editing) => selectSession(selected.id, editing)}
            ownerId={ownerId}
            close={() => selectSession(undefined)}
            onMoved={(date) => navigate(new Date(date + "T00:00:00Z"), view)}
            onExecuted={(state) => {
              selectSession(selected.id);
              const updatedCard = updateScheduleCard(selectedCard, state);
              queryClient.setQueryData<CalendarSession>(scheduleSessionKey(ownerId, updatedCard), {
                ...selected,
                ...state,
              });
              queryClient.setQueryData<ScheduleOverview>(
                queryKey,
                (report) =>
                  report && {
                    ...report,
                    sessions: report.sessions.map((card) =>
                      card.id === selected.id ? updatedCard : card,
                    ),
                  },
              );
            }}
            reload={async () => {
              const { data, error } = await detail.refetch();
              if (error) throw error;
              if (data) {
                queryClient.setQueryData(scheduleSessionKey(ownerId, data), data);
              }
              await query.refetch();
              return data;
            }}
          />
        ))}
    </Stack>
  );
};

const calendarTrackColor = (session: ScheduleCard) => {
  const track = session.tracks[0]?.color;
  if (track && session.tracks.every((t) => t.color === track)) {
    const color = colorById(track);
    if (color) return color;
  }
  const colors = {
    climbing: "teal",
    strength: "indigo",
    conditioning: "amber",
    mobility: "violet",
    other: "neutral",
    rest: "neutral",
  };
  return colorById(colors[session.sessionType]) ?? unassignedColor;
};

const RecoveryPrescription = ({
  recovery,
  date,
  ownerId,
}: {
  recovery: Extract<ScheduleRecoveryAssignment, { state: "assigned" }>;
  date: string;
  ownerId: string;
}) => {
  const detail = useQuery({
    queryKey: [
      ...calendarKey(ownerId),
      "recovery",
      date,
      recovery.occurrenceKey,
      recovery.snapshotHash,
    ],
    queryFn: ({ signal }) =>
      schedulingApi.recovery(recovery.occurrenceKey, date, recovery.snapshotHash, signal),
    retry: false,
  });
  const value = detail.data;
  return (
    <Stack gap="1" pt="1">
      <Text fontSize="sm" fontWeight="semibold">
        {recovery.title}
      </Text>
      {detail.isPending ? (
        <Text fontSize="xs" color="fg.muted">
          Loading recovery prescription…
        </Text>
      ) : detail.isError ||
        !value ||
        value.schemaVersion !== 1 ||
        value.occurrenceKey !== recovery.occurrenceKey ||
        value.snapshotHash !== recovery.snapshotHash ||
        value.date !== date ? (
        <Notice>Recovery prescription unavailable. Refresh the schedule.</Notice>
      ) : (
        <>
          <Text fontSize="xs" color="fg.muted">
            {value.purpose}
          </Text>
          {value.activities.map((activity) => (
            <Box key={activity.componentKey}>
              <Text fontSize="sm">
                {activity.title}
                {activity.durationMinutes ? " · " + activity.durationMinutes + " min" : ""}
              </Text>
              {activity.instructions && (
                <Text fontSize="xs" color="fg.muted">
                  {activity.instructions}
                </Text>
              )}
            </Box>
          ))}
          {value.assessments.length > 0 && (
            <Text fontSize="xs" color="fg.muted">
              Assess: {value.assessments.join("; ")}
            </Text>
          )}
          <RecoveryLogDisclosure snapshot={value} ownerId={ownerId} />
        </>
      )}
    </Stack>
  );
};

const ProtectedRestCards = ({ date, overview }: { date: string; overview?: ScheduleOverview }) => (
  <>
    {(overview?.restDays ?? [])
      .filter((day) => day.date === date)
      .map((day) => (
        <Stack
          key={day.programId}
          gap="1"
          p="2"
          bg="bg.rest"
          borderRadius="md"
          borderInlineStartWidth="3px"
          borderInlineStartColor="fg.muted"
        >
          <Text fontSize="xs" color="fg.muted">
            Rest
          </Text>
          <Text fontSize="sm" fontWeight="semibold">
            {day.protectedRest ? "Protected rest" : "Planned rest"}
          </Text>
          {day.recovery?.state === "assigned" && <Text fontSize="xs">{day.recovery.title}</Text>}
          <Text fontSize="xs" color="fg.muted">
            {
              overview?.cycles.find(
                (cycle) => cycle.programId === day.programId && cycle.cycleKey === day.cycleKey,
              )?.programName
            }
          </Text>
        </Stack>
      ))}
  </>
);

const SessionButtons = ({
  sessions,
  select,
  statusFor,
  compact = false,
}: {
  sessions: ScheduleCard[];
  select: (id: string) => void;
  statusFor: (session: ScheduleCard) => DisplayStatus;
  compact?: boolean;
}) =>
  sessions.map((session) => {
    const { title, sessionType, plannedDurationMin, plannedDurationMax } = session;
    const planned = formatPlannedDuration(plannedDurationMin, plannedDurationMax);
    const type = workoutTypes[sessionType];
    const status = statusFor(session);
    const rest = isRestSession(session);
    const color = calendarTrackColor(session);
    const explicitPeriod = schedulePeriod(session);
    return (
      <Button
        key={session.id}
        variant="plain"
        color="fg.onTrack"
        bg={rest ? "bg.rest" : { base: color.light, _dark: color.dark }}
        borderRadius="md"
        borderWidth="1px"
        borderColor="transparent"
        borderInlineStartWidth="3px"
        borderInlineStartColor={rest ? "fg.muted" : { base: color.accent, _dark: color.darkAccent }}
        _hover={{ borderColor: "teal.fg" }}
        display="flex"
        flexDir="column"
        alignItems="stretch"
        textAlign="start"
        h="auto"
        minH={rest ? "0" : compact ? "5.25rem" : "6rem"}
        minW="0"
        w="full"
        gap="1"
        px={compact ? "2" : "3"}
        py={compact ? "2" : "3"}
        onClick={() => select(session.id)}
        aria-label={`${title} · ${type.label} · ${sessionStatuses[status].label}`}
      >
        <Text
          as="span"
          color="fg.onTrack"
          fontSize="xs"
          fontWeight="bold"
          textTransform="uppercase"
          whiteSpace="normal"
        >
          {rest ? "Recovery" : type.label}
        </Text>
        <Text
          as="span"
          fontSize={compact ? "xs" : "sm"}
          fontWeight="semibold"
          whiteSpace="normal"
          overflowWrap="anywhere"
        >
          {rest ? title || "Rest day" : title}
        </Text>
        {rest ? (
          <Text as="span" fontSize="xs" color="fg.muted">
            Rest day
          </Text>
        ) : (
          <>
            <Text
              as="span"
              fontSize="xs"
              fontWeight="normal"
              color="fg.onTrack"
              whiteSpace="normal"
            >
              {[
                explicitPeriod === "flexible" ? null : explicitPeriod.toUpperCase(),
                planned ?? "Duration unspecified",
              ]
                .filter(Boolean)
                .join(" · ")}
              {status === "completed" ? " planned" : ""}
            </Text>
            {status === "completed" && (
              <Text
                as="span"
                fontSize="xs"
                fontWeight="normal"
                color="fg.onTrack"
                whiteSpace="normal"
              >
                Actual: {actualSummary(session, compact).join(" · ")}
              </Text>
            )}
            {status !== "upcoming" && <StatusBadge status={status} onCard />}
            <OptionalLabel session={session} onCard />
          </>
        )}
      </Button>
    );
  });

const V2SessionDetail = ({
  session,
  close,
  adjust,
  reload,
  onCorrected,
}: {
  session: CalendarSession;
  close: () => void;
  adjust?: () => void;
  reload: () => Promise<void>;
  onCorrected: (state: SessionExecutionState) => void;
}) => {
  const [revision, setRevision] = useState<string>();
  const [draft, setDraft] = useState<ComponentExecution[]>([]);
  const editable = session.status === "completed" && !!session.componentExecutionRevision;
  const stale = !!revision && revision !== session.componentExecutionRevision;
  const outcomes = outcomeSubmission(
    session.prescription.components.flatMap((c) => (c.key ? [c.key] : [])),
    draft,
    session.componentExecutions ?? [],
    true,
  );
  const correction = useMutation({
    mutationFn: () =>
      schedulingApi.correctComponentExecutions(
        session.id,
        revision!,
        outcomes.componentExecutions!,
      ),
    onSuccess: (state) => {
      onCorrected(state);
      setRevision(undefined);
    },
  });
  const refresh = useMutation({
    mutationFn: reload,
    onSuccess: () => {
      correction.reset();
      setRevision(undefined);
    },
  });
  const pending = correction.isPending || refresh.isPending;
  return (
    <Dialog.Root
      open
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
      scrollBehavior="inside"
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>{session.prescription.title}</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap="4">
                <Text>
                  {fullDate(session.scheduledDate)} · {session.status}
                </Text>
                <Notice>
                  {session.id.startsWith("v2-history:")
                    ? "Retained legacy history (read only)."
                    : session.status === "completed"
                      ? editable
                        ? "Component outcomes can be corrected. Original receipt and actual results remain unchanged."
                        : "Recorded completion (read only)."
                      : "Start and record this workout in Android Today."}
                </Notice>
                <PrescriptionSnapshot prescription={session.prescription} compact />
                {editable && !!session.componentExecutionCorrectionCount && (
                  <Text fontSize="sm" color="fg.muted">
                    Outcome corrections: {session.componentExecutionCorrectionCount}
                  </Text>
                )}
                {revision && (
                  <Stack gap="3">
                    <ComponentOutcomeFields
                      prescription={session.prescription}
                      entries={draft}
                      setEntries={setDraft}
                      pending={pending || stale}
                    />
                    {stale && (
                      <Notice role="alert">
                        Saved outcomes changed. Reload before making another correction.
                      </Notice>
                    )}
                    {correction.error && (
                      <Notice role="alert">
                        {errorMessage(correction.error, "Unable to save correction.")}
                      </Notice>
                    )}
                    {refresh.error && (
                      <Notice role="alert">
                        {errorMessage(refresh.error, "Unable to reload outcomes.")}
                      </Notice>
                    )}
                    <Flex gap="2" wrap="wrap">
                      <Button
                        disabled={
                          pending ||
                          stale ||
                          !outcomes.valid ||
                          outcomes.componentExecutions === undefined
                        }
                        loading={correction.isPending}
                        onClick={() => correction.mutate()}
                        colorPalette="teal"
                      >
                        Save correction
                      </Button>
                      <Button
                        disabled={pending}
                        variant="outline"
                        onClick={() => {
                          correction.reset();
                          setRevision(undefined);
                        }}
                      >
                        Cancel edit
                      </Button>
                      {(stale || correction.isError) && (
                        <Button
                          disabled={pending}
                          variant="outline"
                          onClick={() => refresh.mutate()}
                        >
                          Reload saved outcomes
                        </Button>
                      )}
                    </Flex>
                  </Stack>
                )}
                {session.status === "completed" && (
                  <CompletionResults
                    completion={session.completion}
                    sessionLoad={session.sessionLoad}
                    componentResults={session.componentResults}
                    componentExecutions={session.componentExecutions}
                    prescription={session.prescription}
                  />
                )}
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <Button variant="outline" onClick={close}>
                Close
              </Button>
              {editable && !revision && (
                <Button
                  colorPalette="teal"
                  onClick={() => {
                    correction.reset();
                    setDraft(session.componentExecutions ?? []);
                    setRevision(session.componentExecutionRevision);
                  }}
                >
                  Correct outcomes
                </Button>
              )}
              {adjust && (
                <Button colorPalette="teal" onClick={adjust}>
                  Adjust schedule
                </Button>
              )}
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
};

const SessionDetail = ({
  session,
  editResults,
  status,
  onEditResultsChange,
  ownerId,
  close,
  onMoved,
  onExecuted,
  reload,
}: {
  session: CalendarSession;
  editResults: boolean;
  status: DisplayStatus;
  onEditResultsChange: (editing: boolean) => void;
  ownerId: string;
  close: () => void;
  onMoved: (date: string) => void;
  onExecuted: (state: SessionExecutionState) => void;
  reload: () => Promise<CalendarSession | undefined>;
}) => {
  const { prescription } = session;
  const timerKey = timerDraftKey(ownerId, session.id);
  const [moveDate, setMoveDate] = useState<string>();
  const [editing, setEditing] = useState<CalendarSession>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const actionsTrigger = useRef<HTMLButtonElement>(null);
  const past = session.scheduledDate < todayInTimezone(session.timezone);
  const [completionRevision, setCompletionRevision] = useState<string | undefined>(() =>
    editResults && session.status !== "rest" ? session.revision : undefined,
  );
  const queryClient = useQueryClient();
  const sync = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: calendarKey(ownerId) }),
      queryClient.invalidateQueries({
        queryKey: ["google-health-workout-check", ownerId, session.id],
      }),
      queryClient.invalidateQueries({ queryKey: ["google-health-recording", ownerId, session.id] }),
      queryClient.invalidateQueries({
        queryKey: ["google-health-exercise-link", ownerId, session.id],
      }),
      queryClient.invalidateQueries({ queryKey: metricsKey(ownerId) }),
      queryClient.invalidateQueries({ queryKey: ["aerobic-benchmark-setup", ownerId] }),
      session.programId &&
        queryClient.invalidateQueries({ queryKey: programKeys.detail(ownerId, session.programId) }),
      session.programId &&
        queryClient.invalidateQueries({ queryKey: reviewKey(ownerId, session.programId) }),
    ]);
  const execute = useMutation({
    mutationFn: ({ revision, execution }: { revision: string; execution: SessionExecution }) =>
      schedulingApi.execute(session.id, revision, execution),
    onSuccess: async (state, { revision, execution }) => {
      if (execution.action === "complete") {
        clearTimerDraft(timerKey);
      }
      clearCompletionDraft(completionDraftKey(ownerId, session.id, completionRevision ?? revision));
      await queryClient.cancelQueries({ queryKey: calendarKey(ownerId) });
      onExecuted(state);
      setCompletionRevision(undefined);
      await sync();
    },
  });
  const reloadSession = useMutation({
    mutationFn: reload,
    onSuccess: (latest) => {
      if (latest && completionRevision) setCompletionRevision(latest.revision);
      execute.reset();
    },
  });
  const executionConflict =
    execute.error instanceof ClientResponseError && execute.error.status === 409;
  const toggleStatus = (action: "skip" | "restore") => {
    reloadSession.reset();
    if (action === "skip" && hasTimerDraft(timerKey)) return;
    execute.mutate({ revision: session.revision, execution: { action } });
  };
  const openCompletion = () => {
    execute.reset();
    reloadSession.reset();
    setCompletionRevision(session.revision);
    onEditResultsChange(true);
  };
  const move = useMutation({
    mutationFn: (date: string) => schedulingApi.reschedule(session, date),
    onSuccess: async ({ scheduledDate }) => {
      onMoved(scheduledDate);
      await sync();
    },
  });
  const remove = useMutation({
    mutationFn: () => schedulingApi.deleteSession(session),
    onSuccess: async () => {
      close();
      await sync();
    },
    onError: async (error) => {
      if (error instanceof ClientResponseError && [404, 409].includes(error.status)) {
        await queryClient.invalidateQueries({ queryKey: calendarKey(ownerId) });
      }
    },
  });
  const busy = move.isPending || execute.isPending || reloadSession.isPending || remove.isPending;

  const screen =
    completionRevision !== undefined
      ? "completion"
      : moveDate !== undefined && session.status === "planned"
        ? "reschedule"
        : "overview";
  const screenTitle = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    screenTitle.current?.focus();
  }, [screen, editing]);

  const executionFeedback = execute.isError && (
    <Stack align="start">
      <Notice role="alert">
        {errorMessage(execute.error, "Unable to save the session. Try again.")}
      </Notice>
      {executionConflict && (
        <Button
          size="sm"
          variant="outline"
          loading={reloadSession.isPending}
          onClick={() => reloadSession.mutate()}
        >
          Reload session
        </Button>
      )}
      {reloadSession.isError && (
        <Notice role="alert">Unable to reload the session. Try again.</Notice>
      )}
    </Stack>
  );

  if (editing) {
    return (
      <WorkoutDialog
        date={editing.scheduledDate}
        session={editing}
        ownerId={ownerId}
        close={() => setEditing(undefined)}
        onSaved={sync}
      />
    );
  }

  return (
    <Dialog.Root
      open
      onOpenChange={({ open }) => {
        if (!open && !busy) close();
      }}
      closeOnEscape={!busy}
      closeOnInteractOutside={!busy}
      initialFocusEl={() => screenTitle.current}
      placement="center"
      scrollBehavior="inside"
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner p={{ base: "3", md: "6" }}>
          <Dialog.Content maxH={{ base: "100%", md: "calc(100dvh - 4rem)" }}>
            <Dialog.Header
              alignItems="start"
              justifyContent="space-between"
              px={{ base: "4", md: "6" }}
              pt="4"
              pb="3"
              borderBottomWidth="1px"
            >
              <Stack gap="1.5" minW="0" overflowWrap="anywhere">
                <Dialog.Title ref={screenTitle} tabIndex={-1}>
                  {screen === "reschedule"
                    ? "Reschedule session"
                    : screen === "completion"
                      ? session.status === "completed"
                        ? "Edit completion details"
                        : "Record completed workout"
                      : prescription.title}
                </Dialog.Title>
                {screen !== "overview" && (
                  <Text fontSize="sm" color="fg.muted">
                    {prescription.title}
                  </Text>
                )}
                <Flex align="center" gapX="2" gapY="1" wrap="wrap">
                  <Text color="fg.muted" fontSize="sm">
                    {fullDate(session.scheduledDate)}
                  </Text>
                  {screen === "overview" && <StatusBadge status={status} />}
                  <OptionalLabel session={session} />
                </Flex>
              </Stack>
              <Dialog.CloseTrigger asChild position="static">
                <Button aria-label="Close" variant="ghost" size="sm" disabled={busy}>
                  <Text as="span" aria-hidden="true" fontSize="2xl" lineHeight="none">
                    ×
                  </Text>
                </Button>
              </Dialog.CloseTrigger>
            </Dialog.Header>
            <Dialog.Body px={{ base: "4", md: "6" }} py="4" overflowWrap="anywhere" key={screen}>
              <Stack gap="4">
                {executionFeedback}
                {execute.isSuccess && screen === "overview" && (
                  <Notice role="status">
                    {session.status === "skipped"
                      ? "Workout marked skipped."
                      : session.status === "completed"
                        ? "Workout saved."
                        : "Workout restored."}
                  </Notice>
                )}
                {remove.isError && screen === "overview" && (
                  <Notice role="alert">
                    {errorMessage(remove.error, "Unable to delete the workout. Try again.")}
                  </Notice>
                )}
                {screen === "reschedule" && moveDate !== undefined && (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (
                        !move.isPending &&
                        parseDate(moveDate) &&
                        moveDate !== session.scheduledDate
                      ) {
                        move.mutate(moveDate);
                      }
                    }}
                  >
                    <Stack gap="3">
                      <FormField>
                        New session date
                        <Input
                          type="date"
                          required
                          value={moveDate}
                          disabled={move.isPending}
                          onChange={(event) => {
                            setMoveDate(event.target.value);
                            move.reset();
                          }}
                        />
                      </FormField>
                      {move.isError && (
                        <Notice role="alert">
                          {errorMessage(move.error, "Unable to reschedule. Try again.")}
                        </Notice>
                      )}
                      <Flex gap="2" wrap="wrap">
                        <Button
                          type="submit"
                          loading={move.isPending}
                          disabled={!parseDate(moveDate) || moveDate === session.scheduledDate}
                        >
                          Save new date
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={move.isPending}
                          onClick={() => setMoveDate(undefined)}
                        >
                          Cancel rescheduling
                        </Button>
                      </Flex>
                    </Stack>
                  </form>
                )}
                {screen === "completion" && completionRevision !== undefined && (
                  <>
                    {reloadSession.isSuccess && session.status === "completed" && (
                      <Box bg="bg.inset" borderRadius="md" p="3">
                        <CompletionResults
                          title="Latest saved completion"
                          completion={session.completion}
                          sessionLoad={session.sessionLoad}
                          componentResults={session.componentResults}
                          componentExecutions={session.componentExecutions}
                          prescription={prescription}
                        />
                      </Box>
                    )}
                    <CompletionForm
                      key={completionRevision}
                      session={session}
                      draftKey={completionDraftKey(ownerId, session.id, completionRevision)}
                      legacyTimerKey={session.status === "completed" ? undefined : timerKey}
                      pending={busy}
                      canSave={!executionConflict}
                      save={({ componentResults, componentExecutions, ...completion }) => {
                        reloadSession.reset();
                        execute.mutate({
                          revision: completionRevision,
                          execution: {
                            action: session.status === "completed" ? "edit-completion" : "complete",
                            completion,
                            componentResults,
                            ...(componentExecutions !== undefined ? { componentExecutions } : {}),
                          },
                        });
                      }}
                      cancel={() => {
                        execute.reset();
                        reloadSession.reset();
                        setCompletionRevision(undefined);
                        onEditResultsChange(false);
                      }}
                    />
                  </>
                )}
                {screen === "overview" && (
                  <>
                    {session.programId && session.programName && (
                      <Link asChild variant="underline" alignSelf="start" fontSize="sm">
                        <RouterLink to={`/programs/${session.programId}`}>
                          {session.programName}
                        </RouterLink>
                      </Link>
                    )}
                    {session.status === "completed" && (
                      <>
                        <Box bg="bg.inset" borderRadius="md" p="3">
                          <CompletionResults
                            completion={session.completion}
                            sessionLoad={session.sessionLoad}
                            componentResults={session.componentResults}
                            componentExecutions={session.componentExecutions}
                            prescription={prescription}
                            showAerobicMeasurements={false}
                          />
                        </Box>
                        <HeartRateCheck
                          key={session.id}
                          ownerId={ownerId}
                          sessionId={session.id}
                          timing={session.completion?.timing}
                          logs={session.completion?.aerobicMeasurements}
                          components={prescription.components}
                        />
                      </>
                    )}
                    <Stack gap="2">
                      <Text fontSize="xs" color="fg.muted">
                        Changes here affect this scheduled occurrence, not its source program or
                        template.
                      </Text>
                      <Heading as="h3" size="sm">
                        Workout prescription
                      </Heading>
                      <Text color="fg.muted" textTransform="capitalize">
                        {[
                          prescription.sessionType,
                          formatPlannedDuration(
                            prescription.plannedDurationMin,
                            prescription.plannedDurationMax,
                          ),
                          formatPlannedRpe(
                            prescription.plannedRpeMin,
                            prescription.plannedRpeMax,
                          ) ?? prescription.plannedIntensity,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                      <PrescriptionSnapshot prescription={prescription} compact />
                    </Stack>
                    {session.status === "planned" && (
                      <Text fontSize="sm" color="fg.muted">
                        Use the Paideuo Android app for live timing and workout logging.
                      </Text>
                    )}
                  </>
                )}
              </Stack>
            </Dialog.Body>
            {screen === "overview" && (
              <Dialog.Footer
                px={{ base: "4", md: "6" }}
                pt="3"
                pb="4"
                borderTopWidth="1px"
                justifyContent="space-between"
                gap="2"
                flexWrap="wrap"
              >
                {session.status !== "rest" &&
                  (session.status === "planned" || session.status === "skipped") && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy || executionConflict}
                      onClick={openCompletion}
                    >
                      {status === "draft" || hasTimerDraft(timerKey)
                        ? "Review draft results"
                        : "Record completed workout"}
                    </Button>
                  )}
                {session.status === "skipped" && !past && (
                  <Button
                    disabled={busy || executionConflict}
                    onClick={() => toggleStatus("restore")}
                  >
                    Restore to schedule
                  </Button>
                )}
                {session.status === "completed" && (
                  <Button
                    variant="outline"
                    disabled={busy || executionConflict}
                    onClick={openCompletion}
                  >
                    Edit completion details
                  </Button>
                )}
                {session.status === "planned" && (
                  <>
                    <Button
                      colorPalette="teal"
                      disabled={busy || executionConflict}
                      onClick={() => {
                        move.reset();
                        setMoveDate(session.scheduledDate);
                      }}
                    >
                      Reschedule
                    </Button>
                    <Button
                      variant="outline"
                      disabled={busy || executionConflict}
                      onClick={() => setEditing(session)}
                    >
                      Edit session
                    </Button>
                  </>
                )}
                <Menu.Root positioning={{ placement: "top-end", strategy: "fixed" }}>
                  <Menu.Trigger asChild>
                    <Button ref={actionsTrigger} variant="ghost" disabled={busy}>
                      More actions
                    </Button>
                  </Menu.Trigger>
                  <Menu.Positioner>
                    <Menu.Content>
                      {session.status === "planned" && (
                        <>
                          <Menu.Item
                            value="edit"
                            disabled={executionConflict}
                            onSelect={() => setEditing(session)}
                          >
                            Edit workout
                          </Menu.Item>
                          <Menu.Item
                            value="reschedule"
                            disabled={executionConflict}
                            onSelect={() => {
                              move.reset();
                              setMoveDate(session.scheduledDate);
                            }}
                          >
                            Reschedule
                          </Menu.Item>
                          <Menu.Item
                            value="skip"
                            disabled={executionConflict || hasTimerDraft(timerKey)}
                            onSelect={() => toggleStatus("skip")}
                          >
                            Mark skipped
                          </Menu.Item>
                        </>
                      )}
                      {session.programId && (
                        <Menu.Item asChild value="program">
                          <RouterLink to={`/programs/${session.programId}`}>
                            Open {session.programName}
                          </RouterLink>
                        </Menu.Item>
                      )}
                      <Menu.Item
                        value="delete"
                        color="fg.error"
                        onSelect={() => setConfirmDelete(true)}
                      >
                        Delete workout
                      </Menu.Item>
                    </Menu.Content>
                  </Menu.Positioner>
                </Menu.Root>
              </Dialog.Footer>
            )}
            {confirmDelete && (
              <ConfirmationDialog
                title="Delete workout?"
                description={`Delete “${prescription.title}” on ${fullDate(session.scheduledDate)}?${session.completion ? " This also deletes its completion details." : ""}`}
                confirmLabel="Delete workout"
                destructive
                returnFocus={() => actionsTrigger.current}
                onDismiss={() => setConfirmDelete(false)}
                onConfirm={() => remove.mutate()}
              />
            )}
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
};
