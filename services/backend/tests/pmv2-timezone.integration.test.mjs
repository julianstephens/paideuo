import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const hooks = resolve(import.meta.dirname, "../pb_hooks");
const mode = process.env.PMV2_TIMEZONE_ISOLATION;

// Use a real static PocketBase binary in a disposable filesystem with no
// /usr/share/zoneinfo or Go installation. ZONEINFO alone cannot simulate a
// missing database because Go tries fallback paths. CI uses chroot; local
// development can use bubblewrap without elevated permissions.
test(
  "PocketBase timezone readiness fails closed without tzdata and recovers after restoring it",
  { skip: !mode, timeout: 60_000 },
  (t) => {
    assert.ok(["chroot", "bwrap"].includes(mode), "Unknown timezone isolation mode");
    const binary = spawnSync("sh", ["-c", "command -v pocketbase"], { encoding: "utf8" });
    assert.equal(binary.status, 0, "PocketBase must be installed");
    const root = mkdtempSync(join(tmpdir(), "paideuo-timezone-runtime-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, "hooks"));
    mkdirSync(join(root, "migrations"));
    copyFileSync(binary.stdout.trim(), join(root, "pocketbase"));
    for (const name of ["calendar-sessions.js", "program-model-v2-schedule-clock.cjs"]) {
      copyFileSync(join(hooks, name), join(root, "hooks", name));
    }
    const fixture = (ready) => {
      writeFileSync(
        join(root, "migrations/1760000000_timezone_probe.js"),
        `migrate(() => {
  const clock = require(__hooks + "/program-model-v2-schedule-clock.cjs");
  const calendar = require(__hooks + "/calendar-sessions.js");
  const date = calendar.calendarTodayIn("America/New_York", new DateTime("2026-01-02 04:30:00.000Z"));
  if (date !== ${JSON.stringify(ready ? "2026-01-01" : null)} || clock.timezoneHealth() !== ${ready})
    throw new Error("Unexpected timezone conversion");
  console.log("PAIDEUO_TIMEZONE_PROBE_OK");
}, () => {});`,
      );
      const args = [
        "/pocketbase",
        "migrate",
        "up",
        "--dir=/data",
        "--migrationsDir=/migrations",
        "--hooksDir=/hooks",
        "--automigrate=false",
      ];
      const env = { ...process.env };
      delete env.ZONEINFO;
      delete env.GOROOT;
      const run =
        mode === "chroot"
          ? spawnSync(
              "sudo",
              [
                "-n",
                "chroot",
                "--userspec=" + process.getuid() + ":" + process.getgid(),
                "--groups=" + process.getgid(),
                root,
                ...args,
              ],
              { env, encoding: "utf8", timeout: 20000 },
            )
          : spawnSync("bwrap", ["--bind", root, "/", "--", ...args], {
              env,
              encoding: "utf8",
              timeout: 20000,
            });
      const output = run.stdout + run.stderr;
      assert.equal(run.status, 0, output || String(run.error));
      assert.match(output, /PAIDEUO_TIMEZONE_PROBE_OK/);
      rmSync(join(root, "data"), { recursive: true, force: true });
    };
    fixture(false);
    for (const zone of ["America/New_York", "Asia/Tokyo"]) {
      mkdirSync(join(root, "usr/share/zoneinfo", zone.split("/")[0]), { recursive: true });
      copyFileSync("/usr/share/zoneinfo/" + zone, join(root, "usr/share/zoneinfo", zone));
    }
    fixture(true);
  },
);
