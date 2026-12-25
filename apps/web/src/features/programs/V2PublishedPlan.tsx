import { Badge, Box, Button, Flex, Grid, Heading, Stack, Text } from "@chakra-ui/react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import type { workspacePath } from "./structuralWorkspaceModel";
import { Notice, Panel } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { dateKey, localToday } from "../calendar/dates";
import { ProgramWorkspaceTabs, type ProgramWorkspaceView } from "./ProgramWorkspaceChrome";
import {
  PublishedProgramMatrix,
  inspectPublishedWorkspace,
  type PublishedWorkspace,
} from "./PublishedProgramMatrix";
import type { PublishedPlanFilter, PublishedWorkout } from "./v2PublishedPlanModel";
import {
  inspectV2PublishedPlan,
  publishedPlanPage,
  publishedWorkspaceIdentity,
} from "./v2PublishedPlanModel";
import { V2RevisionEditor } from "./V2RevisionEditor";

export const useV2RuntimeAccess = (programId: string, ownerId: string) =>
  useQuery({
    queryKey: ["programs", ownerId, "v2-runtime", programId],
    queryFn: ({ signal }) =>
      apiRequest<{
        programId: string;
        enabled: boolean;
        completedExecutionIds: string[];
        authorityVersion?: number;
        basisHash?: string;
      }>(
        `/api/paideuo/programs/${encodeURIComponent(programId)}/v2/runtime`,
        "GET",
        undefined,
        signal,
      ),
    retry: false,
  });

export const useV2PublishedPlan = (programId: string, ownerId: string) =>
  useQuery({
    queryKey: ["programs", ownerId, "v2-published", programId],
    queryFn: async ({ signal }) =>
      inspectV2PublishedPlan(
        await apiRequest<unknown>(
          `/api/paideuo/programs/${encodeURIComponent(programId)}/v2/published-executions`,
          "GET",
          undefined,
          signal,
        ),
        programId,
      ),
    retry: false,
  });

const WorkoutDetails = ({ workout }: { workout: PublishedWorkout }) => (
  <Stack gap="2" p="3" bg="bg.subtle" borderRadius="md">
    {workout.members.map((member) => (
      <Stack key={member.componentKey} gap="1">
        <Flex justify="space-between" gap="2" wrap="wrap">
          <Text fontWeight="medium">{member.title}</Text>
          <Badge colorPalette="gray">{member.required ? "Required" : "Optional"}</Badge>
        </Flex>
        <Text fontSize="xs" color="fg.muted">
          {member.trackKey} · Prescription v{member.prescriptionVersion}
        </Text>
        {member.activity !== "unclassified" && (
          <Text fontSize="sm">
            {member.activity === "recovery"
              ? "Recovery"
              : member.activity === "rest"
                ? "Rest"
                : "Training"}
          </Text>
        )}
        {member.recoveryAssignment && (
          <Text fontSize="sm">
            Recovery assignment: {member.recoveryAssignment === "one_off" ? "One-off" : "Reusable"}
          </Text>
        )}
      </Stack>
    ))}
    <Text fontSize="xs" color="fg.muted" overflowWrap="anywhere">
      {workout.timezone} · Revision {workout.revision} · Execution: {workout.executionId}
    </Text>
  </Stack>
);

