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
  chakra,
  useBreakpointValue,
} from "@chakra-ui/react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClientResponseError } from "pocketbase";
import { useEffect, useRef, useState } from "react";
import { Link as RouterLink, useSearchParams } from "react-router";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { Disclosure, FormField, Notice, PageHeader, Panel } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { useSession } from "../auth/session";
import { CalendarCompliance } from "../compliance/CalendarCompliance";
import { metricsKey } from "../compliance/metrics";
import { consumedApi, consumedKey } from "../nutrition/consumed";
import { formatPlannedDuration, formatPlannedRpe } from "../prescriptions/format";
import { workoutTypes } from "../prescriptions/workoutTypes";
import { programKeys, programsApi } from "../programs/programs";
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
import type {
  CalendarReport,
  CalendarSession,
  SessionExecution,
  SessionExecutionState,
} from "./scheduling";
import { calendarKey, schedulingApi } from "./scheduling";
import { selectedCalendarSession } from "./session-links";
import {
  CompletionForm,
  CompletionResults,
  clearCompletionDraft,
  completionDraftKey,
  hasCompletionDraft,
} from "./SessionCompletion";
import { HeartRateCheck } from "./HeartRateCheck";
import { clearTimerDraft, hasTimerDraft, timerDraftKey } from "./WorkoutTimer";
import { WorkoutDialog } from "./WorkoutDialog";
import { scheduleSummary } from "./scheduleSummary";
import { ScheduleRevisionReview } from "./ScheduleRevisionReview";

type View = "month" | "week";
const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const monthSessionLimit = 2;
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

const displayStatus = (session: CalendarSession, ownerId: string): DisplayStatus => {
  if (session.status !== "planned") return session.status;
  if (
    hasTimerDraft(timerDraftKey(ownerId, session.id)) ||
    hasCompletionDraft(completionDraftKey(ownerId, session.id, session.revision), session)
  ) {
    return "draft";
  }
  return session.scheduledDate < todayInTimezone(session.timezone) ? "overdue" : "upcoming";
};

const OptionalLabel = ({ session }: { session: CalendarSession }) =>
  session.status !== "rest" && session.prescription.optional ? (
    <Text as="span" fontSize="xs" fontWeight="medium" color="fg.muted">
      Optional
    </Text>
  ) : null;

const PlannedRestLabel = ({ sessions }: { sessions: CalendarSession[] }) =>
  sessions.length > 0 && sessions.every(({ status }) => status === "rest") ? (
    <Text fontSize="xs" fontWeight="medium" color="fg.muted" px="1">
      Planned rest
    </Text>
  ) : null;

const actualSummary = (session: CalendarSession, compact = false) => {
  const duration = session.completion?.actualDurationMin;
  const rpe = session.completion?.sessionRpe;
  return [
    duration == null ? (compact ? "— min" : "Duration unlogged") : `${duration} min`,
    rpe == null ? (compact ? "— RPE" : "RPE unlogged") : `${rpe} RPE`,
  ];
};

