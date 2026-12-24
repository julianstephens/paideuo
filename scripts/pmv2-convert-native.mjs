// Stopped-copy conversion. Never overwrite the source data directory.
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  readdirSync,
  lstatSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { parseArgs } from "node:util";

const root = resolve(import.meta.dirname, "..");
const options = parseArgs({
  options: {
    "data-dir": { type: "string" },
    "candidate-dir": { type: "string" },
    program: { type: "string" },
    pocketbase: { type: "string", default: "pocketbase" },
    "rest-start": { type: "string", default: "2026-12-21" },
    "rest-end": { type: "string", default: "2026-12-27" },
    "confirm-stopped-and-synced": { type: "boolean", default: false },
  },
}).values;
const fail = (message) => {
  throw Error(message);
};
const civil = (s) =>
  /^\d{4}-\d{2}-\d{2}$/.test(s ?? "") &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
const hashFile = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const run = (directory, migrations, hooks) => {
  const r = spawnSync(
    options.pocketbase,
    [
      "migrate",
      "up",
      "--dir=" + directory,
      "--migrationsDir=" + migrations,
      "--hooksDir=" + hooks,
      "--automigrate=false",
    ],
    { cwd: root, encoding: "utf8", timeout: 300000, maxBuffer: 64 * 1024 * 1024 },
  );
  if (r.status !== 0 || r.error) {
    // Explicit invariant messages contain only static labels. Never dump records.
    const diagnostic = (r.stdout + "\n" + r.stderr).match(
      /Native conversion blocked: [a-zA-Z0-9 _.-]+/,
    );
    fail(
      "PocketBase conversion failed. " +
        (diagnostic?.[0] ?? "Inspect the private candidate locally; raw logs suppressed."),
    );
  }
};
let tmp,
  candidate,
  created = false;
try {
  if (
    !options["confirm-stopped-and-synced"] ||
    !options["data-dir"] ||
    !options["candidate-dir"] ||
    !/^[a-z0-9]{15}$/.test(options.program ?? "") ||
    !civil(options["rest-start"]) ||
    !civil(options["rest-end"]) ||
    Date.parse(options["rest-end"]) - Date.parse(options["rest-start"]) !== 6 * 86400000
  )
    fail(
      "Usage: node scripts/pmv2-convert-native.mjs --data-dir STOPPED_DIR --candidate-dir NEW_DIR --program ID --confirm-stopped-and-synced [--pocketbase PATH] [--rest-start YYYY-MM-DD --rest-end YYYY-MM-DD]",
    );
  const source = realpathSync(options["data-dir"]);
  candidate = join(
    realpathSync(dirname(resolve(options["candidate-dir"]))),
    resolve(options["candidate-dir"]).split(sep).at(-1),
  );
  if (existsSync(candidate) || candidate === source || candidate.startsWith(source + sep))
    fail("Candidate must be a new sibling directory.");
  if (["data.db-wal", "data.db-shm", "data.db-journal"].some((f) => existsSync(join(source, f))))
    fail("Stop PocketBase and checkpoint SQLite first.");
  const inspect = (dir) => {
    for (const f of readdirSync(dir)) {
      const path = join(dir, f),
        stat = lstatSync(path);
      if (stat.isSymbolicLink())
        fail("Source contains a symbolic link: use an independent stopped backup.");
      if (stat.isDirectory()) inspect(path);
    }
  };
  inspect(source);
  const sourceDb = join(source, "data.db"),
    before = hashFile(sourceDb);
  tmp = mkdtempSync(join(tmpdir(), "pmv2-native-"));
  cpSync(source, candidate, { recursive: true, errorOnExist: true, force: false });
  created = true;
  if (hashFile(sourceDb) !== before || hashFile(join(candidate, "data.db")) !== before)
    fail("Source changed during copy.");
  const sourceHooks = join(root, "services/backend/pb_hooks"),
    hooks = join(tmp, "hooks"),
    schema = join(root, "services/backend/pb_migrations");
  mkdirSync(hooks);
  for (const f of readdirSync(sourceHooks))
    if (/\.(?:cjs|js)$/.test(f) && !f.endsWith(".pb.js") && !f.includes(".test."))
      cpSync(join(sourceHooks, f), join(hooks, f));
  const schemaDir = join(tmp, "schema"),
    conversionDir = join(tmp, "conversion");
  mkdirSync(schemaDir);
  mkdirSync(conversionDir);
  // Use the current release schema against the candidate first. Do not run
  // older pre-cutover migrations against a restored production database.
  const db = new DatabaseSync(join(candidate, "data.db"), { readOnly: true });
  try {
    const journal = new Set(
      db
        .prepare("SELECT file FROM _migrations")
        .all()
        .map((r) => r.file),
    );
    for (const file of [
      "1760000075_v2_native_authority.js",
      "1760000076_v2_publication_selection_ledger.js",
      "1760000077_v2_download_authority.js",
      "1760000078_v2_successor_publication_storage.js",
      "1760000079_v2_revision_publication_kind.js",
      "1760000099_program_display_metadata.js",
      "1760000100_v2_health_connect_recordings.js",
    ])
      if (!journal.has(file)) fail("Apply current release schema first: " + file);
    if (!journal.has("1760000101_v2_recorded_workouts.js"))
      cpSync(
        join(schema, "1760000101_v2_recorded_workouts.js"),
        join(schemaDir, "1760000101_v2_recorded_workouts.js"),
      );
  } finally {
    db.close();
  }
  run(candidate, schemaDir, hooks);
  const spec = {
    programId: options.program,
    restStart: options["rest-start"],
    restEnd: options["rest-end"],
  };
  const helper = join(hooks, "program-model-v2-record-conversion.cjs").replaceAll("\\", "/");
  writeFileSync(
    join(conversionDir, "2999999999_native_record_conversion.js"),
    "migrate((app)=>{require(" +
      JSON.stringify(helper) +
      ").convert(app," +
      JSON.stringify(spec) +
      ");},()=>{throw Error('Restore the verified stopped backup');});\n",
  );
  run(candidate, conversionDir, hooks);
  const verify = new DatabaseSync(join(candidate, "data.db"), { readOnly: true });
  let counts;
  try {
    if (verify.prepare("PRAGMA integrity_check").get().integrity_check !== "ok")
      fail("Candidate integrity check failed.");
    if (verify.prepare("PRAGMA foreign_key_check").all().length)
      fail("Candidate foreign-key check failed.");
    const count = (table) =>
      verify.prepare("SELECT count(*) AS n FROM " + table + " WHERE program=?").get(options.program)
        .n;
    if (
      count("paideuo_v2_native_authority") !== 1 ||
      count("paideuo_program_schedules") ||
      count("paideuo_v2_cutover_authority") ||
      count("paideuo_v2_legacy_history") ||
      count("paideuo_v2_legacy_execution_identities") ||
      count("paideuo_blocks")
    )
      fail("Candidate still depends on old authority.");
    counts = {
      published: count("paideuo_v2_published_executions"),
      recorded: count("paideuo_v2_recorded_workouts"),
    };
  } finally {
    verify.close();
  }
  if (hashFile(sourceDb) !== before) fail("Source changed during conversion.");
  console.log(
    JSON.stringify({ candidate, sourceUnchanged: true, ...counts, protectedRestDays: 7 }, null, 2),
  );
} catch (e) {
  console.error(e.message);
  if (created)
    console.error(
      "Candidate is not deployable; source was never intentionally modified. Remove candidate before retrying.",
    );
  process.exitCode = 1;
} finally {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
}
