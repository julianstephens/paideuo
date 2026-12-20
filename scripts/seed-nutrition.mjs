// Food, recipes, and meal logs use the independent nutrition API.
import { setTimeout } from "node:timers/promises";
import { ClientResponseError } from "pocketbase";

export const nutritionPath = "/api/paideuo/v1/nutrition";

export const nutritionPost = async (pb, operation, body) => {
  const maxRetries = 3;
  for (let retries = 0; ; retries++) {
    try {
      return await pb.send(`${nutritionPath}/${operation}`, { method: "POST", body });
    } catch (error) {
      if (
        !(error instanceof ClientResponseError) ||
        error.status !== 429 ||
        retries === maxRetries
      ) {
        throw error;
      }
      console.log("Nutrition rate limit reached. Retrying in 60 seconds.");
      await setTimeout(60_000);
    }
  }
};