export const V2PublishedPlan = ({
  programId,
  ownerId,
  initialView = "Program",
  initialHistory = false,
  revisionMode,
  onRevisionClose,
  readOnly = false,
  navigationPath,
  sourceDay,
}: {
  programId: string;
  ownerId: string;
  initialView?: ProgramWorkspaceView;
  initialHistory?: boolean;
  revisionMode?: "edit" | "history" | null;
  onRevisionClose?: () => void;
  readOnly?: boolean;
  navigationPath?: (selection?: Parameters<typeof workspacePath>[1]) => string;
  sourceDay?: (date: string) => { label: string; edit?: string } | undefined;
}) => {
  const runtime = useV2RuntimeAccess(programId, ownerId);
  const plan = useV2PublishedPlan(programId, ownerId);
  const matrix = useQuery({
    queryKey: [
      "programs",
      ownerId,
      "published-workspace",
      programId,
      publishedWorkspaceIdentity(plan.data ?? [], runtime.data?.authorityVersion),
    ],
    queryFn: async ({ signal }) =>
      inspectPublishedWorkspace(
        await apiRequest<PublishedWorkspace>(
          `/api/paideuo/programs/${encodeURIComponent(programId)}/v2/published-workspace`,
          "GET",
          undefined,
          signal,
        ),
        programId,
        plan.data ?? [],
      ),
    enabled: plan.isSuccess && !!plan.data.length,
    retry: false,
  });
  const [params] = useSearchParams();
  const requestedCycle = params.get("cycle");
  const [localCycleKey, setCycleKey] = useState<string | undefined>(requestedCycle ?? undefined);
  const cycleKey = navigationPath ? (requestedCycle ?? undefined) : localCycleKey;
  const navigate = useNavigate();
  const [localView, setLocalView] = useState<ProgramWorkspaceView>(
    requestedCycle ? "Microcycle" : initialView,
  );
  const workspaceView = navigationPath ? initialView : localView;
  const setWorkspaceView = (view: ProgramWorkspaceView) => {
    if (!navigationPath) setLocalView(view);
    else if (view === "Microcycle") {
      const key = cycleKey ?? matrix.data?.cycles[0]?.key;
      if (key) void navigate(navigationPath({ cycle: key }));
    } else void navigate(navigationPath({ view: view === "Calendar" ? "calendar" : "matrix" }));
  };
  const [revisionOpen, setRevisionOpen] = useState(initialHistory);
  const [revisionHistory, setRevisionHistory] = useState(initialHistory);
  const canonical = !!navigationPath;
  const showRevision = canonical
    ? revisionMode != null
    : revisionOpen && (revisionHistory || !readOnly);
  const historyMode = canonical ? revisionMode === "history" : revisionHistory;
  const [filter, setFilter] = useState<PublishedPlanFilter>();
  const [page, setPage] = useState(0);
  const [expandedId, setExpandedId] = useState<string>();
  const today = dateKey(localToday());
  const view = publishedPlanPage(plan.data ?? [], today, filter, page);
  const completed = new Set(runtime.data?.completedExecutionIds ?? []);
  const completedCount = (plan.data ?? []).filter((w) => completed.has(w.executionId)).length;
  const enabled = runtime.data?.enabled === true;
  if (plan.data?.length === 0 && !plan.isError) return null;
  return (
    <Stack gap={{ base: "3", md: "1.5" }} minW="0">
      {!canonical && (
        <Flex justify="space-between" align="center" gap="2" wrap="wrap">
          <ProgramWorkspaceTabs
            view={workspaceView}
            onChange={setWorkspaceView}
            microcycleDisabled={!!navigationPath && !matrix.data?.cycles.length}
          />
          {enabled && runtime.data?.authorityVersion && runtime.data.basisHash && (
            <Flex gap="2" wrap="wrap">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setRevisionHistory(true);
                  setRevisionOpen(true);
                }}
              >
                Publication history
              </Button>
              {!readOnly && (
                <Button
                  size="sm"
                  colorPalette="teal"
                  onClick={() => {
                    setRevisionHistory(false);
                    setRevisionOpen(true);
                  }}
                >
                  Edit schedule
                </Button>
              )}
            </Flex>
          )}
        </Flex>
      )}
      {showRevision && runtime.data?.authorityVersion && runtime.data.basisHash && (
        <V2RevisionEditor
          programId={programId}
          ownerId={ownerId}
          publicationVersion={runtime.data.authorityVersion}
          authorityBasis={runtime.data.basisHash}
          workouts={plan.data ?? []}
          cycles={matrix.data?.cycles ?? []}
          completed={completed}
          initialHistory={historyMode || readOnly}
          readOnly={readOnly || !enabled}
          onClose={() => {
            if (canonical) onRevisionClose?.();
            else setRevisionOpen(false);
          }}
        />
      )}
      {readOnly && !canonical && (
        <Notice>
          Closed program · Published assignments and workout history remain available.
        </Notice>
      )}
      {workspaceView !== "Calendar" && matrix.isRefetchError && (
        <Flex gap="2" align="center" wrap="wrap">
          <Notice role="status">
            Could not refresh cycle boundaries. Showing the last verified matrix.
          </Notice>
          <Button size="xs" variant="outline" onClick={() => void matrix.refetch()}>
            Retry
          </Button>
        </Flex>
      )}
      {workspaceView !== "Calendar" && matrix.data ? (
        <PublishedProgramMatrix
          workspace={matrix.data}
          workouts={plan.data ?? []}
          cycleKey={cycleKey}
          mode={workspaceView}
          completed={completed}
          showStatus={!canonical}
          onPhase={
            navigationPath ? (key) => void navigate(navigationPath({ phase: key })) : undefined
          }
          onDay={
            navigationPath
              ? (date) => void navigate("/schedule?" + new URLSearchParams({ view: "week", date }))
              : undefined
          }
          onCycle={(key) => {
            if (navigationPath) void navigate(navigationPath({ cycle: key }));
            else {
              setCycleKey(key);
              setWorkspaceView("Microcycle");
            }
          }}
        />
      ) : null}
      {workspaceView !== "Calendar" && !matrix.data && (
        <Panel gap="3" minW="0">
          <Heading as="h3" size="md">
            {workspaceView === "Program" ? "Program timeline" : "Microcycle"}
          </Heading>
          {plan.isError ? (
            <Notice role="alert">Published plan unavailable or inconsistent.</Notice>
          ) : plan.isPending || matrix.isPending ? (
            <Notice role="status">Loading verified cycle boundaries…</Notice>
          ) : (
            <>
              <Notice role="alert">
                Cycle boundaries could not be verified. The sealed assignments are available in
                Calendar.
              </Notice>
              <Flex gap="2" wrap="wrap">
                <Button size="sm" variant="outline" onClick={() => void matrix.refetch()}>
                  Retry boundaries
                </Button>
                <Button size="sm" variant="outline" onClick={() => setWorkspaceView("Calendar")}>
                  View published schedule
                </Button>
              </Flex>
            </>
          )}
        </Panel>
      )}
      <Box
        hidden={workspaceView !== "Calendar"}
        display={workspaceView !== "Calendar" ? "none" : undefined}
      >
        <Panel gap="3" minW="0">
          <Flex align="center" justify="space-between" gap="2" wrap="wrap">
            <Heading as="h3" size="lg">
              Published plan
            </Heading>
            {!canonical && <Badge colorPalette="gray">Read only</Badge>}
          </Flex>
          {plan.isPending ? (
            <Notice role="status">Loading published plan…</Notice>
          ) : plan.isError ? (
            <Notice role="alert">
              Published plan unavailable or inconsistent. No workouts can be started.
            </Notice>
          ) : (
            <Stack gap="3">
              <Flex gap="3" wrap="wrap" align="center" fontSize="sm" color="fg.muted">
                <Text>{view.total} sessions</Text>
                {enabled && <Text>{completedCount} completed</Text>}
                <Text>{view.upcomingCount} today or later</Text>
              </Flex>
              <Flex gap="2" wrap="wrap" role="group" aria-label="Published sessions filter">
                {(
                  [
                    ["upcoming", "Today & upcoming", view.upcomingCount],
                    ["history", "History", view.historyCount],
                    ["all", "All sessions", view.total],
                  ] as const
                ).map(([value, label, count]) => (
                  <Button
                    key={value}
                    size="sm"
                    variant={view.filter === value ? "subtle" : "outline"}
                    colorPalette={view.filter === value ? "teal" : "gray"}
                    aria-pressed={view.filter === value}
                    onClick={() => {
                      setFilter(value);
                      setPage(0);
                      setExpandedId(undefined);
                    }}
                  >
                    {label} ({count})
                  </Button>
                ))}
              </Flex>
              {view.items.length === 0 && <Notice>No sessions in this view.</Notice>}
              <Stack gap="0" role="list" aria-label="Published sessions">
                {view.items.map((workout) => {
                  const opened = expandedId === workout.executionId;
                  const isCompleted = enabled && completed.has(workout.executionId);
                  const source = opened ? sourceDay?.(workout.plannedLocalDate) : undefined;
                  const status = isCompleted
                    ? "Completed"
                    : !enabled
                      ? "Published"
                      : workout.plannedLocalDate < today
                        ? "Not completed"
                        : "Planned";
                  const title = workout.members
                    .slice(0, 2)
                    .map((member) => member.title)
                    .join(" · ");
                  return (
                    <Box key={workout.executionId} role="listitem" borderBottomWidth="1px" py="2">
                      <Grid
                        templateColumns={{
                          base: "minmax(0, 1fr) auto",
                          md: "6.5rem minmax(0, 1fr) auto auto",
                        }}
                        gap="2"
                        alignItems="center"
                      >
                        <Text fontSize="xs" color="fg.muted" whiteSpace="nowrap">
                          {workout.plannedLocalDate}
                        </Text>
                        <Box gridColumn={{ base: "1", md: "auto" }} minW="0">
                          <Text fontSize="sm" fontWeight="medium" overflowWrap="anywhere">
                            {title}
                            {workout.members.length > 2
                              ? ` +${workout.members.length - 2} more`
                              : ""}
                          </Text>
                        </Box>
                        <Badge
                          colorPalette={isCompleted ? "teal" : "gray"}
                          justifySelf="start"
                          gridRow={{ base: "1", md: "auto" }}
                          gridColumn={{ base: "2", md: "auto" }}
                        >
                          {status}
                        </Badge>
                        <Button
                          size="xs"
                          variant="ghost"
                          justifySelf="end"
                          aria-expanded={opened}
                          aria-label={`${opened ? "Hide" : "Show"} details for ${title} on ${workout.plannedLocalDate}`}
                          gridColumn={{ base: "2", md: "auto" }}
                          gridRow={{ base: "2", md: "auto" }}
                          onClick={() => setExpandedId(opened ? undefined : workout.executionId)}
                        >
                          {opened ? "Hide" : "Details"}
                        </Button>
                      </Grid>
                      {opened && (
                        <Box mt="2">
                          <WorkoutDetails workout={workout} />
                          {source && (
                            <Stack gap="2" mt="3">
                              <Text fontSize="sm">Source · {source.label}</Text>
                              {source.edit && !isCompleted ? (
                                <Button
                                  alignSelf="start"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => void navigate(source.edit!)}
                                >
                                  Adjust future placement
                                </Button>
                              ) : (
                                <Text fontSize="xs" color="fg.muted">
                                  The occurrence or its shared source pattern is protected.
                                </Text>
                              )}
                            </Stack>
                          )}
                        </Box>
                      )}
                    </Box>
                  );
                })}
              </Stack>
              {view.filteredCount > 0 && (
                <Flex justify="space-between" gap="2" wrap="wrap" align="center">
                  <Text role="status" fontSize="xs" color="fg.muted">
                    Showing {view.start + 1}–{view.start + view.items.length} of{" "}
                    {view.filteredCount}
                  </Text>
                  {view.pageCount > 1 && (
                    <Flex gap="2" align="center">
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={view.page === 0}
                        onClick={() => {
                          setPage(view.page - 1);
                          setExpandedId(undefined);
                        }}
                      >
                        Previous
                      </Button>
                      <Text fontSize="xs">
                        {view.page + 1} / {view.pageCount}
                      </Text>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={view.page + 1 >= view.pageCount}
                        onClick={() => {
                          setPage(view.page + 1);
                          setExpandedId(undefined);
                        }}
                      >
                        Next
                      </Button>
                    </Flex>
                  )}
                </Flex>
              )}
            </Stack>
          )}
        </Panel>
      </Box>
    </Stack>
  );
};
