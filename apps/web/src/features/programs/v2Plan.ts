import { apiRequest } from "../../lib/api/request";
import { inspectV2PlanState } from "./v2PlanModel";

export const getV2PlanState = async (programId: string, signal?: AbortSignal) =>
  inspectV2PlanState(
    await apiRequest<unknown>(
      `/api/paideuo/programs/${encodeURIComponent(programId)}/v2/interchange/revision-state`,
      "GET",
      undefined,
      signal,
    ),
    programId,
  );
