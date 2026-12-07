import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const dataDir = existsSync("services/backend/pb_data/data.db")
  ? "services/backend/pb_data"
  : "backend/pb_data";
const databasePath = `${dataDir}/data.db`;
let migrationsDir = "services/backend/pb_migrations";
const options = [];

if (existsSync(databasePath)) {
  using database = new DatabaseSync(databasePath, { readOnly: true });
  const schema = database
    .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = '_collections'")
    .get();
  const prefixed =
    schema && database.prepare("SELECT 1 FROM _collections WHERE name = 'paideuo_users'").get();
  const appliedPrefix =
    prefixed &&
    database
      .prepare("SELECT 1 FROM _migrations WHERE file = '1760000001_prefix_collections.js'")
      .get();

  if (prefixed && !appliedPrefix) {
    console.log(
      "Found an existing Paideuo schema without its repo migration history. Using the restored schema.",
    );
    migrationsDir = `${dataDir}/snapshot_migrations`;
    options.push("--automigrate=false");
  }
}

const result = spawnSync(
  "pocketbase",
  [
    "serve",
    "--http=127.0.0.1:8090",
    `--dir=${dataDir}`,
    `--migrationsDir=${migrationsDir}`,
    "--hooksDir=services/backend/pb_hooks",
    ...options,
  ],
  { stdio: "inherit" },
);

if (result.error) throw result.error;
if (result.signal) process.kill(process.pid, result.signal);
process.exitCode = result.status ?? 1;
