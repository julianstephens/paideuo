import { ComponentAdherence } from "../analysis/ComponentAdherence";
import {
  MeasurementEvidence,
  PeriodComparison,
  TrackBreakdown,
} from "../analysis/AnalysisOverview";
import { WeeklyAerobicMeasurements } from "./WeeklyAerobicMeasurements";
import { Box, Button, Flex, Grid, Heading, Link, Stack, Text, Textarea } from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link as RouterLink, useParams } from "react-router";
import { NumericChange } from "../../components/ComparisonChange";
import { FormField, Notice, PageHeader, Panel } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { useSession } from "../auth/session";
import { observationCategory, observationSeverity } from "../calendar/movement-observations";
import { sessionCalendarUrl } from "../calendar/session-links";
import { DurationComparison } from "../compliance/MetricBars";
import { metricValues, windowLabel } from "../compliance/MetricsCharts";
import { averageRpe } from "../compliance/format";
import { metricLabels, nutritionMetricKeys } from "../compliance/metrics";
import { formatPlannedRpe } from "../prescriptions/format";
import { useCheckInPreferences } from "../recovery/checkInPreferences";
import type { DurationUnit } from "../recovery/recovery";
import type { ReviewNotes, WeeklyReview } from "./reviews";
import { reviewKey, reviewsApi } from "./reviews";

const noteLabels = {
  worked: "What worked",
  didNotWork: "What did not work",
  recoveryObservations: "Recovery observations",
  adjustments: "Planned adjustments",
} satisfies Record<keyof ReviewNotes, string>;
const noteKeys = Object.keys(noteLabels) as (keyof ReviewNotes)[];
const trends = ["sleep", "fatigue", "soreness"] as const;

export const WeeklyReviewPage = () => {
  const { programId, weekId } = useParams();
  const session = useSession();
  if (!programId || !weekId || session.status !== "signed-in") return null;
  return (
    <Review
      key={`${session.ownerId}/${programId}/${weekId}`}
      ownerId={session.ownerId}
      programId={programId}
      weekId={weekId}
    />
  );
};

