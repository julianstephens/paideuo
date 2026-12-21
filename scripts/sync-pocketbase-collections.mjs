import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const PREFIX = "paideuo_";
const SUPERUSER_LOGIN = "/api/collections/_superusers/auth-with-password";

async function superuserLoginFailure(response) {
  const ray = response.headers?.get("cf-ray");
  const trace = ray && /^[0-9a-f]+-[a-z0-9]+$/i.test(ray) ? ` Cloudflare Ray ID ${ray}.` : "";
  if (response.headers?.get("cf-mitigated") === "challenge") {
    return ` Cloudflare challenged the runner. Check Cloudflare security events.${trace}`;
  }
  const body = response.headers?.get("content-type")?.includes("application/json")
    ? await response.json().catch(() => null)
    : null;
  if (response.status === 401 && typeof body?.mfaId === "string") {
    return ` PocketBase requires a second authentication factor for this account.${trace}`;
  }
  if (response.status !== 403) return trace;
  if (body?.message === "The collection is not configured to allow password authentication.") {
    return ` Password authentication is disabled for PocketBase superusers.${trace}`;
  }
  if (
    body?.message === "The request doesn't satisfy the collection requirements to authenticate."
  ) {
    return ` The PocketBase superuser authentication rule rejected the request.${trace}`;
  }
  if (body?.status === 403 && typeof body.message === "string") {
    return ` Check PocketBase Logs for this login and compare the recorded client IP with the superuser IP allowlist.${trace}`;
  }
  return ` Check PocketBase Logs and the reverse proxy or Cloudflare security events for this login.${trace}`;
}

// PocketBase imports replace the collections included in the payload. Merge
// fields/indexes with the live collection before importing; never include any
// collection belonging to another application or delete missing definitions.
const stable = (value) =>
  JSON.stringify(value, (_key, entry) =>
    entry && !Array.isArray(entry) && typeof entry === "object"
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)))
      : entry,
  );

const indexName = (statement) => {
  const match =
    /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?\s+ON\s+/i.exec(
      statement,
    );
  if (!match) throw new Error("Unsupported index statement in schema export");
  return match[1];
};

export function mergeCollection(desired, live) {
  if (desired.name !== live.name || desired.id !== live.id || desired.type !== live.type) {
    throw new Error(`Collection identity/type mismatch: ${desired.name}`);
  }
  if (!Array.isArray(desired.fields) || !Array.isArray(live.fields)) {
    throw new Error(`Missing fields for ${desired.name}`);
  }
  const desiredFields = new Map(desired.fields.map((field) => [field.name, field]));
  if (desiredFields.size !== desired.fields.length) {
    throw new Error(`Duplicate field in export: ${desired.name}`);
  }
  const existingFields = new Map(live.fields.map((field) => [field.name, field]));
  const fields = live.fields.map((field) => {
    const proposed = desiredFields.get(field.name);
    if (!proposed) return field; // never delete live fields absent in this repo snapshot
    if (proposed.type !== field.type || (proposed.id && proposed.id !== field.id)) {
      throw new Error(`Unsafe field identity/type change: ${desired.name}.${field.name}`);
    }
    return { ...field, ...proposed, id: field.id };
  });
  for (const field of desired.fields) {
    if (!existingFields.has(field.name)) {
      if ([...existingFields.values()].some((other) => other.id === field.id)) {
        throw new Error(`Field ID collision: ${desired.name}.${field.name}`);
      }
      fields.push(field);
    }
  }
  const indexes = [...(live.indexes || [])];
  const locations = new Map(indexes.map((entry, i) => [indexName(entry), i]));
  for (const entry of desired.indexes || []) {
    const name = indexName(entry);
    if (locations.has(name)) indexes[locations.get(name)] = entry;
    else {
      locations.set(name, indexes.length);
      indexes.push(entry);
    }
  }
  // Live-only fields and indexes survive. The repo controls matching definitions
  // and collection-level rules. Server-managed timestamps remain untouched.
  return {
    ...live,
    ...desired,
    id: live.id,
    fields,
    indexes,
    ...(live.created ? { created: live.created } : {}),
    ...(live.updated ? { updated: live.updated } : {}),
  };
}

export function planCollectionImport(exported, live) {
  if (!Array.isArray(exported) || !Array.isArray(live)) {
    throw new Error("Expected arrays of PocketBase collections");
  }
  const liveByName = new Map(live.map((item) => [item.name, item]));
  const liveById = new Map(live.map((item) => [item.id, item]));
  const seenNames = new Set();
  const seenIds = new Set();
  const changes = [];
  const created = [];
  const updated = [];
  for (const collection of exported) {
    if (
      !collection ||
      !collection.name?.startsWith(PREFIX) ||
      !collection.id ||
      !collection.type ||
      !Array.isArray(collection.fields)
    ) {
      throw new Error("Export contains a collection outside Paideuo or an incomplete definition");
    }
    if (seenNames.has(collection.name) || seenIds.has(collection.id)) {
      throw new Error(`Duplicate collection in export: ${collection.name}`);
    }
    seenNames.add(collection.name);
    seenIds.add(collection.id);
    const existing = liveByName.get(collection.name);
    if (!existing) {
      if (liveById.has(collection.id)) {
        throw new Error(`Collection ID collision with ${liveById.get(collection.id).name}`);
      }
      changes.push(collection);
      created.push(collection.name);
    } else {
      if (existing.id !== collection.id) {
        throw new Error(`Existing collection ID differs for ${collection.name}; refusing import`);
      }
      const merged = mergeCollection(collection, existing);
      if (stable(merged) !== stable(existing)) {
        changes.push(merged);
        updated.push(collection.name);
      }
    }
  }
  return { changes, created, updated, skipped: exported.length - changes.length };
}

