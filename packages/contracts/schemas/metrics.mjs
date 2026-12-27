import catalog from "../../../services/backend/pb_hooks/nutrition-contracts.cjs";
import { choice, date, operation, parameter, ref, text } from "./shared.mjs";

// The shared MCP response catalog owns the component evidence schema.
const report = catalog.metricsOutput;
const period = {
  ...report.properties.total,
  properties: {
    ...report.properties.total.properties,
    componentAdherence: ref("ComponentAdherence"),
  },
};
export const schemas = {
  ComponentAdherence: catalog.componentAdherence,
  TrainingMetricsReport: {
    ...report,
    properties: {
      ...report.properties,
      total: period,
      periods: { ...report.properties.periods, items: period },
    },
  },
};
const params = [
  parameter("view", choice("weekly", "block", "program", "custom"), "query"),
  parameter("program", text, "query", false),
  parameter("block", text, "query", false),
  parameter("start", date, "query", false),
  parameter("end", date, "query", false),
];
export const paths = Object.fromEntries(
  [
    ["/api/paideuo/metrics", "trainingMetrics", false],
    ["/api/paideuo/v1/metrics", "trainingMetricsV1", false],
    ["/api/paideuo/v1/service/metrics", "serviceTrainingMetrics", true],
  ].map(([path, id, service]) => [
    path,
    {
      get: operation(
        id,
        "Metrics",
        "Read training metrics for the selected period",
        ref("TrainingMetricsReport"),
        {
          parameters: service
            ? params
            : [
                ...params,
                parameter("analysis", { type: "boolean" }, "query", false),
                parameter("focus", choice("strength", "aerobic"), "query", false),
              ],
          errors: [400, 404, 409, 429, ...(service ? [403] : [])],
          ...(service ? { security: [{ nutritionServiceToken: [] }] } : {}),
          description:
            "Reports session compliance separately from explicit required-component participation, adherence and status coverage. Service credentials require metrics:read; nutrition totals additionally require nutrition:read.",
        },
      ),
    },
  ]),
);