const Review = ({
  ownerId,
  programId,
  weekId,
}: {
  ownerId: string;
  programId: string;
  weekId: string;
}) => {
  const client = useQueryClient();
  const listKey = reviewKey(ownerId, programId);
  const detailKey = [...listKey, weekId];
  const review = useQuery({
    queryKey: detailKey,
    queryFn: ({ signal }) => reviewsApi.get(programId, weekId, signal),
    retry: false,
  });
  const preferences = useCheckInPreferences(ownerId);
  const [draft, setDraft] = useState<ReviewNotes | null>(null);
  const save = useMutation({
    mutationFn: (notes: ReviewNotes) => reviewsApi.save(programId, weekId, notes),
    onSuccess: (result) => {
      client.setQueryData(detailKey, result);
      void client.invalidateQueries({ queryKey: listKey, exact: true });
      setDraft(null);
    },
  });
  const data = review.data;
  const notes = draft ?? data?.notes;

  return (
    <Stack gap="4">
      <PageHeader
        title={
          data?.periodKind === "cycle" || weekId.startsWith("v2-cycle:")
            ? "Cycle review"
            : "Weekly review"
        }
      />
      <Flex gap="3" wrap="wrap">
        <Link asChild variant="underline">
          <RouterLink
            to={"/analysis?" + new URLSearchParams({ view: "reviews", program: programId })}
          >
            Back to Analysis
          </RouterLink>
        </Link>
        <Link asChild variant="underline">
          <RouterLink to={`/programs/${programId}`}>
            {data?.programName ?? "Back to program"}
          </RouterLink>
        </Link>
        {data?.editorAvailable && (
          <Link asChild variant="underline">
            <RouterLink to={`/programs/${programId}/blocks/${data.blockId}`}>
              Open block editor
            </RouterLink>
          </Link>
        )}
      </Flex>
      {!data &&
        (review.isError ? (
          <Stack align="start">
            <Notice role="alert">{errorMessage(review.error, "Unable to load the review.")}</Notice>
            <Button size="sm" variant="outline" onClick={() => void review.refetch()}>
              Retry
            </Button>
          </Stack>
        ) : (
          <Notice role="status">Loading review…</Notice>
        ))}
      {data && notes && (
        <>
          <Stack gap="1">
            <Heading as="h2" size="lg">
              {data.blockLabel} · {data.label}
            </Heading>
            {data.window && <Text color="fg.muted">{windowLabel(data.window)}</Text>}
          </Stack>
          {data.total.compliance.unresolved > 0 && (
            <Notice>
              {data.total.compliance.unresolved} past workout(s) remain unresolved, including
              optional work. Review the source sessions below to log, skip or reschedule. You can
              still save notes.
            </Notice>
          )}
          {preferences.data ? (
            <ReviewMetrics review={data} unit={preferences.data.durationUnit} />
          ) : preferences.isError ? (
            <Stack align="start">
              <Notice role="alert">Unable to load metric preferences.</Notice>
              <Button size="sm" variant="outline" onClick={() => void preferences.refetch()}>
                Retry preferences
              </Button>
            </Stack>
          ) : (
            <Notice role="status">Loading metric preferences…</Notice>
          )}
          {review.data.movementObservations.length > 0 && (
            <Panel as="section">
              <Heading as="h2" size="md">
                Movement observations
              </Heading>
              <Stack gap="2">
                {review.data.movementObservations.map((observation) => (
                  <Box key={`${observation.sessionId}-${observation.componentKey}`}>
                    <Text fontWeight="medium">{observation.componentName}</Text>
                    <Text fontSize="sm">
                      {observationCategory(observation.category)}
                      {": "}
                      {observationSeverity(observation.category, observation.severity)}
                    </Text>
                    {observation.context && (
                      <Text fontSize="sm">Context: {observation.context}</Text>
                    )}
                    {observation.notes && (
                      <Text whiteSpace="pre-wrap" fontSize="sm">
                        {observation.notes}
                      </Text>
                    )}
                    <Link asChild variant="underline" fontSize="sm">
                      <RouterLink
                        to={sessionCalendarUrl(observation.sessionDate, observation.sessionId)}
                      >
                        Source session · {observation.sessionDate}
                      </RouterLink>
                    </Link>
                  </Box>
                ))}
              </Stack>
            </Panel>
          )}
          {!data.trainingAvailable && (
            <Notice>
              Original training attribution is unavailable. Saved review notes remain accessible.
            </Notice>
          )}
          {data.periodKind === "cycle" && preferences.data && data.trainingAvailable && (
            <PeriodComparison
              periods={[{ ...data.total, id: data.weekId, label: data.label, window: data.window }]}
              unit={preferences.data.durationUnit}
            />
          )}
          {data.protectedRestDays != null && (
            <Text color="fg.muted" fontSize="sm">
              {data.protectedRestDays} authored protected rest days · recovery outcomes assessed
              separately.
            </Text>
          )}
          {data.trackEvidence && preferences.data && (
            <TrackBreakdown evidence={data.trackEvidence} unit={preferences.data.durationUnit} />
          )}
          {data.trainingAvailable && (
            <ComponentAdherence evidence={data.total.componentAdherence} />
          )}
          {data.trainingAvailable && <MeasurementEvidence evidence={data.analysis} />}
          <GppProgression review={data} unit={preferences.data?.durationUnit ?? "hours"} />
          <Panel as="section">
            <Heading as="h2" size="md">
              Review notes
            </Heading>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                save.mutate(notes);
              }}
            >
              <Stack gap="4" align="stretch">
                {noteKeys.map((key) => (
                  <FormField key={key}>
                    <label htmlFor={`review-${key}`}>{noteLabels[key]}</label>
                    <Textarea
                      id={`review-${key}`}
                      value={notes[key]}
                      maxLength={10000}
                      rows={3}
                      disabled={save.isPending}
                      onChange={({ target }) => {
                        if (save.isSuccess || save.isError) save.reset();
                        setDraft({ ...notes, [key]: target.value });
                      }}
                    />
                  </FormField>
                ))}
                {save.isError && (
                  <Notice role="alert">
                    {errorMessage(save.error, "Unable to save the review. Try again.")}
                  </Notice>
                )}
                {save.isSuccess && <Notice role="status">Review saved.</Notice>}
                <Button type="submit" alignSelf="start" loading={save.isPending}>
                  Save review
                </Button>
              </Stack>
            </form>
          </Panel>
        </>
      )}
    </Stack>
  );
};

