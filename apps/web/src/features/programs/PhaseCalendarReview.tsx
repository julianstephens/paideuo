import {
  Badge,
  Box,
  Button,
  Dialog,
  Flex,
  Grid,
  Heading,
  Portal,
  Stack,
  Text,
} from "@chakra-ui/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { apiRequest } from "../../lib/api/request";
import { Notice } from "../../components/ui";
import type { PhasePlan } from "./PhaseProgramWorkspace";

type ReviewSession = {
  key: string;
  title: string;
  track: string | null;
  priority: "required" | "optional";
  trainingPeriod?: "am" | "midday" | "pm";
  durationMinutes: number | null;
  durationMaxMinutes?: number | null;
};
type ReviewDay = {
  date: string;
  dayIndex: number;
  kind: "training" | "mixed" | "rest" | "unplanned";
  protectedRest: boolean;
  sessions: ReviewSession[];
};
type ReviewCycle = {
  index: number;
  phaseKey: string;
  phaseName: string;
  ordinal: number;
  startLocalDate: string;
  endLocalDate: string;
  days: ReviewDay[];
};
export type PhaseScheduleReview = {
  kind: "phase_schedule_review";
  programId: string;
  stateHash: string;
  revision: number;
  previewHash: string;
  timezone: string;
  startLocalDate: string;
  endLocalDate: string | null;
  counts: {
    microcycles: number;
    assignments: number;
    days: number;
    unassigned: number;
    protectedRestDays: number;
  };
  cycle: ReviewCycle | null;
  draftSaved: true;
  published: false;
  publicationReady: boolean;
  publicationPreviewHash: string;
  placementPolicy: "fixed_day_independent_v1";
  blockers: { code: string; message: string }[];
};
const localDate = (date: string, weekday = false) =>
  new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    ...(weekday ? { weekday: "short" as const } : {}),
    timeZone: "UTC",
  }).format(new Date(date + "T00:00:00Z"));