const calendarRange = (date: Date, view: View) => {
  const first = monday(view === "month" ? monthStart(date) : date);
  if (view === "week") return { first, last: addDays(first, 6) };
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
      color={onCard ? "fg" : undefined}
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
  const [listView, setListView] = useState(false);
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
  const canUseMonthView = useBreakpointValue({ base: false, lg: true }, { ssr: false });
  const view: View = canUseMonthView && params.get("view") !== "week" ? "month" : "week";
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
  const queryKey = [...calendarKey(ownerId), start, end] as const;
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => schedulingApi.calendar(start, end, signal),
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
  const byDay = new Map<string, CalendarSession[]>();
  for (const session of query.data?.sessions ?? []) {
    if (!byDay.has(session.scheduledDate)) byDay.set(session.scheduledDate, []);
    byDay.get(session.scheduledDate)?.push(session);
  }
  const todayKey = dateKey(today);
  const preferences = useCheckInPreferences(ownerId);
  const nutritionDisplay = {
    today: todayKey,
    tolerance: preferences.data?.calendarMacroTolerance ?? defaultCalendarMacroTolerance,
  };
  const selected = selectedCalendarSession(query.data?.sessions, params);
  const statusFor = (session: CalendarSession) => displayStatus(session, ownerId);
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
    restCount,
    moved,
  } = scheduleSummary(
    query.data?.sessions ?? [],
    view === "month" ? dateKey(date).slice(0, 7) : undefined,
  );
  const periodProgramIds = Array.from(
    new Set([
      ...periodSessions.flatMap((s) => (s.programId ? [s.programId] : [])),
      ...(query.data?.trainingWeeks ?? []).map((w) => w.programId),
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
  const navigate = (nextDate: Date, nextView: View) => {
    setCheckInDate(undefined);
    setWorkoutDate(undefined);
    setRevisionProgramId(undefined);
    const next = new URLSearchParams({ date: dateKey(nextDate), view: nextView });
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
  const nutritionDetailDay = nutritionDetails && nutritionByDate.get(nutritionDetails.date);

  return (
    <Stack gap={{ base: "4", md: "5" }}>
      <PageHeader title="Schedule" />
      <Text color="fg.muted" mt="-3" aria-live="polite">
        {period} · Assign sessions, review changes, and protect recovery days
      </Text>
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
          <Button variant="ghost" size="sm" onClick={toggleTargets}>
            {targetsHidden ? "Show nutrition targets" : "Hide nutrition targets"}
          </Button>
        </Flex>
      )}
      {nutrition.isError && (
        <Notice role="alert">
          {errorMessage(nutrition.error, "Unable to load calendar nutrition.")}
        </Notice>
      )}
      <Box as="section" aria-label="Schedule controls">
        <Flex justify="start" wrap="wrap" gap="3" align="center">
          <Flex gap="2" wrap="wrap" aria-label="Calendar navigation" role="group">
            <Button size="sm" variant="outline" onClick={() => move(-1)}>
              Previous
            </Button>
            <Button
              ref={calendarTodayButton}
              size="sm"
              variant="outline"
              onClick={() => navigate(today, view)}
            >
              {view === "week" ? "This week" : "This month"}
            </Button>
            <Button size="sm" variant="outline" onClick={() => move(1)}>
              Next
            </Button>
          </Flex>
          {canUseMonthView && (
            <Flex gap="2" aria-label="Calendar view" role="group">
              <Button
                size="sm"
                aria-pressed={view === "month"}
                variant={view === "month" ? "solid" : "outline"}
                onClick={() => navigate(date, "month")}
              >
                Month
              </Button>
              <Button
                size="sm"
                aria-pressed={view === "week"}
                variant={view === "week" ? "solid" : "outline"}
                onClick={() => navigate(date, "week")}
              >
                Week
              </Button>
            </Flex>
          )}
          <Button
            size="sm"
            colorPalette="teal"
            onClick={(event) => {
              workoutTrigger.current = event.currentTarget;
              setWorkoutDate(dateKey(date));
            }}
          >
            + Add session
          </Button>
          {view === "week" && (
            <Button
              size="sm"
              variant="outline"
              aria-pressed={listView}
              onClick={() => setListView((v) => !v)}
            >
              {listView ? "Week columns" : "List view"}
            </Button>
          )}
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
      {query.isSuccess && params.has("session") && !selected && (
        <Flex align="center" gap="2" wrap="wrap">
          <Notice>The selected session is unavailable in this calendar period.</Notice>
          <Button size="sm" onClick={() => selectSession()}>
            Dismiss
          </Button>
        </Flex>
      )}
      {view === "month" && query.data?.sessions.length === 0 && (
        <Notice>No sessions scheduled in this view.</Notice>
      )}
      <Panel as="section" gap="3" minW="0" aria-label="Scheduled sessions">
        <Grid
          templateColumns={
            isMonth
              ? "repeat(7, minmax(0, 1fr))"
              : listView
                ? "minmax(0, 1fr)"
                : {
                    base: "minmax(0, 1fr)",
                    md: "repeat(2, minmax(0, 1fr))",
                    xl: "repeat(7, minmax(0, 1fr))",
                  }
          }
          gap={isMonth ? "1px" : "2"}
          bg={isMonth ? "border" : undefined}
          borderWidth={isMonth ? "1px" : undefined}
          borderRadius={isMonth ? "md" : undefined}
        >
          {isMonth &&
            weekdays.map((name) => (
              <Text
                key={name}
                bg="bg.inset"
                px="2"
                py="1.5"
                fontSize="xs"
                fontWeight="semibold"
                color="fg.muted"
              >
                {name}
              </Text>
            ))}
          {days.map((day) => {
            const key = dateKey(day);
            const sessions = byDay.get(key) ?? [];
            const current = key === dateKey(today);
            const outside = isMonth && day.getUTCMonth() !== date.getUTCMonth();
            const extraSessions = sessions.length - monthSessionLimit;
            return (
              <Stack
                as="section"
                aria-label={fullDate(key)}
                key={key}
                minW="0"
                gap="0"
                borderWidth={isMonth ? undefined : "1px"}
                borderColor={current ? "teal.border" : "border"}
                borderRadius={isMonth ? undefined : "xl"}
                overflow="clip"
                minH={isMonth ? "20" : "0"}
                h={!isMonth && !listView ? "24rem" : undefined}
                bg={current && !outside ? "teal.subtle" : "bg.panel"}
              >
                <Flex
                  align="center"
                  flexShrink="0"
                  px={isMonth ? "2" : "3"}
                  py={isMonth ? "1" : "2.5"}
                  bg={isMonth ? (current ? "teal.subtle" : "bg.inset") : "transparent"}
                  color={current ? "teal.fg" : outside ? "fg.muted" : "fg"}
                  borderBottomWidth={isMonth ? "1px" : "0"}
                  gap="2"
                >
                  <chakra.time
                    dateTime={key}
                    fontSize={isMonth ? "sm" : "md"}
                    fontWeight="bold"
                    aria-current={current ? "date" : undefined}
                  >
                    {isMonth ? (
                      day.getUTCDate()
                    ) : (
                      <Stack as="span" gap="0">
                        <Text as="span" fontSize="xs" color="fg.muted" textTransform="uppercase">
                          {formatDate(day, { weekday: "short" })}
                        </Text>
                        <Text as="span" fontSize="xl">
                          {day.getUTCDate()}
                        </Text>
                      </Stack>
                    )}
                  </chakra.time>
                  {current && isMonth && (
                    <Badge colorPalette="teal" variant="solid" ms="auto">
                      Today
                    </Badge>
                  )}
                </Flex>
                <Stack
                  gap="2"
                  px={isMonth ? "0.5" : "2"}
                  py={isMonth ? "1.5" : "2"}
                  flex="1"
                  minH="0"
                  overflowY={!isMonth && !listView ? "auto" : undefined}
                  tabIndex={!isMonth && !listView ? 0 : undefined}
                  role={!isMonth && !listView ? "region" : undefined}
                  aria-label={
                    !isMonth && !listView ? `Sessions and details for ${fullDate(key)}` : undefined
                  }
                  css={
                    !isMonth && !listView
                      ? {
                          "& > *": { flexShrink: 0 },
                          scrollbarWidth: "thin",
                          overscrollBehaviorY: "contain",
                        }
                      : undefined
                  }
                >
                  {isMonth && <CalendarDayTotals sessions={sessions} compact />}
                  {!isMonth && query.isSuccess && sessions.length === 0 && (
                    <Text color="fg.muted" fontSize="sm" px="1">
                      No sessions scheduled
                    </Text>
                  )}
                  <SessionButtons
                    sessions={isMonth ? sessions.slice(0, monthSessionLimit) : sessions}
                    select={selectSession}
                    statusFor={statusFor}
                    compact={isMonth}
                  />
                  {isMonth && extraSessions > 0 && (
                    <Button
                      variant="ghost"
                      size="xs"
                      color="teal.fg"
                      h="5"
                      px="1.5"
                      alignSelf="start"
                      aria-label={`+${extraSessions} more sessions on ${fullDate(key)}`}
                      onClick={() => navigate(day, "week")}
                    >
                      +{extraSessions} more
                    </Button>
                  )}
                  <Stack gap={isMonth ? "1" : "2"} mt="auto">
                    <Disclosure label="Daily details">
                      <Stack gap="3">
                        <CalendarNutrition
                          id={`calendar-nutrition-${key}`}
                          day={nutritionByDate.get(key)}
                          onOpen={openNutrition}
                          compact={isMonth}
                        />
                        <Flex gap={isMonth ? "1" : "2"} wrap="wrap">
                          {checkInButton(key, isMonth)}
                          {logFoodButton(key, isMonth)}
                        </Flex>
                      </Stack>
                    </Disclosure>
                    {addWorkoutButton(key, isMonth)}
                  </Stack>
                </Stack>
              </Stack>
            );
          })}
        </Grid>
        <Text fontSize="xs" color="fg.muted">
          Select a session to inspect or reschedule it. Rest days remain explicit calendar items.
        </Text>
      </Panel>
      <Grid
        templateColumns={{ base: "minmax(0, 1fr)", lg: "minmax(0, 1.5fr) minmax(0, 1fr)" }}
        gap="4"
        alignItems="start"
      >
        <Panel as="section" gap="3">
          <Text fontSize="xs" color="fg.muted" fontWeight="semibold" textTransform="uppercase">
            Schedule revisions
          </Text>
          {programDetails.some((p) => p.isPending) && (
            <Notice role="status">Checking program changes…</Notice>
          )}
          {programDetails.some((p) => p.isError) && (
            <Notice role="alert">Some program changes could not be checked.</Notice>
          )}
          {pendingPrograms.length > 0 && (
            <Heading as="h2" size="lg">
              {pendingPrograms.length} {pendingPrograms.length === 1 ? "program" : "programs"} with
              changes to review
            </Heading>
          )}
          {pendingPrograms.map((program) => (
            <Flex key={program.id} gap="3" justify="space-between" align="center" wrap="wrap">
              <Text fontWeight="semibold">{program.name}</Text>
              <Button size="sm" variant="outline" onClick={() => setRevisionProgramId(program.id)}>
                Review changes
              </Button>
            </Flex>
          ))}
          {query.isSuccess &&
            !pendingPrograms.length &&
            !programDetails.some((p) => p.isPending || p.isError) && (
              <Text color="fg.muted">No pending program revisions in this period.</Text>
            )}
          {moved.map((session) => (
            <Flex
              key={session.id}
              borderTopWidth="1px"
              pt="3"
              align="center"
              justify="space-between"
              gap="2"
              wrap="wrap"
            >
              <Button size="sm" variant="plain" px="0" onClick={() => selectSession(session.id)}>
                {session.prescription.title}
              </Button>
              <Text fontSize="sm" color="orange.fg">
                Moved · {fullDate(session.scheduledDate)} (already scheduled)
              </Text>
            </Flex>
          ))}
        </Panel>
        <Panel as="section" gap="3">
          <Text fontSize="xs" color="fg.muted" fontWeight="semibold" textTransform="uppercase">
            {view === "week" ? "Week summary" : "Month summary"}
          </Text>
          {query.isSuccess && (
            <Heading as="h2" size="md">
              {plannedCount} planned {plannedCount === 1 ? "session" : "sessions"} · {restCount}{" "}
              rest {restCount === 1 ? "day" : "days"}
            </Heading>
          )}
          {query.data?.trainingWeeks?.map((w) => (
            <Text key={w.programId + "/" + w.startDate} color="fg.muted" fontSize="sm">
              <Link asChild>
                <RouterLink to={`/programs/${w.programId}`}>{w.programName}</RouterLink>
              </Link>{" "}
              · {w.blockName} · Week {w.week}
            </Text>
          ))}
          {pendingPrograms.length > 0 && (
            <Button
              colorPalette="teal"
              alignSelf="start"
              onClick={() => setRevisionProgramId(pendingPrograms[0].id)}
            >
              Review schedule changes
            </Button>
          )}
          {view === "week" && query.data && (
            <Disclosure label="Week compliance">
              <CalendarCompliance total={query.data.summary} week={start} />
            </Disclosure>
          )}
        </Panel>
      </Grid>
      {selectedRevision && (
        <ScheduleRevisionReview
          key={selectedRevision.id}
          ownerId={ownerId}
          programId={selectedRevision.id}
          close={() => setRevisionProgramId(undefined)}
        />
      )}
      <Disclosure label="Daily check-ins and workout records">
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
                      {leadSession.prescription.title}
                    </Heading>
                    <StatusBadge status={statusFor(leadSession)} />
                    <OptionalLabel session={leadSession} />
                  </Flex>
                  <Text fontSize="sm" color="fg.muted">
                    {[
                      workoutTypes[leadSession.prescription.sessionType].label,
                      ...(leadSession.status === "completed"
                        ? actualSummary(leadSession)
                        : [
                            formatPlannedDuration(
                              leadSession.prescription.plannedDurationMin,
                              leadSession.prescription.plannedDurationMax,
                            ),
                            formatPlannedRpe(
                              leadSession.prescription.plannedRpeMin,
                              leadSession.prescription.plannedRpeMax,
                            ) ?? leadSession.prescription.plannedIntensity,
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
                        <Text fontWeight="semibold">{session.prescription.title}</Text>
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
      {selected &&
        (selected.id.startsWith("v2-runtime:") || selected.id.startsWith("v2-history:") ? (
          <V2SessionDetail session={selected} close={() => selectSession(undefined)} />
        ) : (
          <SessionDetail
            key={selected.id}
            session={selected}
            editResults={params.get("log") === "true"}
            status={statusFor(selected)}
            onEditResultsChange={(editing) => selectSession(selected.id, editing)}
            ownerId={ownerId}
            close={() => selectSession(undefined)}
            onMoved={(date) => navigate(new Date(date + "T00:00:00Z"), view)}
            onExecuted={(state) => {
              selectSession(selected.id);
              queryClient.setQueryData<CalendarReport>(
                queryKey,
                (report) =>
                  report && {
                    ...report,
                    sessions: report.sessions.map((session) =>
                      session.id === selected.id ? { ...session, ...state } : session,
                    ),
                  },
              );
            }}
            reload={async () => {
              const { data, error } = await query.refetch();
              if (error) throw error;
              return data?.sessions.find(({ id }) => id === selected.id);
            }}
          />
        ))}
    </Stack>
  );
};

const SessionButtons = ({
  sessions,
  select,
  statusFor,
  compact = false,
}: {
  sessions: CalendarSession[];
  select: (id: string) => void;
  statusFor: (session: CalendarSession) => DisplayStatus;
  compact?: boolean;
}) =>
  sessions.map((session) => {
    const { title, sessionType, plannedDurationMin, plannedDurationMax } = session.prescription;
    const planned = formatPlannedDuration(plannedDurationMin, plannedDurationMax);
    const type = workoutTypes[sessionType];
    const status = statusFor(session);
    const rest = status === "rest" || sessionType === "rest";
    return (
      <Button
        key={session.id}
        variant="plain"
        color="fg"
        bg="bg.inset"
        borderRadius="lg"
        borderWidth="1px"
        borderColor="transparent"
        _hover={{ borderColor: "teal.muted" }}
        display="flex"
        flexDir="column"
        alignItems="stretch"
        textAlign="start"
        h="auto"
        minH={compact ? "0" : "6.5rem"}
        minW="0"
        w="full"
        gap="1"
        px={compact ? "1.5" : "2.5"}
        py={compact ? "1" : "3"}
        onClick={() => select(session.id)}
        aria-label={`${title} · ${type.label} · ${sessionStatuses[status].label}`}
      >
        <Text
          as="span"
          color={rest ? "orange.fg" : `${type.palette}.fg`}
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
            {planned && (
              <Text
                as="span"
                fontSize="xs"
                fontWeight="normal"
                color="fg.muted"
                whiteSpace="normal"
              >
                {planned}
                {status === "completed" ? " planned" : ""}
              </Text>
            )}
            {status === "completed" && (
              <Text
                as="span"
                fontSize="xs"
                fontWeight="normal"
                color="fg.muted"
                whiteSpace="normal"
              >
                Actual: {actualSummary(session, compact).join(" · ")}
              </Text>
            )}
            {status !== "upcoming" && <StatusBadge status={status} onCard />}
            <OptionalLabel session={session} />
          </>
        )}
      </Button>
    );
  });

const V2SessionDetail = ({ session, close }: { session: CalendarSession; close: () => void }) => (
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
                    ? "Recorded completion (read only)."
                    : "Start and record this workout in Android Today."}
              </Notice>
              <PrescriptionSnapshot prescription={session.prescription} compact />
              {session.status === "completed" && (
                <CompletionResults
                  completion={session.completion}
                  sessionLoad={session.sessionLoad}
                  componentResults={session.componentResults}
                  prescription={session.prescription}
                />
              )}
            </Stack>
          </Dialog.Body>
          <Dialog.Footer>
            <Button onClick={close}>Close</Button>
          </Dialog.Footer>
        </Dialog.Content>
      </Dialog.Positioner>
    </Portal>
  </Dialog.Root>
);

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
                      save={({ componentResults, ...completion }) => {
                        reloadSession.reset();
                        execute.mutate({
                          revision: completionRevision,
                          execution: {
                            action: session.status === "completed" ? "edit-completion" : "complete",
                            completion,
                            componentResults,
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