export async function synchronizeCollections({
  exported,
  baseUrl,
  email,
  password,
  cfAccessClientId,
  cfAccessClientSecret,
  fetchImpl = fetch,
}) {
  if (!baseUrl?.startsWith("https://") || !email || !password) {
    throw new Error("PocketBase HTTPS URL and superuser credentials are required");
  }
  const clientId = cfAccessClientId?.trim();
  const clientSecret = cfAccessClientSecret?.trim();
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new Error(
      "Set both CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET for Cloudflare Access",
    );
  }
  const accessHeaders =
    clientId && clientSecret
      ? { "CF-Access-Client-Id": clientId, "CF-Access-Client-Secret": clientSecret }
      : {};
  const base = baseUrl.replace(/\/$/, "");
  async function jsonRequest(route, options = {}) {
    const response = await fetchImpl(base + route, {
      ...options,
      headers: { ...accessHeaders, ...options.headers },
      redirect: "manual",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      const detail = route === SUPERUSER_LOGIN ? await superuserLoginFailure(response) : "";
      throw new Error(`PocketBase ${route} returned HTTP ${response.status}.${detail}`);
    }
    if (response.status === 204) return null;
    return response.json();
  }
  const auth = await jsonRequest(SUPERUSER_LOGIN, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identity: email, password }),
  });
  if (!auth?.token) throw new Error("PocketBase superuser authentication failed");
  const headers = { Authorization: auth.token };
  async function loadCollections() {
    const all = [];
    for (let page = 1; page <= 100; page++) {
      const response = await jsonRequest(`/api/collections?page=${page}&perPage=200`, { headers });
      if (
        !Array.isArray(response?.items) ||
        !Number.isInteger(response.totalPages) ||
        response.totalPages < 1
      ) {
        throw new Error("Invalid paginated PocketBase schema response");
      }
      all.push(...response.items);
      if (page >= response.totalPages) return all;
    }
    throw new Error("Unexpectedly large PocketBase schema");
  }
  const initial = await loadCollections();
  // An activated V2 database must use explicitly reviewed native migrations.
  // Merely merging collections can rebuild tables, losing SQLite write fences
  // or recreating retired rehearsal storage. Refuse even a V2-ready schema.
  if (initial.some((collection) => collection.name === "paideuo_v2_cutover_authority")) {
    throw new Error(
      "V2 authority schema detected; legacy collection import is disabled. Use the reviewed native upgrade and skip schema synchronization.",
    );
  }
  const planned = planCollectionImport(exported, initial);
  if (!planned.changes.length) return planned;
  const latest = await loadCollections();
  if (stable(initial) !== stable(latest)) {
    throw new Error("Live schema changed during preflight; refusing stale import");
  }
  await jsonRequest("/api/collections/import", {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ collections: planned.changes, deleteMissing: false }),
  });
  const after = await loadCollections();
  for (const item of planned.changes) {
    const actual = after.find((other) => other.name === item.name && other.id === item.id);
    if (!actual) throw new Error(`PocketBase did not synchronize ${item.name}`);
    const expectedFields = item.fields || [];
    for (const field of expectedFields) {
      if (!actual.fields?.some((other) => other.name === field.name)) {
        throw new Error(`Missing field after import: ${item.name}.${field.name}`);
      }
    }
  }
  // Non-Paideuo collections must remain structurally unchanged.
  const foreignBefore = initial.filter((item) => !item.name.startsWith(PREFIX));
  const foreignAfter = after.filter((item) => !item.name.startsWith(PREFIX));
  if (stable(foreignBefore) !== stable(foreignAfter)) {
    throw new Error("Schema outside Paideuo changed during synchronization");
  }
  return planned;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const exported = JSON.parse(readFileSync("services/backend/paideuo-collections.json", "utf8"));
  const result = await synchronizeCollections({
    exported,
    baseUrl: process.env.PB_SCHEMA_URL,
    email: process.env.PB_SUPERUSER_EMAIL,
    password: process.env.PB_SUPERUSER_PASSWORD,
    cfAccessClientId: process.env.CF_ACCESS_CLIENT_ID,
    cfAccessClientSecret: process.env.CF_ACCESS_CLIENT_SECRET,
  });
  console.log(
    `Paideuo schema: ${result.created.length} created; ${result.updated.length} updated; ${result.skipped} unchanged.`,
  );
}
