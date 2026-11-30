import type { FoodChange, FoodMutation } from "./foods";

export const nutritionOperation = <Change>(
  change: Change,
  failed?: { change: Change; operationId: string },
) =>
  failed && JSON.stringify(failed.change) === JSON.stringify(change)
    ? failed
    : { change, operationId: crypto.randomUUID() };

export const foodMutation = (change: FoodChange, failed?: FoodMutation): FoodMutation => {
  const operation = nutritionOperation(change, failed);
  if (failed && operation === failed) return failed;
  return {
    ...operation,
    externalId:
      change.action === "create" || change.action === "duplicate" ? crypto.randomUUID() : undefined,
  };
};
