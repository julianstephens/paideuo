import { routeRead } from "../../lib/api/routeRead";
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
import type { ScheduleProgramContext, ScheduleRuntime } from "./schedulePlanning";

// No publication/runtime/workspace fan-out for a passive calendar. Discover
// all open programs only for the explicit drafts chooser. The other callers
// supply exact program ids from the compact overview.
export const useScheduleContexts = (ownerId: string, requestedIds: string[], discover: boolean) => {
  const enabled = discover || requestedIds.length > 0;
  const programs = useQuery({
    queryKey: programKeys.list(ownerId),
    ...routeRead(() => programsApi.list()),
    enabled,
    retry: false,
  });
  const summaries: ProgramSummary[] = Array.isArray(programs.data) ? programs.data : [];
  const ids = enabled
    ? [
        ...new Set([
          ...requestedIds,
          ...(discover
            ? summaries
                .filter((p) => p.nativeRuntime && (p.status === "active" || p.status === "draft"))
                .map((p) => p.id)
            : []),
        ]),
      ]
    : [];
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
        name: summary?.name ?? "Program",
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
      (enabled && programs.isPending) ||
      ids.some(
        (_, i) =>
          plans[i].isPending ||
          runtimes[i].isPending ||
          (!!plans[i].data && !runtimes[i].isPending && workspaces[i].isPending),
      ),
    unavailable:
      (enabled && programs.isError) ||
      ids.some((_, i) => plans[i].isError || runtimes[i].isError || workspaces[i].isError),
  };
};
