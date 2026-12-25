import { Badge, Box, Button, Flex, Grid, Heading, Link, Stack, Text } from "@chakra-ui/react";
import { Link as RouterLink } from "react-router";
import { Disclosure, Notice, Panel } from "../../components/ui";
import { sessionCalendarUrl } from "../calendar/session-links";
import { weeklyReviewUrl } from "../reviews/reviews";
import { workspacePath } from "../programs/structuralWorkspaceModel";
import { blockEditorPath } from "../programs/programs";
import type {
  AnalysisCounts,
  AnalysisEvidence,
  MetricsReport,
  MetricsPeriod,
  TrackEvidence,
} from "../compliance/metrics";
import type { DurationUnit } from "../recovery/recovery";

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const percent = (value: number | null) =>
  value === null ? "Not available" : number.format(value * 100) + "%";
const duration = (value: number | null, unit: DurationUnit) =>
  value === null
    ? "Not measured"
    : number.format(unit === "hours" ? value / 60 : value) + (unit === "hours" ? " h" : " min");
const coverage = (counts: AnalysisCounts) =>
  counts.eligible ? percent(counts.recorded / counts.eligible) : "No eligible requirements";

export const exportAnalysisReport = (report: MetricsReport) => {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "paideuo-analysis.json";
  anchor.click();
  URL.revokeObjectURL(url);
};

const panelTitle = {
  fontSize: "xs",
  fontWeight: "bold",
  textTransform: "uppercase",
  color: "fg.muted",
} as const;

const PlannedActualChart = ({ report, unit }: { report: MetricsReport; unit: DurationUnit }) => {
  const rows = report.periods.map((period, index) => ({
    label: period.label || (period.window ? period.window.start.slice(5) : "Period " + (index + 1)),
    planned: period.compliance.plannedMinutes,
    actual: period.compliance.actualMinutes,
  }));
  const max = Math.max(1, ...rows.flatMap((row) => [row.planned ?? 0, row.actual ?? 0]));
  const bar = (value: number | null, color: string) =>
    value === null ? (
      <Box
        w="42%"
        h="1"
        borderTopWidth="1px"
        borderStyle="dashed"
        borderColor="fg.muted"
        title="Not measured"
      />
    ) : (
      <Box
        w="42%"
        maxW="36px"
        h={Math.max(value === 0 ? 1 : 0, (value / max) * 140) + "px"}
        bg={color}
        borderTopRadius="sm"
        title={duration(value, unit)}
      />
    );
  return (
    <Panel as="section" p="3" gap="2" minH="16rem" aria-label="Planned versus completed duration">
      <Heading as="h2" {...panelTitle}>
        Planned vs completed {unit === "hours" ? "hours" : "minutes"}
      </Heading>
      {rows.some((row) => row.planned !== null || row.actual !== null) ? (
        <>
          <Box overflowX="auto" flex="1">
            <Flex
              gap="3"
              align="end"
              minW={Math.max(220, rows.length * 48) + "px"}
              aria-hidden="true"
              pt="3"
            >
              {rows.map((row, index) => (
                <Stack key={index} flex="1" minW="0" gap="2" align="center">
                  <Flex align="end" justify="center" gap="1.5" h="140px" w="full">
                    {bar(row.planned, "bg.muted")}
                    {bar(row.actual, "teal.solid")}
                  </Flex>
                  <Text fontSize="xs" color="fg.muted" truncate maxW="full">
                    {row.label}
                  </Text>
                </Stack>
              ))}
            </Flex>
          </Box>
          <Flex gap="4" wrap="wrap" fontSize="xs" color="fg.muted">
            <Flex align="center" gap="1">
              <Box bg="bg.muted" boxSize="2.5" borderRadius="sm" />
              Planned
            </Flex>
            <Flex align="center" gap="1">
              <Box bg="teal.solid" boxSize="2.5" borderRadius="sm" />
              Completed
            </Flex>
            <Text>Dashed: not measured</Text>
          </Flex>
          <Disclosure label="Detailed values">
            <Stack gap="2">
              {rows.map((row, index) => (
                <Grid key={index} templateColumns="minmax(0, 1fr) 1fr 1fr" gap="2" fontSize="sm">
                  <Text>{row.label}</Text>
                  <Text>Planned: {duration(row.planned, unit)}</Text>
                  <Text>Completed: {duration(row.actual, unit)}</Text>
                </Grid>
              ))}
            </Stack>
          </Disclosure>
        </>
      ) : (
        <Notice>No duration measurements in this period.</Notice>
      )}
    </Panel>
  );
};

