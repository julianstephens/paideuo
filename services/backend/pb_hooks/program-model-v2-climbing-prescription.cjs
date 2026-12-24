/* oxlint-disable import/no-commonjs */
// Targets describe planned climbing work, never inferred attempts or results.
const schema = {
  type: "object",
  additionalProperties: false,
  properties: {
    problemCount: { type: "integer", minimum: 1, maximum: 1000 },
    maxAttemptsPerProblem: { type: "integer", minimum: 1, maximum: 1000 },
    maxTotalAttempts: { type: "integer", minimum: 1, maximum: 10000 },
    restSeconds: { type: "integer", minimum: 0, maximum: 86400 },
    selectionCriteria: { type: "string", minLength: 1, maxLength: 2000 },
    stoppingConditions: { type: "array", maxItems: 30, items: { type: "string", minLength: 1, maxLength: 500 } },
  },
};
const valid = (v) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length > 0 &&
  Object.keys(v).every((k) => Object.hasOwn(schema.properties, k)) &&
  Object.entries(v).every(([k, value]) => {
    const s = schema.properties[k];
    if (s.type === "integer") return Number.isSafeInteger(value) && value >= s.minimum && value <= s.maximum;
    if (s.type === "string") return typeof value === "string" && !!value.trim() && value.length <= s.maxLength;
    return Array.isArray(value) && value.length > 0 && value.length <= s.maxItems &&
      value.every((item) => typeof item === "string" && !!item.trim() && item.length <= s.items.maxLength);
  }) &&
  (v.problemCount === undefined || v.maxTotalAttempts === undefined || v.maxTotalAttempts >= v.problemCount);
module.exports = { schema, valid };
