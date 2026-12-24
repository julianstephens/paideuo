import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import observationStorage from "../services/backend/pb_hooks/program-model-v2-observation-storage.cjs";

// The source revision used for the initial production V2 cutover. This is a
// reviewed source baseline, not a claim that Git can inspect the live schema.
export const INITIAL_SCHEMA_REF = "5549149c705d089123af68ae78ba50c3478c1d3b";
const schemaPaths = ["services/backend/paideuo-collections.json", "services/backend/pb_migrations"];
export function verifySchemaBaseline(reviewedRef = INITIAL_SCHEMA_REF, cwd = process.cwd()) {
  assert(
    /^[a-f0-9]{40}$/.test(reviewedRef),
    "PB_REVIEWED_SCHEMA_REF must be a full reviewed commit SHA.",
  );
  const git = (...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
  assert(
    git("cat-file", "-t", reviewedRef).stdout?.trim() === "commit",
    "Reviewed schema commit is unavailable.",
  );
  assert(
    git("merge-base", "--is-ancestor", reviewedRef, "HEAD").status === 0,
    "Reviewed schema commit must be an ancestor of this release.",
  );
  assert(
    git("diff", "--quiet", reviewedRef, "HEAD", "--", ...schemaPaths).status === 0,
    "Release schema differs from reviewed baseline. Rehearse and apply the explicit native upgrade first; set PB_REVIEWED_SCHEMA_REF only after verification.",
  );
}

export const requiredHooks = [
  "mcp-tools.js",
  "performance-measurements-v1.pb.js",
  "performance-measurements-v1.js",
  "programs.pb.js",
  "programs.js",
  "calendar.pb.js",
  "program-model-v2.pb.js",
  "program-model-v2-runtime.cjs",
  "program-model-v2-native-authority.cjs",
  "program-model-v2-native-create.cjs",
  "program-model-v2-cycle-structure.cjs",
  "program-model-v2-relative-day-authoring.cjs",
  "program-model-v2-workout-authoring.cjs",
  "program-model-v2-track-authoring.cjs",
  "program-model-v2-native-activation.cjs",
  "program-model-v2-native-read.cjs",
  "program-model-v2-revision-publication.cjs",
  "program-model-v2-successor-assessment.cjs",
  "program-model-v2-native-projection.cjs",
  "program-model-v2-native-calendar.cjs",
  "program-model-v2-consumer-contract.cjs",
  "program-model-v2-cutover.cjs",
  "program-model-v2-calendar-read.cjs",
  "program-model-v2-execution-evidence.cjs",
  "program-model-v2-heart-rate.cjs",
  "program-model-v2-review-evidence.cjs",
  "program-model-v2-analysis-periods.cjs",
];

export function hookManifest(root) {
  const paths = [];
  function walk(rel = "") {
    for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
      assert(/^[A-Za-z0-9_.-]+$/.test(entry.name), "Unsupported hook file name.");
      const path = rel ? rel + "/" + entry.name : entry.name;
      if (entry.isDirectory()) walk(path);
      else {
        assert(entry.isFile(), "Unsupported hook file type (symlinks are not deployable).");
        paths.push(path);
      }
    }
  }
  walk();
  for (const path of requiredHooks)
    assert(paths.includes(path), "Release missing required hook: " + path);
  return (
    paths
      .sort()
      .map(
        (path) =>
          createHash("sha256")
            .update(readFileSync(join(root, path)))
            .digest("hex") +
          "  ./" +
          path,
      )
      .join("\n") + "\n"
  );
}