const CategoryAdherence = ({ evidence }: { evidence?: AnalysisEvidence }) => {
  const groups = evidence?.adherenceGroups ?? [];
  const priority = ["strength", "aerobic intervals", "aerobic", "mobility"];
  const ordered = [...groups].sort(
    (a, b) =>
      (priority.indexOf(a.name) < 0 ? 99 : priority.indexOf(a.name)) -
        (priority.indexOf(b.name) < 0 ? 99 : priority.indexOf(b.name)) ||
      a.name.localeCompare(b.name),
  );
  return (
    <Panel as="section" p="3" gap="3" minH="16rem">
      <Heading as="h2" {...panelTitle}>
        Adherence by component category
      </Heading>
      {ordered.length ? (
        <Stack flex="1" gap="3">
          {ordered.map((group) => (
            <Stack key={group.name} gap="1">
              <Grid
                templateColumns="minmax(0, 1fr) minmax(48px, 1fr) auto"
                alignItems="center"
                gap="2"
              >
                <Text fontSize="sm" textTransform="capitalize">
                  {group.name}
                </Text>
                <Box h="2" bg="bg.muted" borderRadius="full" overflow="hidden" aria-hidden="true">
                  {group.adherence !== null && (
                    <Box
                      bg="teal.solid"
                      h="full"
                      w={group.adherence * 100 + "%"}
                      borderRadius="full"
                    />
                  )}
                </Box>
                <Text fontSize="xs" minW="3rem" textAlign="end">
                  {group.adherence === null ? "Not due" : percent(group.adherence)}
                </Text>
              </Grid>
              <Text fontSize="xs" color="fg.muted">
                {group.completed} of {group.due} required workouts due or resolved
              </Text>
            </Stack>
          ))}
          {evidence && evidence.restDays > 0 && (
            <Flex justify="space-between" gap="2">
              <Text fontSize="sm">Recovery days</Text>
              <Text fontSize="sm">{evidence.restDays} scheduled</Text>
            </Flex>
          )}
        </Stack>
      ) : (
        <Notice>No categorized required workouts in this scope.</Notice>
      )}
      <Disclosure label="How adherence is calculated">
        <Text fontSize="xs" color="fg.muted">
          Workout adherence grouped by prescribed components; mixed workouts can appear in multiple
          categories. Rest is not scored.
        </Text>
      </Disclosure>
    </Panel>
  );
};