const missing = "Missing";

const GppProgression = ({ review, unit }: { review: WeeklyReview; unit: DurationUnit }) => {
  const { progression, dataCoverage, total } = review;
  const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
  const convertedDuration = (minutes: number | null) =>
    minutes === null ? null : unit === "hours" ? minutes / 60 : minutes;
  const durationValue = (minutes: number) => number.format(convertedDuration(minutes)!);
  const unitLabel = unit === "hours" ? "hr" : "min";
  const duration = (minutes: number | null) =>
    minutes === null ? missing : `${durationValue(minutes)} ${unitLabel}`;
  const plannedDuration = (modality: string) => {
    const min = progression.plannedAerobicByModality[modality] ?? null;
    const max = progression.plannedAerobicMaxByModality[modality] ?? null;
    if (max == null || min === max) return duration(min);
    return min == null ? `≤${duration(max)}` : `${durationValue(min)}–${duration(max)}`;
  };
  const modalities = new Set([
    ...Object.keys(progression.plannedAerobicByModality),
    ...Object.keys(progression.plannedAerobicMaxByModality),
    ...Object.keys(progression.aerobicByModality),
  ]);
  const rpe = (value: WeeklyReview["progression"]["frontSquat"][number]["plannedRpe"]) =>
    (typeof value === "number"
      ? formatPlannedRpe(value)
      : formatPlannedRpe(value?.min, value?.max)) ?? missing;

  return (
    <Stack as="section" aria-label="GPP planned outcomes and recorded outcomes" gap="3">
      <Heading as="h2" size="md">
        GPP progression and compliance
      </Heading>
      {review.aerobicMeasurements && (
        <WeeklyAerobicMeasurements review={review.aerobicMeasurements} />
      )}
      <Grid gap="3" templateColumns={{ base: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" }}>
        <Panel as="article">
          <Heading as="h3" size="sm">
            Training duration
          </Heading>
          <DurationComparison total={total.compliance} unit={unit} />
        </Panel>
        <Panel as="article">
          <Heading as="h3" size="sm">
            Aerobic minutes by modality
          </Heading>
          {modalities.size ? (
            <Stack gap="2" mt="3">
              {[...modalities].map((modality) => (
                <Grid key={modality} templateColumns="1fr 1fr" gap="3">
                  <Stack gap="1">
                    <Text fontSize="sm" textTransform="capitalize">
                      {modality} planned
                    </Text>
                    <Text fontWeight="semibold">{plannedDuration(modality)}</Text>
                  </Stack>
                  <Stack gap="1">
                    <Text fontSize="sm" textTransform="capitalize">
                      {modality} actual
                    </Text>
                    <Text fontWeight="semibold">
                      {progression.aerobicCoverage.specified > 0
                        ? duration(progression.aerobicByModality[modality] ?? null)
                        : "No completed outcomes"}
                    </Text>
                  </Stack>
                </Grid>
              ))}
            </Stack>
          ) : (
            <Text mt="3" color="fg.muted">
              {missing}
            </Text>
          )}
          <Text mt="2" fontSize="xs" color="fg.muted">
            {progression.aerobicCoverage.planned} planned aerobic components
            {" · "}
            {progression.aerobicCoverage.specified > 0
              ? `${progression.aerobicCoverage.measured}/${progression.aerobicCoverage.specified} measured in completed sessions`
              : "No completed aerobic components"}
          </Text>
        </Panel>
        <Panel as="article">
          <Heading as="h3" size="sm">
            Jogging bout progression
          </Heading>
          {progression.jogging.length ? (
            <Stack gap="2" mt="3">
              {progression.jogging.map((item) => (
                <NumericChange
                  key={`${item.sessionId}-${item.title}`}
                  label={`${item.title} · ${item.status}`}
                  first={convertedDuration(item.plannedBoutMin)}
                  second={convertedDuration(item.actualBoutMin)}
                  unit={unitLabel}
                />
              ))}
            </Stack>
          ) : (
            <Text mt="3" color="fg.muted">
              {missing}
            </Text>
          )}
        </Panel>
        <Panel as="article">
          <Heading as="h3" size="sm">
            Front-squat working load / reps / RPE
          </Heading>
          {progression.frontSquat.length ? (
            <Stack gap="3" mt="3">
              {progression.frontSquat.map((item) => (
                <Grid key={`${item.sessionId}-${item.title}`} templateColumns="1fr 1fr" gap="3">
                  <Stack gap="1">
                    <Text fontSize="sm">Planned</Text>
                    <Text fontWeight="semibold">
                      {item.plannedLoad
                        ? `${item.plannedLoad.value} ${item.plannedLoad.unit}`
                        : missing}{" "}
                      · {item.plannedSets ?? missing} × {item.plannedReps ?? missing} ·{" "}
                      {rpe(item.plannedRpe)}
                    </Text>
                  </Stack>
                  <Stack gap="1">
                    <Text fontSize="sm">Actual</Text>
                    <Text fontWeight="semibold">
                      {item.actualLoad
                        ? `${item.actualLoad.value} ${item.actualLoad.unit}`
                        : missing}{" "}
                      · {item.actualSets ?? missing} × {item.actualReps ?? missing} ·{" "}
                      {item.actualRpe == null ? missing : `${item.actualRpe} RPE`}
                    </Text>
                  </Stack>
                </Grid>
              ))}
            </Stack>
          ) : (
            <Text mt="3" color="fg.muted">
              {missing}
            </Text>
          )}
        </Panel>
        <Panel as="article">
          <Heading as="h3" size="sm">
            Circuit rounds
          </Heading>
          {progression.circuits.length ? (
            <Stack gap="2" mt="3">
              {progression.circuits.map((item) => (
                <NumericChange
                  key={`${item.sessionId}-${item.title}`}
                  label={`${item.title} · ${item.status}`}
                  first={item.plannedRounds}
                  second={item.actualRounds}
                  unit="rounds"
                />
              ))}
            </Stack>
          ) : (
            <Text mt="3" color="fg.muted">
              {missing}
            </Text>
          )}
        </Panel>
        <Panel as="article">
          <Heading as="h3" size="sm">
            Data coverage
          </Heading>
          <Text mt="3" fontSize="sm">
            {dataCoverage.scheduledSessions > 0
              ? `${dataCoverage.completedSessions}/${dataCoverage.scheduledSessions} required sessions completed`
              : "No required sessions in this period."}
          </Text>
          <Text fontSize="sm">
            {dataCoverage.recoveryDays} recovery check-in entries in this period
          </Text>
          <Text fontSize="xs" color="fg.muted">
            Recorded outcomes only; no fitness prediction.
          </Text>
        </Panel>
      </Grid>
      {progression.sourceSessions.length > 0 && (
        <Stack as="section" gap="2">
          <Heading as="h3" size="sm">
            Source sessions
          </Heading>
          <Flex wrap="wrap" gap="3">
            {progression.sourceSessions.map((item) => (
              <Link key={item.id} asChild variant="underline" fontSize="sm">
                <RouterLink to={sessionCalendarUrl(item.date, item.id)}>
                  {item.title} · {item.date} · {item.status}
                </RouterLink>
              </Link>
            ))}
          </Flex>
        </Stack>
      )}
    </Stack>
  );
};

const ReviewMetrics = ({ review, unit }: { review: WeeklyReview; unit: DurationUnit }) => {
  const { total, days, trainingAvailable } = review;
  const sections = [
    {
      label: "Planned and actual sessions",
      values: [
        { label: "Planned", display: String(total.compliance.scheduled) },
        ...metricValues("completion", total, unit),
      ],
    },
    { label: metricLabels.duration, values: metricValues("duration", total, unit) },
    { label: metricLabels.load, values: metricValues("load", total, unit) },
    {
      label: "Average session RPE",
      values: [
        {
          label: "Recorded RPE",
          display: total.averageRpe === null ? "No measurement" : averageRpe(total.averageRpe),
          coverage: `${total.measuredRpe}/${total.compliance.completed} completions measured`,
        },
      ],
    },
  ];
  const nutritionCount = Object.values(total.nutrition).reduce((sum, value) => sum + value, 0);
  const nutritionValues = nutritionMetricKeys.flatMap((metric) =>
    metricValues(metric, total, unit)
      .filter(({ value }) => value !== null)
      .map(({ display, coverage }) => ({ label: metricLabels[metric], display, coverage })),
  );
  return (
    <Stack gap="4">
      <Grid
        as="section"
        aria-label="Training period metrics"
        gap="3"
        templateColumns={{ base: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" }}
      >
        {sections.map(({ label, values }) => (
          <Panel key={label} as="article">
            <Heading as="h3" size="md">
              {label}
            </Heading>
            {trainingAvailable ? (
              <ReviewValues values={values} />
            ) : (
              <Text color="fg.muted">Training data unavailable</Text>
            )}
          </Panel>
        ))}
      </Grid>
      <Grid
        as="section"
        aria-label="Recovery and nutrition"
        gap="3"
        templateColumns={{ base: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" }}
      >
        {trends.map((metric) => (
          <Panel key={metric} as="article">
            <Heading as="h3" size="md">
              {metricLabels[metric]} trend
            </Heading>
            {days.length > 0 ? (
              <>
                <Text fontSize="sm" color="fg.muted">
                  {metricValues(metric, total, unit)[0].coverage} out of {days.length}
                </Text>
                <ReviewValues
                  values={days.map((day) => ({
                    label: day.window ? windowLabel(day.window) : day.id,
                    display: metricValues(metric, day, unit)[0].display,
                  }))}
                />
              </>
            ) : (
              <Text color="fg.muted">Check-in dates unavailable</Text>
            )}
          </Panel>
        ))}
        <Panel as="article">
          <Heading as="h3" size="md">
            {metricLabels.nutrition}
          </Heading>
          {days.length > 0 ? (
            <>
              <Text fontSize="sm" color="fg.muted">
                {nutritionCount} of {days.length} days recorded
              </Text>
              <ReviewValues values={metricValues("nutrition", total, unit)} />
            </>
          ) : (
            <Text color="fg.muted">Check-in dates unavailable</Text>
          )}
        </Panel>
        {nutritionValues.length > 0 && (
          <Panel as="article">
            <Heading as="h3" size="md">
              Nutrition log
            </Heading>
            <ReviewValues values={nutritionValues} />
          </Panel>
        )}
      </Grid>
    </Stack>
  );
};

const ReviewValues = ({
  values,
}: {
  values: { label: string; display: string; coverage?: string }[];
}) => (
  <Stack as="dl" gap="2">
    {values.map(({ label, display, coverage }) => (
      <Grid key={label} gapX="2" templateColumns="minmax(0, 1fr) fit-content(55%)" fontSize="sm">
        <Text as="dt">{label}</Text>
        <Text as="dd" fontWeight="semibold" textAlign="end">
          {display}
        </Text>
        {coverage && (
          <Text as="dd" gridColumn="1 / -1" color="fg.muted">
            {coverage}
          </Text>
        )}
      </Grid>
    ))}
  </Stack>
);