export const protectedRoutes = [
  "/api/paideuo/programs",
  "/api/paideuo/calendar",
  "/api/paideuo/calendar/attention",
  "/api/paideuo/v2/published-programs",
  // The route must reject anonymous requests before looking up a record.
  "/api/paideuo/programs/000000000000000/v2/runtime",
  "/api/paideuo/programs/000000000000000/v2/activation/preview",
  "/api/paideuo/v1/performance-measurements/definitions",
];
const transient = new Set([502, 503, 504]);
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function verifyRoutes(
  baseUrl,
  { fetchImpl = fetch, sleep = defaultSleep, attempts = 20 } = {},
) {
  const base = new URL(baseUrl);
  assert(
    base.protocol === "https:" &&
      !base.username &&
      !base.password &&
      base.pathname === "/" &&
      !base.search &&
      !base.hash,
    "Expected production HTTPS origin without credentials.",
  );
  for (const route of ["/api/health", ...protectedRoutes]) {
    const health = route === "/api/health";
    const expected = health ? [200] : [401, 403];
    let verified = false;
    for (let i = 0; i < attempts; i++) {
      let response;
      try {
        response = await fetchImpl(new URL(route, base), {
          redirect: "manual",
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        // A refused connection during restart may be transient.
      }
      if (response && !transient.has(response.status)) {
        assert(
          expected.includes(response.status),
          route + " returned unexpected HTTP " + response.status,
        );
        assert(
          response.headers.get("content-type")?.includes("application/json"),
          route + " did not return a PocketBase JSON response.",
        );
        const body = await response.json().catch(() => null);
        assert(
          body &&
            (body.status ?? body.code) === response.status &&
            typeof body.message === "string" &&
            body.data &&
            typeof body.data === "object" &&
            !Array.isArray(body.data),
          route + " returned an invalid PocketBase response.",
        );
        verified = true;
        break;
      }
      if (i + 1 < attempts) await sleep(3000);
    }
    assert(verified, route + " did not become ready.");
  }
}

// The collection API cannot attest raw SQLite triggers or migration-only
// indexes. Those are verified on the stopped copy by the forward upgrade.
export const requiredLiveCollections = {
  paideuo_v2_cutover_authority: ["program"],
  paideuo_v2_activation_receipts: ["owner", "program", "publication_receipt", "basis_hash"],
  paideuo_v2_native_authority: [
    "owner",
    "program",
    "activation_receipt",
    "publication_receipt",
    "version",
  ],
  paideuo_v2_publication_selections: [
    "owner",
    "program",
    "authority",
    "publication_receipt",
    "version",
    "previous_selection",
  ],
  paideuo_v2_download_authority: [
    "owner",
    "program",
    "publication",
    "device_key",
    "execution_id",
    "snapshot_hash",
    "sequence",
  ],
  paideuo_v2_revisions: ["kind"],
  paideuo_v2_published_executions: [
    "reservation",
    "program",
    "logical_key",
    "execution_key",
    "revision",
  ],
  paideuo_program_display_metadata: ["owner", "program", "name", "objective", "description"],
  paideuo_v2_health_connect_recordings: [
    "owner",
    "program",
    "execution_key",
    "snapshot_hash",
    "recording",
    "content_hash",
  ],
};

export function verifyLiveCollections(collections) {
  for (const [name, fields] of Object.entries(requiredLiveCollections)) {
    const collection = collections.find((entry) => entry.name === name);
    assert(
      collection &&
        fields.every((field) => collection.fields?.some((entry) => entry.name === field)),
      "Live schema missing required collection or field: " + name,
    );
    for (const rule of ["listRule", "viewRule", "createRule", "updateRule", "deleteRule"])
      assert.equal(
        collection[rule],
        ["paideuo_v2_revisions", "paideuo_v2_published_executions"].includes(name) &&
          ["listRule", "viewRule"].includes(rule)
          ? '@request.auth.id != "" && owner = @request.auth.id'
          : null,
        "Unexpected authority/evidence collection access rule: " + name,
      );
  }
  const revisions = collections.find((entry) => entry.name === "paideuo_v2_revisions");
  assert(
    revisions.fields.find((entry) => entry.name === "kind").values?.includes("publish_revision"),
    "Live revision kind missing successor publication.",
  );
  for (const name of [
    ...observationStorage.deviceCollections,
    observationStorage.rehearsalCollection,
  ])
    assert(
      !collections.some((entry) => entry.name === name),
      "Retired observation collection present: " + name,
    );
}

export async function verifyLiveSchema({
  baseUrl,
  email,
  password,
  cfAccessClientId,
  cfAccessClientSecret,
  fetchImpl = fetch,
}) {
  const base = new URL(baseUrl);
  assert(
    base.protocol === "https:" &&
      !base.username &&
      !base.password &&
      base.pathname === "/" &&
      !base.search &&
      !base.hash &&
      email &&
      password,
    "Production HTTPS origin and superuser credentials required.",
  );
  assert(
    Boolean(cfAccessClientId) === Boolean(cfAccessClientSecret),
    "Both Cloudflare Access credentials are required when configured.",
  );
  const access = cfAccessClientId
    ? { "CF-Access-Client-Id": cfAccessClientId, "CF-Access-Client-Secret": cfAccessClientSecret }
    : {};
  async function request(route, options = {}) {
    const response = await fetchImpl(new URL(route, base), {
      ...options,
      headers: { ...access, ...options.headers },
      redirect: "manual",
      signal: AbortSignal.timeout(20000),
    });
    assert(response.ok, "Live schema verification failed: HTTP " + response.status);
    return response.json();
  }
  const auth = await request("/api/collections/_superusers/auth-with-password", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identity: email, password }),
  });
  assert(
    typeof auth.token === "string" && auth.token.length,
    "Schema authentication returned no token.",
  );
  const collections = [];
  for (let page = 1; page <= 100; page++) {
    const result = await request("/api/collections?page=" + page + "&perPage=200", {
      headers: { Authorization: auth.token },
    });
    assert(
      Array.isArray(result.items) && Number.isInteger(result.totalPages) && result.totalPages >= 1,
      "Invalid live collection response.",
    );
    collections.push(...result.items);
    if (page >= result.totalPages) {
      verifyLiveCollections(collections);
      return;
    }
  }
  throw Error("Unexpectedly large live collection schema.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command] = process.argv.slice(2);
  if (command === "schema") {
    verifySchemaBaseline(process.env.PB_REVIEWED_SCHEMA_REF || INITIAL_SCHEMA_REF);
    console.log("Release schema matches the explicitly reviewed source baseline.");
  } else if (command === "live-schema") {
    await verifyLiveSchema({
      baseUrl: process.env.PB_SCHEMA_URL,
      email: process.env.PB_SUPERUSER_EMAIL,
      password: process.env.PB_SUPERUSER_PASSWORD,
      cfAccessClientId: process.env.CF_ACCESS_CLIENT_ID,
      cfAccessClientSecret: process.env.CF_ACCESS_CLIENT_SECRET,
    });
    console.log("Live V2 collection schema verified without importing collections.");
  } else if (command === "manifest") {
    process.stdout.write(hookManifest("services/backend/pb_hooks"));
  } else if (command === "routes") {
    await verifyRoutes(process.env.PB_PUBLIC_APP_URL || "https://paideuo.cyborgdev.cloud");
    console.log("PocketBase health and all protected Paideuo routes verified.");
  } else {
    throw Error("Usage: verify-production-deployment.mjs schema|live-schema|manifest|routes");
  }
}