export const AnalysisOverview = ({
  report,
  unit,
  programId,
  nativeProgram = false,
}: {
  report: MetricsReport;
  unit: DurationUnit;
  programId?: string;
  nativeProgram?: boolean;
}) => {
  const { total, analysis } = report;
  const cards = [
    {
      label: "Compliance",
      value: percent(total.compliance.adherence),
      detail: "Required workouts due or resolved",
      color: "teal.fg",
    },
    {
      label: "Total volume",
      value:
        analysis?.strengthVolumeKg == null
          ? "Not measured"
          : number.format(analysis.strengthVolumeKg) + " kg",
      detail: analysis
        ? analysis.measuredSets + " measured sets · load × reps"
        : "Evidence unavailable",
      color: "fg",
    },
    {
      label: "Session RPE",
      value: total.averageRpe == null ? "Not measured" : number.format(total.averageRpe),
      detail: total.measuredRpe + " measured sessions",
      color: "blue.fg",
    },
    {
      label: "Aerobic time",
      value: duration(total.compliance.aerobicMinutes, unit),
      detail: "Recorded in selected period",
      color: "orange.fg",
    },
  ];
  return (
    <Stack gap="3">
      {report.analysisFocus && (
        <Text fontSize="xs" color="fg.muted">
          Showing whole workouts containing required {report.analysisFocus} components;
          mixed-session duration and RPE are not split.
        </Text>
      )}
      <Grid
        templateColumns={{ base: "repeat(2, minmax(0, 1fr))", lg: "repeat(4, minmax(0, 1fr))" }}
        gap="3"
      >
        {cards.map((card) => (
          <Panel key={card.label} p="3" gap="1" minH="6.5rem">
            <Text {...panelTitle}>{card.label}</Text>
            <Heading as="h2" size="xl" color={card.color} fontWeight="bold">
              {card.value}
            </Heading>
            <Text fontSize="xs" color="fg.muted">
              {card.detail}
            </Text>
          </Panel>
        ))}
      </Grid>
      <Grid
        templateColumns={{ base: "minmax(0, 1fr)", lg: "minmax(0, 1.75fr) minmax(0, 1fr)" }}
        gap="4"
        alignItems="stretch"
      >
        <PlannedActualChart report={report} unit={unit} />
        <CategoryAdherence evidence={analysis} />
      </Grid>
      <Panel as="section" p="4" gap="3">
        <Heading as="h2" size="xs" textTransform="uppercase" color="teal.fg">
          {nativeProgram ? "Insights for next cycle" : "Insights for next week"}
        </Heading>
        {analysis?.adherenceGroups
          ?.filter((g) => g.due > 0)
          .map((group) => (
            <Grid
              key={group.name}
              templateColumns={{ base: "1fr", md: "minmax(0, 1fr) minmax(0, 1.4fr)" }}
              borderBottomWidth="1px"
              pb="2"
              gap="2"
            >
              <Text fontSize="sm" fontWeight="medium" textTransform="capitalize">
                {group.name}
              </Text>
              <Text fontSize="sm" color={group.completed < group.due ? "orange.fg" : "teal.fg"}>
                {group.completed} of {group.due} required workouts completed
                {group.completed < group.due
                  ? " · review unresolved or skipped work before adjusting"
                  : " · review recorded outcomes before progressing"}
              </Text>
            </Grid>
          ))}
        {total.compliance.unresolved > 0 && (
          <Text fontSize="sm">{total.compliance.unresolved} past workouts remain unresolved.</Text>
        )}
        {analysis && analysis.counts.missing > 0 && (
          <Text fontSize="sm">
            {analysis.counts.missing} known required measurements are missing; review source
            records.
          </Text>
        )}
        {analysis && analysis.counts.indeterminate > 0 && (
          <Text fontSize="sm">
            {analysis.counts.indeterminate} components have unknown cue eligibility.
          </Text>
        )}
        <Text fontSize="xs" color="fg.muted">
          Use evidence and review notes to decide adjustments; completion alone does not establish
          readiness to progress.
        </Text>
        <Flex gap="2" wrap="wrap">
          {programId && !nativeProgram && report.blockId && (
            <Button asChild size="sm" colorPalette="teal">
              <RouterLink to={blockEditorPath(programId, report.blockId)}>Adjust block</RouterLink>
            </Button>
          )}
          <Button asChild size="sm" variant="outline">
            <RouterLink
              to={
                "/schedule" +
                (report.window
                  ? "?" + new URLSearchParams({ date: report.window.start, view: "week" })
                  : "")
              }
            >
              Review schedule
            </RouterLink>
          </Button>
          {programId && (
            <Button asChild size="sm" variant="outline">
              <RouterLink
                to={"/analysis?" + new URLSearchParams({ view: "reviews", program: programId })}
              >
                {nativeProgram ? "Cycle reviews" : "Weekly reviews"}
              </RouterLink>
            </Button>
          )}
        </Flex>
      </Panel>
      {report.periods.some((period) => period.reviewId) && (
        <Disclosure
          label={nativeProgram ? "Cycle comparison and reviews" : "Period comparison and reviews"}
        >
          <PeriodComparison
            periods={report.periods}
            programId={programId}
            unit={unit}
            nativeProgram={nativeProgram}
          />
        </Disclosure>
      )}
      {report.protectedRestDays != null && (
        <Text color="fg.muted" fontSize="sm">
          {report.protectedRestDays} authored protected rest days · not scored as workout adherence.
        </Text>
      )}
      {report.trackEvidence && <TrackBreakdown evidence={report.trackEvidence} unit={unit} />}
    </Stack>
  );
};

