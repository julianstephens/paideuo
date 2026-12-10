import {
  Badge, Box, Button, Flex, Grid, Heading, Link, Progress, Stack, Text,
} from "@chakra-ui/react";
import { useQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "react-router";
import { Notice, PageHeader, Panel } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { getAnnualPlan } from "../annual-plan/annualPlan";
import { useSession } from "../auth/session";
import { addDays, dateKey, formatDate, localToday, monday } from "../calendar/dates";
import { calendarKey, schedulingApi } from "../calendar/scheduling";
import type { CalendarSession } from "../calendar/scheduling";
import { blockEditorPath, programKeys, programsApi } from "../programs/programs";
import { reviewKey, reviewsApi } from "../reviews/reviews";
import { planningDecisions, selectCurrentBlock, summarizeWeek } from "./overview";

const dateLabel = (date: string) =>
  formatDate(new Date(date + "T00:00:00Z"), { weekday: "short", month: "short", day: "numeric" });

const hours = (minutes: number) =>
  new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(minutes / 60) + " h";

const Status = ({ children, color = "gray" }: {
  children: string; color?: "gray" | "teal" | "orange" | "green" | "blue";
}) => <Badge colorPalette={color} variant="subtle">{children}</Badge>;

const Metric = ({ label, value, detail }: {
  label: string; value: string; detail: string;
}) => (
  <Panel as="section" gap="1" minH="8rem">
    <Text fontSize="xs" fontWeight="bold" letterSpacing="wide" color="fg.muted">
      {label.toUpperCase()}
    </Text>
    <Heading as="h2" size="2xl" fontWeight="bold" color="teal.fg">
      {value}
    </Heading>
    <Text color="fg.muted" fontSize="sm">{detail}</Text>
  </Panel>
);

const Action = ({ href, children, primary = false }: {
  href: string; children: string; primary?: boolean;
}) => (
  <Button asChild size="sm" colorPalette={primary ? "teal" : "gray"}
    variant={primary ? "solid" : "outline"}>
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
  const historyStart = dateKey(addDays(thisMonday, -7));
  const end = dateKey(addDays(thisMonday, 6));
  const through = dateKey(addDays(thisMonday, 13));
  const year = localToday().getUTCFullYear();

  const programs = useQuery({
    queryKey: programKeys.list(ownerId),
    queryFn: ({ signal }) => programsApi.list(signal),
    retry: false,
  });
  const active = programs.data?.find(p => p.status === "active" && p.scheduled) ??
    programs.data?.find(p => p.status === "active");
  const activeId = active?.id ?? "";

  const annual = useQuery({
    queryKey: [...programKeys.owner(ownerId), "annual-plan", year],
    queryFn: ({ signal }) => getAnnualPlan(year, false, signal),
    enabled: !!activeId,
    retry: false,
  });
  const calendar = useQuery({
    queryKey: [...calendarKey(ownerId), "overview", historyStart, through],
    queryFn: ({ signal }) => schedulingApi.calendar(historyStart, through, signal),
    retry: false,
  });
  const program = useQuery({
    queryKey: programKeys.detail(ownerId, activeId),
    queryFn: ({ signal }) => programsApi.get(activeId, signal),
    enabled: !!activeId,
    retry: false,
  });
  const reviews = useQuery({
    queryKey: reviewKey(ownerId, activeId),
    queryFn: ({ signal }) => reviewsApi.list(activeId, signal),
    enabled: !!activeId,
    retry: false,
  });

  const block = selectCurrentBlock(
    programs.data ?? [], annual.data?.programs ?? [], today,
  );
  const weeklySessions = (calendar.data?.sessions ?? []).filter(
    session => start <= session.scheduledDate && session.scheduledDate <= end,
  );
  const nextSessions = (calendar.data?.sessions ?? [])
    .filter(s => s.scheduledDate >= today)
    .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) ||
      a.prescription.title.localeCompare(b.prescription.title))
    .slice(0, 5);
  const stats = summarizeWeek(weeklySessions, start, end, today);
  const decisions = planningDecisions(
    calendar.data?.sessions ?? [],
    reviews.data ?? [], today, activeId || null,
    program.data?.pendingScheduleChanges ?? false,
  );
  const weekHref = block
    ? blockEditorPath(block.programId, block.blockId) +
      (block.weekId ? "?" + new URLSearchParams({ week: block.weekId }) : "")
    : "/programs";
  const busy = programs.isPending || calendar.isPending;
  const missing = programs.isError || calendar.isError;
  const programUrl = activeId ? `/programs/${encodeURIComponent(activeId)}` : "/programs";

  return (
    <Stack gap={{ base: "4", md: "6" }}>
      <PageHeader title="Planning overview" action={
        <Action href="/programs" primary>Manage programs</Action>
      } />
      <Text color="fg.muted" mt="-3">
        {dateLabel(today)} · Week of {dateLabel(start)} – {dateLabel(end)}
      </Text>
      {busy && <Notice role="status">Loading your training plan and schedule…</Notice>}
      {programs.isError && (
        <Panel align="start" gap="3">
          <Notice role="alert">{errorMessage(programs.error, "Unable to load programs.")}</Notice>
          <Button size="sm" onClick={() => void programs.refetch()}>Retry programs</Button>
        </Panel>
      )}
      {calendar.isError && (
        <Panel align="start" gap="3">
          <Notice role="alert">{errorMessage(calendar.error, "Unable to load scheduled workouts.")}</Notice>
          <Button size="sm" onClick={() => void calendar.refetch()}>Retry schedule</Button>
        </Panel>
      )}
      {!missing && !busy && !active && (
        <Panel gap="3" align="start">
          <Heading as="h2" size="lg">No active training program</Heading>
          <Text color="fg.muted">
            Create or activate a program to connect your training blocks with upcoming sessions.
            Your calendar remains accessible even without an active program.
          </Text>
          <Flex gap="2" wrap="wrap">
            <Action href="/programs" primary>Open programs</Action>
            <Action href="/annual-plan">View annual plan</Action>
          </Flex>
        </Panel>
      )}

      {calendar.data && (
        <Grid templateColumns={{ base: "1fr", sm: "repeat(2, minmax(0, 1fr))",
          xl: "repeat(4, minmax(0, 1fr))" }} gap="3">
          <Metric label="Required sessions" value={`${stats.completed} / ${stats.required}`}
            detail={`${stats.upcoming} upcoming · ${stats.overdue} overdue · ${stats.skipped} skipped`} />
          <Metric label="Resolved adherence"
            value={stats.resolvedAdherence === null
              ? "—" : `${Math.round(stats.resolvedAdherence * 100)}%`}
            detail="Completed ÷ resolved required sessions (excludes upcoming)" />
          <Metric label="Planned training"
            value={stats.specifiedDurations ? hours(stats.plannedMinutes) : "—"}
            detail={stats.plannedWorkouts === 0 ? "No workouts scheduled"
              : `Duration specified for ${stats.specifiedDurations} of ${stats.plannedWorkouts} workouts`} />
          <Metric label="Rest days" value={String(stats.restDays)}
            detail="Explicitly scheduled recovery days" />
        </Grid>
      )}

      <Grid templateColumns={{ base: "1fr", lg: "minmax(0, 1.7fr) minmax(0, 1fr)" }}
        gap="4" alignItems="start">
        <Stack gap="4">
          <Panel as="section" gap="4">
            <Flex justify="space-between" align="center" wrap="wrap" gap="2">
              <Heading as="h2" size="lg">Current training block</Heading>
              {block && <Status color="teal">Active</Status>}
            </Flex>
            {annual.isPending && activeId && <Notice role="status">Finding current block…</Notice>}
            {annual.isError && (
              <Notice role="alert">{errorMessage(annual.error, "Unable to load the annual plan.")}</Notice>
            )}
            {block ? (
              <Stack gap="3">
                <Text fontSize="xs" fontWeight="semibold" color="teal.fg">
                  {block.programName}
                </Text>
                <Heading as="h3" size="xl">{block.blockName}</Heading>
                <Text color="fg.muted">{block.objective || "No block objective specified."}</Text>
                <Text fontSize="sm" color="fg.muted">
                  {dateLabel(block.start)} – {dateLabel(block.end)}
                </Text>
                {block.weekPosition !== null && block.totalWeeks > 0 && (
                  <Stack gap="1.5">
                    <Text fontSize="sm">
                      Week {block.weekPosition} of {block.totalWeeks}
                      {block.weekLabel ? ` · ${block.weekLabel}` : ""}
                    </Text>
                    <Progress.Root value={Math.min(100, 100 * block.weekPosition / block.totalWeeks)}
                      size="sm" colorPalette="teal" aria-label="Block week progress">
                      <Progress.Track><Progress.Range /></Progress.Track>
                    </Progress.Root>
                  </Stack>
                )}
                <Flex gap="2" wrap="wrap">
                  <Action href={weekHref} primary>{block.weekId ? "Open current week" : "Open block editor"}</Action>
                  <Action href={programUrl}>Open program</Action>
                </Flex>
              </Stack>
            ) : !annual.isPending && !annual.isError && (
              <Stack gap="2">
                <Text color="fg.muted">
                  {active
                    ? "No currently dated block was found for this active program."
                    : "Activate and schedule a program to show its current block here."}
                </Text>
                <Flex gap="2" wrap="wrap">
                  <Action href={programUrl}>Open program</Action>
                  <Action href="/annual-plan">Annual plan</Action>
                </Flex>
              </Stack>
            )}
          </Panel>

          <Panel as="section" gap="3">
            <Flex justify="space-between" align="center" gap="3" wrap="wrap">
              <Heading as="h2" size="lg">Upcoming sessions</Heading>
              <Action href={`/schedule?view=week&date=${start}`}>Open schedule</Action>
            </Flex>
            {calendar.data && nextSessions.length === 0 && (
              <Text color="fg.muted">No upcoming sessions scheduled in the next two weeks.</Text>
            )}
            {nextSessions.map(s => <SessionRow key={s.id} session={s} />)}
          </Panel>
        </Stack>

        <Stack gap="4">
          <Panel as="section" gap="3">
            <Flex justify="space-between" align="center" gap="3">
              <Heading as="h2" size="lg">Needs attention</Heading>
              {decisions.length > 0 && <Status color="orange">{String(decisions.length)}</Status>}
            </Flex>
            {program.isError && (
              <Notice role="alert">Program schedule revisions could not be checked.</Notice>
            )}
            {reviews.isError && (
              <Notice role="alert">Pending weekly reviews could not be checked.</Notice>
            )}
            {(program.isPending || reviews.isPending) && activeId && (
              <Notice role="status">Checking program changes and reviews…</Notice>
            )}
            {decisions.length === 0 && !missing && !program.isPending && !reviews.isPending && (
              <Text color="fg.muted">
                No overdue required sessions or pending program reviews found in the available data.
              </Text>
            )}
            {decisions.slice(0, 6).map(decision => (
              <Link key={decision.key} asChild colorPalette="teal" variant="plain">
                <RouterLink to={decision.to}>
                  <Box py="2" borderBottomWidth="1px" borderColor="border" w="full">
                    <Text fontWeight="semibold">{decision.title}</Text>
                    <Text color="fg.muted" fontSize="sm">{decision.detail}</Text>
                    <Text color="fg.muted" fontSize="xs">{dateLabel(decision.date)}</Text>
                  </Box>
                </RouterLink>
              </Link>
            ))}
            {decisions.length > 6 && (
              <Text fontSize="sm" color="fg.muted">
                Showing 6 of {decisions.length} decisions in this view.
              </Text>
            )}
          </Panel>
          <Panel as="section" gap="3">
            <Heading as="h2" size="lg">Planning actions</Heading>
            <Flex gap="2" wrap="wrap">
              <Action href="/schedule" primary>Adjust schedule</Action>
              <Action href="/analysis">Review analysis</Action>
              <Action href={programUrl}>Edit program</Action>
              <Action href="/annual-plan">Annual plan</Action>
            </Flex>
          </Panel>
        </Stack>
      </Grid>
    </Stack>
  );
};

const SessionRow = ({ session }: { session: CalendarSession }) => {
  const rest = session.status === "rest" || session.prescription.sessionType === "rest";
  return (
    <Flex as="article" justify="space-between" align="center" gap="3" py="2"
      borderBottomWidth="1px" borderColor="border" wrap="wrap">
      <Stack gap="1" minW="0">
        <Text fontWeight="semibold">{session.prescription.title || (rest ? "Rest day" : "Workout")}</Text>
        <Text fontSize="sm" color="fg.muted">
          {dateLabel(session.scheduledDate)}
          {session.prescription.plannedDurationMin != null
            ? ` · ${session.prescription.plannedDurationMin} min planned` : ""}
        </Text>
      </Stack>
      <Flex gap="2" align="center" wrap="wrap">
        <Status color={rest ? "blue" : session.status === "completed"
          ? "green" : session.status === "skipped" ? "orange" : "gray"}>
          {rest ? "Rest" : session.status}
        </Status>
        <Link asChild variant="underline" fontSize="sm" colorPalette="teal">
          <RouterLink to={`/schedule?${new URLSearchParams({
            date: session.scheduledDate, session: session.id,
          })}`}>View</RouterLink>
        </Link>
      </Flex>
    </Flex>
  );
};
