import { useQueries, useQuery } from "@tanstack/react-query";
import { apiRequest } from "../../lib/api/request";
import { programKeys, programsApi, type ProgramSummary } from "../programs/programs";
import {
  inspectPublishedWorkspace,
  type PublishedWorkspace,
} from "../programs/PublishedProgramMatrix";
import {
  inspectV2PublishedPlan,
  publishedWorkspaceIdentity,
} from "../programs/v2PublishedPlanModel";
import type { CalendarSession } from "./scheduling";
import type { ScheduleProgramContext, ScheduleRuntime } from "./schedulePlanning";

// Discover active native programs even on a rest-only week. For historical
// dates, inspect only programs actually represented in the calendar report.
export const useScheduleContexts = (ownerId: string, sessions: CalendarSession[]) => {
  const programs = useQuery({
    queryKey: programKeys.list(ownerId),
    queryFn: ({ signal }) => programsApi.list(signal),
    retry: false,
  });
  const summaries: ProgramSummary[] = Array.isArray(programs.data) ? programs.data : [];
  const ids = [
    ...new Set([
      ...summaries
        .filter((p) => p.nativeRuntime && (p.status === "active" || p.status === "draft"))
        .map((p) => p.id),
      ...sessions.flatMap((s) =>
        s.programId &&
        (s.id.startsWith("v2-runtime:") ||
          (s.id.startsWith("v2-history:") &&
            summaries.some((p) => p.id === s.programId && p.nativeRuntime)))
          ? [s.programId]
          : [],
      ),
    ]),
  ];
  const plans = useQueries({
    queries: ids.map((id) => ({
      queryKey: ["programs", ownerId, "v2-published", id],
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
        inspectV2PublishedPlan(
          await apiRequest<unknown>(
            "/api/paideuo/programs/" + encodeURIComponent(id) + "/v2/published-executions",
            "GET",
            undefined,
            signal,
          ),
          id,
        ),
      retry: false,
    })),
  });
  const runtimes = useQueries({
    queries: ids.map((id) => ({
      queryKey: ["programs", ownerId, "v2-runtime", id],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiRequest<ScheduleRuntime & { programId: string }>(
          "/api/paideuo/programs/" + encodeURIComponent(id) + "/v2/runtime",
          "GET",
          undefined,
          signal,
        ),
      retry: false,
    })),
  });
  const workspaces = useQueries({
    queries: ids.map((id, i) => ({
      queryKey: [
        "programs",
        ownerId,
        "published-workspace",
        id,
        publishedWorkspaceIdentity(plans[i].data ?? [], runtimes[i].data?.authorityVersion),
      ],
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
        inspectPublishedWorkspace(
          await apiRequest<PublishedWorkspace>(
            "/api/paideuo/programs/" + encodeURIComponent(id) + "/v2/published-workspace",
            "GET",
            undefined,
            signal,
          ),
          id,
          plans[i].data ?? [],
        ),
      enabled: !!plans[i].data && !runtimes[i].isPending,
      retry: false,
    })),
  });
  const contexts: ScheduleProgramContext[] = ids.flatMap((id, i) => {
    const workspace = workspaces[i].data;
    const workouts = plans[i].data;
    const summary = summaries.find((p) => p.id === id);
    const runtime = runtimes[i].data;
    if (!workspace || !workouts) return [];
    return [
      {
        programId: id,
        name: summary?.name ?? sessions.find((s) => s.programId === id)?.programName ?? "Program",
        status: programs.isError ? undefined : summary?.status,
        workspace,
        workouts,
        runtime:
          !runtimes[i].isError &&
          !plans[i].isError &&
          !workspaces[i].isError &&
          runtime?.programId === id &&
          Array.isArray(runtime.completedExecutionIds)
            ? runtime
            : undefined,
      },
    ];
  });
  return {
    contexts,
    loading:
      programs.isPending ||
      ids.some((_, i) => plans[i].isPending || runtimes[i].isPending || workspaces[i].isFetching),
    unavailable:
      programs.isError ||
      ids.some((_, i) => plans[i].isError || runtimes[i].isError || workspaces[i].isError),
  };
};