export const MeasurementEvidence = ({ evidence }: { evidence?: AnalysisEvidence }) => {
  if (!evidence)
    return <Notice>Required measurement evidence is unavailable for this report.</Notice>;
  const { counts, groups, rows } = evidence;
  return (
    <Panel as="section" gap="3">
      <Heading as="h2" size="md">
        Required measurement coverage
      </Heading>
      <Text fontSize="xl" fontWeight="semibold">
        {coverage(counts)}
      </Text>
      <Text>
        {counts.recorded} recorded · {counts.missing} missing · {counts.unavailable} acknowledged
        unavailable · {counts.indeterminate} components with unknown eligibility
      </Text>
      <Text fontSize="sm" color="fg.muted">
        Coverage counts recorded outcomes over known eligible requirements; unavailable outcomes
        stay in the denominator. Unknown and unreached opportunities are excluded. This is not
        workout adherence.
      </Text>
      <Text fontSize="sm">
        {evidence.restDays} scheduled rest dates · {evidence.completed} completed workouts. Missing
        HR is not inferred from missing timing or required measurement coverage; unsynced
        device-only records are not included.
      </Text>
      {groups.length > 0 && (
        <Stack gap="2">
          <Heading as="h3" size="sm">
            Coverage by component classification
          </Heading>
          {groups.map((group) => (
            <Box key={group.name}>
              <Flex justify="space-between" gap="2">
                <Text textTransform="capitalize">{group.name}</Text>
                <Text>{coverage(group)}</Text>
              </Flex>
              {group.eligible > 0 && (
                <Flex h="2" bg="bg.muted" borderRadius="full" overflow="hidden" aria-hidden="true">
                  <Box bg="teal.solid" w={(100 * group.recorded) / group.eligible + "%"} />
                  <Box bg="orange.solid" w={(100 * group.missing) / group.eligible + "%"} />
                  <Box bg="gray.500" w={(100 * group.unavailable) / group.eligible + "%"} />
                </Flex>
              )}
              <Text fontSize="xs" color="fg.muted">
                {group.recorded} recorded / {group.eligible} eligible · {group.missing} missing ·{" "}
                {group.unavailable} unavailable · {group.indeterminate} unknown components
              </Text>
            </Box>
          ))}
          <Text fontSize="xs" color="fg.muted">
            Teal: recorded · orange: missing · gray: unavailable
          </Text>
        </Stack>
      )}
      {!rows.length && <Notice>No completed workout records in this scope.</Notice>}
      {rows.length > 0 && (
        <Disclosure label={"Workout evidence (" + rows.length + ")"}>
          <Stack gap="3">
            {rows.map((row) => (
              <Box key={row.id} borderTopWidth="1px" pt="3">
                <Flex justify="space-between" align="center" wrap="wrap">
                  <Link asChild variant="underline">
                    <RouterLink to={sessionCalendarUrl(row.date, row.id)}>
                      {row.title} · {row.date}
                    </RouterLink>
                  </Link>
                  <Badge variant="surface">{row.completeness.state}</Badge>
                </Flex>
                <Text fontSize="xs" color="fg.muted">
                  {row.hasTiming ? "Timing recorded" : "No workout timer recorded"} · Open source
                  workout for heart-rate recording and component results.
                </Text>
                {row.completeness.outcomes.map((outcome) => (
                  <Text key={JSON.stringify(outcome.measurement)} fontSize="sm">
                    {outcome.component} · {outcome.measurement.scope} {outcome.measurement.field}
                    {outcome.measurement.scope === "cue"
                      ? " · " + outcome.measurement.cueKey
                      : ""}:{" "}
                    {outcome.state}
                    {outcome.reason ? " — " + outcome.reason : ""}
                  </Text>
                ))}
                {row.notReached.map((outcome) => (
                  <Text key={JSON.stringify(outcome.measurement)} fontSize="sm">
                    {outcome.component} ·{" "}
                    {outcome.measurement.scope === "cue" ? outcome.measurement.cueKey : ""} ·{" "}
                    {outcome.measurement.field}: not reached
                  </Text>
                ))}
                {row.completeness.indeterminate.map((item) => (
                  <Text key={item.componentKey} fontSize="sm">
                    {item.component}: unknown eligibility — {item.reason}
                  </Text>
                ))}
                {row.completeness.counts.missing > 0 && (
                  <Link asChild variant="underline" fontSize="sm">
                    <RouterLink to={sessionCalendarUrl(row.date, row.id, true)}>
                      Review incomplete record
                    </RouterLink>
                  </Link>
                )}
              </Box>
            ))}
          </Stack>
        </Disclosure>
      )}
    </Panel>
  );
};

