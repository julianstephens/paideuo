import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * PocketBase's bulk import REPLACES any supplied existing collection.
 * deleteMissing=false does NOT protect supplied existing collections.
 * This script sends ONLY definitions that don't exist on the server.
 */
export function selectNewCollections(exported, live) {
  if (!Array.isArray(exported) || !Array.isArray(live)) {
    throw new Error("Expected arrays of PocketBase collection definitions");
  }
  const existingNames = new Map(live.map(item => [item.name, item.id]));
  const existingIds = new Map(live.map(item => [item.id, item.name]));
  const seenNames = new Set();
  const seenIds = new Set();
  const selected = [];
  for (const collection of exported) {
    if (!collection || !collection.name || !collection.id || !collection.type) {
      throw new Error("Export has an incomplete collection definition");
    }
    if (seenNames.has(collection.name) || seenIds.has(collection.id)) {
      throw new Error(`Duplicate collection in export: ${collection.name}`);
    }
    seenNames.add(collection.name);
    seenIds.add(collection.id);
    if (existingNames.has(collection.name)) {
      if (existingNames.get(collection.name) !== collection.id) {
        throw new Error(`Existing collection ID differs for ${collection.name}; refusing import`);
      }
      continue; // never send an existing collection to the replace-and-create endpoint
    }
    if (existingIds.has(collection.id)) {
      throw new Error(`ID collision with existing ${existingIds.get(collection.id)}`);
    }
    selected.push(collection);
  }
  return selected;
}

export async function synchronizeNewCollections({
  exported, baseUrl, email, password, fetchImpl = fetch,
}) {
  if (!baseUrl?.startsWith("https://") || !email || !password) {
    throw new Error("PocketBase HTTPS URL and superuser credentials are required");
  }
  const base = baseUrl.replace(/\/$/, "");
  async function jsonRequest(route, options = {}) {
    const response = await fetchImpl(base + route, {
      ...options,
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      throw new Error(`PocketBase ${route} returned HTTP ${response.status}`);
    }
    if (response.status === 204) return null;
    return response.json();
  }
  const auth = await jsonRequest("/api/collections" /* replaced below */, { method: "GET" });
  return auth;
}
