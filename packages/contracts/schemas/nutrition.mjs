import catalog from "../../../services/backend/pb_hooks/nutrition-contracts.cjs";
import { choice, noStore, nullable, object, operation, ref } from "./shared.mjs";

const tag = "Nutrition";
export const schemas = {};
export const paths = {};

for (const name of catalog.publishedOperations) {
  const { method, path, inputSchema, outputSchema, scope } = catalog.restContract(name);
  const { description } = catalog.mcpContract(name);
  const modelName =
    "Nutrition" +
    name
      .split(/[._-]/)
      .map((part) => part[0].toUpperCase() + part.slice(1))
      .join("");
  const request = modelName + "Request";
  const response = modelName + "Response";
  schemas[request] = inputSchema;
  schemas[response] = outputSchema;
  const isPrediction = name === "foods.predict-macros";
  const errors = [400, 404, ...(scope === "nutrition:write" ? [409] : []), 429];
  const headers = isPrediction ? noStore : undefined;
  paths[path] = {
    [method.toLowerCase()]: operation(modelName, tag, description, ref(response), {
      body: isPrediction ? { ...inputSchema, additionalProperties: true } : ref(request),
      errors,
      headers,
      description: isPrediction
        ? "The session adapter trims text and forwards the recognized fields to the nutrition service."
        : undefined,
    }),
  };
  paths[path.replace("/v1/", "/v1/service/")] = {
    [method.toLowerCase()]: operation("Service" + modelName, tag, description, ref(response), {
      body: ref(request),
      errors: [...errors, 403],
      headers,
      security: [{ nutritionServiceToken: [] }],
      description: "The service credential must have the " + scope + " grant.",
    }),
  };
}

const legacyUpdates = ["add", "rename", "remove"].map((action) => {
  const { inputSchema } = catalog.restContract("categories." + action);
  const schemaName = "LegacyFoodCategories" + action[0].toUpperCase() + action.slice(1);
  schemas[schemaName] = object(
    {
      action: choice(action),
      ...inputSchema.properties,
      operationId: nullable(inputSchema.properties.operationId),
    },
    ["action", ...inputSchema.required.filter((field) => field !== "operationId")],
  );
  return ref(schemaName);
});

paths["/api/paideuo/v1/nutrition/food-categories"] = {
  get: operation(
    "listLegacyFoodCategories",
    tag,
    "Read the legacy food category preferences",
    ref("NutritionCategoriesListResponse"),
    { errors: [429] },
  ),
  put: operation(
    "updateLegacyFoodCategories",
    tag,
    "Apply a legacy add, rename or remove action",
    ref("NutritionCategoriesListResponse"),
    {
      body: { oneOf: legacyUpdates },
      errors: [400, 409, 429],
      description:
        "The adapter trims category names. An omitted or null operation ID is generated on the server. Supply an ID to make retries replay the original response.",
    },
  ),
};
