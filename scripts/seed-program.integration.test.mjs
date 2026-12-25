import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import PocketBase from "pocketbase";
import {
  blocks,
  historyBlocks,
  historyProgram,
  completeHistoricalProgram,
  program,
  seedPlanningLibrary,
  seedProgram,
  recordHistory,
  seedReviewLibrary,
  seedReviews,
} from "./seed-program.mjs";

const root = resolve(import.meta.dirname, "..");
const freePort = () =>
  new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolvePort(port));
    });
  });
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
// Keep the fixture date consistent even when CI crosses UTC midnight.
const fixtureNow = Date.now();
const date = (offset) => new Date(fixtureNow + offset * 86400000).toISOString().slice(0, 10);

test(
  "real PocketBase seed publishes, records evidence, saves reviews and preserves state on rerun",
  { timeout: 240000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "paideuo-seed-integration-"));
    const email = "admin@example.test",
      password = "PocketBase-seed-test-password!";
    let child,
      output = "";
    try {
      const admin = spawnSync(
        "pocketbase",
        ["superuser", "create", email, password, "--dir", dir],
        { cwd: root, encoding: "utf8", timeout: 30000 },
      );
      assert.equal(admin.status, 0, admin.stderr || admin.stdout || String(admin.error));
      const port = await freePort(),
        base = `http://127.0.0.1:${port}`;
      child = spawn(
        "pocketbase",
        [
          "serve",
          `--http=127.0.0.1:${port}`,
          `--dir=${dir}`,
          `--migrationsDir=${join(root, "services/backend/pb_migrations")}`,
          `--hooksDir=${join(root, "services/backend/pb_hooks")}`,
        ],
        { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
      );
      for (const stream of [child.stdout, child.stderr])
        stream.on("data", (data) => {
          output = (output + String(data)).slice(-12000);
        });
      let ready = false;
      for (let i = 0; i < 100; i++) {
        if (child.exitCode !== null) break;
        try {
          if ((await fetch(base + "/api/health")).ok) {
            ready = true;
            break;
          }
        } catch {}
        await sleep(150);
      }
      assert.ok(ready, output);
      const pb = new PocketBase(base);
      await pb.collection("_superusers").authWithPassword(email, password);
      await pb
        .collection("paideuo_users")
        .create({ email: "athlete@example.test", password, passwordConfirm: password });
      await pb.collection("paideuo_users").authWithPassword("athlete@example.test", password);

      const library = await seedPlanningLibrary(pb);
      const current = await seedProgram(pb, program, blocks, date(-14), "UTC", library);
      const path = `/api/paideuo/programs/${current.id}/v2`;
      assert.equal(current.anchor.startLocalDate, date(-14));
      assert.equal((await pb.send(path + "/published-executions")).items.length, 32);
      await recordHistory(pb, current, date(0));
      const runtime = await pb.send(path + "/runtime");
      assert.ok(runtime.enabled && runtime.completedExecutionIds.length > 0);
      await seedReviewLibrary(pb, current, library);
      await seedReviews(pb, current, date(0), { propose: true });
      const reviewed = await pb.send(path + "/period-reviews");
      assert.equal(reviewed.publicationVersion, 1);
      assert.ok(reviewed.reviews.length > 0);
      const statuses = new Set(
        reviewed.reviews.flatMap((r) => r.latest.payload.evidence.progression.map((p) => p.status)),
      );
      for (const status of ["eligible", "not_met", "insufficient_evidence"])
        assert.ok(statuses.has(status), status);
      assert.equal(reviewed.decisions.length, 1);
      const goalAssessments = await pb.send("/api/paideuo/v2/goal-assessments");
      assert.equal(goalAssessments.assessments.length, 1);

      const draftFields = { name: "Seed draft sandbox", objective: "Edit without publication" };
      const draft = await seedProgram(pb, draftFields, blocks, date(7), "UTC", library, {
        publish: false,
      });
      const draftPath = `/api/paideuo/programs/${draft.id}/v2`;
      const structure = await pb.send(draftPath + "/structural-revision");
      assert.equal(structure.publicationVersion, 0);
      assert.equal(structure.draftRevision, 1);
      assert.equal((await pb.send(draftPath + "/published-executions")).items.length, 0);

      const catalogue = await pb.send("/api/paideuo/v2/planning-workspace");
      const reused = await seedPlanningLibrary(pb);
      const rerun = await seedProgram(pb, program, blocks, date(-7), "UTC", reused);
      assert.equal(rerun.id, current.id);
      assert.deepEqual(rerun.anchor, current.anchor);
      await recordHistory(pb, rerun, date(0));
      await seedReviewLibrary(pb, rerun, reused);
      await seedReviews(pb, rerun, date(0), { propose: true });
      assert.deepEqual(await pb.send(path + "/runtime"), runtime);
      assert.deepEqual(await pb.send(path + "/period-reviews"), reviewed);
      assert.deepEqual(await pb.send("/api/paideuo/v2/planning-workspace"), catalogue);
      const draftRerun = await seedProgram(pb, draftFields, blocks, date(14), "UTC", reused, {
        publish: false,
      });
      assert.equal(draftRerun.id, draft.id);
      assert.deepEqual(await pb.send(draftPath + "/structural-revision"), structure);

      // A past seeded native program has no legacy schedule, yet can be
      // completed safely. Future sessions in the active fixture block closure.
      const future = await pb.send(path + "/completion-preview");
      assert.equal(future.canComplete, false);
      assert.ok(future.future > 0);
      const historical = await seedProgram(
        pb,
        historyProgram,
        historyBlocks,
        date(-90),
        "UTC",
        reused,
        { variable: false },
      );
      const historicalPath = `/api/paideuo/programs/${historical.id}/v2`;
      await recordHistory(pb, historical, date(0));
      await seedReviewLibrary(pb, historical, reused);
      await seedReviews(pb, historical, date(0));
      const before = await Promise.all(
        ["/published-executions", "/runtime", "/published-workspace", "/period-reviews"].map(
          (route) => pb.send(historicalPath + route),
        ),
      );
      const completion = await pb.send(historicalPath + "/completion-preview");
      assert.equal(completion.canComplete, true);
      assert.ok(completion.completed > 0 && completion.outstanding > 0);
      assert.equal(await completeHistoricalProgram(pb, historical), true);
      assert.equal(await completeHistoricalProgram(pb, historical), false);
      assert.deepEqual(
        await Promise.all(
          ["/published-executions", "/runtime", "/published-workspace", "/period-reviews"].map(
            (route) => pb.send(historicalPath + route),
          ),
        ),
        before,
      );
      const list = await pb.send("/api/paideuo/programs");
      const closed = list.find((p) => p.id === historical.id);
      assert.equal(closed.status, "completed");
      assert.equal(closed.scheduled, false);
      assert.equal((await pb.send(historicalPath + "/completion-preview")).canComplete, false);
      // Reuse the completed seeded plan, preserving deeply authored relative
      // placements and pinned prescriptions without copying dated goals/history.
      const reusePreview = await pb.send(historicalPath + "/reuse-preview");
      const reuseBody = {
        name: "Seed lifecycle reuse",
        objective: reusePreview.objective,
        startLocalDate: date(14),
        timezone: "America/New_York",
        expectedBasisHash: reusePreview.basisHash,
        operationId: randomUUID(),
      };
      const copy = await pb.send(historicalPath + "/reuse", { method: "POST", body: reuseBody });
      const copyPath = `/api/paideuo/programs/${copy.id}/v2`;
      const copiedStructure = await pb.send(copyPath + "/structural-revision");
      assert.equal(copiedStructure.publicationVersion, 0);
      assert.equal(copiedStructure.anchor.startLocalDate, date(14));
      assert.equal(copiedStructure.anchor.timezone, "America/New_York");
      assert.deepEqual(copiedStructure.model.planning.goalBindings, []);
      assert.ok(copiedStructure.model.tracks.length > 0);
      assert.equal((await pb.send(copyPath + "/published-executions")).items.length, 0);
      assert.equal(
        (await pb.send(historicalPath + "/reuse", { method: "POST", body: reuseBody })).id,
        copy.id,
      );
      assert.deepEqual(await pb.send(historicalPath + "/published-executions"), before[0]);

      // End the active seed early; retain every completed and past/today seal.
      const priorPlan = await pb.send(path + "/published-executions");
      const ending = await pb.send(path + "/termination-preview");
      assert.equal(ending.ready, true);
      assert.ok(ending.canceledCount > 0 && ending.retainedCount > 0);
      const endBody = { confirm: true, operationId: randomUUID(), previewHash: ending.previewHash };
      const ended = await pb.send(path + "/terminate", { method: "POST", body: endBody });
      assert.equal(ended.lifecycleStatus, "completed");
      const afterPlan = await pb.send(path + "/published-executions");
      const retained = priorPlan.items.filter(
        (item) =>
          item.plannedLocalDate <= date(0) ||
          runtime.completedExecutionIds.includes(item.executionId),
      );
      assert.deepEqual(afterPlan.items, retained);
      assert.deepEqual(
        (await pb.send(path + "/runtime")).completedExecutionIds,
        runtime.completedExecutionIds,
      );
      assert.equal(
        (await pb.send(path + "/terminate", { method: "POST", body: endBody })).replayed,
        true,
      );
      const endedProgram = (await pb.send("/api/paideuo/programs")).find(
        (p) => p.id === current.id,
      );
      assert.equal(endedProgram.status, "completed");
      assert.equal(endedProgram.endedEarly, true);
    } catch (error) {
      // The isolated database contains only synthetic test data.
      console.error(output);
      throw error;
    } finally {
      if (child && child.exitCode === null) {
        child.kill();
        await new Promise((resolveExit) => child.once("exit", resolveExit));
      }
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
