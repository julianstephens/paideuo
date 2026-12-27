import { routeRead } from "../../lib/api/routeRead";
import {
  Box,
  Flex,
  Heading,
  Link,
  Button,
  Input,
  NativeSelect,
  Stack,
  Tabs,
  Text,
  chakra,
} from "@chakra-ui/react";
import { useState } from "react";
import { ExerciseLoadHistory } from "../templates/ExerciseLibrary";
import { exercisesApi, exercisesKey } from "../prescriptions/exercises";
import { useQuery } from "@tanstack/react-query";
import { Link as RouterLink, useSearchParams } from "react-router";
import { Disclosure, FormField, Notice } from "../../components/ui";
import { apiRequest, errorMessage } from "../../lib/api/request";
import { useSession } from "../auth/session";
import { addDays, dateKey, formatDate, localToday, monday, parseDate } from "../calendar/dates";
import { programKeys, programsApi } from "../programs/programs";
import { RecoveryResults } from "../recovery/RecoveryResults";
import { useCheckInPreferences } from "../recovery/checkInPreferences";
import { workspacePath } from "../programs/structuralWorkspaceModel";
import { displayProgramStatus } from "../programs/workspace";
import { SavedReviews } from "../reviews/SavedReviews";
import { analysisPeriodParams, analysisSectionSearch } from "../analysis/periodFilters";
import {
  AnalysisOverview,
  MeasurementEvidence,
  exportAnalysisReport,
} from "../analysis/AnalysisOverview";
import { weeklyReviewUrl } from "../reviews/reviews";
import { sessionTypes } from "../templates/templates";
import { BlockComparison } from "./BlockComparison";
import { MetricPreferences } from "./MetricPreferences";
import { MetricsCharts } from "./MetricsCharts";
import { FilterFields, FilterSelect, MetricsFilters } from "./MetricsFilters";
import { TrainingLoad } from "./TrainingLoad";
import type { MetricsReport } from "./metrics";
import { metricKeys, metricLabels, metricsKey } from "./metrics";

const FilterDetails = chakra("details", {
  base: { borderBottomWidth: "1px", pb: "2" },
});

const views = {
  weekly: "Weekly",
  block: "Block",
  program: "Program",
  custom: "Custom range",
  compare: "Compare blocks",
  load: "Training load",
  recovery: "Recovery & nutrition",
  settings: "Settings",
  exercises: "Exercises",
  reviews: "Weekly reviews",
} as const;

const periods = ["weekly", "block", "program", "custom"] as const;
const sections = {
  overview: "Overview",
  compare: views.compare,
  load: views.load,
  recovery: views.recovery,
  settings: views.settings,
  exercises: views.exercises,
  reviews: views.reviews,
} as const;

export const AnalysisPage = () => {
  const session = useSession();
  return session.status === "signed-in" ? (
    <Metrics key={session.ownerId} ownerId={session.ownerId} />
  ) : null;
};

