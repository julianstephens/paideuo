import { apiRequest } from "../../lib/api/request";

export type Exercise = {
  id: string;
  name: string;
  isLoaded: boolean;
  equipment: "barbell" | "dumbbell" | "kettlebell" | "exercise band" | null;
  instructions: string;
};
export type ExerciseFields = Omit<Exercise, "id">;
export type ExerciseConversion = {
  kind: "scheduled" | "template" | "routine" | "program";
  resourceId: string;
  scheduledDate?: string;
  status: string;
  componentKey: string;
  name: string;
  classification: string | null;
};
export type ExerciseSetHistory = {
  date: string;
  sessionId: string;
  componentKey: string;
  setNumber: number;
  load: { value: number; unit: string };
  reps: string | null;
  recordedAt: number | null;
};

const path = "/api/paideuo/exercises";
export const exercisesKey = (ownerId: string) => ["exercises", ownerId] as const;
export const exercisesApi = {
  list: (signal?: AbortSignal) => apiRequest<Exercise[]>(path, "GET", undefined, signal),
  create: (fields: ExerciseFields) => apiRequest<Exercise>(path, "POST", fields),
  update: (id: string, fields: ExerciseFields) =>
    apiRequest<Exercise>(`${path}/${encodeURIComponent(id)}`, "PATCH", fields),
  history: (id: string) => apiRequest<{ exercise: Exercise; sets: ExerciseSetHistory[] }>(
    `${path}/${encodeURIComponent(id)}/history`, "GET"),
  conversionPreview: () => apiRequest<ExerciseConversion[]>(`${path}/conversion/preview`, "GET"),
  convert: (exerciseId: string, selections: ExerciseConversion[]) =>
    apiRequest<{ updated: number }>(`${path}/conversion`, "POST", {
      exerciseId,
      selections: selections.map(({ kind, resourceId, componentKey, name }) => ({
        kind, resourceId, componentKey, name,
      })),
    }),
};
