import { Badge, Box, Button, Flex, Grid, Heading, Stack, Text } from "@chakra-ui/react";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Notice, Panel } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { inspectV2PublishedPlan, publishedPlanPage } from "./v2PublishedPlanModel";
import type { PublishedPlanFilter, PublishedWorkout } from "./v2PublishedPlanModel";
import { dateKey, localToday } from "../calendar/dates";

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

const WorkoutDetails = ({ workout }: { workout: PublishedWorkout }) => (
  <Stack gap="2" p="3" bg="bg.subtle" borderRadius="md">
    {workout.members.map(member => (
      <Stack key={member.componentKey} gap="1">
        <Flex justify="space-between" gap="2" wrap="wrap">
          <Text fontWeight="medium">{member.title}</Text>
          <Badge colorPalette="gray">{member.required ? "Required" : "Optional"}</Badge>
        </Flex>
        <Text fontSize="xs" color="fg.muted">{member.trackKey} · Prescription v{member.prescriptionVersion}</Text>
        {member.activity !== "unclassified" && <Text fontSize="sm">{member.activity === "recovery" ? "Recovery" : member.activity === "rest" ? "Rest" : "Training"}</Text>}
        {member.recoveryAssignment && <Text fontSize="sm">Recovery assignment: {member.recoveryAssignment === "one_off" ? "One-off" : "Reusable"}</Text>}
      </Stack>
    ))}
    <Text fontSize="xs" color="fg.muted" overflowWrap="anywhere">
      {workout.timezone} · Revision {workout.revision} · Execution: {workout.executionId}
    </Text>
  </Stack>
);

export const V2PublishedPlan = ({ programId, ownerId }: { programId: string; ownerId: string }) => {
  const runtime = useV2RuntimeAccess(programId, ownerId);
  const plan = useV2PublishedPlan(programId, ownerId);
  const [filter, setFilter] = useState<PublishedPlanFilter>();
  const [page, setPage] = useState(0);
  const [expandedId, setExpandedId] = useState<string>();
  const today = dateKey(localToday());
  const view = publishedPlanPage(plan.data ?? [], today, filter, page);
  const completed = new Set(runtime.data?.completedExecutionIds ?? []);
  const completedCount = (plan.data ?? []).filter(w => completed.has(w.executionId)).length;
  const enabled = runtime.data?.enabled === true;
  if (plan.data?.length === 0 && !plan.isError) return null;
  return (
    <Panel gap="3" minW="0">
      <Flex align="center" justify="space-between" gap="2" wrap="wrap">
        <Heading as="h3" size="lg">Published V2 plan</Heading>
        <Badge colorPalette="gray">Read only</Badge>
      </Flex>
      {plan.isPending ? <Notice role="status">Loading published plan…</Notice> : plan.isError ? (
        <Notice role="alert">Published plan unavailable or inconsistent. No V2 workouts can be started.</Notice>
      ) : (
        <Stack gap="3">
          <Flex gap="3" wrap="wrap" align="center" fontSize="sm" color="fg.muted">
            <Text>{view.total} sessions</Text>
            {enabled && <Text>{completedCount} completed</Text>}
            <Text>{view.upcomingCount} today or later</Text>
          </Flex>
          <Flex gap="2" wrap="wrap" role="group" aria-label="Published sessions filter">
            {([["upcoming", "Today & upcoming", view.upcomingCount],
                ["history", "History", view.historyCount],
                ["all", "All sessions", view.total]] as const).map(([value, label, count]) => (
              <Button key={value} size="sm" variant={view.filter === value ? "subtle" : "outline"}
                colorPalette={view.filter === value ? "teal" : "gray"}
                aria-pressed={view.filter === value}
                onClick={() => { setFilter(value); setPage(0); setExpandedId(undefined); }}>
                {label} ({count})
              </Button>
            ))}
          </Flex>
          {view.items.length === 0 && <Notice>No sessions in this view.</Notice>}
          <Stack gap="0" role="list" aria-label="Published sessions">
            {view.items.map(workout => {
              const opened = expandedId === workout.executionId;
              const isCompleted = enabled && completed.has(workout.executionId);
              const status = isCompleted ? "Completed" : !enabled ? "Published" :
                workout.plannedLocalDate < today ? "Not completed" : "Planned";
              const title = workout.members.slice(0, 2).map(member => member.title).join(" · ");
              return (
                <Box key={workout.executionId} role="listitem" borderBottomWidth="1px" py="2">
                  <Grid templateColumns={{ base: "minmax(0, 1fr) auto", md: "6.5rem minmax(0, 1fr) auto auto" }}
                    gap="2" alignItems="center">
                    <Text fontSize="xs" color="fg.muted" whiteSpace="nowrap">{workout.plannedLocalDate}</Text>
                    <Box gridColumn={{ base: "1", md: "auto" }} minW="0">
                      <Text fontSize="sm" fontWeight="medium" overflowWrap="anywhere">{title}
                        {workout.members.length > 2 ? ` +${workout.members.length - 2} more` : ""}
                      </Text>
                    </Box>
                    <Badge colorPalette={isCompleted ? "teal" : "gray"} justifySelf="start"
                      gridRow={{ base: "1", md: "auto" }} gridColumn={{ base: "2", md: "auto" }}>{status}</Badge>
                    <Button size="xs" variant="ghost" justifySelf="end" aria-expanded={opened}
                      aria-label={`${opened ? "Hide" : "Show"} details for ${title} on ${workout.plannedLocalDate}`}
                      gridColumn={{ base: "2", md: "auto" }} gridRow={{ base: "2", md: "auto" }}
                      onClick={() => setExpandedId(opened ? undefined : workout.executionId)}>
                      {opened ? "Hide" : "Details"}
                    </Button>
                  </Grid>
                  {opened && <Box mt="2"><WorkoutDetails workout={workout} /></Box>}
                </Box>
              );
            })}
          </Stack>
          {view.filteredCount > 0 && (
            <Flex justify="space-between" gap="2" wrap="wrap" align="center">
              <Text role="status" fontSize="xs" color="fg.muted">
                Showing {view.start + 1}–{view.start + view.items.length} of {view.filteredCount}
              </Text>
              {view.pageCount > 1 && (
                <Flex gap="2" align="center">
                  <Button size="xs" variant="outline" disabled={view.page === 0}
                    onClick={() => { setPage(view.page - 1); setExpandedId(undefined); }}>Previous</Button>
                  <Text fontSize="xs">{view.page + 1} / {view.pageCount}</Text>
                  <Button size="xs" variant="outline" disabled={view.page + 1 >= view.pageCount}
                    onClick={() => { setPage(view.page + 1); setExpandedId(undefined); }}>Next</Button>
                </Flex>
              )}
            </Flex>
          )}
        </Stack>
      )}
    </Panel>
  );
};
