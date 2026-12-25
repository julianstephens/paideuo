import { useEffect, useState } from "react";
import { Badge, Box, Button, Flex, Grid, Heading, Link, Stack, Text } from "@chakra-ui/react";
import { useQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "react-router";
import { Notice, Panel } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { getAnnualPlan } from "../annual-plan/annualPlan";
import { useSession } from "../auth/session";
import { addDays, dateKey, formatDate, localToday, monday } from "../calendar/dates";
import { calendarKey, schedulingApi } from "../calendar/scheduling";
import type { CalendarSession } from "../calendar/scheduling";
import { blockEditorPath, programKeys, programsApi } from "../programs/programs";
import {
  cycleCalendarRanges,
  nextRestDay,
  selectCurrentBlock,
  selectCurrentNativeCycle,
  summarizeWeek,
  upcomingSessions,
} from "./overview";
import { attentionFeed } from "./attention.ts";
import { AttentionPanel } from "./AttentionPanel";
import { displayProgramStatus } from "../programs/workspace";
import { workspacePath } from "../programs/structuralWorkspaceModel";
import { schedulePeriod } from "../calendar/schedulePlanning";
import { formatPlannedDuration } from "../prescriptions/format";

const dateLabel = (date: string) =>
  formatDate(new Date(date + "T00:00:00Z"), { weekday: "short", month: "short", day: "numeric" });

const restDayLabel = (date: string) =>
  formatDate(new Date(date + "T00:00:00Z"), { weekday: "long" });

const hours = (minutes: number) =>
  new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(minutes / 60) + " h";

const Status = ({
  children,
  color = "gray",
}: {
  children: string;
  color?: "gray" | "teal" | "orange" | "green" | "blue";
}) => (
  <Badge colorPalette={color} variant="subtle">
    {children}
  </Badge>
);

const Metric = ({
  label,
  value,
  detail,
  color = "teal.fg",
}: {
  label: string;
  value: string;
  detail: string;
  color?: string;
}) => (
  <Panel as="section" p="3" gap="1" minH="6.5rem" borderRadius="lg">
    <Text fontSize="xs" fontWeight="bold" letterSpacing="wide" color="fg.muted">
      {label.toUpperCase()}
    </Text>
    <Heading as="h2" size="xl" fontWeight="bold" color={color}>
      {value}
    </Heading>
    <Text color="fg.muted" fontSize="sm">
      {detail}
    </Text>
  </Panel>
);

const Action = ({
  href,
  children,
  primary = false,
}: {
  href: string;
  children: string;
  primary?: boolean;
}) => (
  <Button
    asChild
    size="sm"
    colorPalette={primary ? "teal" : "gray"}
    variant={primary ? "solid" : "outline"}
  >
    <RouterLink to={href}>{children}</RouterLink>
  </Button>
);

export const OverviewPage = () => {
  const session = useSession();
  return session.status === "signed-in" ? (
    <Overview key={session.ownerId} ownerId={session.ownerId} />
  ) : null;
};

const Overview = ({ ownerId }: { ownerId: string }) => {
  const today = dateKey(localToday());
  const thisMonday = monday(localToday());
  const start = dateKey(thisMonday);
  const historyStart = start;
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const [showAllDecisions, setShowAllDecisions] = useState(false);
  const end = dateKey(addDays(thisMonday, 6));
  const through = dateKey(addDays(thisMonday, 13));
  const year = localToday().getUTCFullYear();

  const programs = useQuery({
    queryKey: programKeys.list(ownerId),
    queryFn: ({ signal }) => programsApi.list(signal),
    retry: false,
  });
  const preferred =
    programs.data?.find((p) => displayProgramStatus(p) === "active" && p.nativeRuntime) ??
    programs.data?.find((p) => displayProgramStatus(p) === "active" && p.scheduled) ??
    programs.data?.find((p) => displayProgramStatus(p) === "active");

  const annual = useQuery({
    queryKey: [...programKeys.owner(ownerId), "annual-plan", year],
    queryFn: ({ signal }) => getAnnualPlan(year, false, signal),
    enabled: !!preferred,
    retry: false,
  });
  const native = selectCurrentNativeCycle(
    programs.data ?? [],
    annual.data?.v2Programs ?? [],
    today,
  );
  const active = native ? programs.data?.find((p) => p.id === native.program.id) : preferred;
  const activeId = active?.id ?? "";
  const nativeProgram = active?.nativeRuntime === true;
  const cycleCalendar = useQuery({
    queryKey: [
      ...calendarKey(ownerId),
      "overview-cycle",
      activeId,
      native?.cycle.start,
      native?.cycle.end,
    ],
    queryFn: async ({ signal }) => {
      const reports = await Promise.all(
        cycleCalendarRanges(native!.cycle.start, native!.cycle.end).map((range) =>
          schedulingApi.calendar(range.start, range.end, signal),
        ),
      );
      return reports.flatMap((report) => report.sessions);
    },
    enabled: !!native,
    retry: false,
  });
  const calendar = useQuery({
    queryKey: [...calendarKey(ownerId), "overview", historyStart, through],
    queryFn: ({ signal }) => schedulingApi.calendar(historyStart, through, signal),
    retry: false,
  });
  const attentionCalendar = useQuery({
    queryKey: [...calendarKey(ownerId), "planning-attention", activeId, today],
    queryFn: ({ signal }) => schedulingApi.attentionCandidates(activeId || null, signal),
    enabled: programs.isSuccess,
    retry: false,
  });
  const program = useQuery({
    queryKey: programKeys.detail(ownerId, activeId),
    queryFn: ({ signal }) => programsApi.get(activeId, signal),
    enabled: !!activeId,
    retry: false,
  });

  const block = nativeProgram
    ? null
    : selectCurrentBlock(programs.data ?? [], annual.data?.programs ?? [], today);
  const weeklySessions = (calendar.data?.sessions ?? []).filter(
    (session) => start <= session.scheduledDate && session.scheduledDate <= end,
  );
  const nextSessions = upcomingSessions(calendar.data?.sessions ?? [], today);
  const stats = native
    ? summarizeWeek(
        (cycleCalendar.data ?? []).filter((session) => session.programId === activeId),
        native.cycle.start,
        native.cycle.end,
        today,
      )
    : summarizeWeek(weeklySessions, start, end, today);
  const cycleLabel = native
    ? native.completeHorizon
      ? `Cycle ${native.position} of ${native.total}`
      : `Cycle ${native.cycle.ordinal} · ${native.cycle.phaseName}`
    : "";
  const cycleStatsReady = !nativeProgram || (!!native && cycleCalendar.isSuccess);
  const periodLabel = nativeProgram ? "this microcycle" : "this week";
  const nextRest = nextRestDay(calendar.data?.sessions ?? [], today);
  const feed = attentionFeed({
    scope: programs.isSuccess
      ? { status: "ready", programId: activeId || null }
      : { status: programs.isError ? "error" : "loading" },
    calendar: attentionCalendar.isSuccess
      ? { status: "ready", sessions: attentionCalendar.data }
      : { status: attentionCalendar.isError ? "error" : "loading" },
    revisions: !activeId
      ? { status: "ready", pending: false }
      : program.isSuccess
        ? { status: "ready", pending: program.data.pendingScheduleChanges }
        : { status: program.isError ? "error" : "loading" },
    now,
  });
  const weekPosition = block?.weekPosition ?? null;
  const weekHref = block
    ? blockEditorPath(block.programId, block.blockId) +
      (block.weekId ? "?" + new URLSearchParams({ week: block.weekId }) : "")
    : "/programs";
  const busy = programs.isPending || calendar.isPending;
  const missing = programs.isError || calendar.isError;
  const programUrl = activeId ? `/programs/${encodeURIComponent(activeId)}` : "/programs";

  return (
    <Stack gap="3" minW="0">
      <Flex justify="space-between" align="center" wrap="wrap" gap="2">
        <Stack gap="1" minW="0">
          <Heading as="h1" size="2xl">
            Planning overview
          </Heading>
          <Text color="fg.muted" fontSize="sm">
            {dateLabel(today)} ·{" "}
            {native
              ? `${dateLabel(native.cycle.start)} – ${dateLabel(native.cycle.end)}`
              : `Week of ${dateLabel(start)} – ${dateLabel(end)}`}
          </Text>
        </Stack>
        <Action href="/programs">Manage programs</Action>
      </Flex>
      {busy && <Notice role="status">Loading your training plan and schedule…</Notice>}
      {programs.isError && (
        <Panel align="start" gap="3">
          <Notice role="alert">{errorMessage(programs.error, "Unable to load programs.")}</Notice>
          <Button size="sm" onClick={() => void programs.refetch()}>
            Retry programs
          </Button>
        </Panel>
      )}
      {calendar.isError && (
        <Panel align="start" gap="3">
          <Notice role="alert">
            {errorMessage(calendar.error, "Unable to load scheduled workouts.")}
          </Notice>
          <Button size="sm" onClick={() => void calendar.refetch()}>
            Retry schedule
          </Button>
        </Panel>
      )}
      {!missing && !busy && !active && (
        <Panel gap="3" align="start">
          <Heading as="h2" size="lg">
            No active training program
          </Heading>
          <Text color="fg.muted">
            Create or activate a program to connect your training blocks with upcoming sessions.
            Your calendar remains accessible even without an active program.
          </Text>
          <Flex gap="2" wrap="wrap">
            <Action href="/programs" primary>
              Open programs
            </Action>
            <Action href="/annual-plan">View annual plan</Action>
          </Flex>
        </Panel>
      )}

      {calendar.data && (
        <Grid
          templateColumns={{
            base: "repeat(2, minmax(0, 1fr))",
            lg: "repeat(4, minmax(0, 1fr))",
          }}
          gap="3"
        >
          <Metric
            label={nativeProgram ? "Current Cycle" : "Current Week"}
            value={cycleStatsReady ? `${stats.completed} / ${stats.required}` : "—"}
            detail={
              nativeProgram
                ? native
                  ? `Sessions completed · ${cycleLabel}`
                  : "No current microcycle verified"
                : block
                  ? `Sessions completed · week ${block.weekPosition ?? "—"} of ${block.totalWeeks}`
                  : `${stats.completed} required sessions completed this week`
            }
          />
          <Metric
            label="Adherence"
            value={
              !cycleStatsReady || stats.resolvedAdherence === null
                ? "—"
                : `${Math.round(stats.resolvedAdherence * 100)}%`
            }
            detail={
              cycleStatsReady
                ? `${stats.completed} of ${stats.completed + stats.skipped + stats.overdue} required workouts due or resolved`
                : "Current cycle totals unavailable"
            }
            color="blue.300"
          />
          <Metric
            label="Training Load"
            value={cycleStatsReady && stats.specifiedDurations ? hours(stats.plannedMinutes) : "—"}
            detail={
              !cycleStatsReady
                ? "Current cycle totals unavailable"
                : stats.plannedWorkouts === 0
                  ? "No workouts scheduled"
                  : stats.specifiedDurations === stats.plannedWorkouts
                    ? `Planned ${periodLabel}`
                    : `Planned ${periodLabel} · ${stats.specifiedDurations}/${stats.plannedWorkouts} durations known`
            }
            color="fg"
          />
          <Metric
            label="Next Rest Day"
            value={nextRest ? restDayLabel(nextRest) : "—"}
            detail={
              nextRest
                ? `Dedicated recovery · ${dateLabel(nextRest)}`
                : "No rest day scheduled in the next two weeks"
            }
            color="orange.300"
          />
        </Grid>
      )}

      <Grid
        templateColumns={{ base: "1fr", lg: "minmax(0, 1.7fr) minmax(0, 1fr)" }}
        gap="3"
        alignItems="start"
      >
        <Stack gap="3">
          <Panel as="section" p="3" gap="3" borderRadius="lg">
            <Flex justify="space-between" align="center" wrap="wrap" gap="2">
              <Text as="h2" fontSize="sm" fontWeight="bold" letterSpacing="wide" color="teal.fg">
                {native?.program.name ?? block?.programName ?? active?.name ?? "CURRENT PROGRAM"}
              </Text>
              {(native || block) && <Status color="teal">Active</Status>}
            </Flex>
            {annual.isPending && activeId && (
              <Notice role="status">Finding current training period…</Notice>
            )}
            {annual.isError && (
              <Notice role="alert">
                {errorMessage(annual.error, "Unable to load the annual plan.")}
              </Notice>
            )}
            {native ? (
              <Stack gap="2">
                <Heading as="h3" size="xl">
                  {native.cycle.phaseName || "Current microcycle"}
                </Heading>
                <Text color="fg.muted">
                  {cycleLabel} · Day {native.day} of {native.cycle.dayCount}
                </Text>
                <Text fontSize="sm" color="fg.muted">
                  {dateLabel(native.cycle.start)} – {dateLabel(native.cycle.end)} ·{" "}
                  {native.cycle.protectedRestDays} protected rest days
                </Text>
                {native.completeHorizon && (
                  <Flex
                    gap="1.5"
                    role="img"
                    aria-label={`Microcycle ${native.position} of ${native.total}`}
                  >
                    {Array.from({ length: native.total }, (_, index) => (
                      <Box
                        key={index}
                        flex="1"
                        minW="0"
                        h="2"
                        borderRadius="sm"
                        bg={index < native.position ? "teal.solid" : "bg.inset"}
                      />
                    ))}
                  </Flex>
                )}
                {cycleCalendar.isError && (
                  <Notice role="alert">
                    Current cycle totals unavailable.{" "}
                    <Button size="xs" onClick={() => void cycleCalendar.refetch()}>
                      Retry
                    </Button>
                  </Notice>
                )}
                <Flex gap="2" wrap="wrap">
                  <Action
                    href={workspacePath(native.program.id, { cycle: native.cycle.id })}
                    primary
                  >
                    Open current microcycle
                  </Action>
                  <Action href={programUrl}>Open program</Action>
                </Flex>
              </Stack>
            ) : block ? (
              <Stack gap="2">
                <Heading as="h3" size="xl">
                  {block.blockName}
                </Heading>
                <Text color="fg.muted">{block.objective || "No block objective specified."}</Text>
                <Text fontSize="sm" color="fg.muted">
                  {dateLabel(block.start)} – {dateLabel(block.end)}
                </Text>
                {weekPosition !== null && block.totalWeeks > 0 && (
                  <Stack gap="2">
                    <Text fontSize="xs" fontWeight="semibold" color="fg.muted">
                      WEEK {weekPosition} OF {block.totalWeeks}
                      {block.weekLabel ? ` · ${block.weekLabel}` : ""}
                      {` · ${dateLabel(start)} – ${dateLabel(end)}`}
                    </Text>
                    <Flex
                      gap="1.5"
                      role="img"
                      aria-label={`Week ${weekPosition} of ${block.totalWeeks} in the current block`}
                    >
                      {Array.from({ length: block.totalWeeks }, (_, index) => (
                        <Box
                          key={index}
                          flex="1"
                          minW="0"
                          h="2"
                          borderRadius="sm"
                          bg={index < weekPosition ? "teal.solid" : "bg.inset"}
                        />
                      ))}
                    </Flex>
                  </Stack>
                )}
                <Flex gap="2" wrap="wrap">
                  <Action href={weekHref} primary>
                    {block.weekId ? "Open current week" : "Open block editor"}
                  </Action>
                  <Action href={programUrl}>Open program</Action>
                </Flex>
              </Stack>
            ) : (
              !annual.isPending &&
              !annual.isError && (
                <Stack gap="2">
                  <Text color="fg.muted">
                    {active
                      ? nativeProgram
                        ? "No currently dated microcycle was found for this active program."
                        : "No currently dated block was found for this active program."
                      : "Activate and schedule a program to show its current training period here."}
                  </Text>
                  <Flex gap="2" wrap="wrap">
                    <Action href={programUrl}>Open program</Action>
                    <Action href="/annual-plan">Annual plan</Action>
                  </Flex>
                </Stack>
              )
            )}
          </Panel>

          <Panel as="section" p="3" gap="2" borderRadius="lg">
            <Flex justify="space-between" align="center" gap="3" wrap="wrap">
              <Heading as="h2" size="lg">
                Upcoming sessions
              </Heading>
              <Action href={`/schedule?view=week&date=${start}`}>Open schedule</Action>
            </Flex>
            {calendar.data && nextSessions.length === 0 && (
              <Text color="fg.muted">No upcoming sessions scheduled in the next two weeks.</Text>
            )}
            {nextSessions.map((s) => (
              <SessionRow key={s.id} session={s} />
            ))}
          </Panel>
        </Stack>

        <Stack gap="3">
          <AttentionPanel
            key={activeId}
            feed={feed}
            showAll={showAllDecisions}
            onToggle={() => setShowAllDecisions((value) => !value)}
            scopeLabel={
              programs.isSuccess
                ? (active?.name ?? "Standalone workouts")
                : "Program scope unavailable"
            }
            retry={() => {
              if (programs.isError) void programs.refetch();
              if (attentionCalendar.isError) void attentionCalendar.refetch();
              if (program.isError && activeId) void program.refetch();
            }}
          />
          <Panel as="section" p="3" gap="2" borderRadius="lg">
            <Heading as="h2" size="lg">
              Quick actions
            </Heading>
            <Flex gap="2" wrap="wrap">
              <Action href="/schedule" primary>
                Adjust schedule
              </Action>
              <Action href="/analysis">Review metrics</Action>
            </Flex>
          </Panel>
        </Stack>
      </Grid>
    </Stack>
  );
};

const SessionRow = ({ session }: { session: CalendarSession }) => {
  const rest = session.status === "rest" || session.prescription.sessionType === "rest";
  const period = schedulePeriod(session);
  const planned = formatPlannedDuration(
    session.prescription.plannedDurationMin,
    session.prescription.plannedDurationMax,
  );
  return (
    <Flex
      as="article"
      justify="space-between"
      align="center"
      gap="3"
      py="2"
      borderBottomWidth="1px"
      borderColor="border"
      wrap="wrap"
    >
      <Stack gap="0.5" minW="0" flex="1">
        <Text fontSize="sm" fontWeight="semibold">
          {dateLabel(session.scheduledDate)} ·{" "}
          {session.prescription.title || (rest ? "Rest day" : "Workout")}
        </Text>
        <Text fontSize="xs" color="fg.muted">
          {rest
            ? "Recovery / no workout"
            : [
                period === "flexible" ? null : period.toUpperCase(),
                planned ?? "Duration unspecified",
                session.prescription.optional ? "Optional" : null,
              ]
                .filter(Boolean)
                .join(" · ")}
        </Text>
      </Stack>
      <Flex gap="2" align="center" wrap="wrap">
        <Link asChild variant="underline" fontSize="sm" colorPalette="teal">
          <RouterLink
            to={`/schedule?${new URLSearchParams({
              date: session.scheduledDate,
              session: session.id,
            })}`}
          >
            View
          </RouterLink>
        </Link>
      </Flex>
    </Flex>
  );
};