export const PeriodComparison = ({
  periods,
  programId,
  unit,
  nativeProgram = false,
}: {
  periods: MetricsPeriod[];
  nativeProgram?: boolean;
  programId?: string;
  unit: DurationUnit;
}) => (
  <Panel as="section" p="4" gap="3">
    <Heading as="h2" size="md">
      Cycle comparison
    </Heading>
    <Text fontSize="sm" color="fg.muted">
      Totals and averages per calendar day include rest days. Actuals are recorded totals, not
      estimates of missing work.
    </Text>
    {periods.map((period) => {
      const n = period.normalization;
      if (!n) return null;
      return (
        <Stack key={period.id} borderBottomWidth="1px" pb="3" gap="1">
          <Flex justify="space-between" wrap="wrap">
            <Heading as="h3" size="sm">
              {period.label} · {n.calendarDays ?? "Unknown"} days
            </Heading>
            {programId && period.reviewId && (
              <Link asChild variant="underline">
                <RouterLink
                  to={
                    nativeProgram
                      ? workspacePath(programId, { view: "reviews", cycle: period.id })
                      : weeklyReviewUrl(programId, period.reviewId)
                  }
                >
                  Open cycle review
                </RouterLink>
              </Link>
            )}
          </Flex>
          <Text fontSize="sm">
            Planned: {duration(period.compliance.plannedMinutes, unit)} ·{" "}
            {duration(n.plannedMinutesPerDay, unit)}/day
          </Text>
          <Text fontSize="sm">
            Completed: {duration(period.compliance.actualMinutes, unit)} ·{" "}
            {duration(n.actualMinutesPerDay, unit)}/day
          </Text>
          <Text fontSize="sm" color="fg.muted">
            Session load: {period.load == null ? "Not measured" : number.format(period.load)} ·{" "}
            {n.sessionLoadPerDay == null ? "Not measured" : number.format(n.sessionLoadPerDay)}/day
          </Text>
          <Text fontSize="xs" color="fg.muted">
            {period.compliance.measuredCompletions} of {period.compliance.completed} completed
            workouts have measured duration
          </Text>
        </Stack>
      );
    })}
  </Panel>
);
export const TrackBreakdown = ({
  evidence,
  unit,
}: {
  evidence: TrackEvidence;
  unit: DurationUnit;
}) => {
  const max = Math.max(1, ...evidence.tracks.map((track) => track.timedActiveMs ?? 0));
  return (
    <Grid templateColumns={{ base: "minmax(0,1fr)", lg: "minmax(0,1.75fr) minmax(0,1fr)" }} gap="3">
      <Panel as="section" p="3" gap="3" aria-label="Contribution workload">
        <Heading as="h2" size="md">
          Contribution workload
        </Heading>
        <Text fontSize="xs" color="fg.muted">
          Recorded active time attributed to each contributing track.
        </Text>
        {evidence.tracks.map((track) => (
          <Stack key={track.trackKey} gap="1" borderBottomWidth="1px" pb="2">
            <Grid templateColumns="minmax(0,1fr) minmax(0,1fr) auto" alignItems="center" gap="2">
              <Text fontSize="sm" fontWeight="medium">
                {track.name}
              </Text>
              <Box bg="bg.inset" h="2" borderRadius="full" overflow="hidden" aria-hidden="true">
                {track.timedActiveMs !== null && (
                  <Box
                    bg="teal.solid"
                    w={(track.timedActiveMs / max) * 100 + "%"}
                    h="full"
                    borderRadius="full"
                  />
                )}
              </Box>
              <Text fontSize="xs" textAlign="end">
                {duration(track.timedActiveMs == null ? null : track.timedActiveMs / 60000, unit)}
              </Text>
            </Grid>
            <Text fontSize="xs" color="fg.muted">
              {track.contributions} contributions · {track.recordedComponents} recorded components
            </Text>
            <Disclosure label="Source workouts">
              {track.sources.map((source) => (
                <Link key={source.sessionId} asChild variant="underline" display="block">
                  <RouterLink to={sessionCalendarUrl(source.date, source.sessionId)}>
                    {source.date}
                  </RouterLink>
                </Link>
              ))}
            </Disclosure>
          </Stack>
        ))}
        {!evidence.tracks.length && <Notice>No contributing tracks in this scope.</Notice>}
        <Text fontSize="sm">
          Unattributed active time:{" "}
          {duration(
            evidence.unattributedActiveMs == null ? null : evidence.unattributedActiveMs / 60000,
            unit,
          )}
        </Text>
      </Panel>
      <Panel as="section" p="3" gap="2">
        <Heading as="h2" size="md">
          Attribution safeguards
        </Heading>
        <Text fontSize="sm">Workload counted once</Text>
        <Text fontSize="xs" color="fg.muted">
          Shared session duration and load are never divided by planned proportions.
        </Text>
        <Text fontSize="sm">Track provenance retained</Text>
        <Text fontSize="xs" color="fg.muted">
          Only recorded active timer sections are attributed. Open source workouts for evidence.
        </Text>
        <Text fontSize="sm">Measurement coverage</Text>
        <Text fontSize="xs" color="fg.muted">
          {evidence.measuredSessions} workouts with active timer totals; {evidence.unknownSessions}{" "}
          without. Missing measurements are not zero.
        </Text>
      </Panel>
    </Grid>
  );
};
