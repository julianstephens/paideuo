import type { components } from "../../../../../packages/contracts/generated/api";
import type { NutritionDaySummary } from "../nutrition/consumed";
import type { macroLabels } from "../nutrition/targets";
import type { ComplianceTotals } from "./compliance";

export const nutritionMetricLabels = {
  calories: "Manual check-in calories",
  proteinGrams: "Manual check-in protein",
  mealTiming: "Meal timing",
  skippedMeals: "Skipped meals",
  morningWeightKg: "Morning body weight",
  hunger: "Hunger",
  digestion: "Digestion",
  energy: "Energy",
  trainingRecovery: "Training recovery",
} as const;

type NutritionMetric = keyof typeof nutritionMetricLabels;
export const nutritionMetricKeys = Object.keys(nutritionMetricLabels) as NutritionMetric[];
export const isNutritionMeasurement = (metric: Metric): metric is NutritionMetric =>
  Object.hasOwn(nutritionMetricLabels, metric);

export const metricLabels = {
  duration: "Planned and actual duration",
  load: "Session load",
  completion: "Session completion and adherence",
  sleep: "Sleep duration",
  fatigue: "Fatigue",
  soreness: "Muscle soreness",
  nutrition: "Nutrition adequacy",
  intensity: "Planned intensity",
  ...nutritionMetricLabels,
} as const;

export type Metric = keyof typeof metricLabels;
export const metricKeys = Object.keys(metricLabels) as Metric[];
export const isCheckInMetric = (metric: Metric) =>
  isNutritionMeasurement(metric) || ["sleep", "fatigue", "soreness", "nutrition"].includes(metric);
export const metricsKey = (ownerId: string) => ["metrics", ownerId] as const;

type Window = { start: string; end: string };
type RecoveryValue = { mean: number | null; count: number };
type FoodMeasurement = { total: number | null; average: number | null; days: number };
export type FoodNutrition = {
  days: number;
  loggedDays: number;
  plannedDays: number;
  activePlanDays: number;
  macros: Record<
    keyof typeof macroLabels,
    {
      planned: FoodMeasurement & { partialDays: number };
      consumed: FoodMeasurement & { partialDays: number };
      target: FoodMeasurement;
      attainment: { ratio: number | null; days: number };
      planDifference: FoodMeasurement;
    }
  >;
};
export type PeriodNormalization = {
  calendarDays: number | null;
  plannedMinutesPerDay: number | null;
  actualMinutesPerDay: number | null;
  sessionLoadPerDay: number | null;
};
export type TrackEvidence = {
  tracks: {
    trackKey: string;
    name: string;
    contributions: number;
    contributionsInCompletedSessions: number;
    recordedComponents: number;
    timedActiveMs: number | null;
    sources: { sessionId: string; date: string }[];
  }[];
  measuredSessions: number;
  unknownSessions: number;
  sessionActiveMs: number | null;
  attributedActiveMs: number | null;
  unattributedActiveMs: number | null;
};
export type ComponentAdherence = components["schemas"]["ComponentAdherence"];
export type MetricsTotal = {
  componentAdherence?: ComponentAdherence;
  normalization?: PeriodNormalization;
  foodNutrition?: FoodNutrition | null;
  compliance: ComplianceTotals;
  load: number | null;
  measuredLoad: number;
  averageRpe: number | null;
  measuredRpe: number;
  recovery: Record<"sleepHours" | "fatigue" | "soreness", RecoveryValue>;
  nutritionMeasurements: Record<NutritionMetric, { value: number | null; count: number }>;
  nutrition: Record<"adequate" | "likely_insufficient" | "unsure", number>;
};
export type MetricsPeriod = MetricsTotal & {
  id: string;
  label: string;
  window: Window | null;
  reviewId?: string;
  trackEvidence?: TrackEvidence;
  protectedRestDays?: number | null;
};
export type AnalysisCounts = components["schemas"]["MeasurementCompleteness"]["counts"];
export type AnalysisEvidence = {
  adherenceGroups?: {
    name: string;
    completed: number;
    due: number;
    scheduled: number;
    adherence: number | null;
  }[];
  counts: AnalysisCounts;
  groups: (AnalysisCounts & { name: string })[];
  rows: {
    id: string;
    date: string;
    title: string;
    completeness: components["schemas"]["MeasurementCompleteness"];
    notReached: { measurement: components["schemas"]["MeasurementReference"]; component: string }[];
    hasTiming: boolean;
  }[];
  restDays: number;
  completed: number;
  strengthVolumeKg: number | null;
  measuredSets: number;
};
export type MetricsReport = {
  trackEvidence?: TrackEvidence;
  protectedRestDays?: number | null;
  analysis?: AnalysisEvidence;
  analysisFocus?: "strength" | "aerobic" | null;
  window: Window | null;
  blockId: string | null;
  blocks: { id: string; label: string }[];
  unassigned: number;
  total: MetricsTotal;
  periods: MetricsPeriod[];
  days: MetricsPeriod[];
  nutritionDays?: (NutritionDaySummary & { foodNutrition: FoodNutrition })[];
};

export type ComparedBlock = MetricsPeriod & {
  durationWeeks: number | null;
  weeks: (MetricsPeriod & { position: number })[];
};
