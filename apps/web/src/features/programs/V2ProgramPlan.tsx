import { ProgramWorkspaceTabs } from "./ProgramWorkspaceChrome";
import { Badge, Box, Button, Flex, Heading, Stack, Text } from "@chakra-ui/react";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ClientResponseError } from "pocketbase";
import { Notice } from "../../components/ui";
import { getV2PlanState } from "./v2Plan";
import { ProgrammingTrackEditor } from "./ProgrammingTrackEditor";
import { WorkoutPrescriptionEditor } from "./WorkoutPrescriptionEditor";
import { RelativeDayEditor } from "./RelativeDayEditor";
import { CycleStructureEditor } from "./CycleStructureEditor";
import { MicrocycleCanvas } from "./MicrocycleCanvas";
import { ProgramMatrix } from "./ProgramMatrix";
import { buildProgramMatrix } from "./programMatrixModel";
import type { MatrixColumn } from "./programMatrixModel";
import type { ScheduleAnchor } from "./nativeProgramModel";

export const V2ProgramPlan = ({
  programId,
  ownerId,
  nativeDraft = false,
  readOnly = false,
  anchor,
}: {
  programId: string;
  ownerId: string;
  nativeDraft?: boolean;
  readOnly?: boolean;
  anchor?: ScheduleAnchor;
}) => {
  const plan = useQuery({
    queryKey: ["programs", ownerId, "v2-plan", programId],
    queryFn: ({ signal }) => getV2PlanState(programId, signal),
    retry: false,
  });

  const [view, setView] = useState<"Program" | "Microcycle" | "Calendar">("Program");

  const [phaseOpen, setPhaseOpen] = useState(false);
  const [tracksOpen, setTracksOpen] = useState(false);
  const [trackFocus, setTrackFocus] = useState<string>();
  const [selectedCycle, setSelectedCycle] = useState<string>();
  const [selectedDay, setSelectedDay] = useState(1);
  const openCycle = (column: MatrixColumn, dayIndex = 1) => {
    setSelectedDay(dayIndex);
    setSelectedCycle(column.key);
    setView("Microcycle");
  };
  let matrix: ReturnType<typeof buildProgramMatrix> = null;
  let matrixError = false;
  if (nativeDraft && anchor && plan.data) {
    try {
      matrix = buildProgramMatrix(plan.data, anchor);
    } catch {
      matrixError = true;
    }
  }
  const focusedCycle = matrix?.columns.find((c) => c.key === selectedCycle) ?? matrix?.columns[0];
  const focusedIndex = matrix?.columns.findIndex((c) => c.key === focusedCycle?.key) ?? -1;
  const priorCycle = matrix && focusedIndex > 0 ? matrix.columns[focusedIndex - 1] : undefined;
  const nextCycle = matrix && focusedIndex >= 0 ? matrix.columns[focusedIndex + 1] : undefined;

  // A program without a V2 draft has no revision-state endpoint to display.
  if (
    !nativeDraft &&
    plan.isError &&
    plan.error instanceof ClientResponseError &&
    plan.error.status === 404
  )
    return null;

  const micro = plan.data?.cycles.find((c) => c.kind === "micro");
  const trackEditor =
    !readOnly && plan.data?.tracksEditable && micro ? (
      <ProgrammingTrackEditor
        key={"tracks:" + plan.data.stateHash}
        programId={programId}
        cycleKey={micro.key}
        initialTracks={plan.data.trackDraft.tracks}
        workouts={plan.data.trackDraft.workouts}
        onConfirmed={() => plan.refetch()}
        matrix={matrix ?? undefined}
        onOpenCycle={openCycle}
        tracksOpen={tracksOpen}
        trackFocus={trackFocus}
        phaseOpen={phaseOpen}
        onAddPhase={
          !readOnly && plan.data.hierarchyEditable ? () => setPhaseOpen((v) => !v) : undefined
        }
        phaseEditor={
          matrix && plan.data.hierarchyEditable ? (
            <CycleStructureEditor
              programId={programId}
              microcycleKey={micro.key}
              repeatCount={matrix.columns.length}
              onConfirmed={async () => {
                setPhaseOpen(false);
                await plan.refetch();
              }}
            />
          ) : undefined
        }
        onManageTracks={() => {
          setTrackFocus(undefined);
          setTracksOpen((prev) => !prev);
        }}
        onBuildPattern={
          matrix && plan.data.workoutsEditable ? () => openCycle(matrix.columns[0]) : undefined
        }
      />
    ) : null;
  return (
    <Stack gap="4" minW="0">
      {!nativeDraft && (
        <Flex align="center" justify="space-between" gap="2" wrap="wrap">
          <Heading as="h3" size="lg">
            Training plan
          </Heading>
          {readOnly && <Badge colorPalette="gray">Read only</Badge>}
        </Flex>
      )}
      {plan.isPending && <Notice role="status">Loading training plan…</Notice>}
      {plan.isError && (
        <Notice role="alert">
          The training plan could not be verified. Editing is disabled until it can be loaded
          safely.
          <Button size="sm" variant="outline" onClick={() => void plan.refetch()}>
            Retry
          </Button>
        </Notice>
      )}
      {matrixError && (
        <Notice role="alert">
          The program matrix could not be verified against the saved dates. Editing is disabled
          until the plan can be reconciled.
        </Notice>
      )}
      {plan.isSuccess && plan.data && !matrixError && (
        <Stack gap="4">
          <ProgramWorkspaceTabs
            view={view}
            onChange={setView}
            panelPrefix={"authoring-" + programId + "-"}
          />
          {/* Keep each editor mounted while navigating: an unconfirmed input or
              ambiguous confirmation retry belongs to this draft and section. */}
          <Stack
            id={"authoring-" + programId + "-Program"}
            gap="4"
            hidden={view !== "Program"}
            display={view !== "Program" ? "none" : undefined}
          >
            {matrix ? (
              (trackEditor ?? (
                <ProgramMatrix
                  matrix={matrix}
                  onOpenCycle={openCycle}
                  phaseOpen={phaseOpen}
                  tracksOpen={tracksOpen}
                  onBuildPattern={
                    !readOnly && (plan.data.relativeDaysEditable || plan.data.workoutsEditable)
                      ? () => openCycle(matrix.columns[0])
                      : undefined
                  }
                  phaseEditor={
                    !readOnly && plan.data.hierarchyEditable ? (
                      <CycleStructureEditor
                        programId={programId}
                        microcycleKey={plan.data.cycles[0].key}
                        repeatCount={matrix.columns.length}
                        onConfirmed={async () => {
                          setPhaseOpen(false);
                          await plan.refetch();
                        }}
                      />
                    ) : undefined
                  }
                  onAddPhase={
                    !readOnly && plan.data.hierarchyEditable
                      ? () => setPhaseOpen((prev) => !prev)
                      : undefined
                  }
                  onManageTracks={
                    !readOnly && plan.data.tracksEditable
                      ? () => setTracksOpen((prev) => !prev)
                      : undefined
                  }
                />
              ))
            ) : (
              <>
                {nativeDraft && (
                  <Notice>
                    The saved plan does not support the shared-pattern matrix. The available
                    planning details are shown below.
                  </Notice>
                )}
                <Text fontSize="sm" color="fg.muted">
                  {plan.data.cycles.length} cycles · {plan.data.tracks.length} independent tracks
                </Text>
                <Stack gap="2">
                  <Heading as="h4" size="sm">
                    Cycles
                  </Heading>
                  {plan.data.cycles.length === 0 && <Text>No cycles.</Text>}
                  {[...plan.data.cycles]
                    .sort(
                      (a, b) =>
                        ["macro", "meso", "micro"].indexOf(a.kind) -
                          ["macro", "meso", "micro"].indexOf(b.kind) ||
                        (a.position ?? 0) - (b.position ?? 0) ||
                        a.key.localeCompare(b.key),
                    )
                    .map((cycle) => (
                      <Flex
                        key={cycle.key}
                        align="center"
                        justify="space-between"
                        gap="3"
                        p="3"
                        bg="bg.subtle"
                        borderRadius="md"
                      >
                        <Stack gap="0">
                          <Text fontWeight="medium">{cycle.key}</Text>
                          <Text fontSize="xs" color="fg.muted">
                            {cycle.kind}
                            {cycle.parentKey ? ` · Parent: ${cycle.parentKey}` : ""}
                          </Text>
                        </Stack>
                        <Badge colorPalette="teal">{cycle.durationDays} days</Badge>
                      </Flex>
                    ))}
                </Stack>
              </>
            )}
            {!matrix && !readOnly && plan.data.hierarchyEditable && (
              <Box>
                <CycleStructureEditor
                  programId={programId}
                  microcycleKey={plan.data.cycles[0].key}
                  onConfirmed={() => plan.refetch()}
                />
              </Box>
            )}
            {!matrix && trackEditor}
            {!matrix && !readOnly && (
              <Button alignSelf="start" variant="outline" onClick={() => setView("Microcycle")}>
                Open microcycle
              </Button>
            )}
          </Stack>
          <Stack
            id={"authoring-" + programId + "-Microcycle"}
            gap="4"
            hidden={view !== "Microcycle"}
            display={view !== "Microcycle" ? "none" : undefined}
          >
            {matrix && micro && plan.data.matrixSource ? (
              <MicrocycleCanvas
                key={"canvas:" + plan.data.stateHash}
                programId={programId}
                cycleKey={micro.key}
                durationDays={micro.durationDays}
                initialDays={plan.data.relativeDays.filter((d) => d.cycleKey === micro.key)}
                workouts={plan.data.matrixSource.draft.workouts}
                tracks={plan.data.matrixSource.draft.tracks}
                dayEditable={!readOnly && plan.data.relativeDaysEditable}
                workoutsEditable={!readOnly && plan.data.workoutsEditable}
                hierarchyEditable={!readOnly && plan.data.hierarchyEditable}
                selectedDay={selectedDay}
                onSelectDay={setSelectedDay}
                column={focusedCycle}
                repeatCount={matrix.columns.length}
                onConfirmed={() => plan.refetch()}
                onPreviousCycle={priorCycle ? () => openCycle(priorCycle) : undefined}
                onNextCycle={nextCycle ? () => openCycle(nextCycle) : undefined}
                onManageTracks={
                  !readOnly && plan.data.tracksEditable
                    ? (key) => {
                        setTrackFocus(key);
                        setTracksOpen(true);
                      }
                    : undefined
                }
                tracksEditable={!readOnly && plan.data.tracksEditable}
                onManagePhase={
                  !readOnly && plan.data.hierarchyEditable
                    ? () => {
                        setPhaseOpen(true);
                        setView("Program");
                      }
                    : undefined
                }
              />
            ) : (
              <>
                {focusedCycle && (
                  <Box bg="bg.subtle" p="3" borderRadius="md">
                    <Text fontWeight="medium">
                      Cycle {focusedCycle.ordinal} · {focusedCycle.start} – {focusedCycle.end}
                    </Text>
                    <Text fontSize="sm" color="fg.muted">
                      This is the shared day pattern. Workout distribution is managed in the program
                      matrix.
                    </Text>
                  </Box>
                )}
                {!readOnly && plan.data.relativeDaysEditable && micro && (
                  <RelativeDayEditor
                    key={"days:" + plan.data.stateHash}
                    programId={programId}
                    cycleKey={micro.key}
                    durationDays={micro.durationDays}
                    initialDays={plan.data.relativeDays.filter((d) => d.cycleKey === micro.key)}
                    hierarchyEditable={plan.data.hierarchyEditable}
                    onConfirmed={() => plan.refetch()}
                  />
                )}
                {!readOnly && plan.data.workoutsEditable && micro && (
                  <WorkoutPrescriptionEditor
                    key={"workouts:" + plan.data.stateHash}
                    programId={programId}
                    cycleKey={micro.key}
                    days={plan.data.workoutDays}
                    dayPatternEditable={plan.data.relativeDaysEditable}
                    onConfirmed={() => plan.refetch()}
                  />
                )}
                {(readOnly || !plan.data.relativeDaysEditable) && (
                  <Box>
                    <Heading as="h4" size="sm" mb="2">
                      Saved day pattern
                    </Heading>
                    {plan.data.relativeDays.length === 0 ? (
                      <Text>No classified days.</Text>
                    ) : (
                      <Flex gap="2" wrap="wrap">
                        {plan.data.relativeDays.map((day) => (
                          <Badge
                            key={day.cycleKey + ":" + day.dayIndex}
                            colorPalette={day.protectedRest ? "orange" : "gray"}
                          >
                            {plan.data.cycles.filter((c) => c.kind === "micro").length > 1
                              ? day.cycleKey + " · "
                              : ""}
                            Day {day.dayIndex} · {day.protectedRest ? "Protected rest" : day.kind}
                          </Badge>
                        ))}
                      </Flex>
                    )}
                  </Box>
                )}
                {!readOnly && plan.data.tracksEditable && (
                  <Button
                    variant="outline"
                    alignSelf="start"
                    onClick={() => {
                      setTracksOpen(true);
                      setView("Program");
                    }}
                  >
                    Manage programming tracks
                  </Button>
                )}
                {(!plan.data.workoutsEditable || readOnly) &&
                  plan.data.trackDraft.workouts.length > 0 && (
                    <Stack gap="1">
                      <Heading as="h4" size="sm">
                        Saved workouts
                      </Heading>
                      {plan.data.trackDraft.workouts.map((workout) => (
                        <Text key={workout.key} fontSize="sm">
                          Day {workout.dayIndex} · {workout.title}
                        </Text>
                      ))}
                    </Stack>
                  )}
              </>
            )}
          </Stack>
          <Stack
            id={"authoring-" + programId + "-Calendar"}
            gap="4"
            hidden={view !== "Calendar"}
            display={view !== "Calendar" ? "none" : undefined}
          >
            <Notice>
              Draft placements are not published workouts. A schedule preview and publication will
              be available in a later authoring step.
            </Notice>
            <Stack gap="2">
              <Heading as="h4" size="sm">
                Planned sessions
              </Heading>
              {plan.data.contributions.length === 0 && <Text>No dated sessions yet.</Text>}
              {[...plan.data.contributions]
                .sort(
                  (a, b) =>
                    (a.plannedLocalDate ?? "9999").localeCompare(b.plannedLocalDate ?? "9999") ||
                    a.identity.localeCompare(b.identity),
                )
                .map((contribution) => (
                  <Flex
                    key={contribution.identity}
                    justify="space-between"
                    align="start"
                    gap="3"
                    p="3"
                    borderWidth="1px"
                    borderRadius="md"
                  >
                    <Stack gap="1">
                      <Text fontWeight="medium">{contribution.title}</Text>
                      <Text fontSize="xs" color="fg.muted">
                        {contribution.trackKey}
                      </Text>
                    </Stack>
                    <Text fontSize="sm" color="fg.muted">
                      {contribution.plannedLocalDate ?? "Not placed"}
                    </Text>
                  </Flex>
                ))}
            </Stack>
          </Stack>
        </Stack>
      )}
    </Stack>
  );
};