const Metrics = ({ ownerId }: { ownerId: string }) => {
  const [params, setParams] = useSearchParams();
  const programs = useQuery({
    queryKey: programKeys.list(ownerId),
    ...routeRead(() => programsApi.list()),
  });
  const preferences = useCheckInPreferences(ownerId);
  const scheduled = programs.data?.filter(({ scheduled }) => scheduled) ?? [];
  const executable = programs.data?.filter((p) => p.scheduled || p.nativeRuntime) ?? [];
  const analysisPrograms = executable.map((p) => ({ ...p, status: displayProgramStatus(p) }));
  const requestedProgram = params.get("program");
  const tab = params.get("tab") ?? "";
  const requested = params.get("view") ?? tab;
  const defaultBlock = !requested && analysisPrograms.some((p) => p.status === "active");
  const requestedView =
    requested === "compliance"
      ? "program"
      : requested === "check-in"
        ? "recovery"
        : Object.hasOwn(views, requested)
          ? (requested as keyof typeof views)
          : defaultBlock
            ? "block"
            : "weekly";
  const savedPeriod = periods.find((period) => period === params.get("period"));
  const dashboard = periods.some((period) => period === requestedView);
  const recovery = requestedView === "recovery";
  const rangeView = dashboard || recovery;
  const view = recovery ? (savedPeriod ?? "weekly") : requestedView;
  const requiresProgram = view === "block" || view === "program";
  const dated = view === "weekly" || view === "custom";
  const availablePrograms = dated
    ? (programs.data?.filter((p) => p.scheduled || p.nativeRuntime) ?? [])
    : rangeView
      ? analysisPrograms
      : requestedView === "reviews"
        ? executable
        : scheduled;
  const selectedProgram = availablePrograms.find(({ id }) => id === requestedProgram);
  const program =
    selectedProgram ??
    (dated
      ? undefined
      : (availablePrograms.find((p) => p.status === "active") ?? availablePrograms[0]));
  const programFilter = dated ? (selectedProgram?.id ?? null) : program?.id;
  const needsPrograms = view !== "settings";
  const currentWeek = monday(localToday());
  const requestedWeek = parseDate(params.get("week") ?? params.get("date"));
  const reportWeek = requestedWeek ? monday(requestedWeek) : currentWeek;
  const start = params.get("start") ?? dateKey(reportWeek);
  const end = params.get("end") ?? dateKey(addDays(reportWeek, 6));
  const block = params.get("block") ?? "";
  const first = parseDate(start);
  const last = parseDate(end);
  const dateError =
    view === "custom" &&
    (!first || !last || +last - +first < 0 || +last - +first >= 366 * 86_400_000);
  const loadFilter = sessionTypes.find((type) => type === params.get("sessionType")) ?? "all";
  const focus =
    dashboard && ["strength", "aerobic"].includes(params.get("focus") ?? "")
      ? params.get("focus")
      : null;
  const rangeFilters = [
    "focus",
    "program",
    "week",
    "date",
    "block",
    "start",
    "end",
    ...(dashboard ? ["metric"] : ["trend"]),
  ];
  const selected =
    metricKeys.find(
      (key) => key === params.get("metric") && !preferences.data?.hiddenCharts.includes(key),
    ) ?? null;

  const updateParams = (changes: Record<string, string | null>) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      for (const [key, value] of Object.entries(changes)) {
        if (value === null) next.delete(key);
        else next.set(key, value);
      }
      return next;
    });

  const filters = new URLSearchParams({ view, ...(dashboard ? { analysis: "true" } : {}) });
  if (programFilter) filters.set("program", programFilter);
  if (focus) filters.set("focus", focus);
  if (view === "weekly") filters.set("start", dateKey(reportWeek));
  if (view === "custom") {
    filters.set("start", start);
    filters.set("end", end);
  }
  if (view === "block" && block) filters.set("block", block);
  const report = useQuery<MetricsReport>({
    queryKey: [...metricsKey(ownerId), view, filters.get("program"), filters.toString()],
    placeholderData: (previous, previousQuery) =>
      view === "block" &&
      previousQuery?.queryKey[2] === view &&
      previousQuery.queryKey[3] === filters.get("program")
        ? previous
        : undefined,
    ...routeRead(() => apiRequest<MetricsReport>(`/api/paideuo/v1/metrics?${filters}`)),
    enabled:
      rangeView &&
      // Default period and explicit program selection require the catalog.
      // Do not start a provisional all-program weekly report, then replace it.
      (programs.isSuccess ||
        (!!requested && dated && !requestedProgram) ||
        (programs.isError && !requestedProgram && dated)) &&
      (!requiresProgram || !!program) &&
      !dateError,
    retry: false,
  });

  const hasFilters = (keys: string[]) => keys.some((key) => params.has(key));
  const resetFilters = (keys: string[]) =>
    updateParams(Object.fromEntries(keys.map((key) => [key, null])));

  const programPicker = (
    <FilterSelect
      label="Program"
      value={programFilter || "all"}
      disabled={!dated && !program}
      onChange={(value) => updateParams({ program: value === "all" ? null : value, block: null })}
    >
      {dated && <option value="all">All programs and one-off sessions</option>}
      {!dated && !program && (
        <option value="all">
          {programs.isPending ? "Loading programs…" : "No scheduled programs"}
        </option>
      )}
      {dated && programFilter && !selectedProgram && (
        <option value={programFilter}>
          {programs.isPending ? "Loading program…" : "Selected program"}
        </option>
      )}
      {availablePrograms.map(({ id, name }) => (
        <option key={id} value={id}>
          {name}
        </option>
      ))}
    </FilterSelect>
  );

  const currentSection = dashboard ? "overview" : requestedView;
  const mainSections = ["overview", "reviews", "exercises"];
  const sectionSearch = (value: string) =>
    analysisSectionSearch(params, value, rangeView ? view : savedPeriod);
  return (
    <Stack gap="3" minW="0">
      <Stack gap="1">
        <Heading as="h1" size="2xl">
          Analysis
        </Heading>
        <Text color="fg.muted" fontSize="sm">
          Compare prescribed training with actual work, then use the evidence to revise your plan.
        </Text>
      </Stack>
      <Tabs.Root value={currentSection} variant="line" lazyMount unmountOnExit>
        <Flex align="center" gap="2" wrap="wrap" justify="space-between">
          <Tabs.List aria-label="Analysis views" flexWrap="wrap">
            {Object.entries(sections)
              .filter(([key]) => mainSections.includes(key) || currentSection === key)
              .map(([key, label]) => (
                <Tabs.Trigger key={key} value={key} asChild>
                  {/* The URL is the source of truth, including when a secondary
                      view was selected outside the tab widget. */}
                  <RouterLink
                    to={{ search: sectionSearch(key).toString() }}
                    onKeyDown={(event) => {
                      if (event.key === " ") {
                        event.preventDefault();
                        event.currentTarget.click();
                      }
                    }}
                  >
                    {label}
                  </RouterLink>
                </Tabs.Trigger>
              ))}
          </Tabs.List>
          <NativeSelect.Root size="sm" w={{ base: "full", sm: "12rem" }}>
            <NativeSelect.Field
              aria-label="Additional analysis views"
              value={mainSections.includes(currentSection) ? "" : currentSection}
              onChange={(e) => {
                if (e.target.value) setParams(sectionSearch(e.target.value));
              }}
            >
              <option value="">More analysis views</option>
              {Object.entries(sections)
                .filter(([key]) => !mainSections.includes(key))
                .map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
        </Flex>
        <Tabs.Content value="reviews">
          <Stack gap="3">
            {programs.isPending && <Notice role="status">Loading programs…</Notice>}
            {programs.isSuccess && !executable.length && <Notice>No scheduled programs.</Notice>}
            {executable.length > 0 && (
              <>
                {programPicker}
                {program && (
                  <>
                    <Link asChild variant="underline" alignSelf="start">
                      <RouterLink
                        to={
                          program.nativeRuntime
                            ? workspacePath(program.id, { view: "reviews" })
                            : "/analysis?" +
                              new URLSearchParams({ view: "block", program: program.id })
                        }
                      >
                        {program.nativeRuntime
                          ? "Open period reviews"
                          : "Open block analysis to review a week"}
                      </RouterLink>
                    </Link>
                    {program.nativeRuntime ? (
                      <Disclosure label="Earlier weekly review history">
                        <SavedReviews ownerId={ownerId} programId={program.id} />
                      </Disclosure>
                    ) : (
                      <SavedReviews ownerId={ownerId} programId={program.id} />
                    )}
                  </>
                )}
              </>
            )}
          </Stack>
        </Tabs.Content>
        <Tabs.Content value="exercises">
          <ExerciseAnalysis ownerId={ownerId} />
        </Tabs.Content>
        {needsPrograms && programs.isError && (
          <Stack align="start" mt="4">
            <Notice role="alert">{errorMessage(programs.error, "Unable to load programs.")}</Notice>
            <Button size="sm" onClick={() => void programs.refetch()}>
              Retry
            </Button>
          </Stack>
        )}
        {rangeView && (
          <Tabs.Content value={dashboard ? "overview" : "recovery"}>
            <Stack gap="3">
              {dashboard && (
                <Flex
                  gap="2"
                  align="center"
                  wrap="wrap"
                  role="group"
                  aria-label="Analysis shortcuts"
                >
                  <Button
                    size="sm"
                    borderRadius="full"
                    colorPalette="teal"
                    variant={view === "block" && !block ? "subtle" : "outline"}
                    aria-pressed={view === "block" && !block}
                    disabled={!analysisPrograms.length}
                    onClick={() =>
                      updateParams(
                        analysisPeriodParams(
                          "current",
                          analysisPrograms,
                          requestedProgram,
                          localToday(),
                        ),
                      )
                    }
                  >
                    {(
                      selectedProgram ??
                      analysisPrograms.find((p) => p.status === "active") ??
                      analysisPrograms[0]
                    )?.nativeRuntime
                      ? "Current cycle"
                      : "Current block"}
                  </Button>
                  <Button
                    size="sm"
                    borderRadius="full"
                    colorPalette="teal"
                    variant={
                      view === "custom" &&
                      start === dateKey(addDays(currentWeek, -35)) &&
                      end === dateKey(localToday())
                        ? "subtle"
                        : "outline"
                    }
                    aria-pressed={
                      view === "custom" &&
                      start === dateKey(addDays(currentWeek, -35)) &&
                      end === dateKey(localToday())
                    }
                    onClick={() =>
                      updateParams(
                        analysisPeriodParams(
                          "recent",
                          analysisPrograms,
                          requestedProgram,
                          localToday(),
                        ),
                      )
                    }
                  >
                    Last 6 weeks
                  </Button>
                  {(["strength", "aerobic"] as const).map((value) => (
                    <Button
                      key={value}
                      size="sm"
                      borderRadius="full"
                      colorPalette="teal"
                      variant={focus === value ? "subtle" : "outline"}
                      aria-pressed={focus === value}
                      onClick={() => updateParams({ focus: focus === value ? null : value, view })}
                    >
                      {value === "strength" ? "Strength" : "Aerobic"}
                    </Button>
                  ))}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={
                      !report.data ||
                      report.isPlaceholderData ||
                      report.isFetching ||
                      report.isError ||
                      dateError
                    }
                    onClick={() => report.data && exportAnalysisReport(report.data)}
                  >
                    Export report
                  </Button>
                </Flex>
              )}
              <FilterDetails
                key={dashboard ? "overview" : "recovery"}
                open={dashboard ? undefined : true}
              >
                <Box as="summary" cursor="pointer" color="fg.muted" fontSize="sm" py="1">
                  Period & program filters
                  {report.data?.window && !report.isPlaceholderData
                    ? " · " + report.data.window.start + " – " + report.data.window.end
                    : ""}
                </Box>
                <MetricsFilters
                  onReset={() => resetFilters(rangeFilters)}
                  resetDisabled={!hasFilters(rangeFilters)}
                >
                  <FilterFields>
                    <FilterSelect
                      label="Period"
                      value={view}
                      onChange={(value) =>
                        updateParams(dashboard ? { view: value, tab: null } : { period: value })
                      }
                    >
                      {periods.map((period) => (
                        <option key={period} value={period}>
                          {views[period]}
                        </option>
                      ))}
                    </FilterSelect>
                    {programPicker}
                    {view === "weekly" && (
                      <FormField as="div" flex="1 1 12rem" minW="0" maxW="sm">
                        <label htmlFor="metrics-week">Date within week</label>
                        <Input
                          id="metrics-week"
                          type="date"
                          min="0001-01-01"
                          max="9999-12-31"
                          value={dateKey(requestedWeek ?? currentWeek)}
                          onChange={({ target }) =>
                            updateParams({ week: target.value || null, date: null })
                          }
                        />
                      </FormField>
                    )}
                    {view === "block" && (
                      <FilterSelect
                        label="Block"
                        disabled={!report.data?.blocks.length}
                        value={
                          (report.isPlaceholderData && block ? block : report.data?.blockId) ?? ""
                        }
                        onChange={(value) => updateParams({ block: value })}
                      >
                        {!report.data?.blocks.length && (
                          <option value="">
                            {report.isLoading ? "Loading blocks…" : "No blocks available"}
                          </option>
                        )}
                        {report.data?.blocks.map(({ id, label }) => (
                          <option key={id} value={id}>
                            {label}
                          </option>
                        ))}
                      </FilterSelect>
                    )}
                    {view === "custom" &&
                      (
                        [
                          ["start", start],
                          ["end", end],
                        ] as const
                      ).map(([key, value]) => (
                        <FormField as="div" key={key} flex="1 1 12rem" minW="0" maxW="sm">
                          <label htmlFor={`metrics-${key}`}>
                            {key === "start" ? "Start date" : "End date"}
                          </label>
                          <Input
                            id={`metrics-${key}`}
                            type="date"
                            min="0001-01-01"
                            max="9999-12-31"
                            value={value}
                            onChange={({ target }) => updateParams({ [key]: target.value })}
                          />
                        </FormField>
                      ))}
                    {dashboard && (
                      <FilterSelect
                        label="Metric"
                        value={selected ?? ""}
                        disabled={!preferences.data}
                        onChange={(value) => updateParams({ metric: value || null })}
                      >
                        <option value="">All visible metrics</option>
                        {metricKeys
                          .filter((key) => !preferences.data?.hiddenCharts.includes(key))
                          .map((key) => (
                            <option key={key} value={key}>
                              {metricLabels[key]}
                            </option>
                          ))}
                      </FilterSelect>
                    )}
                  </FilterFields>
                  {view === "weekly" && (
                    <Text color="fg.muted" fontSize="sm">
                      Week of {formatDate(reportWeek, { dateStyle: "medium" })}
                    </Text>
                  )}
                  {recovery && programFilter && (
                    <Text color="fg.muted" fontSize="sm">
                      Check-ins are personal records for the selected dates. The program filters
                      training totals and sets which nutrition targets to use.
                    </Text>
                  )}
                  {dateError && (
                    <Notice role="alert">Choose valid dates spanning at most 366 days.</Notice>
                  )}
                </MetricsFilters>
              </FilterDetails>
              {((requiresProgram && programs.isPending) ||
                report.isLoading ||
                report.isPlaceholderData ||
                (dashboard && preferences.isPending)) && (
                <Notice role="status">Loading metrics…</Notice>
              )}
              {requiresProgram && programs.isSuccess && !program && (
                <Notice>Schedule a program to see this report.</Notice>
              )}
              {report.isError && (
                <Stack align="start">
                  <Notice role="alert">
                    {errorMessage(report.error, "Unable to load metrics.")}
                  </Notice>
                  <Button size="sm" onClick={() => void report.refetch()}>
                    Retry
                  </Button>
                </Stack>
              )}
              {dashboard && preferences.isError && !preferences.data && (
                <Stack align="start">
                  <Notice role="alert">Unable to load metric preferences.</Notice>
                  <Button size="sm" onClick={() => void preferences.refetch()}>
                    Retry preferences
                  </Button>
                </Stack>
              )}
              {dashboard &&
                report.data &&
                !report.isPlaceholderData &&
                preferences.data &&
                !dateError && (
                  <>
                    <AnalysisOverview
                      report={report.data}
                      unit={preferences.data.durationUnit}
                      programId={program?.id}
                      nativeProgram={program?.nativeRuntime === true}
                    />
                    <Disclosure
                      key={selected ?? "all"}
                      label="Detailed metrics and trends"
                      defaultOpen={!!selected}
                    >
                      <MetricsCharts
                        report={report.data}
                        preferences={preferences.data}
                        reviewUrl={
                          view === "block" && program
                            ? (weekId) =>
                                program.nativeRuntime
                                  ? workspacePath(program.id, {
                                      view: "reviews",
                                      cycle: report.data?.periods.find(
                                        (p) => p.reviewId === weekId || p.id === weekId,
                                      )?.id,
                                    })
                                  : weeklyReviewUrl(program.id, weekId)
                            : undefined
                        }
                        weekly={view === "weekly"}
                        selected={selected}
                      />
                    </Disclosure>
                    <Disclosure label="Required measurement evidence">
                      <MeasurementEvidence evidence={report.data.analysis} />
                    </Disclosure>
                  </>
                )}
              {recovery && report.data && !report.isPlaceholderData && !dateError && (
                <RecoveryResults
                  ownerId={ownerId}
                  report={report.data}
                  weekly={view === "weekly"}
                  trend={params.get("trend")}
                  updateParams={updateParams}
                />
              )}
            </Stack>
          </Tabs.Content>
        )}
        <Tabs.Content value="compare">
          {programs.isPending && <Notice role="status">Loading programs…</Notice>}
          {programs.isSuccess && (
            <BlockComparison
              ownerId={ownerId}
              params={params}
              programs={programs.data}
              updateParams={updateParams}
              unit={preferences.data?.durationUnit ?? "hours"}
            />
          )}
        </Tabs.Content>
        <Tabs.Content value="load">
          <Stack gap="4">
            <MetricsFilters
              onReset={() => resetFilters(["program", "block", "sessionType"])}
              resetDisabled={!hasFilters(["program", "block", "sessionType"])}
            >
              <FilterFields>
                {programPicker}
                <FilterSelect
                  label="Session type"
                  value={loadFilter}
                  disabled={!program}
                  onChange={(value) =>
                    updateParams({ sessionType: value === "all" ? null : value })
                  }
                >
                  <option value="all">All session types</option>
                  {sessionTypes.map((type) => (
                    <option key={type} value={type}>
                      {type.charAt(0).toUpperCase() + type.slice(1)}
                    </option>
                  ))}
                </FilterSelect>
              </FilterFields>
            </MetricsFilters>
            {program && (
              <TrainingLoad ownerId={ownerId} programId={program.id} filter={loadFilter} />
            )}
            {programs.isPending && <Notice role="status">Loading programs…</Notice>}
            {programs.isSuccess && !program && (
              <Notice>Schedule a program to explore training load.</Notice>
            )}
          </Stack>
        </Tabs.Content>
        <Tabs.Content value="settings">
          <MetricPreferences ownerId={ownerId} />
        </Tabs.Content>
      </Tabs.Root>
    </Stack>
  );
};

const ExerciseAnalysis = ({ ownerId }: { ownerId: string }) => {
  const [id, setId] = useState("");
  const exercises = useQuery({
    queryKey: exercisesKey(ownerId),
    ...routeRead(() => exercisesApi.list()),
  });
  return (
    <Stack gap="3">
      <FormField>
        Exercise
        <NativeSelect.Root>
          <NativeSelect.Field value={id} onChange={(event) => setId(event.target.value)}>
            <option value="">Choose an exercise</option>
            {exercises.data?.map((exercise) => (
              <option key={exercise.id} value={exercise.id}>
                {exercise.name} · {exercise.id}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      </FormField>
      {exercises.isPending && <Notice>Loading exercises…</Notice>}
      {exercises.isError && (
        <Notice role="alert">{errorMessage(exercises.error, "Unable to load exercises.")}</Notice>
      )}
      {id && <ExerciseLoadHistory key={id} ownerId={ownerId} exerciseId={id} />}
    </Stack>
  );
};
