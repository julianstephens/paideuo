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

export type ExerciseHistory = {
  exercise: Exercise;
  sets: ExerciseSetHistory[];
  occurrences: {
    date: string;
    sessionId: string;
    componentKey: string;
    durationMin: number | null;
    reps: string | null;
    rpe: number | null;
    sets: number | null;
  }[];
  statistics: { occurrences: number; reps: number | null; meanRpe: number | null };
};

const path = "/api/paideuo/exercises";
export const exercisesKey = (ownerId: string) => ["exercises", ownerId] as const;
export const exercisesApi = {
  list: (signal?: AbortSignal) => apiRequest<Exercise[]>(path, "GET", undefined, signal),
  create: (fields: ExerciseFields) => apiRequest<Exercise>(path, "POST", fields),
  update: (id: string, fields: ExerciseFields) =>
    apiRequest<Exercise>(`${path}/${encodeURIComponent(id)}`, "PATCH", fields),
  history: (
    id: string,
    filters: { start?: string; before?: string; program?: string; block?: string } = {},
  ) => {
    const query = new URLSearchParams();
    Object.entries(filters).forEach(([key, value]) => {
      if (value) query.set(key, value);
    });
    return apiRequest<ExerciseHistory>(`${path}/${encodeURIComponent(id)}/history?${query}`, "GET");
  },
  conversionPreview: () => apiRequest<ExerciseConversion[]>(`${path}/conversion/preview`, "GET"),
  convert: (exerciseId: string, selections: ExerciseConversion[]) =>
    apiRequest<{ updated: number }>(`${path}/conversion`, "POST", {
      exerciseId,
      selections: selections.map(({ kind, resourceId, componentKey, name }) => ({
        kind,
        resourceId,
        componentKey,
        name,
      })),
    }),
};
