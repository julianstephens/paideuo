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
  const authResponse = await jsonRequest("/api/collections/_superusers/auth-with-password", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identity: email, password }),
  });
  const token = authResponse?.token;
  if (typeof token !== "string" || !token) {
    throw new Error("PocketBase superuser authentication did not return a token");
  }
  const headers = { Authorization: token };
  const loadCollections = async () => {
    const all = [];
    for (let page = 1; page <= 100; page++) {
      const response = await jsonRequest(`/api/collections?page=${page}&perPage=200`, { headers });
      if (!Array.isArray(response?.items)) throw new Error("Invalid collections list response");
      all.push(...response.items);
      if (page >= response.totalPages) return all;
    }
    throw new Error("Unexpectedly large PocketBase schema");
  };
  const current = await loadCollections();
  const additions = selectNewCollections(exported, current);
  if (additions.length === 0) {
    return { created: [], skipped: exported.length };
  }
  // Recheck directly before submitting, to refuse stale plans or name collisions.
  const latest = await loadCollections();
  const rechecked = selectNewCollections(exported, latest);
  if (rechecked.length !== additions.length ||
      rechecked.some((item, index) => item.id !== additions[index].id)) {
    throw new Error("Live schema changed during synchronization; refusing stale import");
  }
  await jsonRequest("/api/collections/import", {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ collections: additions, deleteMissing: false }),
  });
  const after = await loadCollections();
  for (const collection of additions) {
    if (!after.some(item => item.id === collection.id && item.name === collection.name)) {
      throw new Error(`PocketBase did not create ${collection.name}`);
    }
  }
  return { created: additions.map(item => item.name), skipped: exported.length - additions.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const exported = JSON.parse(readFileSync(
    "services/backend/paideuo-collections.json", "utf8",
  ));
  const result = await synchronizeNewCollections({
    exported,
    baseUrl: process.env.PB_SCHEMA_URL,
    email: process.env.PB_SUPERUSER_EMAIL,
    password: process.env.PB_SUPERUSER_PASSWORD,
  });
  console.log(`Existing collections left unchanged: ${result.skipped}; created: ${result.created.join(", ") || "none"}`);
}
