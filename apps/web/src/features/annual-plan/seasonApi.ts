import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "../../lib/api/request";
import { useSession } from "../auth/session";
import {
  parseWorkspace,
  verifiedReceipt,
  type Kind,
  type SaveRequest,
  type Version,
  type Workspace,
} from "./seasonModel";
export const planningKey = (owner: string) => ["athlete-planning", owner] as const;
const endpoint = "/api/paideuo/v2/planning-workspace";
export const useSeasonWorkspace = (enabled = true) => {
  const session = useSession();
  const owner = session.status === "signed-in" ? session.ownerId : "";
  const client = useQueryClient();
  const key = planningKey(owner);
  const query = useQuery({
    queryKey: key,
    enabled: !!owner && enabled,
    retry: false,
    queryFn: async ({ signal }) =>
      parseWorkspace(await apiRequest<Workspace>(endpoint, "GET", undefined, signal)),
  });
  return { ...query, owner, refresh: () => client.invalidateQueries({ queryKey: key }) };
};
export const savePlanning = async <K extends Kind>(request: SaveRequest<K>) =>
  verifiedReceipt(request, await apiRequest<Version<K>>(endpoint + "/save", "POST", request));
