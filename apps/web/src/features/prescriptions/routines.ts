import { apiRequest } from "../../lib/api/request";
import type { PrescriptionComponent, RoutinePlacement } from "./components";

export type Routine = {
  id: string;
  name: string;
  components: PrescriptionComponent[];
};

const endpoint = "/api/paideuo/routines";
export const createRoutineKey = ["routines", "create"] as const;
export const routineKey = (ownerId: string) => ["routines", ownerId] as const;

export const routinesApi = {
  list: (signal?: AbortSignal) => apiRequest<Routine[]>(endpoint, "GET", undefined, signal),
  create: (name: string, components: PrescriptionComponent[]) =>
    apiRequest<Routine>(endpoint, "POST", { name, components }),
  update: (id: string, name: string, components: PrescriptionComponent[]) =>
    apiRequest<Routine>(`${endpoint}/${encodeURIComponent(id)}`, "PATCH", { name, components }),
  remove: (id: string) => apiRequest(`${endpoint}/${encodeURIComponent(id)}`, "DELETE"),
};

export const groupComponents = <T extends { routine?: RoutinePlacement }>(components: T[]) => {
  const groups: { routine?: RoutinePlacement; entries: T[] }[] = [];
  for (const component of components) {
    const previous = groups.at(-1);
    if (component.routine && previous?.routine?.id === component.routine.id) {
      previous.entries.push(component);
    } else {
      groups.push({ routine: component.routine, entries: [component] });
    }
  }
  return groups;
};