export const PhaseCalendarReview = ({
  plan,
  onBack,
  onRefreshDraft,
}: {
  plan: Pick<
    PhasePlan,
    "programId" | "startLocalDate" | "endLocalDate" | "revision" | "stateHash"
  > &
    ({ phases: PhasePlan["phases"] } | { cycleCount: number });
  onBack: () => void;
  onRefreshDraft: () => Promise<unknown>;
}) => {
  const [cycleIndex, setCycleIndex] = useState(1),
    [dayOffset, setDayOffset] = useState(0);
  const cycles =
    "cycleCount" in plan ? plan.cycleCount : plan.phases.reduce((n, p) => n + p.repeatCount, 0);
  const index = Math.min(cycleIndex, Math.max(1, cycles));
  const review = useQuery({
    queryKey: ["phase-schedule-review", plan.programId, plan.revision, plan.stateHash, index],
    retry: false,
    staleTime: 0,
    queryFn: async () => {
      const result = await apiRequest<PhaseScheduleReview>(
        "/api/paideuo/programs/" +
          encodeURIComponent(plan.programId) +
          "/v2/phase-schedule/preview",
        "POST",
        { cycleIndex: index },
      );
      if (
        result.kind !== "phase_schedule_review" ||
        result.programId !== plan.programId ||
        result.revision !== plan.revision ||
        result.stateHash !== plan.stateHash ||
        result.draftSaved !== true ||
        result.published !== false ||
        typeof result.publicationReady !== "boolean" ||
        result.counts.microcycles !== cycles ||
        (cycles ? result.cycle?.index !== index : result.cycle !== null) ||
        !Array.isArray(result.blockers) ||
        result.publicationReady !== (result.blockers.length === 0) ||
        result.placementPolicy !== "fixed_day_independent_v1" ||
        !/^[a-f0-9]{64}$/.test(result.publicationPreviewHash) ||
        !/^[a-f0-9]{64}$/.test(result.previewHash)
      )
        throw Error("The saved draft changed. Return to the builder and refresh.");
      return result;
    },
  });
  const data = review.data,
    cycle = data?.cycle;
  const [confirmOpen, setConfirmOpen] = useState(false),
    [uncertain, setUncertain] = useState(false);
  const [pending, setPending] = useState<{
    expectedPreviewHash: string;
    operationId: string;
    count: number;
  } | null>(null);
  const publication = useMutation({
    retry: false,
    mutationFn: async () => {
      if (!pending) throw Error("No confirmed publication preview.");
      const { count, ...request } = pending;
      const result = await apiRequest<{
        kind: string;
        status: string;
        programId: string;
        publishedCount: number;
        executionEnabled: boolean;
        completionEnabled: boolean;
      }>(
        "/api/paideuo/programs/" +
          encodeURIComponent(plan.programId) +
          "/v2/phase-publication/confirm",
        "POST",
        request,
      );
      if (
        result.kind !== "v2_publication" ||
        result.status !== "published" ||
        result.programId !== plan.programId ||
        result.publishedCount !== count ||
        result.executionEnabled !== false ||
        result.completionEnabled !== false
      )
        throw Error("Publication receipt could not be verified.");
      return result;
    },
    onSuccess: async () => {
      setUncertain(false);
      setConfirmOpen(false);
      await onRefreshDraft();
    },
    onError: () => setUncertain(true),
  });
  const locked = publication.isPending || uncertain;
  const ready =
    !!data?.publicationReady && !review.isFetching && !review.isError && !publication.isSuccess;
  const startPublication = () => {
    if (!data || !ready) return;
    setPending({
      expectedPreviewHash: data.publicationPreviewHash,
      operationId: "phase-publish:" + crypto.randomUUID(),
      count: data.counts.assignments,
    });
    setConfirmOpen(true);
  };
  return (
    <Stack gap="4" minW="0">
      <Flex justify="space-between" align="start" wrap="wrap" gap="2">
        <Stack gap="1">
          <Heading size="lg">Review schedule</Heading>
          <Text color="fg.muted" fontSize="sm">
            {localDate(plan.startLocalDate)}
            {plan.endLocalDate ? " – " + localDate(plan.endLocalDate) : ""} · Generated from the
            saved draft
          </Text>
        </Stack>
        <Button
          size="sm"
          variant="outline"
          disabled={locked || publication.isSuccess}
          loading={review.isFetching}
          onClick={() => void onRefreshDraft().then(() => review.refetch())}
        >
          Refresh preview
        </Button>
      </Flex>
      {review.isError ? (
        <Notice role="alert">
          The saved schedule could not be verified. Refresh the preview or return to the builder.
        </Notice>
      ) : !data ? (
        <Text color="fg.muted" role="status">
          Generating calendar preview…
        </Text>
      ) : (
        <>
          <Grid
            templateColumns={{ base: "repeat(2,minmax(0,1fr))", md: "repeat(4,minmax(0,1fr))" }}
            gap="3"
            p="4"
            borderWidth="1px"
            borderRadius="md"
            bg="bg.panel"
            alignItems="center"
          >
            {[
              { value: data.counts.microcycles, label: "Microcycles" },
              { value: data.counts.assignments, label: "Session assignments" },
              { value: data.counts.days, label: "Calendar days" },
            ].map((item) => (
              <Stack key={item.label} gap="0">
                <Heading size="xl">{item.value}</Heading>
                <Text fontSize="sm" color="fg.muted">
                  {item.label}
                </Text>
              </Stack>
            ))}
            <Box>
              <Badge colorPalette="teal">
                {data.publicationReady ? "Preview ready" : "Draft preview"}
              </Badge>
            </Box>
          </Grid>
          <Grid
            templateColumns={{ base: "minmax(0,1fr)", lg: "minmax(0,2fr) minmax(0,1fr)" }}
            gap="4"
            alignItems="start"
          >
            <Stack borderWidth="1px" borderRadius="md" bg="bg.panel" p="4" gap="3" minW="0">
              {cycle ? (
                <>
                  <Flex gap="2" wrap="wrap" align="start" justify="space-between">
                    <Stack gap="1">
                      <Heading size="md">
                        {cycle.phaseName} · Cycle {cycle.index}
                      </Heading>
                      <Text fontSize="sm" color="fg.muted">
                        {localDate(cycle.startLocalDate)} – {localDate(cycle.endLocalDate)}
                      </Text>
                    </Stack>
                    <Flex gap="1">
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={index <= 1 || review.isFetching}
                        onClick={() => {
                          setCycleIndex(index - 1);
                          setDayOffset(0);
                        }}
                      >
                        Previous cycle
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={index >= cycles || review.isFetching}
                        onClick={() => {
                          setCycleIndex(index + 1);
                          setDayOffset(0);
                        }}
                      >
                        Next cycle
                      </Button>
                    </Flex>
                  </Flex>
                  <Stack gap="0" aria-label="Calendar days">
                    {cycle.days.slice(dayOffset, dayOffset + 14).map((day) => {
                      const assigned = day.sessions.filter((s) => s.track !== null);
                      const minimum = assigned.every((s) => s.durationMinutes !== null)
                        ? assigned.reduce((n, s) => n + (s.durationMinutes ?? 0), 0)
                        : null;
                      const upper = assigned.map((s) =>
                        s.durationMaxMinutes !== undefined
                          ? s.durationMaxMinutes
                          : s.durationMinutes,
                      );
                      const maximum = upper.every((n) => n !== null)
                        ? upper.reduce<number>((sum, n) => sum + (n ?? 0), 0)
                        : null;
                      const duration =
                        minimum === null
                          ? maximum === null
                            ? "Not set"
                            : "Up to " + maximum + " min"
                          : maximum === null
                            ? minimum + "+ min"
                            : minimum === maximum
                              ? minimum + " min"
                              : minimum + "–" + maximum + " min";
                      return (
                        <Grid
                          key={day.date}
                          templateColumns={{
                            base: "minmax(0,1fr)",
                            sm: "100px minmax(0,1fr) 74px",
                          }}
                          alignItems="start"
                          gap={{ base: "1", sm: "3" }}
                          borderTopWidth="1px"
                          py="3"
                        >
                          <Text color="fg.muted" fontSize="sm">
                            {localDate(day.date, true)}
                          </Text>
                          <Stack gap="1" minW="0">
                            {day.protectedRest ? (
                              <Text color="fg.warning" fontSize="sm">
                                Protected rest
                              </Text>
                            ) : day.kind === "rest" ? (
                              <Text color="fg.muted" fontSize="sm">
                                Rest
                              </Text>
                            ) : day.sessions.length ? (
                              day.sessions.map((s) => (
                                <Text key={s.key} fontSize="sm" overflowWrap="anywhere">
                                  {s.title}
                                  {s.trainingPeriod ? " · " + s.trainingPeriod.toUpperCase() : ""}
                                  {s.track === null
                                    ? " · Unassigned"
                                    : s.priority === "optional"
                                      ? " · Optional"
                                      : ""}
                                </Text>
                              ))
                            ) : (
                              <Text color="fg.muted" fontSize="sm">
                                {day.kind === "unplanned" ? "Unplanned" : "No sessions assigned"}
                              </Text>
                            )}
                          </Stack>
                          <Text
                            color="fg.muted"
                            fontSize="sm"
                            textAlign={{ base: "left", sm: "right" }}
                          >
                            {assigned.length ? duration : "—"}
                          </Text>
                        </Grid>
                      );
                    })}
                  </Stack>
                  {cycle.days.length > 14 && (
                    <Flex align="center" justify="space-between" wrap="wrap" gap="2">
                      <Button
                        size="xs"
                        disabled={!dayOffset}
                        onClick={() => setDayOffset(Math.max(0, dayOffset - 14))}
                      >
                        Previous days
                      </Button>
                      <Text fontSize="xs">
                        Days {dayOffset + 1}–{Math.min(dayOffset + 14, cycle.days.length)} of{" "}
                        {cycle.days.length}
                      </Text>
                      <Button
                        size="xs"
                        disabled={dayOffset + 14 >= cycle.days.length}
                        onClick={() => setDayOffset(dayOffset + 14)}
                      >
                        Next days
                      </Button>
                    </Flex>
                  )}
                </>
              ) : (
                <Text color="fg.muted">Add a mesocycle to generate the calendar.</Text>
              )}
            </Stack>
            <Stack borderWidth="1px" borderRadius="md" bg="bg.panel" p="4" gap="3">
              <Heading size="md">Publication review</Heading>
              <Text fontSize="sm" color="fg.muted">
                {data.publicationReady
                  ? "Scheduler validation passed for this saved draft. Review the results before publishing."
                  : "Resolve the publication blockers and refresh the saved draft."}
              </Text>
              <Stack gap="1" borderTopWidth="1px" pt="3">
                <Text fontWeight="medium">Protected rest</Text>
                <Text fontSize="sm" color="fg.muted">
                  {data.counts.protectedRestDays} protected rest days · no training assigned.
                </Text>
              </Stack>
              <Stack gap="1" borderTopWidth="1px" pt="3">
                <Text fontWeight="medium">Existing training history</Text>
                <Text fontSize="sm" color="fg.muted">
                  Preview and draft changes do not modify published executions.
                </Text>
              </Stack>
              <Stack gap="1" borderTopWidth="1px" pt="3">
                <Text fontWeight="medium">Fixed-day placement</Text>
                <Text fontSize="sm" color="fg.muted">
                  Each assigned session becomes a separate workout on its selected day. Intraday
                  timing and equipment availability are not assigned.
                </Text>
              </Stack>
              {data.blockers.length > 0 && (
                <Stack gap="2" borderTopWidth="1px" pt="3">
                  <Text fontWeight="medium">Publication blocked</Text>
                  {data.blockers.map((b) => (
                    <Text key={b.code} color="fg.muted" fontSize="sm">
                      {b.message}
                    </Text>
                  ))}
                </Stack>
              )}
              <Button variant="outline" disabled={locked || publication.isSuccess} onClick={onBack}>
                Back to builder
              </Button>
            </Stack>
          </Grid>
        </>
      )}
      <Flex
        position="sticky"
        bottom="0"
        zIndex={1}
        bg="bg.panel"
        borderTopWidth="1px"
        py="3"
        px="3"
        gap="2"
        align="center"
        justify="space-between"
        wrap="wrap"
      >
        <Text fontSize="sm" color="fg.muted">
          {publication.isSuccess
            ? "Published · Activation is separate"
            : review.isFetching
              ? "Refreshing saved draft…"
              : "Preview · No changes published"}
        </Text>
        <Flex gap="2">
          <Button variant="outline" disabled title="Changes are already saved by the builder">
            Save draft
          </Button>
          <Button colorPalette="teal" disabled={!ready || locked} onClick={startPublication}>
            Publish program
          </Button>
        </Flex>
      </Flex>
      <Dialog.Root
        open={confirmOpen}
        onOpenChange={(e) => {
          if (!e.open && !locked) setConfirmOpen(false);
        }}
        closeOnEscape={!locked}
        closeOnInteractOutside={false}
      >
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content>
              <Dialog.Header>
                <Dialog.Title>Publish program?</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Stack gap="3">
                  <Text>
                    Publish {pending?.count ?? 0} immutable workout assignments from this saved
                    draft. Publishing does not activate execution or change existing training
                    history.
                  </Text>
                  {uncertain && (
                    <Notice role="alert">
                      Publication was not confirmed. Retry the same operation, or reload the program
                      to check its current state before starting another publication.
                    </Notice>
                  )}
                </Stack>
              </Dialog.Body>
              <Dialog.Footer>
                <Button
                  variant="outline"
                  disabled={publication.isPending}
                  onClick={() => {
                    if (uncertain) {
                      window.location.reload();
                      return;
                    }
                    setConfirmOpen(false);
                  }}
                >
                  {uncertain ? "Reload program" : "Cancel"}
                </Button>
                <Button
                  colorPalette="teal"
                  loading={publication.isPending}
                  onClick={() => publication.mutate()}
                >
                  {uncertain ? "Retry publication" : "Confirm publication"}
                </Button>
              </Dialog.Footer>
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
    </Stack>
  );
};
