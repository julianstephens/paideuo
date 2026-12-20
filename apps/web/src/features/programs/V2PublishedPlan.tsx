import { Badge, Flex, Heading, Stack, Text } from "@chakra-ui/react";
import { useQuery } from "@tanstack/react-query";
import { Notice, Panel } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { inspectV2PublishedPlan } from "./v2PublishedPlanModel";

export const useV2RuntimeAccess = (programId: string, ownerId: string) => useQuery({
  queryKey: ["programs", ownerId, "v2-runtime", programId],
  queryFn: ({ signal }) => apiRequest<{ programId: string; enabled: boolean; completedExecutionIds: string[] }>(
    `/api/paideuo/programs/${encodeURIComponent(programId)}/v2/runtime`, "GET", undefined, signal),
  retry: false,
});

export const useV2PublishedPlan = (programId: string, ownerId: string) => useQuery({
    queryKey: ["programs", ownerId, "v2-published", programId],
    queryFn: async ({ signal }) => inspectV2PublishedPlan(
      await apiRequest<unknown>(`/api/paideuo/programs/${encodeURIComponent(programId)}/v2/published-executions`,
        "GET", undefined, signal), programId),
    retry: false,
  });

export const V2PublishedPlan = ({ programId, ownerId }: { programId: string; ownerId: string }) => {
  const runtime = useV2RuntimeAccess(programId, ownerId);
  const plan = useV2PublishedPlan(programId, ownerId);
  if (plan.data?.length === 0 && !plan.isError) return null;
  return (
    <Panel gap="4" minW="0">
      <Flex align="center" justify="space-between" gap="2" wrap="wrap">
        <Heading as="h3" size="lg">Published V2 plan</Heading>
        <Badge colorPalette="gray">Read only</Badge>
      </Flex>
      {plan.isPending ? <Notice role="status">Loading published plan…</Notice> : plan.isError ? (
        <Notice role="alert">Published plan unavailable or inconsistent. No V2 workouts can be started.</Notice>
      ) : (
        <Stack gap="3">
          <Text color="fg.muted" fontSize="sm">{runtime.data?.enabled ? "Record workouts in Android Today. Completed workouts are visible in the calendar." : "Execution is disabled. These are sealed prescriptions, not completed workouts."}</Text>
          {plan.data?.map(workout => (
            <Stack key={workout.executionId} p="3" borderWidth="1px" borderRadius="md" gap="3">
              <Flex justify="space-between" wrap="wrap" gap="2">
                <Heading as="h4" size="sm">{workout.plannedLocalDate}</Heading>
                {runtime.data?.completedExecutionIds.includes(workout.executionId) && <Badge colorPalette="teal">Completed</Badge>}
                <Text color="fg.muted" fontSize="xs">{workout.timezone} · Revision {workout.revision}</Text>
              </Flex>
              {workout.members.map(member => (
                <Stack key={member.componentKey} gap="1" bg="bg.subtle" p="3" borderRadius="md">
                  <Flex justify="space-between" align="start" gap="2" wrap="wrap">
                    <Text fontWeight="medium">{member.title}</Text>
                    <Badge colorPalette="gray">{member.required ? "Required" : "Optional"}</Badge>
                  </Flex>
                  <Text fontSize="xs" color="fg.muted">{member.trackKey} · Prescription v{member.prescriptionVersion}</Text>
                  {member.activity !== "unclassified" && <Text fontSize="sm">{member.activity === "recovery" ? "Recovery" : member.activity === "rest" ? "Rest" : "Training"}</Text>}
                  {member.recoveryAssignment && <Text fontSize="sm">Recovery assignment: {member.recoveryAssignment === "one_off" ? "One-off" : "Reusable"}</Text>}
                </Stack>
              ))}
              <Text fontSize="xs" color="fg.muted" overflowWrap="anywhere">Execution: {workout.executionId}</Text>
            </Stack>
          ))}
        </Stack>
      )}
    </Panel>
  );
};

