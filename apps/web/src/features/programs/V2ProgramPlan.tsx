import { Badge, Box, Flex, Heading, Stack, Text } from "@chakra-ui/react";
import { useQuery } from "@tanstack/react-query";
import { ClientResponseError } from "pocketbase";
import { Notice, Panel } from "../../components/ui";
import { getV2PlanState } from "./v2Plan";
import { ProgrammingTrackEditor } from "./ProgrammingTrackEditor";
import { WorkoutPrescriptionEditor } from "./WorkoutPrescriptionEditor";
import { RelativeDayEditor } from "./RelativeDayEditor";
import { CycleStructureEditor } from "./CycleStructureEditor";

export const V2ProgramPlan = ({ programId, ownerId }: {
  programId: string;
  ownerId: string;
}) => {
  const plan = useQuery({
    queryKey: ["programs", ownerId, "v2-plan", programId],
    queryFn: ({ signal }) => getV2PlanState(programId, signal),
    retry: false,
  });

  // A program without a V2 draft has no revision-state endpoint to display.
  if (plan.isError && plan.error instanceof ClientResponseError &&
      plan.error.status === 404) return null;

  const micro = plan.data?.cycles.find(c=>c.kind==="micro");
  return (
    <Panel gap="4" minW="0">
      <Flex align="center" justify="space-between" gap="2" wrap="wrap">
        <Heading as="h3" size="lg">Training plan</Heading>
        <Badge colorPalette="gray">Draft</Badge>
      </Flex>
      {plan.isPending && <Notice role="status">Loading training plan…</Notice>}
      {plan.isError && (
        <Notice role="alert">
          The training plan could not be verified. Editing is disabled until it can be loaded safely.
        </Notice>
      )}
      {plan.data && (
        <Stack gap="4">
          <Text fontSize="sm" color="fg.muted">
            Revision {plan.data.revisionCount} · {plan.data.tracks.length} independent tracks.
            This view does not schedule or execute workouts.
          </Text>
          <Stack gap="2">
            <Heading as="h4" size="sm">Cycles</Heading>
            {plan.data.cycles.length === 0 && <Text>No cycles.</Text>}
            {[...plan.data.cycles].sort((a,b)=>["macro","meso","micro"].indexOf(a.kind)-["macro","meso","micro"].indexOf(b.kind)||(a.position??0)-(b.position??0)||a.key.localeCompare(b.key)).map((cycle) => (
              <Flex key={cycle.key} align="center" justify="space-between" gap="3"
                p="3" bg="bg.subtle" borderRadius="md">
                <Stack gap="0">
                  <Text fontWeight="medium">{cycle.key}</Text>
                  <Text fontSize="xs" color="fg.muted">{cycle.kind}
                    {cycle.parentKey ? ` · Parent: ${cycle.parentKey}` : ""}
                  </Text>
                </Stack>
                <Badge colorPalette="teal">{cycle.durationDays} days</Badge>
              </Flex>
            ))}
          </Stack>
          {plan.data.hierarchyEditable && (
            <CycleStructureEditor programId={programId} microcycleKey={plan.data.cycles[0].key}
              onConfirmed={()=>plan.refetch()} />
          )}
          {plan.data.relativeDaysEditable && micro && (
            <RelativeDayEditor key={"days:"+plan.data.stateHash} programId={programId} cycleKey={micro.key}
              durationDays={micro.durationDays} initialDays={plan.data.relativeDays.filter(d=>d.cycleKey===micro.key)}
              hierarchyEditable={plan.data.hierarchyEditable} onConfirmed={()=>plan.refetch()} />
          )}
          {plan.data.workoutsEditable && micro && (
            <WorkoutPrescriptionEditor key={"workouts:"+plan.data.stateHash} programId={programId} cycleKey={micro.key}
              days={plan.data.workoutDays} dayPatternEditable={plan.data.relativeDaysEditable}
              onConfirmed={()=>plan.refetch()} />
          )}
          {plan.data.tracksEditable && micro && (
            <ProgrammingTrackEditor key={"tracks:"+plan.data.stateHash} programId={programId} cycleKey={micro.key}
              initialTracks={plan.data.trackDraft.tracks} workouts={plan.data.trackDraft.workouts}
              workoutsEditable={plan.data.workoutsEditable} onConfirmed={()=>plan.refetch()} />
          )}
          {!plan.data.relativeDaysEditable && plan.data.protectedDays.length > 0 && (
            <Box>
              <Heading as="h4" size="sm" mb="2">Protected rest days</Heading>
              <Flex gap="2" wrap="wrap">
                {plan.data.protectedDays.map((day) => (
                  <Badge key={`${day.cycleKey}:${day.dayIndex}`} colorPalette="gray">
                    {day.cycleKey} · Day {day.dayIndex}
                  </Badge>
                ))}
              </Flex>
            </Box>
          )}
          <Stack gap="2">
            <Heading as="h4" size="sm">Planned contributions</Heading>
            {plan.data.contributions.length === 0 && <Text>No contributions yet.</Text>}
            {[...plan.data.contributions].sort((a, b) =>
              (a.plannedLocalDate ?? "9999").localeCompare(b.plannedLocalDate ?? "9999") ||
              a.identity.localeCompare(b.identity)
            ).map((contribution) => (
              <Flex key={contribution.identity} justify="space-between" align="start"
                gap="3" p="3" borderWidth="1px" borderRadius="md">
                <Stack gap="1">
                  <Text fontWeight="medium">{contribution.title}</Text>
                  <Text fontSize="xs" color="fg.muted">{contribution.trackKey}</Text>
                </Stack>
                <Text fontSize="sm" color="fg.muted">
                  {contribution.plannedLocalDate ?? "Not placed"}
                </Text>
              </Flex>
            ))}
          </Stack>
        </Stack>
      )}
    </Panel>
  );
};
