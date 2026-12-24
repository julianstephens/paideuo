import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "../../lib/api/request";
import { useSession } from "../auth/session";
import {
  parseSessionLibrary,
  validVersion,
  type SessionChain,
  type SessionVersion,
} from "./sessionReuseModel";
const endpoint = "/api/paideuo/v2/planning-workspace";
export const sessionLibraryKey = (owner: string) => ["session-library", owner] as const;
export const useSessionLibrary = () => {
  const session = useSession();
  const owner = session.status === "signed-in" ? session.ownerId : "";
  const client = useQueryClient();
  const key = sessionLibraryKey(owner);
  const query = useQuery({
    queryKey: key,
    enabled: !!owner,
    retry: false,
    queryFn: async ({ signal }) =>
      parseSessionLibrary(
        await apiRequest<{ sessionPrescription: SessionChain[] }>(
          endpoint,
          "GET",
          undefined,
          signal,
        ),
      ),
  });
  return { ...query, refresh: () => client.invalidateQueries({ queryKey: key }) };
};
export type SaveSessionRequest = {
  kind: "sessionPrescription";
  key: string;
  expectedVersion: number;
  operationId: string;
  payload: SessionVersion["payload"];
};
export const saveSessionVersion = async (request: SaveSessionRequest): Promise<SessionVersion> => {
  const v = await apiRequest<SessionVersion>(endpoint + "/save", "POST", request);
  if (
    !validVersion(v) ||
    v.key !== request.key ||
    v.version !== request.expectedVersion + 1 ||
    (JSON.stringify(v.payload) !== JSON.stringify(request.payload) &&
      JSON.stringify(sort(v.payload)) !== JSON.stringify(sort(request.payload)))
  )
    throw Error(
      "Session version receipt could not be verified. Refresh the library before using it.",
    );
  return v;
};
const sort = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sort)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, x]) => [k, sort(x)]),
        )
      : v;
