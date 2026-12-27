import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import domain from "../pb_hooks/program-model-v2-domain.cjs";

const root = resolve(import.meta.dirname, "../../..");
const hooks = join(root, "services/backend/pb_hooks");
const migrations = join(root, "services/backend/pb_migrations");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = async () =>
  new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolvePort(port));
    });
  });
const fixture = (programId) => ({
  modelVersion: 2,
  programKey: programId,
  timezone: "America/New_York",
  cycles: [
    { key: "micro-9", kind: "micro", durationDays: 9, position: 1, schedulingPolicy: "sequential" },
  ],
  instances: [
    {
      key: "micro-9:1",
      cycleKey: "micro-9",
      ordinal: 1,
      startRelativeDay: 1,
      endRelativeDayExclusive: 10,
    },
  ],
  relativeDays: [
    { cycleKey: "micro-9", dayIndex: 3, kind: "rest", protectedRest: true },
    {
      cycleKey: "micro-9",
      dayIndex: 6,
      kind: "training",
      prescriptions: [
        { key: "climbing", type: "workout", binding: { trackKey: "primary", ruleKey: "climb" } },
        { key: "strength", type: "workout", binding: { trackKey: "primary", ruleKey: "strength" } },
      ],
    },
  ],
  tracks: [
    {
      key: "primary",
      temporalBasis: "cycle_relative",
      scopeCycleKey: "micro-9",
      constraints: { allowedWeekdays: [1, 2, 3, 4, 5, 6, 7] },
      recurrence: { kind: "each_cycle_instance", dayIndices: [1, 4, 6] },
      prescriptionRules: [
        { key: "climb", version: 1, when: { dayIndex: 6 }, snapshot: { title: "Climbing" } },
        { key: "strength", version: 1, when: { dayIndex: 6 }, snapshot: { title: "Strength" } },
      ],
    },
    {
      key: "sat",
      temporalBasis: "calendar_relative",
      schedulingPolicy: "fixed",
      recurrence: { kind: "weekly", weekdays: [6] },
      compositionRule: { kind: "host_selector", host: "unique" },
    },
  ],
  contributions: [
    {
      trackKey: "primary",
      ruleKey: "climb",
      ordinal: 1,
      cycleInstanceKey: "micro-9:1",
      relativeDayIndex: 6,
      prescriptionVersion: 1,
      prescriptionSnapshot: { title: "Climbing" },
    },
  ],
});
test(
  "real PocketBase V2 draft persistence, ownership, uniqueness and historical session protection",
  {
    timeout: 120_000,
    skip: !process.env.PATH || process.env.PMV2_SKIP_POCKETBASE === "1",
  },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "paideuo-v2-integration-"));
    const email = "admin@example.test";
    const password = "PocketBase-test-password-2027!";
    let server;
    let serverOutput = "";
    try {
      // Explicitly use a fresh temporary DB. Never read or write repo pb_data.
      const admin = spawnSync(
        "pocketbase",
        ["superuser", "create", email, password, "--dir", dir],
        { cwd: root, encoding: "utf8", timeout: 30000 },
      );
      assert.equal(
        admin.status,
        0,
        "PocketBase superuser creation failed: " +
          (admin.stderr || admin.stdout || String(admin.error)),
      );
      const port = await freePort();
      const base = "http://127.0.0.1:" + port;
      server = spawn(
        "pocketbase",
        [
          "serve",
          "--http=127.0.0.1:" + port,
          "--dir=" + dir,
          "--migrationsDir=" + migrations,
          "--hooksDir=" + hooks,
        ],
        { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
      );
      for (const stream of [server.stdout, server.stderr]) {
        stream.on("data", (data) => {
          serverOutput = (serverOutput + String(data)).slice(-15000);
        });
      }
      let ready = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        if (server.exitCode !== null) break;
        try {
          const health = await fetch(base + "/api/health");
          if (health.ok) {
            ready = true;
            break;
          }
        } catch {}
        await sleep(150);
      }
      assert.ok(ready, "PocketBase did not start or migrations failed:\n" + serverOutput);
      const timezoneHealth = await fetch(base + "/api/paideuo/health/timezones");
      assert.equal(timezoneHealth.status, 200);
      assert.equal(timezoneHealth.headers.get("cache-control"), "no-store");
      assert.deepEqual(await timezoneHealth.json(), { timezoneReady: true });

      const http = async (method, path, body, token) => {
        const response = await fetch(base + path, {
          method,
          headers: {
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
            ...(token ? { Authorization: token } : {}),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const json = await response.json().catch(() => null);
        return { status: response.status, data: json };
      };
      const auth = await http("POST", "/api/collections/_superusers/auth-with-password", {
        identity: email,
        password,
      });
      assert.equal(
        auth.status,
        200,
        "Superuser authentication failed: " + JSON.stringify(auth.data),
      );
      const adminToken = auth.data.token;
      const owner = await http(
        "POST",
        "/api/collections/paideuo_users/records",
        {
          email: "athlete@example.test",
          password,
          passwordConfirm: password,
        },
        adminToken,
      );
      assert.equal(owner.status, 200, JSON.stringify(owner.data));
      const other = await http(
        "POST",
        "/api/collections/paideuo_users/records",
        {
          email: "another@example.test",
          password,
          passwordConfirm: password,
        },
        adminToken,
      );
      assert.equal(other.status, 200, JSON.stringify(other.data));
      const login = async (identity) => {
        const r = await http("POST", "/api/collections/paideuo_users/auth-with-password", {
          identity,
          password,
        });
        assert.equal(r.status, 200, "Login failed: " + JSON.stringify(r.data));
        return r.data.token;
      };
      const ownerToken = await login("athlete@example.test");
      const otherToken = await login("another@example.test");
      const program = await http(
        "POST",
        "/api/collections/paideuo_programs/records",
        {
          owner: owner.data.id,
          name: "Nine-day integration test",
          status: "active",
        },
        adminToken,
      );
      assert.equal(program.status, 200, JSON.stringify(program.data));
      const programId = program.data.id;

      // A real V1 completed session must not be modified or regenerated.
      const schedule = await http(
        "POST",
        "/api/collections/paideuo_program_schedules/records",
        {
          program: programId,
          start_date: "2026-11-30",
          timezone: "America/New_York",
          source_revision: "fixture",
          status: "active",
        },
        adminToken,
      );
      assert.equal(schedule.status, 200, JSON.stringify(schedule.data));
      const original = await http(
        "POST",
        "/api/collections/paideuo_scheduled_sessions/records",
        {
          schedule: schedule.data.id,
          source_prescription_id: "fixture-completed",
          scheduled_date: "2026-12-07",
          original_date: "2026-12-07",
          program_date: "2026-12-07",
          slot_position: 1,
          status: "completed",
          prescription_snapshot: { title: "Completed historical session", sessionType: "strength" },
        },
        adminToken,
      );
      assert.equal(original.status, 200, JSON.stringify(original.data));

      const endpoint = "/api/paideuo/programs/" + programId + "/v2";
      const model = fixture(programId);
      const created = await http(
        "POST",
        endpoint + "/draft",
        { operationId: "real-db-test", model },
        ownerToken,
      );
      assert.equal(
        created.status,
        201,
        "Draft persistence failed: " + JSON.stringify(created.data),
      );
      const read = await http("GET", endpoint, undefined, ownerToken);
      assert.equal(read.status, 200, JSON.stringify(read.data));
      assert.equal(read.data.cycles[0].duration_days, 9);
      assert.equal(read.data.relative_days.length, 2);
      assert.equal(read.data.relative_days.find((x) => x.day_index === 6).prescriptions.length, 2);
      assert.equal(read.data.relative_days.find((x) => x.day_index === 3).protected_rest, true);
      assert.equal(read.data.tracks.length, 2);
      assert.deepEqual(
        read.data.tracks.find((x) => x.track_key === "primary").policy_overrides.constraints,
        { allowedWeekdays: [1, 2, 3, 4, 5, 6, 7] },
      );
      assert.deepEqual(read.data.cycles[0].policy_overrides, { schedulingPolicy: "sequential" });
      assert.ok(read.data.relative_days.every((x) => x.program === programId));
      const anchorInput = {
        operationId: "v2-anchor-one",
        startLocalDate: "2027-01-01",
        endLocalDate: "2027-01-09",
        timezone: "America/New_York",
      };
      const createdAnchor = await http("POST", endpoint + "/anchor", anchorInput, ownerToken);
      assert.equal(
        createdAnchor.status,
        201,
        "Anchor creation failed: " + JSON.stringify(createdAnchor.data),
      );
      assert.equal(createdAnchor.data.revision, 1);
      assert.equal(
        (await http("GET", endpoint + "/anchor", undefined, ownerToken)).data.timezone,
        "America/New_York",
      );
      const replayAnchor = await http("POST", endpoint + "/anchor", anchorInput, ownerToken);
      assert.equal(replayAnchor.status, 200);
      assert.equal(replayAnchor.data.replayed, true);
      assert.equal(
        (
          await http(
            "POST",
            endpoint + "/anchor",
            {
              ...anchorInput,
              operationId: "different",
              startLocalDate: "2027-01-02",
            },
            ownerToken,
          )
        ).status,
        409,
      );
      assert.equal((await http("GET", endpoint + "/anchor", undefined, otherToken)).status, 404);
      assert.equal((await http("POST", endpoint + "/anchor", anchorInput, otherToken)).status, 404);
      // #134: owner-scoped availability is independent of schedule publication.
      const availabilitySpec = {
        timezone: "America/New_York",
        weekly: [
          {
            weekday: 2,
            windows: [
              {
                key: "tue",
                start: "18:00",
                end: "20:00",
                capacityMinutes: 90,
                equipment: ["wall"],
              },
            ],
          },
          {
            weekday: 6,
            windows: [
              {
                key: "sat",
                start: "10:00",
                end: "13:00",
                capacityMinutes: 150,
                equipment: ["wall", "weights"],
              },
            ],
          },
        ],
        exceptions: [{ date: "2027-01-09", kind: "closed" }],
      };
      assert.equal(
        (await http("GET", endpoint + "/availability", undefined, ownerToken)).status,
        404,
      );
      const availabilityInput = {
        operationId: "avail-init",
        expectedRevision: 0,
        spec: availabilitySpec,
      };
      const firstAvailability = await http(
        "PUT",
        endpoint + "/availability",
        availabilityInput,
        ownerToken,
      );
      assert.equal(firstAvailability.status, 201, JSON.stringify(firstAvailability.data));
      assert.equal(firstAvailability.data.revision, 1);
      assert.equal(
        (await http("GET", endpoint + "/availability", undefined, ownerToken)).data.spec.weekly[0]
          .windows[0].capacityMinutes,
        90,
      );
      assert.equal(
        (await http("GET", endpoint + "/availability", undefined, otherToken)).status,
        404,
      );
      assert.equal(
        (await http("PUT", endpoint + "/availability", availabilityInput, otherToken)).status,
        404,
      );
      const replayAvailability = await http(
        "PUT",
        endpoint + "/availability",
        availabilityInput,
        ownerToken,
      );
      assert.equal(replayAvailability.status, 200);
      assert.equal(replayAvailability.data.replayed, true);
      assert.equal(
        (
          await http(
            "PUT",
            endpoint + "/availability",
            {
              ...availabilityInput,
              spec: { ...availabilitySpec, timezone: "UTC" },
            },
            ownerToken,
          )
        ).status,
        409,
      );
      const newAvailability = {
        ...availabilitySpec,
        exceptions: [
          ...availabilitySpec.exceptions,
          {
            date: "2027-01-12",
            kind: "replace",
            windows: [
              {
                key: "holiday",
                start: "11:00",
                end: "12:00",
                capacityMinutes: 60,
                equipment: ["wall"],
              },
            ],
          },
        ],
      };
      const staleAvailability = await http(
        "PUT",
        endpoint + "/availability",
        {
          operationId: "avail-stale",
          expectedRevision: 0,
          spec: newAvailability,
        },
        ownerToken,
      );
      assert.equal(staleAvailability.status, 409);
      const updatedAvailability = await http(
        "PUT",
        endpoint + "/availability",
        {
          operationId: "avail-revised",
          expectedRevision: 1,
          spec: newAvailability,
        },
        ownerToken,
      );
      assert.equal(updatedAvailability.status, 201, JSON.stringify(updatedAvailability.data));
      assert.equal(updatedAvailability.data.revision, 2);
      const attemptedDirect = await http(
        "POST",
        "/api/collections/paideuo_v2_availability/records",
        {
          owner: owner.data.id,
          program: programId,
          spec: availabilitySpec,
          revision: 3,
          operation_id: "injected",
          request_hash: "a".repeat(64),
        },
        ownerToken,
      );
      assert.ok(
        [403, 404].includes(attemptedDirect.status),
        "Direct availability mutation was allowed: " + JSON.stringify(attemptedDirect),
      );
      const completedStill = await http(
        "GET",
        "/api/collections/paideuo_scheduled_sessions/records/" + original.data.id,
        undefined,
        adminToken,
      );
      assert.equal(completedStill.data.status, "completed");
      assert.equal(completedStill.data.scheduled_date, "2026-12-07");

      // #135: explicit composition decisions are audited and owner-scoped.
      const unconfiguredCompositionPreview = await http(
        "POST",
        endpoint + "/preview",
        {},
        ownerToken,
      );
      assert.equal(
        unconfiguredCompositionPreview.status,
        200,
        JSON.stringify(unconfiguredCompositionPreview.data),
      );
      assert.equal(unconfiguredCompositionPreview.data.composition.status, "unconfigured");
      assert.equal(unconfiguredCompositionPreview.data.composition.ready, false);
      assert.equal(unconfiguredCompositionPreview.data.composition.publishEnabled, false);
      const unconfiguredCompositionHash = unconfiguredCompositionPreview.data.revisionHash;
      const compositionEndpoint = endpoint + "/composition-bindings";
      assert.equal((await http("GET", compositionEndpoint, undefined, ownerToken)).status, 404);
      const compositionBindings = [
        {
          contributionIdentity: "primary:climb:1",
          mode: "host",
          order: 0,
          durationMinutes: 45,
          equipment: ["wall"],
        },
        {
          contributionIdentity: "primary:strength:1",
          mode: "attach",
          hostIdentity: "primary:climb:1",
          order: 1,
          durationMinutes: 30,
          equipment: ["weights"],
        },
      ];
      const compositionInput = {
        operationId: "composition-one",
        expectedRevision: 0,
        bindings: compositionBindings,
      };
      const compositionFirst = await http("PUT", compositionEndpoint, compositionInput, ownerToken);
      assert.equal(compositionFirst.status, 201, JSON.stringify(compositionFirst.data));
      assert.equal(compositionFirst.data.revision, 1);
      assert.equal(compositionFirst.data.publishEnabled, false);
      assert.equal(
        (await http("GET", compositionEndpoint, undefined, ownerToken)).data.bindings.length,
        2,
      );
      assert.equal((await http("GET", compositionEndpoint, undefined, otherToken)).status, 404);
      assert.equal(
        (await http("PUT", compositionEndpoint, compositionInput, otherToken)).status,
        404,
      );
      const compositionReplay = await http(
        "PUT",
        compositionEndpoint,
        compositionInput,
        ownerToken,
      );
      assert.equal(compositionReplay.status, 200);
      assert.equal(compositionReplay.data.replayed, true);
      assert.equal(
        (
          await http(
            "PUT",
            compositionEndpoint,
            {
              ...compositionInput,
              bindings: compositionBindings.slice(0, 1),
            },
            ownerToken,
          )
        ).status,
        409,
      );
      assert.equal(
        (
          await http(
            "PUT",
            compositionEndpoint,
            {
              operationId: "composition-stale",
              expectedRevision: 0,
              bindings: compositionBindings,
            },
            ownerToken,
          )
        ).status,
        409,
      );
      const revisedBindings = [
        compositionBindings[0],
        {
          ...compositionBindings[1],
          durationMinutes: 25,
        },
      ];
      const compositionNext = await http(
        "PUT",
        compositionEndpoint,
        {
          operationId: "composition-two",
          expectedRevision: 1,
          bindings: revisedBindings,
        },
        ownerToken,
      );
      assert.equal(compositionNext.status, 201, JSON.stringify(compositionNext.data));
      assert.equal(compositionNext.data.revision, 2);
      const composedPreview = await http("POST", endpoint + "/preview", {}, ownerToken);
      assert.equal(composedPreview.status, 200, JSON.stringify(composedPreview.data));
      assert.equal(composedPreview.data.composition.status, "configured");
      assert.equal(composedPreview.data.publication.status, "preflight");
      assert.equal(composedPreview.data.publication.commitEnabled, false);
      assert.equal(composedPreview.data.publication.ready, false);
      assert.ok(
        composedPreview.data.publication.conflicts.some(
          (c) => c.code === "existing_calendar_schedule_requires_cutover",
        ),
        "V1 calendar schedule must prevent parallel V2 publication",
      );
      assert.ok(composedPreview.data.publication.candidates.length === 1);
      assert.equal(
        composedPreview.data.publication.candidates[0].logicalKey,
        "v2-host:primary:climb:1",
      );
      assert.ok(!Object.hasOwn(composedPreview.data.publication.candidates[0], "executionId"));

      assert.equal(composedPreview.data.composition.revision, 2);
      assert.equal(composedPreview.data.composition.publishEnabled, false);
      assert.equal(composedPreview.data.composition.workouts.length, 1);
      const composedWorkout = composedPreview.data.composition.workouts[0];
      assert.equal(composedWorkout.hostIdentity, "primary:climb:1");
      assert.deepEqual(
        composedWorkout.members.map((m) => m.contributionIdentity),
        ["primary:climb:1", "primary:strength:1"],
      );
      assert.equal(composedWorkout.members[0].prescriptionSnapshot.title, "Climbing");
      assert.equal(composedWorkout.members[1].prescriptionSnapshot.title, "Strength");
      assert.ok(
        composedPreview.data.composition.unknown.some(
          (d) => d.code === "window_assignment_unverified",
        ),
      );
      assert.notEqual(
        composedPreview.data.revisionHash,
        unconfiguredCompositionHash,
        "Binding edits must invalidate prior read-only preview fingerprints",
      );
      const repeatedComposed = await http("POST", endpoint + "/preview", {}, ownerToken);
      assert.equal(repeatedComposed.data.revisionHash, composedPreview.data.revisionHash);
      assert.deepEqual(repeatedComposed.data.composition, composedPreview.data.composition);
      assert.deepEqual(repeatedComposed.data.publication, composedPreview.data.publication);
      const stagingCollection = "/api/collections/paideuo_v2_execution_staging/records";
      const injectedStaging = {
        owner: owner.data.id,
        program: programId,
        logical_key: "v2-host:primary:climb:1",
        host_identity: "primary:climb:1",
        planned_local_date: "2027-01-06",
        timezone: "America/New_York",
        preflight_hash: "a".repeat(64),
        member_snapshots: [
          {
            contributionIdentity: "primary:climb:1",
            trackKey: "primary",
            sourceRuleKey: "climb",
            recurrenceOrdinal: 1,
            prescriptionVersion: 1,
            prescriptionSnapshot: { title: "Climbing" },
            order: 0,
            required: true,
            durationMinutes: 45,
            equipment: ["wall"],
          },
        ],
        state: "staged",
        revision: 1,
        operation_id: "test-only-staging",
      };
      const deniedStage = await http("POST", stagingCollection, injectedStaging, ownerToken);
      assert.ok(
        [403, 404].includes(deniedStage.status),
        "Ordinary users must not create execution identities directly",
      );
      const stage = await http("POST", stagingCollection, injectedStaging, adminToken);
      assert.equal(stage.status, 200, JSON.stringify(stage.data));
      const stagedRead = await http("GET", endpoint + "/execution-staging", undefined, ownerToken);
      assert.equal(stagedRead.status, 200, JSON.stringify(stagedRead.data));
      assert.equal(stagedRead.data.schemaVersion, 2);
      assert.equal(stagedRead.data.kind, "v2_execution_staging_collection");
      assert.equal(stagedRead.data.executionEnabled, false);
      assert.equal(stagedRead.data.offlineSyncAuthority, "unverified");
      assert.equal(stagedRead.data.items.length, 1);
      assert.equal(stagedRead.data.items[0].stagingId, stage.data.id);
      assert.equal(stagedRead.data.items[0].members[0].contributionIdentity, "primary:climb:1");
      assert.equal(stagedRead.data.items[0].completionEnabled, false);
      assert.equal(Object.hasOwn(stagedRead.data.items[0], "sessionId"), false);
      assert.equal(
        (await http("GET", endpoint + "/execution-staging", undefined, otherToken)).status,
        404,
      );
      const duplicateStaging = await http(
        "POST",
        stagingCollection,
        {
          ...injectedStaging,
          operation_id: "duplicate-staging",
        },
        adminToken,
      );
      assert.notEqual(
        duplicateStaging.status,
        200,
        "One V2 host must never have multiple execution identities",
      );
      const afterStaging = await http("POST", endpoint + "/preview", {}, ownerToken);
      assert.equal(afterStaging.status, 200, JSON.stringify(afterStaging.data));
      assert.ok(
        afterStaging.data.publication.conflicts.some(
          (x) => x.code === "existing_execution_staging_requires_reconciliation",
        ),
      );
      assert.notEqual(afterStaging.data.revisionHash, composedPreview.data.revisionHash);
      const clearedStage = await http(
        "DELETE",
        stagingCollection + "/" + stage.data.id,
        undefined,
        adminToken,
      );
      assert.equal(clearedStage.status, 204, JSON.stringify(clearedStage.data));
      const emptyStaging = await http(
        "GET",
        endpoint + "/execution-staging",
        undefined,
        ownerToken,
      );
      assert.equal(emptyStaging.status, 200);
      assert.deepEqual(emptyStaging.data.items, []);
      const afterClear = await http("POST", endpoint + "/preview", {}, ownerToken);
      assert.equal(afterClear.data.revisionHash, composedPreview.data.revisionHash);
      // Stage must reject the existing V1 schedule even with a current preview hash.
      const rejectV1Stage = await http(
        "POST",
        endpoint + "/publication/stage-draft",
        {
          operationId: "staging-must-reject-v1",
          revisionHash: composedPreview.data.revisionHash,
        },
        ownerToken,
      );
      assert.equal(rejectV1Stage.status, 409, JSON.stringify(rejectV1Stage.data));
      assert.equal(
        (
          await http(
            "POST",
            endpoint + "/publication/stage-draft",
            {
              operationId: "staging-must-reject-v1",
              revisionHash: composedPreview.data.revisionHash,
            },
            otherToken,
          )
        ).status,
        404,
      );

      // Independent V2-only draft with one explicitly hosted, fully attributed
      // prescription. It has NO V1 program schedule.
      const stageProgram = await http(
        "POST",
        "/api/collections/paideuo_programs/records",
        {
          owner: owner.data.id,
          name: "Unpublished V2 staging fixture",
          status: "active",
        },
        adminToken,
      );
      assert.equal(stageProgram.status, 200, JSON.stringify(stageProgram.data));
      const stagingId = stageProgram.data.id;
      const stageEndpoint = "/api/paideuo/programs/" + stagingId + "/v2";
      const runtimePrescription = {
        title: "Isolated V2 workout",
        sessionType: "strength",
        description: "",
        notes: "",
        plannedDurationMin: 30,
        plannedIntensity: null,
        components: [
          {
            key: "strength-a",
            name: "Pull up",
            instructions: "",
            durationMin: null,
            classification: "strength",
            targets: { sets: 2, reps: "5" },
          },
        ],
      };
      const stageModel = {
        modelVersion: 2,
        programKey: stagingId,
        timezone: "America/New_York",
        cycles: [{ key: "micro", kind: "micro", durationDays: 9, position: 1 }],
        instances: [
          {
            key: "micro:1",
            cycleKey: "micro",
            ordinal: 1,
            startRelativeDay: 1,
            endRelativeDayExclusive: 10,
          },
        ],
        relativeDays: [],
        tracks: [
          {
            key: "single",
            temporalBasis: "absolute_date",
            recurrence: { kind: "dates", dates: ["2027-01-06"] },
            prescriptionRules: [
              {
                key: "session",
                version: 1,
                when: { date: "2027-01-06" },
                snapshot: runtimePrescription,
              },
            ],
          },
        ],
        contributions: [
          {
            trackKey: "single",
            ruleKey: "session",
            ordinal: 1,
            prescriptionVersion: 1,
            prescriptionSnapshot: runtimePrescription,
          },
        ],
      };
      const stageDraft = await http(
        "POST",
        stageEndpoint + "/draft",
        {
          operationId: "staging-program-draft",
          model: stageModel,
        },
        ownerToken,
      );
      assert.equal(stageDraft.status, 201, JSON.stringify(stageDraft.data));
      const stageAnchor = await http(
        "POST",
        stageEndpoint + "/anchor",
        {
          operationId: "staging-program-anchor",
          startLocalDate: "2027-01-01",
          endLocalDate: "2027-01-09",
          timezone: "America/New_York",
        },
        ownerToken,
      );
      assert.equal(stageAnchor.status, 201, JSON.stringify(stageAnchor.data));
      const stageAvailability = await http(
        "PUT",
        stageEndpoint + "/availability",
        {
          operationId: "staging-program-availability",
          expectedRevision: 0,
          spec: {
            timezone: "America/New_York",
            weekly: [
              {
                weekday: 3,
                windows: [
                  {
                    key: "wed",
                    start: "17:00",
                    end: "20:00",
                    capacityMinutes: 120,
                    equipment: ["wall"],
                  },
                ],
              },
            ],
            exceptions: [],
          },
        },
        ownerToken,
      );
      assert.equal(stageAvailability.status, 201, JSON.stringify(stageAvailability.data));
      const stageBindings = await http(
        "PUT",
        stageEndpoint + "/composition-bindings",
        {
          operationId: "staging-program-bindings",
          expectedRevision: 0,
          bindings: [
            {
              contributionIdentity: "single:session:1",
              mode: "standalone",
              windowKey: "wed",
              order: 0,
              durationMinutes: 90,
              equipment: ["wall"],
            },
          ],
        },
        ownerToken,
      );
      assert.equal(stageBindings.status, 201, JSON.stringify(stageBindings.data));
      const preStage = await http("POST", stageEndpoint + "/preview", {}, ownerToken);
      assert.equal(preStage.status, 200, JSON.stringify(preStage.data));
      assert.equal(
        preStage.data.publication.ready,
        true,
        JSON.stringify(preStage.data.publication),
      );
      assert.equal(preStage.data.publication.commitEnabled, false);
      assert.equal(
        (
          await http(
            "POST",
            stageEndpoint + "/publication/stage-draft",
            {
              operationId: "stage-stale",
              revisionHash: "0".repeat(64),
            },
            ownerToken,
          )
        ).status,
        409,
      );
      const stageRequest = { operationId: "stage-once", revisionHash: preStage.data.revisionHash };
      // An injected receipt failure after staging-row inserts must roll back
      // every identity; retrying the same operation must remain possible.
      const stageFaultDb = new DatabaseSync(join(dir, "data.db"));
      try {
        stageFaultDb.exec(
          "CREATE TRIGGER pmv2_fail_staging_receipt " +
            "BEFORE INSERT ON paideuo_v2_revisions " +
            "WHEN NEW.operation_id = 'stage-once' " +
            "BEGIN SELECT RAISE(ABORT, 'injected staging receipt failure'); END",
        );
      } finally {
        stageFaultDb.close();
      }
      try {
        const rejected = await http(
          "POST",
          stageEndpoint + "/publication/stage-draft",
          stageRequest,
          ownerToken,
        );
        assert.notEqual(
          rejected.status,
          201,
          "A failed receipt must not leave staged execution identities",
        );
        const preRetry = await http("POST", stageEndpoint + "/preview", {}, ownerToken);
        assert.equal(
          preRetry.data.revisionHash,
          preStage.data.revisionHash,
          "Failed staging must roll back identity and revision evidence",
        );
        assert.equal(preRetry.data.publication.ready, true);
      } finally {
        const clearFaultDb = new DatabaseSync(join(dir, "data.db"));
        try {
          clearFaultDb.exec("DROP TRIGGER IF EXISTS pmv2_fail_staging_receipt");
        } finally {
          clearFaultDb.close();
        }
      }
      const staged = await http(
        "POST",
        stageEndpoint + "/publication/stage-draft",
        stageRequest,
        ownerToken,
      );
      assert.equal(staged.status, 201, JSON.stringify(staged.data));
      assert.equal(staged.data.stagedCount, 1);
      assert.equal(
        (
          await http(
            "PUT",
            stageEndpoint + "/composition-bindings",
            {
              operationId: "binding-after-staging",
              expectedRevision: 1,
              bindings: [
                {
                  contributionIdentity: "single:session:1",
                  mode: "standalone",
                  windowKey: "wed",
                  order: 0,
                  durationMinutes: 80,
                  equipment: ["wall"],
                },
              ],
            },
            ownerToken,
          )
        ).status,
        409,
        "Staged host snapshots must not be invalidated by later binding edits",
      );

      assert.equal(staged.data.published, false);
      assert.equal(staged.data.stagingIds.length, 1);
      const sameStage = await http(
        "POST",
        stageEndpoint + "/publication/stage-draft",
        stageRequest,
        ownerToken,
      );
      assert.equal(sameStage.status, 200, JSON.stringify(sameStage.data));
      assert.equal(sameStage.data.replayed, true);
      assert.deepEqual(sameStage.data.stagingIds, staged.data.stagingIds);
      assert.equal(
        (
          await http(
            "POST",
            stageEndpoint + "/publication/stage-draft",
            {
              ...stageRequest,
              revisionHash: "a".repeat(64),
            },
            ownerToken,
          )
        ).status,
        409,
      );
      assert.equal(
        (
          await http(
            "POST",
            stageEndpoint + "/publication/stage-draft",
            {
              operationId: "stage-again",
              revisionHash: preStage.data.revisionHash,
            },
            ownerToken,
          )
        ).status,
        409,
      );
      // Non-executable execution ID reservation is isolated from V1 sessions.
      const v1Reservation = await http(
        "GET",
        endpoint + "/execution-reservations/preview",
        undefined,
        ownerToken,
      );
      assert.equal(
        v1Reservation.status,
        409,
        "V1 calendar schedule must block identity reservation: " +
          JSON.stringify(v1Reservation.data),
      );
      const reserveUrl = stageEndpoint + "/execution-reservations";
      const reservationPreview = await http("GET", reserveUrl + "/preview", undefined, ownerToken);
      assert.equal(reservationPreview.status, 200, JSON.stringify(reservationPreview.data));
      assert.equal(reservationPreview.data.stagingCount, 1);
      assert.equal(reservationPreview.data.ready, true);
      assert.equal(reservationPreview.data.commitEnabled, false);
      assert.equal((await http("GET", reserveUrl + "/preview", undefined, otherToken)).status, 404);
      const reservationRequest = {
        operationId: "reserve-once",
        expectedStagingHash: reservationPreview.data.stagingHash,
      };
      assert.equal(
        (
          await http(
            "POST",
            reserveUrl + "/reserve",
            {
              operationId: "stale-reserve",
              expectedStagingHash: "0".repeat(64),
            },
            ownerToken,
          )
        ).status,
        409,
      );
      // Fault after attempting mapping inserts: receipt failure must roll
      // back every reserved identity and permit retry of the same operation.
      const reserveFault = new DatabaseSync(join(dir, "data.db"));
      try {
        reserveFault.exec(
          "CREATE TRIGGER pmv2_fail_reservation_receipt " +
            "BEFORE INSERT ON paideuo_v2_revisions " +
            "WHEN NEW.operation_id = 'reserve-once' " +
            "BEGIN SELECT RAISE(ABORT, 'injected identity receipt failure'); END",
        );
      } finally {
        reserveFault.close();
      }
      try {
        const attempted = await http(
          "POST",
          reserveUrl + "/reserve",
          reservationRequest,
          ownerToken,
        );
        assert.notEqual(attempted.status, 201, "Receipt failure must roll back reservation IDs");
        const stillReady = await http("GET", reserveUrl + "/preview", undefined, ownerToken);
        assert.equal(stillReady.status, 200, JSON.stringify(stillReady.data));
        assert.equal(stillReady.data.ready, true);
        assert.equal(stillReady.data.stagingHash, reservationPreview.data.stagingHash);
      } finally {
        const faultDb = new DatabaseSync(join(dir, "data.db"));
        try {
          faultDb.exec("DROP TRIGGER IF EXISTS pmv2_fail_reservation_receipt");
        } finally {
          faultDb.close();
        }
      }
      const reserved = await http("POST", reserveUrl + "/reserve", reservationRequest, ownerToken);
      assert.equal(reserved.status, 201, JSON.stringify(reserved.data));
      assert.equal(reserved.data.kind, "v2_execution_identity_reservation");
      assert.equal(reserved.data.published, false);
      assert.equal(reserved.data.executable, false);
      assert.equal(reserved.data.offlineSyncAuthority, "unverified");
      assert.equal(reserved.data.reservations.length, 1);
      assert.notEqual(reserved.data.reservations[0].executionId, staged.data.stagingIds[0]);
      const replayedReservation = await http(
        "POST",
        reserveUrl + "/reserve",
        reservationRequest,
        ownerToken,
      );
      assert.equal(replayedReservation.status, 200, JSON.stringify(replayedReservation.data));
      assert.equal(replayedReservation.data.replayed, true);
      assert.deepEqual(replayedReservation.data.reservations, reserved.data.reservations);
      assert.equal(
        (
          await http(
            "POST",
            reserveUrl + "/reserve",
            {
              ...reservationRequest,
              expectedStagingHash: "f".repeat(64),
            },
            ownerToken,
          )
        ).status,
        409,
      );
      assert.equal(
        (
          await http(
            "POST",
            reserveUrl + "/reserve",
            {
              operationId: "reserve-again",
              expectedStagingHash: reservationPreview.data.stagingHash,
            },
            ownerToken,
          )
        ).status,
        409,
      );
      const reservationRecord = await http(
        "GET",
        "/api/collections/paideuo_v2_execution_reservations/records/" +
          reserved.data.reservations[0].executionId,
        undefined,
        adminToken,
      );
      assert.equal(reservationRecord.status, 200, JSON.stringify(reservationRecord.data));
      assert.equal(reservationRecord.data.staging, staged.data.stagingIds[0]);
      assert.equal(reservationRecord.data.state, "reserved");
      assert.ok(
        [403, 404].includes(
          (
            await http(
              "POST",
              "/api/collections/paideuo_v2_execution_reservations/records",
              {
                owner: owner.data.id,
                program: stagingId,
                staging: staged.data.stagingIds[0],
                logical_key: "injected",
                execution_key: "injected",
                operation_id: "injected",
                snapshot_hash: "f".repeat(64),
                state: "reserved",
                revision: 1,
              },
              ownerToken,
            )
          ).status,
        ),
      );
      const duplicateReservation = await http(
        "POST",
        "/api/collections/paideuo_v2_execution_reservations/records",
        {
          owner: owner.data.id,
          program: stagingId,
          staging: staged.data.stagingIds[0],
          logical_key: "duplicate",
          execution_key: "duplicate",
          operation_id: "admin-duplicate",
          snapshot_hash: "f".repeat(64),
          state: "reserved",
          revision: 1,
        },
        adminToken,
      );
      assert.notEqual(
        duplicateReservation.status,
        200,
        "Unique staging mapping must prevent duplicate execution identities",
      );
      const reservedPreview = await http("POST", stageEndpoint + "/preview", {}, ownerToken);
      assert.ok(
        reservedPreview.data.publication.conflicts.some(
          (x) => x.code === "execution_identities_already_reserved",
        ),
      );
      assert.notEqual(reservedPreview.data.revisionHash, preStage.data.revisionHash);
      const reservationHistory = await http("GET", stageEndpoint, undefined, ownerToken);
      assert.equal(
        reservationHistory.data.revisions.filter(
          (r) => r.reason === "Reserve non-executable V2 execution identities",
        ).length,
        1,
      );
      const publishUrl = stageEndpoint + "/publication";
      const publishPreview = await http(
        "GET",
        publishUrl + "/preview-commit",
        undefined,
        ownerToken,
      );
      assert.equal(publishPreview.status, 200, JSON.stringify(publishPreview.data));
      assert.equal(publishPreview.data.kind, "v2_publication_preview");
      assert.equal(publishPreview.data.ready, true);
      assert.equal(publishPreview.data.executionEnabled, false);
      assert.equal(publishPreview.data.offlineSyncAuthority, "unverified");
      assert.equal(
        (await http("GET", endpoint + "/publication/preview-commit", undefined, ownerToken)).status,
        409,
        "V1 schedule must block publication",
      );
      assert.equal(
        (await http("GET", publishUrl + "/preview-commit", undefined, otherToken)).status,
        404,
      );
      const publishRequest = {
        operationId: "publish-once",
        expectedFingerprint: publishPreview.data.fingerprint,
      };
      assert.equal(
        (
          await http(
            "POST",
            publishUrl + "/commit",
            {
              operationId: "publish-stale",
              expectedFingerprint: "0".repeat(64),
            },
            ownerToken,
          )
        ).status,
        409,
      );
      const publicationFault = new DatabaseSync(join(dir, "data.db"));
      try {
        publicationFault.exec(
          "CREATE TRIGGER pmv2_fail_publication_receipt " +
            "BEFORE INSERT ON paideuo_v2_revisions " +
            "WHEN NEW.operation_id = 'publish-once' " +
            "BEGIN SELECT RAISE(ABORT, 'injected publication receipt failure'); END",
        );
      } finally {
        publicationFault.close();
      }
      try {
        const failed = await http("POST", publishUrl + "/commit", publishRequest, ownerToken);
        assert.notEqual(failed.status, 201, "Receipt failure must roll back published snapshots");
        const unchanged = await http("GET", publishUrl + "/preview-commit", undefined, ownerToken);
        assert.equal(unchanged.status, 200, JSON.stringify(unchanged.data));
        assert.equal(unchanged.data.ready, true);
        assert.equal(unchanged.data.fingerprint, publishPreview.data.fingerprint);
      } finally {
        const db = new DatabaseSync(join(dir, "data.db"));
        try {
          db.exec("DROP TRIGGER IF EXISTS pmv2_fail_publication_receipt");
        } finally {
          db.close();
        }
      }
      const published = await http("POST", publishUrl + "/commit", publishRequest, ownerToken);
      assert.equal(published.status, 201, JSON.stringify(published.data));
      assert.equal(published.data.status, "published");
      assert.equal(published.data.publishedCount, 1);
      assert.equal(published.data.executionEnabled, false);
      assert.equal(published.data.completionEnabled, false);
      assert.equal(published.data.offlineSyncAuthority, "unverified");
      assert.equal(published.data.v1CalendarChanged, false);
      assert.equal(
        published.data.published[0].executionId,
        reserved.data.reservations[0].executionId,
      );
      const publicationReplay = await http(
        "POST",
        publishUrl + "/commit",
        publishRequest,
        ownerToken,
      );
      assert.equal(publicationReplay.status, 200, JSON.stringify(publicationReplay.data));
      assert.equal(publicationReplay.data.replayed, true);
      assert.deepEqual(publicationReplay.data.published, published.data.published);
      assert.equal(
        (
          await http(
            "POST",
            publishUrl + "/commit",
            {
              ...publishRequest,
              expectedFingerprint: "f".repeat(64),
            },
            ownerToken,
          )
        ).status,
        409,
      );
      assert.equal(
        (
          await http(
            "POST",
            publishUrl + "/commit",
            {
              operationId: "publish-again",
              expectedFingerprint: publishPreview.data.fingerprint,
            },
            ownerToken,
          )
        ).status,
        409,
      );
      const snapshotRecord = await http(
        "GET",
        "/api/collections/paideuo_v2_published_executions/records/" +
          published.data.published[0].publicationId,
        undefined,
        adminToken,
      );
      assert.equal(snapshotRecord.status, 200, JSON.stringify(snapshotRecord.data));
      assert.equal(snapshotRecord.data.reservation, reserved.data.reservations[0].executionId);
      assert.equal(
        snapshotRecord.data.snapshot.executionId,
        reserved.data.reservations[0].executionId,
      );
      assert.equal(snapshotRecord.data.snapshot.members[0].prescriptionVersion, 1);
      assert.equal(snapshotRecord.data.snapshot.executionEnabled, false);
      assert.equal(snapshotRecord.data.snapshot.offlineSyncAuthority, "unverified");
      const deniedPublication = await http(
        "POST",
        "/api/collections/paideuo_v2_published_executions/records",
        {
          owner: owner.data.id,
          program: stagingId,
          reservation: reserved.data.reservations[0].executionId,
          logical_key: "injected",
          execution_key: "injected",
          snapshot_hash: "f".repeat(64),
          snapshot: {},
          operation_id: "injected",
          revision: 1,
        },
        ownerToken,
      );
      assert.ok([403, 404].includes(deniedPublication.status));
      const afterPublishPreview = await http("POST", stageEndpoint + "/preview", {}, ownerToken);
      assert.ok(
        afterPublishPreview.data.publication.conflicts.some((x) => x.code === "already_published"),
      );
      assert.notEqual(afterPublishPreview.data.revisionHash, reservedPreview.data.revisionHash);
      const publishedInventory = await http(
        "GET",
        stageEndpoint + "/published-executions",
        undefined,
        ownerToken,
      );
      assert.equal(publishedInventory.status, 200, JSON.stringify(publishedInventory.data));
      assert.equal(publishedInventory.data.kind, "v2_published_execution_collection");
      assert.equal(publishedInventory.data.schemaVersion, 2);
      assert.equal(publishedInventory.data.executionEnabled, false);
      assert.equal(publishedInventory.data.completionEnabled, false);
      assert.equal(publishedInventory.data.offlineSyncAuthority, "unverified");
      assert.equal(publishedInventory.data.items.length, 1);
      assert.equal(
        publishedInventory.data.items[0].executionId,
        reserved.data.reservations[0].executionId,
      );
      assert.equal(publishedInventory.data.items[0].stagingId, staged.data.stagingIds[0]);
      assert.equal(publishedInventory.data.items[0].members[0].prescriptionVersion, 1);
      assert.equal(Object.hasOwn(publishedInventory.data.items[0], "sessionId"), false);
      assert.equal(
        (await http("GET", stageEndpoint + "/published-executions", undefined, otherToken)).status,
        404,
      );
      const unpublishedInventory = await http(
        "GET",
        endpoint + "/published-executions",
        undefined,
        ownerToken,
      );
      assert.equal(unpublishedInventory.status, 200);
      assert.deepEqual(unpublishedInventory.data.items, []);
      const repeatPublished = await http(
        "GET",
        stageEndpoint + "/published-executions",
        undefined,
        ownerToken,
      );
      assert.deepEqual(repeatPublished.data, publishedInventory.data);
      // A published programming snapshot is not an activated workout. The
      // completion route must reject attempts before inserting any result.
      const completionUrl =
        stageEndpoint + "/executions/" + reserved.data.reservations[0].executionId + "/completion";
      const submission = {
        schemaVersion: 2,
        kind: "v2_completion_attempt",
        attemptId: "local-v2-attempt",
        operationId: "offline-v2-submit",
        programId: stagingId,
        executionId: reserved.data.reservations[0].executionId,
        logicalKey: publishedInventory.data.items[0].logicalKey,
        executionRevision: 1,
        state: "finished",
        snapshotHash: snapshotRecord.data.snapshot_hash,
        finishedAt: "2027-01-06T20:00:00Z",
        elapsedMs: 300000,
        componentResults: [
          {
            componentKey: publishedInventory.data.items[0].members[0].componentKey,
            contributionIdentity: publishedInventory.data.items[0].members[0].contributionIdentity,
            resultHash: "a".repeat(64),
            result: { sets: [] },
          },
        ],
      };
      assert.equal(
        (await http("GET", stageEndpoint + "/completion-rehearsal/plan", undefined, ownerToken))
          .status,
        403,
      );
      assert.equal(
        (
          await http(
            "POST",
            stageEndpoint + "/completion-rehearsal/executions/" + submission.executionId,
            submission,
            ownerToken,
          )
        ).status,
        403,
      );
      assert.deepEqual(
        (await http("GET", stageEndpoint + "/runtime", undefined, ownerToken)).data,
        { programId: stagingId, enabled: false, completedExecutionIds: [] },
      );
      assert.equal(
        (await http("GET", stageEndpoint + "/runtime", undefined, otherToken)).status,
        404,
      );
      const blockedCompletion = await http("POST", completionUrl, submission, ownerToken);
      assert.equal(blockedCompletion.status, 409, JSON.stringify(blockedCompletion.data));
      const repeatedCompletion = await http("POST", completionUrl, submission, ownerToken);
      assert.equal(
        repeatedCompletion.status,
        409,
        "Idempotent retries cannot bypass disabled completion authority",
      );
      assert.equal((await http("POST", completionUrl, submission, otherToken)).status, 404);
      const oldCompletion = await http(
        "POST",
        endpoint + "/executions/" + reserved.data.reservations[0].executionId + "/completion",
        submission,
        ownerToken,
      );
      assert.equal(oldCompletion.status, 409, "V1 schedule must block V2 completion");
      const resultsUrl = "/api/collections/paideuo_v2_execution_results/records";
      const results = await http(
        "GET",
        resultsUrl + "?filter=" + encodeURIComponent("program='" + stagingId + "'"),
        undefined,
        adminToken,
      );
      assert.equal(results.status, 200, JSON.stringify(results.data));
      assert.equal(
        results.data.totalItems,
        0,
        "No result can be recorded before Android/offline cutover",
      );
      const directResult = await http(
        "POST",
        resultsUrl,
        {
          owner: owner.data.id,
          program: stagingId,
          execution: reserved.data.reservations[0].executionId,
          publication: published.data.published[0].publicationId,
          attempt_id: "injected",
          operation_id: "injected",
          request_hash: "b".repeat(64),
          snapshot_hash: "a".repeat(64),
          evidence: submission,
          acknowledgement: { accepted: true },
          execution_revision: 1,
        },
        ownerToken,
      );
      assert.ok(
        [403, 404].includes(directResult.status),
        "Direct client result writes must be denied",
      );
      const syncUrl = stageEndpoint + "/device-sync";
      const preflight = await http("GET", syncUrl + "/preflight", undefined, ownerToken);
      assert.equal(preflight.status, 200, JSON.stringify(preflight.data));
      assert.equal(preflight.data.ready, false);
      assert.equal(preflight.data.enrolledDeviceSetVerified, false);
      assert.equal(preflight.data.offlineSyncAuthority, "unverified");
      assert.equal(preflight.data.reportedDeviceCount, 0);
      assert.equal(
        (await http("GET", endpoint + "/device-sync/preflight", undefined, ownerToken)).status,
        409,
        "V1 must block V2 device preflight",
      );
      assert.equal((await http("GET", syncUrl + "/preflight", undefined, otherToken)).status, 404);
      const queueHash = (ids) => createHash("sha256").update(JSON.stringify(ids)).digest("hex");
      const pendingId = reserved.data.reservations[0].executionId + ":local-attempt-1";
      const pending = [pendingId];
      const observation = {
        schemaVersion: 2,
        kind: "v2_device_queue_observation",
        operationId: "device-report-1",
        deviceKey: "android-install-1",
        sequence: 1,
        publicationHash: preflight.data.publicationHash,
        pendingAttemptIds: pending,
        pendingCount: 1,
        queueHash: queueHash(pending),
      };
      assert.equal(
        (
          await http(
            "POST",
            syncUrl + "/observations",
            {
              ...observation,
              publicationHash: "0".repeat(64),
            },
            ownerToken,
          )
        ).status,
        409,
        "Stale publication hash must be rejected",
      );
      const reported = await http("POST", syncUrl + "/observations", observation, ownerToken);
      assert.equal(reported.status, 201, JSON.stringify(reported.data));
      assert.equal(reported.data.ready, false);
      assert.equal(reported.data.operationId, observation.operationId);
      assert.equal(reported.data.publicationHash, observation.publicationHash);
      assert.equal(reported.data.queueHash, observation.queueHash);
      assert.equal(reported.data.pendingCount, observation.pendingCount);
      assert.equal(reported.data.offlineSyncAuthority, "unverified");
      const replayed = await http("POST", syncUrl + "/observations", observation, ownerToken);
      assert.equal(replayed.status, 200, JSON.stringify(replayed.data));
      assert.equal(replayed.data.receiptId, reported.data.receiptId);
      assert.equal(replayed.data.replayed, true);
      assert.equal(
        (
          await http(
            "POST",
            syncUrl + "/observations",
            {
              ...observation,
              pendingAttemptIds: [],
              pendingCount: 0,
              queueHash: queueHash([]),
            },
            ownerToken,
          )
        ).status,
        409,
        "Reused operation cannot hide evidence",
      );
      assert.equal(
        (
          await http(
            "POST",
            syncUrl + "/observations",
            {
              ...observation,
              operationId: "device-report-3",
              sequence: 3,
            },
            ownerToken,
          )
        ).status,
        409,
        "Cannot skip a device queue sequence",
      );
      assert.equal(
        (
          await http(
            "POST",
            syncUrl + "/observations",
            {
              ...observation,
              operationId: "device-report-2",
              sequence: 2,
              pendingAttemptIds: [],
              pendingCount: 0,
              queueHash: queueHash([]),
            },
            ownerToken,
          )
        ).status,
        409,
        "Pending local evidence may not disappear without a result receipt",
      );
      const stillPending = await http(
        "POST",
        syncUrl + "/observations",
        {
          ...observation,
          operationId: "device-report-2",
          sequence: 2,
        },
        ownerToken,
      );
      assert.equal(stillPending.status, 201, JSON.stringify(stillPending.data));
      const observed = await http("GET", syncUrl + "/preflight", undefined, ownerToken);
      assert.equal(observed.status, 200);
      assert.equal(observed.data.reportedDeviceCount, 1);
      assert.equal(observed.data.devices[0].sequence, 2);
      assert.deepEqual(observed.data.devices[0].pendingAttemptIds, pending);
      assert.equal(observed.data.ready, false);
      assert.equal(observed.data.executionEnabled, false);
      const emptyDevice = await http(
        "POST",
        syncUrl + "/observations",
        {
          ...observation,
          deviceKey: "android-install-2",
          operationId: "empty-device-1",
          pendingAttemptIds: [],
          pendingCount: 0,
          queueHash: queueHash([]),
        },
        ownerToken,
      );
      assert.equal(emptyDevice.status, 201, JSON.stringify(emptyDevice.data));
      const emptyPreflight = await http("GET", syncUrl + "/preflight", undefined, ownerToken);
      assert.equal(emptyPreflight.data.reportedDeviceCount, 2);
      assert.deepEqual(
        emptyPreflight.data.devices.find((x) => x.deviceKey === "android-install-2")
          .pendingAttemptIds,
        [],
      );
      assert.equal(
        emptyPreflight.data.ready,
        false,
        "Even an empty device report cannot confer global cutover authority",
      );
      assert.equal(emptyPreflight.data.enrolledDeviceSetVerified, false);
      assert.equal(
        (await http("POST", syncUrl + "/observations", observation, otherToken)).status,
        404,
      );
      const injectedReport = await http(
        "POST",
        "/api/collections/paideuo_v2_device_sync_reports/records",
        {
          owner: owner.data.id,
          program: stagingId,
          device_key: "injected",
          sequence: 1,
          operation_id: "injected",
          request_hash: "a".repeat(64),
          publication_hash: preflight.data.publicationHash,
          pending_attempt_ids: [],
          pending_count: 0,
          queue_hash: queueHash([]),
        },
        ownerToken,
      );
      assert.ok(
        [403, 404].includes(injectedReport.status),
        "Client cannot bypass report transition checks",
      );
      // Explicit declarations inventory known installations but cannot prove
      // that every offline device is enrolled or activate V2 execution.
      const deviceUrl = stageEndpoint + "/devices";
      const beforeDeclaration = await http("GET", deviceUrl + "/declared", undefined, ownerToken);
      assert.equal(beforeDeclaration.status, 200, JSON.stringify(beforeDeclaration.data));
      assert.equal(beforeDeclaration.data.declaredDeviceCount, 0);
      assert.deepEqual(beforeDeclaration.data.unknownReportKeys, [
        "android-install-1",
        "android-install-2",
      ]);
      assert.equal(beforeDeclaration.data.enrolledDeviceSetVerified, false);
      assert.equal(beforeDeclaration.data.ready, false);
      assert.equal(
        (await http("GET", endpoint + "/devices/declared", undefined, ownerToken)).status,
        409,
        "V1 schedule must block V2 declarations",
      );
      assert.equal((await http("GET", deviceUrl + "/declared", undefined, otherToken)).status, 404);
      const declaration = {
        schemaVersion: 2,
        kind: "v2_device_declaration",
        operationId: "declare-device-1",
        deviceKey: "android-install-1",
        label: "Phone",
      };
      const declared = await http("POST", deviceUrl + "/declare", declaration, ownerToken);
      assert.equal(declared.status, 201, JSON.stringify(declared.data));
      assert.equal(declared.data.canExecute, false);
      assert.equal(declared.data.verified, false);
      assert.equal(declared.data.offlineSyncAuthority, "unverified");
      const declaredReplay = await http("POST", deviceUrl + "/declare", declaration, ownerToken);
      assert.equal(declaredReplay.status, 200, JSON.stringify(declaredReplay.data));
      assert.equal(declaredReplay.data.declarationId, declared.data.declarationId);
      assert.equal(declaredReplay.data.replayed, true);
      assert.equal(
        (
          await http(
            "POST",
            deviceUrl + "/declare",
            {
              ...declaration,
              label: "Another device",
            },
            ownerToken,
          )
        ).status,
        409,
        "Cannot reuse operation with changed metadata",
      );
      assert.equal(
        (
          await http(
            "POST",
            deviceUrl + "/declare",
            {
              ...declaration,
              operationId: "declare-alias",
            },
            ownerToken,
          )
        ).status,
        409,
        "Cannot claim the same device key under another operation",
      );
      assert.equal(
        (await http("POST", deviceUrl + "/declare", declaration, otherToken)).status,
        404,
      );
      const second = await http(
        "POST",
        deviceUrl + "/declare",
        {
          ...declaration,
          deviceKey: "android-install-2",
          operationId: "declare-device-2",
          label: "Tablet",
        },
        ownerToken,
      );
      assert.equal(second.status, 201, JSON.stringify(second.data));
      const inventory = await http("GET", deviceUrl + "/declared", undefined, ownerToken);
      assert.equal(inventory.status, 200);
      assert.equal(inventory.data.declaredDeviceCount, 2);
      assert.equal(inventory.data.unreportedDeclaredDeviceCount, 0);
      assert.deepEqual(inventory.data.unknownReportKeys, []);
      assert.equal(inventory.data.ready, false);
      assert.equal(inventory.data.enrolledDeviceSetVerified, false);
      assert.equal(inventory.data.executionEnabled, false);
      assert.ok(inventory.data.devices.every((x) => x.reported && !x.verified && !x.canExecute));
      const directDeviceWrite = await http(
        "POST",
        "/api/collections/paideuo_v2_device_registry/records",
        {
          owner: owner.data.id,
          program: stagingId,
          device_key: "forged",
          operation_id: "forged",
          request_hash: "a".repeat(64),
        },
        ownerToken,
      );
      assert.ok(
        [403, 404].includes(directDeviceWrite.status),
        "Clients cannot bypass device declaration validation",
      );
      const reconciliation = await http(
        "GET",
        deviceUrl + "/reconciliation",
        undefined,
        ownerToken,
      );
      assert.equal(reconciliation.status, 200, JSON.stringify(reconciliation.data));
      assert.equal(reconciliation.data.schemaVersion, 2);
      assert.equal(reconciliation.data.kind, "v2_device_reconciliation_diagnostics");
      assert.equal(reconciliation.data.ready, false);
      assert.equal(reconciliation.data.executionEnabled, false);
      assert.equal(reconciliation.data.completionEnabled, false);
      assert.equal(reconciliation.data.enrolledDeviceSetVerified, false);
      assert.equal(reconciliation.data.offlineSyncAuthority, "unverified");
      assert.equal(reconciliation.data.declaredDeviceCount, 2);
      assert.equal(reconciliation.data.reportedDeviceCount, 2);
      assert.deepEqual(reconciliation.data.missingDeviceKeys, []);
      assert.deepEqual(reconciliation.data.unknownReportKeys, []);
      assert.equal(reconciliation.data.pendingAttemptCount, 1);
      assert.deepEqual(reconciliation.data.unreceiptedEvidence, [
        {
          deviceKey: "android-install-1",
          attemptIdentity: pendingId,
        },
      ]);
      assert.ok(
        reconciliation.data.issues.some(
          (x) => x.code === "complete_device_enrollment_cannot_be_inferred",
        ),
      );
      assert.equal(
        (await http("GET", deviceUrl + "/reconciliation", undefined, otherToken)).status,
        404,
      );
      assert.equal(
        (await http("GET", endpoint + "/devices/reconciliation", undefined, ownerToken)).status,
        409,
        "Existing V1 schedules must block V2 diagnostic inventory",
      );
      const publishHistory = await http("GET", stageEndpoint, undefined, ownerToken);
      assert.equal(publishHistory.data.revisions.filter((r) => r.kind === "publish").length, 1);
      const stageHistory = await http("GET", stageEndpoint, undefined, ownerToken);
      assert.equal(stageHistory.data.revisions.filter((r) => r.kind === "stage").length, 2);
      assert.equal(
        stageHistory.data.revisions.filter((r) => r.reason === "Draft V2 execution staging").length,
        1,
      );
      const stagedRecord = await http(
        "GET",
        "/api/collections/paideuo_v2_execution_staging/records/" + staged.data.stagingIds[0],
        undefined,
        adminToken,
      );
      assert.equal(stagedRecord.status, 200, JSON.stringify(stagedRecord.data));
      assert.equal(stagedRecord.data.member_snapshots[0].prescriptionVersion, 1);
      assert.equal(stagedRecord.data.logical_key, "v2-host:single:session:1");
      const afterStage = await http("POST", stageEndpoint + "/preview", {}, ownerToken);
      assert.ok(
        afterStage.data.publication.conflicts.some(
          (c) => c.code === "existing_execution_staging_requires_reconciliation",
        ),
      );
      assert.equal(afterStage.data.publication.commitEnabled, false);
      const protectedV1 = await http(
        "GET",
        "/api/collections/paideuo_scheduled_sessions/records/" + original.data.id,
        undefined,
        adminToken,
      );
      assert.equal(protectedV1.data.status, "completed");
      assert.equal(protectedV1.data.scheduled_date, "2026-12-07");

      assert.equal((await http("POST", endpoint + "/preview", {}, otherToken)).status, 404);

      const compositionHistory = await http("GET", endpoint, undefined, ownerToken);
      assert.equal(
        compositionHistory.data.revisions.filter((r) => r.kind === "composition_edit").length,
        2,
      );
      assert.equal(
        (
          await http(
            "PUT",
            endpoint + "/availability",
            {
              operationId: "availability-after-binding",
              expectedRevision: 2,
              spec: newAvailability,
            },
            ownerToken,
          )
        ).status,
        409,
      );
      const directBindings = await http(
        "POST",
        "/api/collections/paideuo_v2_composition_bindings/records",
        {
          owner: owner.data.id,
          program: programId,
          revision: 3,
          bindings: [],
          operation_id: "injected",
        },
        ownerToken,
      );
      assert.ok(
        [403, 404].includes(directBindings.status),
        "Direct composition binding mutation was allowed",
      );

      const revisionStart = await http("POST", endpoint + "/revisions/preview", {}, ownerToken);
      assert.equal(revisionStart.status, 200, JSON.stringify(revisionStart.data));
      assert.equal(revisionStart.data.ready, false);
      assert.equal(revisionStart.data.commitEnabled, false);
      assert.equal(revisionStart.data.conflicts[0].code, "expected_revision_required");
      const revisionRead = await http(
        "POST",
        endpoint + "/revisions/preview",
        {
          expectedRevision: revisionStart.data.baseRevision,
          command: {
            kind: "move",
            contributionIdentity: "primary:climb:1",
            toLocalDate: "2027-01-07",
          },
        },
        ownerToken,
      );
      assert.equal(revisionRead.status, 200, JSON.stringify(revisionRead.data));
      assert.equal(revisionRead.data.commitEnabled, false);
      assert.equal(
        revisionRead.data.ready,
        false,
        "Unattributed source slots must not be silently accepted as safe revision evidence",
      );
      assert.equal(
        (await http("POST", endpoint + "/revisions/preview", {}, otherToken)).status,
        404,
      );
      assert.equal(
        (
          await http(
            "POST",
            endpoint + "/revisions/preview",
            {
              expectedRevision: revisionStart.data.baseRevision,
              evidence: [],
            },
            ownerToken,
          )
        ).status,
        400,
      );
      const anchoredPreview = await http("POST", endpoint + "/preview", {}, ownerToken);
      assert.equal(
        anchoredPreview.status,
        200,
        "Server-anchored projection failed: " + JSON.stringify(anchoredPreview.data),
      );
      assert.equal(anchoredPreview.data.authoritativeAnchor, true);
      assert.equal(anchoredPreview.data.availability.status, "configured");
      assert.equal(anchoredPreview.data.availability.revision, 2);
      assert.ok(
        anchoredPreview.data.availability.unknown.some(
          (x) => x.code === "window_assignment_unverified" || x.code === "availability_unverified",
        ),
      );
      assert.equal(
        anchoredPreview.data.availability.days.some((x) =>
          x.windows.some((w) => w.capacityMinutes === 150),
        ),
        false,
        "Unassigned calendar Saturdays are not silently attributed to a prescription",
      );

      assert.equal(anchoredPreview.data.commitEnabled, false);
      assert.equal(anchoredPreview.data.range.start, anchorInput.startLocalDate);
      assert.equal(
        (
          await http(
            "POST",
            endpoint + "/preview",
            {
              program: {
                ...anchorInput,
                startLocalDate: "2027-01-02",
              },
            },
            ownerToken,
          )
        ).status,
        409,
      );
      const preview = await http(
        "POST",
        endpoint + "/preview",
        {
          program: {
            startLocalDate: "2027-01-01",
            endLocalDate: "2027-01-09",
            timezone: "America/New_York",
          },
        },
        ownerToken,
      );
      assert.equal(preview.status, 200, "V2 projection failed: " + JSON.stringify(preview.data));
      assert.equal(preview.data.draft, true);
      assert.equal(preview.data.occurrences.filter((x) => x.trackKey === "primary").length, 3);
      assert.deepEqual(
        preview.data.occurrences.filter((x) => x.trackKey === "sat").map((x) => x.plannedLocalDate),
        ["2027-01-02", "2027-01-09"],
      );
      assert.equal(preview.data.conflicts.length, 0);
      assert.deepEqual(preview.data.warnings, []);
      assert.ok(preview.data.unknown.some((x) => x.code === "unattributed_recurrence"));
      assert.equal(preview.data.prescriptionContributions.length, 2);
      assert.deepEqual(
        preview.data.relativeDayBindings.map((b) => b.contributionIdentity),
        ["primary:climb:1", "primary:strength:1"],
      );
      assert.equal(preview.data.prescriptionContributions[0].identity, "primary:climb:1");
      assert.equal(
        preview.data.prescriptionContributions[0].prescriptionSnapshot.title,
        "Climbing",
      );
      assert.ok(
        preview.data.occurrences
          .filter((x) => x.trackKey === "primary")
          .every((x) => x.schedulingPolicy === "sequential" && x.policySource === "cycle:micro-9"),
      );
      assert.ok(
        preview.data.occurrences
          .filter((x) => x.trackKey === "sat")
          .every((x) => x.schedulingPolicy === "fixed" && x.policySource === "track:sat"),
      );
      const previewOther = await http(
        "POST",
        endpoint + "/preview",
        {
          program: {
            startLocalDate: "2027-01-01",
            endLocalDate: "2027-01-09",
            timezone: "America/New_York",
          },
        },
        otherToken,
      );
      assert.equal(previewOther.status, 404);

      // Confirm a *separate* unhosted V2 draft through real PocketBase transactions.
      const draftProgram = await http(
        "POST",
        "/api/collections/paideuo_programs/records",
        {
          owner: owner.data.id,
          name: "Draft revision transaction",
          status: "active",
        },
        adminToken,
      );
      assert.equal(draftProgram.status, 200, JSON.stringify(draftProgram.data));
      const dp = draftProgram.data.id,
        de = "/api/paideuo/programs/" + dp + "/v2";
      const dm = {
        modelVersion: 2,
        programKey: dp,
        timezone: "America/New_York",
        cycles: [{ key: "micro", kind: "micro", durationDays: 9, position: 1 }],
        instances: [
          {
            key: "micro:1",
            cycleKey: "micro",
            ordinal: 1,
            startRelativeDay: 1,
            endRelativeDayExclusive: 10,
          },
        ],
        relativeDays: [
          {
            cycleKey: "micro",
            dayIndex: 4,
            kind: "training",
            prescriptions: [
              { key: "limit", type: "workout", binding: { trackKey: "draft", ruleKey: "limit" } },
            ],
          },
        ],
        tracks: [
          {
            key: "draft",
            temporalBasis: "cycle_relative",
            scopeCycleKey: "micro",
            recurrence: { kind: "each_cycle_instance", dayIndices: [4] },
            prescriptionRules: [
              {
                key: "limit",
                version: 1,
                when: { dayIndex: 4 },
                snapshot: { title: "Draft limit session" },
              },
            ],
          },
        ],
        contributions: [
          {
            trackKey: "draft",
            ruleKey: "limit",
            ordinal: 1,
            cycleInstanceKey: "micro:1",
            relativeDayIndex: 4,
            prescriptionVersion: 1,
            prescriptionSnapshot: { title: "Draft limit session" },
          },
        ],
      };
      assert.equal(
        (
          await http(
            "POST",
            de + "/draft",
            {
              operationId: "draft-txn",
              model: dm,
            },
            ownerToken,
          )
        ).status,
        201,
      );
      assert.equal(
        (
          await http(
            "POST",
            de + "/anchor",
            {
              operationId: "anchor-txn",
              startLocalDate: "2027-01-01",
              endLocalDate: "2027-01-09",
              timezone: "America/New_York",
            },
            ownerToken,
          )
        ).status,
        201,
      );
      const token = (await http("POST", de + "/revisions/preview", {}, ownerToken)).data
        .baseRevision;
      const command = {
        kind: "move",
        contributionIdentity: "draft:limit:1",
        toLocalDate: "2027-01-05",
        reason: "planned travel",
      };
      const approved = await http(
        "POST",
        de + "/revisions/preview",
        {
          expectedRevision: token,
          command,
        },
        ownerToken,
      );
      assert.equal(approved.status, 200, JSON.stringify(approved.data));
      assert.equal(approved.data.ready, true, JSON.stringify(approved.data));
      const confirmation = {
        operationId: "confirm-once",
        expectedRevision: token,
        previewHash: approved.data.previewHash,
        command,
      };
      const rejectedHash = await http(
        "POST",
        de + "/revisions/confirm-draft",
        {
          ...confirmation,
          previewHash: "0".repeat(64),
        },
        ownerToken,
      );
      assert.equal(rejectedHash.status, 409, JSON.stringify(rejectedHash.data));
      const committed = await http(
        "POST",
        de + "/revisions/confirm-draft",
        confirmation,
        ownerToken,
      );
      assert.equal(committed.status, 201, JSON.stringify(committed.data));
      assert.equal(committed.data.plannedLocalDate, "2027-01-05");
      assert.equal(committed.data.originalLocalDate, "2027-01-04");
      const replayConfirm = await http(
        "POST",
        de + "/revisions/confirm-draft",
        confirmation,
        ownerToken,
      );
      assert.equal(replayConfirm.status, 200, JSON.stringify(replayConfirm.data));
      assert.equal(replayConfirm.data.replayed, true);
      assert.equal(
        (
          await http(
            "POST",
            de + "/revisions/confirm-draft",
            {
              ...confirmation,
              command: { ...command, toLocalDate: "2027-01-06" },
            },
            ownerToken,
          )
        ).status,
        409,
      );
      assert.equal(
        (await http("POST", de + "/revisions/confirm-draft", confirmation, otherToken)).status,
        404,
      );
      const stale = await http(
        "POST",
        de + "/revisions/preview",
        {
          expectedRevision: token,
          command,
        },
        ownerToken,
      );
      assert.equal(stale.data.conflicts[0].code, "stale_revision");
      const secondCommand = { ...command, toLocalDate: "2027-01-06" };
      const nextPreview = await http(
        "POST",
        de + "/revisions/preview",
        {
          expectedRevision: stale.data.baseRevision,
          command: secondCommand,
        },
        ownerToken,
      );
      assert.equal(nextPreview.data.ready, true, JSON.stringify(nextPreview.data));
      assert.equal(nextPreview.data.changes[0].before.plannedLocalDate, "2027-01-05");
      // Competing confirmations must not both commit the same base revision.
      const competingCommand = { ...command, toLocalDate: "2027-01-07" };
      const competingPreview = await http(
        "POST",
        de + "/revisions/preview",
        {
          expectedRevision: stale.data.baseRevision,
          command: competingCommand,
        },
        ownerToken,
      );
      assert.equal(competingPreview.data.ready, true, JSON.stringify(competingPreview.data));
      const attempts = await Promise.all([
        http(
          "POST",
          de + "/revisions/confirm-draft",
          {
            operationId: "race-a",
            expectedRevision: stale.data.baseRevision,
            previewHash: nextPreview.data.previewHash,
            command: secondCommand,
          },
          ownerToken,
        ),
        http(
          "POST",
          de + "/revisions/confirm-draft",
          {
            operationId: "race-b",
            expectedRevision: stale.data.baseRevision,
            previewHash: competingPreview.data.previewHash,
            command: competingCommand,
          },
          ownerToken,
        ),
      ]);
      assert.deepEqual(
        attempts.map((x) => x.status).sort((a, b) => a - b),
        [201, 409],
      );
      const winningDate = attempts[0].status === 201 ? "2027-01-06" : "2027-01-07";
      const afterRace = await http("GET", de, undefined, ownerToken);
      assert.equal(afterRace.data.contributions[0].planned_local_date, winningDate);
      assert.equal(afterRace.data.revisions.length, 3);
      // Inject a SQLite ledger failure after the draft-row save, but before
      // transaction commit. Both persisted changes must roll back together.
      const failureStart = await http("POST", de + "/revisions/preview", {}, ownerToken);
      const failureCommand = { ...command, toLocalDate: "2027-01-08" };
      const failurePreview = await http(
        "POST",
        de + "/revisions/preview",
        {
          expectedRevision: failureStart.data.baseRevision,
          command: failureCommand,
        },
        ownerToken,
      );
      assert.equal(failurePreview.data.ready, true, JSON.stringify(failurePreview.data));
      const failureRequest = {
        operationId: "fault-injected-receipt",
        expectedRevision: failureStart.data.baseRevision,
        previewHash: failurePreview.data.previewHash,
        command: failureCommand,
      };
      const beforeFault = await http("GET", de, undefined, ownerToken);
      const faultDb = new DatabaseSync(join(dir, "data.db"));
      try {
        faultDb.exec(
          "CREATE TRIGGER pmv2_fail_receipt BEFORE INSERT ON paideuo_v2_revisions " +
            "WHEN NEW.operation_id = 'fault-injected-receipt' " +
            "BEGIN SELECT RAISE(ABORT, 'injected receipt failure'); END",
        );
      } finally {
        faultDb.close();
      }
      try {
        const rejected = await http(
          "POST",
          de + "/revisions/confirm-draft",
          failureRequest,
          ownerToken,
        );
        assert.notEqual(
          rejected.status,
          201,
          "A failed ledger insert must never report confirmation success",
        );
        const afterFault = await http("GET", de, undefined, ownerToken);
        assert.equal(
          afterFault.data.contributions[0].planned_local_date,
          beforeFault.data.contributions[0].planned_local_date,
          "Draft mutation must roll back if receipt insertion fails",
        );
        assert.deepEqual(
          afterFault.data.revisions,
          beforeFault.data.revisions,
          "Failed operation must not leave behind a revision receipt",
        );
      } finally {
        const cleanupDb = new DatabaseSync(join(dir, "data.db"));
        try {
          cleanupDb.exec("DROP TRIGGER IF EXISTS pmv2_fail_receipt");
        } finally {
          cleanupDb.close();
        }
      }
      const retryAfterFault = await http(
        "POST",
        de + "/revisions/confirm-draft",
        failureRequest,
        ownerToken,
      );
      assert.equal(retryAfterFault.status, 201, JSON.stringify(retryAfterFault.data));
      assert.equal(retryAfterFault.data.replayed, false);
      assert.equal(
        (await http("POST", de + "/revisions/confirm-draft", failureRequest, ownerToken)).data
          .replayed,
        true,
      );
      // Compensating undo is a new approved draft move, not receipt deletion.
      const undoStart = await http("POST", de + "/revisions/preview", {}, ownerToken);
      const undoCommand = {
        kind: "move",
        contributionIdentity: "draft:limit:1",
        toLocalDate: winningDate,
        reason: "Undo most recent draft move",
      };
      const undoPreview = await http(
        "POST",
        de + "/revisions/preview",
        {
          expectedRevision: undoStart.data.baseRevision,
          command: undoCommand,
        },
        ownerToken,
      );
      assert.equal(undoPreview.data.ready, true, JSON.stringify(undoPreview.data));
      const undoRequest = {
        operationId: "undo-fault-revision",
        undoOf: "fault-injected-receipt",
        expectedRevision: undoStart.data.baseRevision,
        previewHash: undoPreview.data.previewHash,
        command: undoCommand,
      };
      const invalidUndo = await http(
        "POST",
        de + "/revisions/confirm-draft",
        {
          ...undoRequest,
          undoOf: "confirm-once",
        },
        ownerToken,
      );
      assert.equal(
        invalidUndo.status,
        409,
        "An older receipt cannot be undone over later revisions",
      );
      const undone = await http("POST", de + "/revisions/confirm-draft", undoRequest, ownerToken);
      assert.equal(undone.status, 201, JSON.stringify(undone.data));
      assert.equal(undone.data.undoOf, "fault-injected-receipt");
      assert.equal(undone.data.plannedLocalDate, winningDate);
      const undoReplay = await http(
        "POST",
        de + "/revisions/confirm-draft",
        undoRequest,
        ownerToken,
      );
      assert.equal(undoReplay.status, 200);
      assert.equal(undoReplay.data.replayed, true);
      const afterUndo = await http("GET", de, undefined, ownerToken);
      assert.equal(afterUndo.data.revisions.length, 5);
      assert.equal(afterUndo.data.contributions[0].planned_local_date, winningDate);
      assert.equal(afterUndo.data.contributions[0].original_local_date, "2027-01-04");
      assert.equal(afterUndo.data.revisions.at(-1).after_state.undoOf, "fault-injected-receipt");
      assert.equal(
        afterUndo.data.revisions.filter((r) => r.operation_id === "fault-injected-receipt").length,
        1,
      );
      const persisted = await http("GET", de, undefined, ownerToken);
      assert.equal(persisted.data.contributions[0].original_local_date, "2027-01-04");
      assert.equal(persisted.data.contributions[0].planned_local_date, winningDate);
      assert.equal(
        persisted.data.contributions[0].prescription_snapshot.title,
        "Draft limit session",
      );
      assert.equal(persisted.data.revisions.length, 5);

      const replay = await http(
        "POST",
        endpoint + "/draft",
        { operationId: "real-db-test", model },
        ownerToken,
      );
      assert.equal(replay.status, 200, "Idempotent replay failed: " + JSON.stringify(replay.data));
      assert.equal(replay.data.replayed, true);
      assert.equal((await http("GET", endpoint, undefined, otherToken)).status, 404);
      assert.equal(
        (
          await http(
            "POST",
            endpoint + "/draft",
            {
              operationId: "other-attempt",
              model,
            },
            otherToken,
          )
        ).status,
        404,
      );
      const direct = await http(
        "POST",
        "/api/collections/paideuo_v2_cycles/records",
        {
          owner: owner.data.id,
          program: programId,
          key: "injected",
          kind: "micro",
          duration_days: 5,
          position: 1,
          boundary_policy: "fixed",
          revision: 1,
        },
        ownerToken,
      );
      assert.ok(
        [403, 404].includes(direct.status),
        "Direct V2 mutation was allowed: " + JSON.stringify(direct),
      );

      const duplicate = await http(
        "POST",
        "/api/collections/paideuo_v2_cycles/records",
        {
          owner: owner.data.id,
          program: programId,
          key: "micro-9",
          kind: "micro",
          duration_days: 9,
          position: 1,
          boundary_policy: "fixed",
          revision: 1,
        },
        adminToken,
      );
      assert.equal(duplicate.status, 400, "DB unique key must reject duplicate cycle identity");

      const after = await http(
        "GET",
        "/api/collections/paideuo_scheduled_sessions/records/" + original.data.id,
        undefined,
        adminToken,
      );
      assert.equal(after.status, 200);
      assert.equal(after.data.id, original.data.id);
      assert.equal(after.data.status, "completed");
      assert.equal(after.data.prescription_snapshot.title, "Completed historical session");
      assert.equal(after.data.scheduled_date, "2026-12-07");

      // Activate only the V2-only fixture, without changing the sealed publication
      // or using the synthetic rehearsal storage. Restart for process-scoped config.
      await new Promise((done) => {
        server.once("exit", done);
        server.kill("SIGTERM");
      });
      // Exercise durable native authority on a stopped disposable copy. Keep the
      // original fixture unselected for the separate legacy opt-in and down tests.
      const activationDir = mkdtempSync(join(tmpdir(), "pmv2-native-selection-"));
      t.after(() => rmSync(activationDir, { recursive: true, force: true }));
      cpSync(dir, activationDir, { recursive: true });
      const activationEnv = { ...process.env };
      for (const key of Object.keys(activationEnv))
        if (key.startsWith("PAIDEUO_PMV2_")) delete activationEnv[key];
      serverOutput = "";
      server = spawn(
        "pocketbase",
        [
          "serve",
          "--http=127.0.0.1:" + port,
          "--dir=" + activationDir,
          "--migrationsDir=" + migrations,
          "--hooksDir=" + hooks,
        ],
        {
          cwd: root,
          stdio: ["ignore", "pipe", "pipe"],
          env: activationEnv,
        },
      );
      for (const stream of [server.stdout, server.stderr])
        stream.on("data", (data) => {
          serverOutput = (serverOutput + String(data)).slice(-15000);
        });
      ready = false;
      for (let i = 0; i < 100; i++) {
        if (server.exitCode !== null) break;
        try {
          if ((await fetch(base + "/api/health")).ok) {
            ready = true;
            break;
          }
        } catch {}
        await sleep(150);
      }
      assert.ok(ready, "Native authority fixture did not start: " + serverOutput);
      const activationUrl = stageEndpoint + "/activation";
      const basis = await http("GET", activationUrl + "/preview", undefined, ownerToken);
      assert.equal(basis.status, 200, JSON.stringify(basis.data));
      assert.equal(basis.data.status, "ready");
      assert.equal(basis.data.authorityVersion, 0);
      assert.equal(basis.data.runtimeCompatible, true);
      assert.equal(basis.data.executionEnabled, false);
      assert.equal(basis.data.completionEnabled, false);
      assert.deepEqual(
        (await http("GET", stageEndpoint + "/runtime", undefined, ownerToken)).data,
        { programId: stagingId, enabled: false, completedExecutionIds: [] },
      );
      const selection = {
        operationId: "select-native-1",
        expectedBasisHash: basis.data.basisHash,
        expectedAuthorityVersion: 0,
      };
      assert.equal(
        (await http("GET", activationUrl + "/preview", undefined, otherToken)).status,
        404,
      );
      assert.equal(
        (await http("POST", activationUrl + "/confirm", selection, otherToken)).status,
        404,
      );
      assert.equal(
        (
          await http(
            "POST",
            activationUrl + "/confirm",
            { ...selection, expectedBasisHash: "0".repeat(64) },
            ownerToken,
          )
        ).status,
        409,
      );
      const activationDb = new DatabaseSync(join(activationDir, "data.db"));
      try {
        activationDb.exec(
          "CREATE TRIGGER pmv2_fail_native_selection BEFORE INSERT ON paideuo_v2_publication_selections BEGIN SELECT RAISE(ABORT, 'test failure'); END",
        );
      } finally {
        activationDb.close();
      }
      const failedSelection = await http("POST", activationUrl + "/confirm", selection, ownerToken);
      assert.notEqual(failedSelection.status, 201);
      const inspectActivation = new DatabaseSync(join(activationDir, "data.db"));
      try {
        assert.equal(
          inspectActivation
            .prepare("SELECT count(*) AS n FROM paideuo_v2_activation_receipts")
            .get().n,
          0,
        );
        assert.equal(
          inspectActivation.prepare("SELECT count(*) AS n FROM paideuo_v2_native_authority").get()
            .n,
          0,
        );
        assert.equal(
          inspectActivation
            .prepare("SELECT count(*) AS n FROM paideuo_v2_publication_selections")
            .get().n,
          0,
        );
        inspectActivation.exec("DROP TRIGGER pmv2_fail_native_selection");
      } finally {
        inspectActivation.close();
      }
      const selected = await http("POST", activationUrl + "/confirm", selection, ownerToken);
      assert.equal(selected.status, 201, JSON.stringify(selected.data));
      assert.equal(selected.data.status, "selected");
      assert.equal(selected.data.executionEnabled, false);
      const selectionReplay = await http("POST", activationUrl + "/confirm", selection, ownerToken);
      assert.equal(selectionReplay.status, 200, JSON.stringify(selectionReplay.data));
      assert.equal(selectionReplay.data.replayed, true);
      assert.equal(selectionReplay.data.activationReceiptId, selected.data.activationReceiptId);
      assert.equal(
        (
          await http(
            "POST",
            activationUrl + "/confirm",
            { ...selection, operationId: "different" },
            ownerToken,
          )
        ).status,
        409,
      );
      const runtimeAuthority = (
        await http("GET", stageEndpoint + "/runtime", undefined, ownerToken)
      ).data;
      assert.equal(runtimeAuthority.programId, stagingId);
      assert.equal(runtimeAuthority.enabled, true);
      assert.deepEqual(runtimeAuthority.completedExecutionIds, []);
      assert.equal(runtimeAuthority.authorityVersion, 1);
      assert.match(runtimeAuthority.basisHash, /^[a-f0-9]{64}$/);
      assert.match(runtimeAuthority.publicationReceiptId, /^[a-z0-9]{15}$/);
      // Exercise successor validation and device receipts through the actual PocketBase routes.
      const successorUrl = stageEndpoint + "/revisions/preview-successor";
      const successorBase = {
        expectedPublicationVersion: 1,
        expectedAuthorityBasis: runtimeAuthority.basisHash,
      };
      const resize = await http(
        "POST",
        successorUrl,
        {
          ...successorBase,
          commands: [
            {
              commandId: "resize-review",
              kind: "resize-cycle",
              scope: "cycle",
              cycleId: "micro-9",
              newDayCount: 10,
            },
          ],
        },
        ownerToken,
      );
      assert.equal(resize.status, 200, JSON.stringify(resize.data));
      assert.equal(resize.data.commitEnabled, false);
      assert.ok(resize.data.conflicts.some((c) => c.code === "cycle_revision_not_supported"));
      const downloadUrl = stageEndpoint + "/download-authority/download";
      const releaseUrl = stageEndpoint + "/download-authority/release";
      const downloadInput = {
        operationId: "native-review-download",
        deviceKey: "android:review",
        executionId: submission.executionId,
        publicationVersion: 1,
        snapshotHash: submission.snapshotHash,
      };
      assert.equal((await http("POST", downloadUrl, downloadInput, otherToken)).status, 404);
      const download = await http("POST", downloadUrl, downloadInput, ownerToken);
      assert.equal(download.status, 201, JSON.stringify(download.data));
      const downloadReplay = await http("POST", downloadUrl, downloadInput, ownerToken);
      assert.equal(downloadReplay.status, 200);
      assert.equal(downloadReplay.data.receiptId, download.data.receiptId);
      const skipInput = {
        ...successorBase,
        commands: [
          {
            commandId: "skip-review",
            kind: "skip",
            scope: "occurrence",
            contributionIdentity: submission.componentResults[0].contributionIdentity,
          },
        ],
      };
      const draftsUrl = stageEndpoint + "/revisions/drafts";
      const draftInput = { ...skipInput, operationId: "save-review-draft" };
      assert.equal((await http("GET", draftsUrl, undefined, otherToken)).status, 404);
      assert.equal((await http("POST", draftsUrl, draftInput, otherToken)).status, 404);
      const savedDraft = await http("POST", draftsUrl, draftInput, ownerToken);
      assert.equal(savedDraft.status, 200, JSON.stringify(savedDraft.data));
      assert.equal(savedDraft.data.state, "current");
      assert.deepEqual(savedDraft.data.commands, skipInput.commands);
      const repeatedDraft = await http("POST", draftsUrl, draftInput, ownerToken);
      assert.deepEqual(repeatedDraft.data, savedDraft.data);
      const differentDraft = {
        ...draftInput,
        commands: [{ ...skipInput.commands[0], reason: "Different" }],
      };
      assert.equal((await http("POST", draftsUrl, differentDraft, ownerToken)).status, 409);
      assert.equal(
        (
          await http(
            "POST",
            draftsUrl,
            { ...draftInput, operationId: "stale-draft", expectedPublicationVersion: 2 },
            ownerToken,
          )
        ).status,
        409,
      );
      const savedDrafts = await http("GET", draftsUrl, undefined, ownerToken);
      assert.deepEqual(savedDrafts.data, [savedDraft.data]);
      const protectedSkip = await http("POST", successorUrl, skipInput, ownerToken);
      assert.equal(protectedSkip.status, 200, JSON.stringify(protectedSkip.data));
      assert.equal(protectedSkip.data.commitEnabled, false);
      assert.ok(protectedSkip.data.conflicts.some((c) => c.code === "downloaded_unreconciled"));
      const releaseInput = {
        ...downloadInput,
        operationId: "native-review-release",
        downloadSequence: download.data.sequence,
      };
      const release = await http("POST", releaseUrl, releaseInput, ownerToken);
      assert.equal(release.status, 201, JSON.stringify(release.data));
      const releaseReplay = await http("POST", releaseUrl, releaseInput, ownerToken);
      assert.equal(releaseReplay.status, 200);
      assert.equal(releaseReplay.data.receiptId, release.data.receiptId);
      const releasedSkip = await http("POST", successorUrl, skipInput, ownerToken);
      assert.equal(releasedSkip.status, 200, JSON.stringify(releasedSkip.data));
      assert.ok(!releasedSkip.data.conflicts.some((c) => c.code === "downloaded_unreconciled"));
      // A sealed native source must never be reclassified as an editable draft.
      const nativeRevisionUrl = stageEndpoint + "/revisions/preview";
      const nativeCommand = {
        kind: "postpone",
        contributionIdentity: submission.componentResults[0].contributionIdentity,
        postponeDays: 1,
      };
      const revisionBase = await http("POST", nativeRevisionUrl, {}, ownerToken);
      assert.equal(revisionBase.status, 200, JSON.stringify(revisionBase.data));
      assert.equal((await http("POST", nativeRevisionUrl, {}, otherToken)).status, 404);
      const nativeRevisionInput = {
        command: nativeCommand,
        expectedRevision: revisionBase.data.baseRevision,
      };
      const revisionImpact = await http("POST", nativeRevisionUrl, nativeRevisionInput, ownerToken);
      assert.equal(revisionImpact.status, 200, JSON.stringify(revisionImpact.data));
      assert.equal(revisionImpact.data.ready, false);
      assert.equal(revisionImpact.data.commitEnabled, false);
      assert.equal(
        revisionImpact.data.publicationImpact.affectedExecution.executionId,
        submission.executionId,
      );
      assert.equal(
        revisionImpact.data.publicationImpact.affectedExecution.snapshotHash,
        submission.snapshotHash,
      );
      assert.ok(
        revisionImpact.data.conflicts.some(
          (c) => c.code === "offline_execution_evidence_unverified",
        ),
      );
      const deniedDraft = await http(
        "POST",
        stageEndpoint + "/revisions/confirm-draft",
        {
          ...nativeRevisionInput,
          operationId: "blocked-native-move",
          previewHash: revisionImpact.data.previewHash,
        },
        ownerToken,
      );
      assert.equal(deniedDraft.status, 409);
      const nativeCalendarPath =
        "/api/paideuo/calendar?start=2027-01-06&end=2027-01-06&summary=true";
      const nativeSessionId = "v2-runtime:" + submission.executionId;
      const nativeCalendarBefore = await http("GET", nativeCalendarPath, undefined, ownerToken);
      assert.equal(nativeCalendarBefore.status, 200, JSON.stringify(nativeCalendarBefore.data));
      const nativePlanned = nativeCalendarBefore.data.sessions.filter(
        (s) => s.id === nativeSessionId,
      );
      assert.equal(nativePlanned.length, 1);
      assert.equal(nativePlanned[0].status, "planned");
      assert.equal(
        nativePlanned[0].revision,
        "v2-runtime:" + stagingId + ":" + submission.snapshotHash,
      );
      assert.equal(nativePlanned[0].prescription.components[0].key, "v2-component:0");
      const otherCalendar = await http("GET", nativeCalendarPath, undefined, otherToken);
      assert.equal(otherCalendar.status, 200);
      assert.ok(!otherCalendar.data.sessions.some((s) => s.id === nativeSessionId));
      const discovery = await http("GET", "/api/paideuo/programs", undefined, ownerToken);
      assert.equal(discovery.status, 200, JSON.stringify(discovery.data));
      assert.equal(discovery.data.find((p) => p.id === stagingId).nativeRuntime, true);
      assert.equal(discovery.data.find((p) => p.id === stagingId).scheduled, false);
      assert.equal((await http("POST", completionUrl, submission, ownerToken)).status, 409);
      const nativeStop = Date.parse(submission.finishedAt),
        nativeStart = nativeStop - submission.elapsedMs;
      const nativeResult = {
        kind: "v2_workout_member_result",
        components: [
          {
            componentKey: "strength-a",
            status: "completed",
            actual: {
              componentKey: "strength-a",
              sets: 1,
              strengthSets: [
                {
                  setNumber: 1,
                  load: { value: 15, unit: "lb" },
                  reps: "5",
                  rpe: 7,
                  recordedAt: nativeStart + 1000,
                },
              ],
            },
          },
        ],
        completion: {
          completedDate: "2027-01-06",
          notes: "Native selection workout",
          sessionRpe: 8,
          aerobicMeasurements: [],
          timing: {
            startedAt: nativeStart,
            stoppedAt: nativeStop,
            activeDurationMs: submission.elapsedMs,
            sections: [
              {
                startedAt: nativeStart,
                stoppedAt: nativeStop,
                activeDurationMs: submission.elapsedMs,
                target: { kind: "component", key: "strength-a" },
              },
            ],
          },
        },
      };
      const nativeHash = (value) =>
        createHash("sha256").update(domain.serialize(value)).digest("hex");
      const nativeAttempt = {
        ...submission,
        operationId: "complete:" + submission.attemptId,
        componentResults: [
          {
            ...submission.componentResults[0],
            result: nativeResult,
            resultHash: nativeHash(nativeResult),
          },
        ],
      };
      const unreviewable = structuredClone(nativeAttempt);
      unreviewable.componentResults[0].result.completion.timing.sections[0].target.key = "foreign";
      unreviewable.componentResults[0].resultHash = nativeHash(
        unreviewable.componentResults[0].result,
      );
      assert.equal((await http("POST", completionUrl, unreviewable, ownerToken)).status, 409);
      const nativeAccepted = await http("POST", completionUrl, nativeAttempt, ownerToken);
      assert.equal(nativeAccepted.status, 201, JSON.stringify(nativeAccepted.data));
      const staleNativeRevision = await http(
        "POST",
        nativeRevisionUrl,
        nativeRevisionInput,
        ownerToken,
      );
      assert.equal(staleNativeRevision.status, 200);
      assert.ok(staleNativeRevision.data.conflicts.some((c) => c.code === "stale_revision"));
      const completedImpact = await http(
        "POST",
        nativeRevisionUrl,
        {
          ...nativeRevisionInput,
          expectedRevision: staleNativeRevision.data.baseRevision,
        },
        ownerToken,
      );
      assert.equal(completedImpact.status, 200, JSON.stringify(completedImpact.data));
      assert.equal(
        completedImpact.data.publicationImpact.affectedExecution.completionStatus,
        "completed",
      );
      assert.ok(
        completedImpact.data.conflicts.some((c) => c.code === "sealed_execution_completed"),
      );
      const nativeReplay = await http("POST", completionUrl, nativeAttempt, ownerToken);
      assert.equal(nativeReplay.status, 200, JSON.stringify(nativeReplay.data));
      assert.equal(nativeReplay.data.receiptId, nativeAccepted.data.receiptId);
      assert.deepEqual(
        (await http("GET", stageEndpoint + "/runtime", undefined, ownerToken)).data
          .completedExecutionIds,
        [submission.executionId],
      );
      const nativeReview = await http("GET", nativeCalendarPath, undefined, ownerToken);
      assert.equal(nativeReview.status, 200, JSON.stringify(nativeReview.data));
      const reviews = nativeReview.data.sessions.filter((s) => s.id === nativeSessionId);
      assert.equal(reviews.length, 1);
      assert.equal(reviews[0].status, "completed");
      assert.equal(reviews[0].completion.actualDurationMin, 5);
      assert.equal(reviews[0].completion.timing.sections[0].label, "Pull up");
      assert.equal(reviews[0].componentResults[0].componentKey, "v2-component:0");
      assert.equal(reviews[0].componentResults[0].strengthSets[0].reps, "5");
      const correctionPath =
        "/api/paideuo/calendar/sessions/" +
        encodeURIComponent(nativeSessionId) +
        "/component-executions";
      const originalOutcomeRevision = reviews[0].componentExecutionRevision;
      assert.match(originalOutcomeRevision, /^[a-f0-9]{64}$/);
      assert.equal(reviews[0].componentExecutionCorrectionCount, 0);
      assert.equal(reviews[0].componentExecutions, undefined);
      const correctedOutcomes = [
        {
          componentKey: "v2-component:0",
          status: "modified",
          resolvedAt: nativeStop,
          reason: "Adjusted load",
        },
      ];
      const firstCorrection = {
        revision: originalOutcomeRevision,
        componentExecutions: correctedOutcomes,
      };
      assert.equal((await http("PATCH", correctionPath, firstCorrection, otherToken)).status, 404);
      assert.equal(
        (
          await http(
            "PATCH",
            correctionPath,
            {
              ...firstCorrection,
              componentExecutions: [{ ...correctedOutcomes[0], componentKey: "foreign" }],
            },
            ownerToken,
          )
        ).status,
        400,
      );
      const correction = await http("PATCH", correctionPath, firstCorrection, ownerToken);
      assert.equal(correction.status, 200, JSON.stringify(correction.data));
      assert.deepEqual(correction.data.componentExecutions, correctedOutcomes);
      assert.equal(correction.data.componentExecutionCorrectionCount, 1);
      assert.notEqual(correction.data.componentExecutionRevision, originalOutcomeRevision);
      for (const field of [
        "revision",
        "completion",
        "componentResults",
        "sessionLoad",
        "measurementCompleteness",
      ])
        assert.deepEqual(correction.data[field], reviews[0][field], field);
      const retryCorrection = await http("PATCH", correctionPath, firstCorrection, ownerToken);
      assert.equal(retryCorrection.status, 200);
      assert.deepEqual(retryCorrection.data, correction.data);
      assert.equal(
        (
          await http(
            "PATCH",
            correctionPath,
            { ...firstCorrection, componentExecutions: [] },
            ownerToken,
          )
        ).status,
        409,
      );
      const correctedRead = await http("GET", nativeCalendarPath, undefined, ownerToken);
      assert.equal(correctedRead.status, 200);
      assert.deepEqual(
        correctedRead.data.sessions.find((s) => s.id === nativeSessionId).componentExecutions,
        correctedOutcomes,
      );
      const correctedDetail = await http(
        "GET",
        correctionPath.replace("/component-executions", "?date=2027-01-06"),
        undefined,
        ownerToken,
      );
      assert.equal(correctedDetail.status, 200, JSON.stringify(correctedDetail.data));
      assert.equal(
        correctedDetail.data.componentExecutionRevision,
        correction.data.componentExecutionRevision,
      );
      assert.deepEqual(correctedDetail.data.componentExecutions, correctedOutcomes);
      const issueCorrection = await http(
        "POST",
        "/api/paideuo/v1/service-credentials/issue",
        {
          label: "Native corrections",
          scopes: ["workouts:read", "workouts:write"],
          allowHistoryRewrite: true,
        },
        ownerToken,
      );
      assert.ok(
        issueCorrection.status === 200 || issueCorrection.status === 201,
        JSON.stringify(issueCorrection.data),
      );
      const mcpDetail = await http(
        "POST",
        "/api/paideuo/v1/service/mcp",
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "get_schedule_session",
            arguments: { id: nativeSessionId, date: "2027-01-06" },
          },
        },
        "Bearer " + issueCorrection.data.plaintextToken,
      );
      assert.equal(mcpDetail.status, 200);
      assert.equal(
        mcpDetail.data.result.structuredContent.componentExecutionRevision,
        correction.data.componentExecutionRevision,
      );
      assert.deepEqual(
        mcpDetail.data.result.structuredContent.componentExecutions,
        correctedOutcomes,
      );
      const metricPath =
        "/api/paideuo/metrics?view=custom&start=2027-01-06&end=2027-01-06&analysis=true";
      const correctedMetrics = await http("GET", metricPath, undefined, ownerToken);
      assert.equal(correctedMetrics.status, 200, JSON.stringify(correctedMetrics.data));
      const correctedSource = correctedMetrics.data.total.componentAdherence.sources.find(
        (s) => s.sessionId === nativeSessionId,
      );
      assert.equal(correctedSource.components[0].status, "modified");
      const mcpCorrection = await http(
        "POST",
        "/api/paideuo/v1/service/mcp",
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "correct_workout_component_executions",
            arguments: {
              id: nativeSessionId,
              revision: correction.data.componentExecutionRevision,
              componentExecutions: [],
            },
          },
        },
        "Bearer " + issueCorrection.data.plaintextToken,
      );
      assert.equal(mcpCorrection.status, 200, JSON.stringify(mcpCorrection.data));
      assert.equal(mcpCorrection.data.result.isError, false, JSON.stringify(mcpCorrection.data));
      const cleared = mcpCorrection.data.result.structuredContent;
      assert.equal(cleared.componentExecutionCorrectionCount, 2);
      assert.deepEqual(cleared.componentExecutions, []);
      assert.deepEqual(cleared.componentResults, reviews[0].componentResults);
      const clearedMetrics = await http("GET", metricPath, undefined, ownerToken);
      assert.equal(clearedMetrics.status, 200, JSON.stringify(clearedMetrics.data));
      assert.equal(
        clearedMetrics.data.total.componentAdherence.sources.find(
          (s) => s.sessionId === nativeSessionId,
        ).components[0].status,
        "unknown",
      );
      assert.deepEqual(
        clearedMetrics.data.total.compliance,
        correctedMetrics.data.total.compliance,
      );
      assert.deepEqual(clearedMetrics.data.analysis.counts, correctedMetrics.data.analysis.counts);
      assert.equal((await http("PATCH", correctionPath, firstCorrection, ownerToken)).status, 409);
      const replayAfterCorrection = await http("POST", completionUrl, nativeAttempt, ownerToken);
      assert.equal(replayAfterCorrection.status, 200);
      assert.equal(replayAfterCorrection.data.receiptId, nativeAccepted.data.receiptId);
      assert.ok(
        [403, 404].includes(
          (
            await http(
              "GET",
              "/api/collections/paideuo_v2_component_corrections/records",
              undefined,
              ownerToken,
            )
          ).status,
        ),
      );
      const immutableDb = new DatabaseSync(join(activationDir, "data.db"));
      try {
        assert.equal(
          immutableDb.prepare("SELECT count(*) AS n FROM paideuo_v2_component_corrections").get().n,
          2,
        );
        assert.throws(
          () => immutableDb.exec("UPDATE paideuo_v2_component_corrections SET version = 9"),
          /immutable/,
        );
        assert.throws(
          () => immutableDb.exec("DELETE FROM paideuo_v2_component_corrections"),
          /immutable/,
        );
      } finally {
        immutableDb.close();
      }
      // The same accepted completion is the sole authority for post-workout
      // HR attachment and performed load history. No V1 shadow session.
      const hrPath = "/api/paideuo/v1/health-connect/workouts/" + nativeSessionId;
      const hrRead = "/api/paideuo/v1/google-health/workouts/" + nativeSessionId + "/recording";
      const hrWindow = await http("GET", hrPath + "/window", undefined, ownerToken);
      assert.equal(hrWindow.status, 200, JSON.stringify(hrWindow.data));
      assert.deepEqual(hrWindow.data, { startedAt: nativeStart, stoppedAt: nativeStop });
      assert.equal((await http("GET", hrPath + "/window", undefined, otherToken)).status, 404);
      const hrPayload = {
        ...hrWindow.data,
        sources: [
          {
            packageName: "com.test.health",
            samples: [
              [nativeStart, 100],
              [nativeStart + 1000, 110],
            ],
          },
        ],
      };
      const hrImport = await http("POST", hrPath + "/recording", hrPayload, ownerToken);
      assert.equal(hrImport.status, 200, JSON.stringify(hrImport.data));
      assert.equal(hrImport.data.status, "created");
      assert.equal(
        (await http("POST", hrPath + "/recording", hrPayload, ownerToken)).data.status,
        "unchanged",
      );
      const hrSaved = await http("GET", hrRead, undefined, ownerToken);
      assert.equal(hrSaved.status, 200, JSON.stringify(hrSaved.data));
      assert.equal(hrSaved.data.sampleCount, 2);
      assert.equal((await http("GET", hrRead, undefined, otherToken)).status, 404);
      assert.equal(
        (
          await http(
            "POST",
            hrPath + "/recording",
            {
              ...hrPayload,
              sources: [{ packageName: "com.test.health", samples: [[nativeStart, 100]] }],
            },
            ownerToken,
          )
        ).status,
        409,
      );
      const loadHistory = await http(
        "GET",
        "/api/paideuo/calendar/strength-load-history?exercise=Pull%20up&before=2027-01-06",
        undefined,
        ownerToken,
      );
      assert.equal(loadHistory.status, 200, JSON.stringify(loadHistory.data));
      assert.equal(loadHistory.data.latest.load.value, 15);
      assert.equal(
        (
          await http(
            "GET",
            "/api/paideuo/calendar/strength-load-history?exercise=Pull%20up&before=2027-01-06&excludeSession=" +
              nativeSessionId,
            undefined,
            ownerToken,
          )
        ).status,
        200,
      );
      const nativeMetrics = await http(
        "GET",
        "/api/paideuo/v1/metrics?view=custom&start=2027-01-06&end=2027-01-06&analysis=true&program=" +
          stagingId,
        undefined,
        ownerToken,
      );
      assert.equal(nativeMetrics.status, 200, JSON.stringify(nativeMetrics.data));
      assert.equal(nativeMetrics.data.total.measuredRpe, 1);
      assert.equal(nativeMetrics.data.total.averageRpe, 8);
      const privateRead = await http(
        "GET",
        "/api/collections/paideuo_v2_native_authority/records",
        undefined,
        ownerToken,
      );
      assert.ok([403, 404].includes(privateRead.status));
      assert.ok(
        [403, 404].includes(
          (
            await http(
              "GET",
              "/api/collections/paideuo_v2_publication_selections/records",
              undefined,
              ownerToken,
            )
          ).status,
        ),
      );
      const selectedDb = new DatabaseSync(join(activationDir, "data.db"));
      try {
        assert.equal(
          selectedDb.prepare("SELECT count(*) AS n FROM paideuo_v2_activation_receipts").get().n,
          1,
        );
        assert.equal(
          selectedDb.prepare("SELECT count(*) AS n FROM paideuo_v2_native_authority").get().n,
          1,
        );
        assert.equal(
          selectedDb.prepare("SELECT count(*) AS n FROM paideuo_v2_publication_selections").get().n,
          1,
        );
        assert.throws(
          () => selectedDb.exec("UPDATE paideuo_v2_publication_selections SET version=2"),
          /immutable/,
        );
        assert.throws(
          () => selectedDb.exec("DELETE FROM paideuo_v2_publication_selections"),
          /immutable/,
        );
        assert.equal(
          selectedDb
            .prepare("SELECT count(*) AS n FROM paideuo_program_schedules WHERE program=?")
            .get(stagingId).n,
          0,
        );
        assert.equal(
          selectedDb
            .prepare("SELECT count(*) AS n FROM paideuo_v2_execution_results WHERE program=?")
            .get(stagingId).n,
          1,
        );
        assert.throws(
          () =>
            selectedDb
              .prepare("UPDATE paideuo_programs SET name='changed' WHERE id=?")
              .run(stagingId),
          /V1 workout writes/,
        );
      } finally {
        selectedDb.close();
      }
      // Selected runtime must not report ordinary disabled state for corrupt
      // authority or missing write fences. Restore the fixture's exact SQL.
      const fenceName = "pmv2_native_fence_paideuo_programs_update";
      const selectedFenceDb = new DatabaseSync(join(activationDir, "data.db"));
      try {
        const fence = selectedFenceDb
          .prepare("SELECT sql FROM sqlite_schema WHERE name=?")
          .get(fenceName);
        assert.ok(fence);
        selectedFenceDb.exec("DROP TRIGGER " + fenceName);
        try {
          assert.equal(
            (await http("GET", stageEndpoint + "/runtime", undefined, ownerToken)).status,
            409,
          );
        } finally {
          selectedFenceDb.exec(fence.sql);
        }
        const restoredRuntime = await http(
          "GET",
          stageEndpoint + "/runtime",
          undefined,
          ownerToken,
        );
        assert.equal(restoredRuntime.status, 200);
        assert.equal(restoredRuntime.data.enabled, true);
      } finally {
        selectedFenceDb.close();
      }
      await new Promise((done) => {
        server.once("exit", done);
        server.kill("SIGTERM");
      });
      serverOutput = "";
      server = spawn(
        "pocketbase",
        [
          "serve",
          "--http=127.0.0.1:" + port,
          "--dir=" + dir,
          "--migrationsDir=" + migrations,
          "--hooksDir=" + hooks,
        ],
        {
          cwd: root,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            PAIDEUO_PMV2_RUNTIME_PROGRAM: stagingId,
            PAIDEUO_PMV2_RUNTIME_OWNER: owner.data.id,
          },
        },
      );
      for (const stream of [server.stdout, server.stderr])
        stream.on("data", (data) => {
          serverOutput = (serverOutput + String(data)).slice(-15000);
        });
      ready = false;
      for (let i = 0; i < 100; i++) {
        if (server.exitCode !== null) break;
        try {
          if ((await fetch(base + "/api/health")).ok) {
            ready = true;
            break;
          }
        } catch {}
        await sleep(150);
      }
      assert.ok(ready, "Runtime fixture did not start: " + serverOutput);
      assert.deepEqual(
        (await http("GET", stageEndpoint + "/runtime", undefined, ownerToken)).data,
        { programId: stagingId, enabled: true, completedExecutionIds: [] },
      );
      assert.equal(
        (await http("GET", endpoint + "/runtime", undefined, ownerToken)).data.enabled,
        false,
      );
      const stop = Date.parse(submission.finishedAt),
        start = stop - submission.elapsedMs;
      const actual = {
        kind: "v2_workout_member_result",
        components: [
          {
            componentKey: "strength-a",
            status: "completed",
            actual: {
              componentKey: "strength-a",
              sets: 2,
              strengthSets: [
                {
                  setNumber: 1,
                  load: { value: 15, unit: "lb" },
                  reps: "5",
                  rpe: 7,
                  recordedAt: start + 1000,
                },
                {
                  setNumber: 2,
                  load: { value: 15, unit: "lb" },
                  reps: "4",
                  rpe: 8,
                  recordedAt: start + 2000,
                },
              ],
            },
          },
        ],
        completion: {
          completedDate: "2027-01-06",
          notes: "Actual results",
          sessionRpe: 8,
          aerobicMeasurements: [],
          timing: {
            startedAt: start,
            stoppedAt: stop,
            activeDurationMs: submission.elapsedMs,
            sections: [
              {
                startedAt: start,
                stoppedAt: stop,
                activeDurationMs: submission.elapsedMs,
                target: { kind: "component", key: "strength-a" },
              },
            ],
          },
        },
      };
      const digest = (value) => createHash("sha256").update(domain.serialize(value)).digest("hex");
      const attempt = {
        ...submission,
        operationId: "complete:" + submission.attemptId,
        componentResults: [
          { ...submission.componentResults[0], result: actual, resultHash: digest(actual) },
        ],
      };
      assert.equal(
        (await http("POST", completionUrl, submission, ownerToken)).status,
        409,
        "Synthetic/invalid evidence rejected",
      );
      assert.equal((await http("POST", completionUrl, attempt, otherToken)).status, 404);
      assert.equal(
        (
          await http(
            "POST",
            completionUrl,
            { ...attempt, snapshotHash: "0".repeat(64) },
            ownerToken,
          )
        ).status,
        409,
      );
      const accepted = await http("POST", completionUrl, attempt, ownerToken);
      assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
      assert.match(accepted.data.receiptId, /^[a-z0-9]{15}$/);
      const runtimeReplay = await http("POST", completionUrl, attempt, ownerToken);
      assert.equal(runtimeReplay.status, 200, JSON.stringify(runtimeReplay.data));
      assert.equal(runtimeReplay.data.receiptId, accepted.data.receiptId);
      assert.equal(runtimeReplay.data.status, "replayed");
      assert.equal(
        (
          await http(
            "POST",
            completionUrl,
            { ...attempt, attemptId: "duplicate", operationId: "complete:duplicate" },
            ownerToken,
          )
        ).status,
        409,
      );
      assert.equal(
        (
          await http(
            "POST",
            completionUrl,
            {
              ...attempt,
              componentResults: [
                {
                  ...attempt.componentResults[0],
                  result: { ...actual, rehearsal: true },
                  resultHash: digest({ ...actual, rehearsal: true }),
                },
              ],
            },
            ownerToken,
          )
        ).status,
        409,
      );
      assert.deepEqual(
        (await http("GET", stageEndpoint + "/runtime", undefined, ownerToken)).data
          .completedExecutionIds,
        [attempt.executionId],
      );
      assert.deepEqual(
        (await http("GET", stageEndpoint + "/published-executions", undefined, ownerToken)).data,
        publishedInventory.data,
      );
      const resultRow = await http(
        "GET",
        resultsUrl + "/" + accepted.data.receiptId,
        undefined,
        ownerToken,
      );
      assert.equal(resultRow.status, 200, JSON.stringify(resultRow.data));
      assert.deepEqual(resultRow.data.evidence, attempt);

      // Native create must go through the real authenticated HTTP and PocketBase transaction.
      const nativeCreateUrl = "/api/paideuo/v2/programs";
      const nativeCreateInput = {
        name: "Native creation HTTP regression",
        objective: "Relative-day draft",
        startLocalDate: "2027-01-01",
        timezone: "America/New_York",
        microcycleDays: 9,
        repeatCount: 2,
        operationId: "f6cee809-1a50-49f1-9b09-a6dd9f5e7acc",
      };
      const nativeCreated = await http("POST", nativeCreateUrl, nativeCreateInput, ownerToken);
      assert.equal(nativeCreated.status, 201, JSON.stringify(nativeCreated.data));
      assert.equal(nativeCreated.data.status, "draft");
      assert.equal(nativeCreated.data.modelVersion, 2);
      const newNativeEndpoint = "/api/paideuo/programs/" + nativeCreated.data.id;
      const newAnchor = await http("GET", newNativeEndpoint + "/v2/anchor", undefined, ownerToken);
      assert.equal(newAnchor.status, 200, JSON.stringify(newAnchor.data));
      assert.deepEqual(newAnchor.data, nativeCreated.data.anchor);
      assert.equal(newAnchor.data.endLocalDate, "2027-01-18");
      assert.equal(newAnchor.data.revision, 1);
      const newReplay = await http("POST", nativeCreateUrl, nativeCreateInput, ownerToken);
      assert.equal(newReplay.status, 200, JSON.stringify(newReplay.data));
      assert.equal(newReplay.data.id, nativeCreated.data.id);
      assert.equal(newReplay.data.replayed, true);
      assert.equal(
        (await http("POST", nativeCreateUrl, { ...nativeCreateInput, repeatCount: 3 }, ownerToken))
          .status,
        409,
      );
      assert.equal(
        (await http("GET", newNativeEndpoint + "/v2/anchor", undefined, otherToken)).status,
        404,
      );
      const newLegacy = await http("GET", newNativeEndpoint, undefined, ownerToken);
      assert.equal(newLegacy.status, 200, JSON.stringify(newLegacy.data));
      // Native program details are editable without granting legacy structure or lifecycle writes.
      const newNativeName = "Renamed native creation HTTP regression";
      const nativeRename = await http(
        "PATCH",
        newNativeEndpoint,
        { name: newNativeName },
        ownerToken,
      );
      assert.equal(nativeRename.status, 200, JSON.stringify(nativeRename.data));
      assert.equal(
        (await http("PATCH", newNativeEndpoint, { name: "Foreign edit" }, otherToken)).status,
        404,
      );
      assert.equal(
        (await http("PATCH", newNativeEndpoint, { status: "active" }, ownerToken)).status,
        400,
      );
      const nativeRenamed = await http("GET", newNativeEndpoint, undefined, ownerToken);
      assert.equal(nativeRenamed.status, 200, JSON.stringify(nativeRenamed.data));
      assert.equal(nativeRenamed.data.name, newNativeName);
      assert.equal(nativeRenamed.data.status, "draft");
      assert.deepEqual(
        (await http("GET", newNativeEndpoint + "/v2/anchor", undefined, ownerToken)).data,
        newAnchor.data,
      );
      const newRuntime = await http(
        "GET",
        newNativeEndpoint + "/v2/runtime",
        undefined,
        ownerToken,
      );
      assert.equal(newRuntime.status, 200, JSON.stringify(newRuntime.data));
      assert.equal(newRuntime.data.enabled, false);
      const newPublished = await http(
        "GET",
        newNativeEndpoint + "/v2/published-executions",
        undefined,
        ownerToken,
      );
      assert.equal(newPublished.status, 200, JSON.stringify(newPublished.data));
      assert.deepEqual(newPublished.data.items, []);

      // Anchored native hierarchy editing preserves existing microcycle and instance IDs.
      const structureEndpoint = newNativeEndpoint + "/v2/cycle-structure";
      const hierarchyCommand = { mesocycleKey: "capacity", macrocycleKey: "season" };
      const hierarchyBefore = await http("GET", newNativeEndpoint + "/v2", undefined, ownerToken);
      assert.equal(hierarchyBefore.status, 200, JSON.stringify(hierarchyBefore.data));
      assert.equal(
        (await http("POST", structureEndpoint + "/preview", hierarchyCommand, otherToken)).status,
        404,
      );
      const hierarchyPreview = await http(
        "POST",
        structureEndpoint + "/preview",
        hierarchyCommand,
        ownerToken,
      );
      assert.equal(hierarchyPreview.status, 200, JSON.stringify(hierarchyPreview.data));
      assert.equal(hierarchyPreview.data.microcycleCount, 2);
      assert.equal(hierarchyPreview.data.durationDays, 18);
      const hierarchyRequest = {
        ...hierarchyCommand,
        previewHash: hierarchyPreview.data.previewHash,
        operationId: "hierarchy:f6cee809-1a50-49f1-9b09-a6dd9f5e7acc",
      };
      assert.equal(
        (
          await http(
            "POST",
            structureEndpoint + "/confirm",
            { ...hierarchyRequest, previewHash: "0".repeat(64) },
            ownerToken,
          )
        ).status,
        409,
      );
      const hierarchyConfirmed = await http(
        "POST",
        structureEndpoint + "/confirm",
        hierarchyRequest,
        ownerToken,
      );
      assert.equal(hierarchyConfirmed.status, 200, JSON.stringify(hierarchyConfirmed.data));
      const hierarchyAfter = await http("GET", newNativeEndpoint + "/v2", undefined, ownerToken);
      assert.equal(hierarchyAfter.status, 200);
      assert.equal(
        hierarchyAfter.data.cycles.find((c) => c.kind === "micro").id,
        hierarchyBefore.data.cycles[0].id,
      );
      for (const previous of hierarchyBefore.data.cycle_instances) {
        const current = hierarchyAfter.data.cycle_instances.find((c) => c.id === previous.id);
        assert.equal(current.start_relative_day, previous.start_relative_day);
        assert.equal(current.end_relative_day_exclusive, previous.end_relative_day_exclusive);
      }
      const hierarchyState = await http(
        "GET",
        newNativeEndpoint + "/v2/interchange/revision-state",
        undefined,
        ownerToken,
      );
      assert.equal(hierarchyState.status, 200, JSON.stringify(hierarchyState.data));
      assert.equal(hierarchyState.data.revisionCount, 2);
      assert.equal(
        hierarchyState.data.model.cycles.find((c) => c.kind === "micro").parentKey,
        "capacity",
      );
      assert.equal(
        hierarchyState.data.model.cycles.find((c) => c.kind === "meso").parentKey,
        "season",
      );
      const hierarchyReplay = await http(
        "POST",
        structureEndpoint + "/confirm",
        hierarchyRequest,
        ownerToken,
      );
      assert.equal(hierarchyReplay.status, 200, JSON.stringify(hierarchyReplay.data));
      assert.equal(hierarchyReplay.data.replayed, true);
      assert.equal(
        (
          await http(
            "GET",
            newNativeEndpoint + "/v2/interchange/revision-transfer",
            undefined,
            ownerToken,
          )
        ).status,
        409,
      );
      assert.deepEqual(
        (await http("GET", newNativeEndpoint + "/v2/anchor", undefined, ownerToken)).data,
        newAnchor.data,
      );
      assert.equal(
        (await http("GET", newNativeEndpoint + "/v2/runtime", undefined, ownerToken)).data.enabled,
        false,
      );
      assert.deepEqual(
        (await http("GET", newNativeEndpoint + "/v2/published-executions", undefined, ownerToken))
          .data.items,
        [],
      );

      // Relative-day patterns are repeated by definition, with no executable sessions.
      const dayEndpoint = newNativeEndpoint + "/v2/relative-days";
      const dayInput = {
        cycleKey: "initial-microcycle",
        days: [
          { dayIndex: 2, kind: "training", protectedRest: false },
          { dayIndex: 4, kind: "rest", protectedRest: true },
        ],
      };
      assert.equal(
        (await http("POST", dayEndpoint + "/preview", dayInput, otherToken)).status,
        404,
      );
      const dayPreview = await http("POST", dayEndpoint + "/preview", dayInput, ownerToken);
      assert.equal(dayPreview.status, 200, JSON.stringify(dayPreview.data));
      assert.equal(dayPreview.data.affectedOccurrences, 4);
      assert.equal(dayPreview.data.changes[1].lastDate, "2027-01-13");
      const dayRequest = {
        ...dayInput,
        previewHash: dayPreview.data.previewHash,
        operationId: "relative-days:f6cee809-1a50-49f1-9b09-a6dd9f5e7acc",
      };
      assert.equal(
        (
          await http(
            "POST",
            dayEndpoint + "/confirm",
            { ...dayRequest, previewHash: "0".repeat(64) },
            ownerToken,
          )
        ).status,
        409,
      );
      const daysCommitted = await http("POST", dayEndpoint + "/confirm", dayRequest, ownerToken);
      assert.equal(daysCommitted.status, 200, JSON.stringify(daysCommitted.data));
      const dayState = await http(
        "GET",
        newNativeEndpoint + "/v2/interchange/revision-state",
        undefined,
        ownerToken,
      );
      assert.equal(dayState.status, 200, JSON.stringify(dayState.data));
      assert.equal(dayState.data.revisionCount, 3);
      assert.deepEqual(
        dayState.data.model.relativeDays
          .map(({ dayIndex, kind, protectedRest }) => ({ dayIndex, kind, protectedRest }))
          .sort((a, b) => a.dayIndex - b.dayIndex),
        dayInput.days,
      );
      assert.equal(
        (await http("POST", dayEndpoint + "/confirm", dayRequest, ownerToken)).data.replayed,
        true,
      );
      assert.equal(
        (await http("POST", structureEndpoint + "/confirm", hierarchyRequest, ownerToken)).data
          .replayed,
        true,
      );
      assert.deepEqual(
        (await http("GET", newNativeEndpoint + "/v2/anchor", undefined, ownerToken)).data,
        newAnchor.data,
      );
      assert.equal(
        (await http("GET", newNativeEndpoint + "/v2/runtime", undefined, ownerToken)).data.enabled,
        false,
      );
      assert.deepEqual(
        (await http("GET", newNativeEndpoint + "/v2/published-executions", undefined, ownerToken))
          .data.items,
        [],
      );

      // Draft workout intentions never create tracks, contributions or execution authority.
      const workoutEndpoint = newNativeEndpoint + "/v2/workouts";
      const workoutInput = {
        cycleKey: "initial-microcycle",
        dayIndex: 2,
        workouts: [
          {
            key: "session-00000000-0000-4000-8000-000000000001",
            type: "workout",
            title: "Limit bouldering",
            notes: "Long rests",
          },
          {
            key: "session-00000000-0000-4000-8000-000000000002",
            type: "workout",
            title: "Strength",
            notes: "",
          },
        ],
      };
      assert.equal(
        (await http("POST", workoutEndpoint + "/preview", workoutInput, otherToken)).status,
        404,
      );
      assert.equal(
        (
          await http(
            "POST",
            workoutEndpoint + "/preview",
            { ...workoutInput, dayIndex: 4 },
            ownerToken,
          )
        ).status,
        400,
      );
      const workoutPreview = await http(
        "POST",
        workoutEndpoint + "/preview",
        workoutInput,
        ownerToken,
      );
      assert.equal(workoutPreview.status, 200, JSON.stringify(workoutPreview.data));
      assert.equal(workoutPreview.data.repeatCount, 2);
      assert.equal(workoutPreview.data.lastDate, "2027-01-11");
      const workoutRequest = {
        ...workoutInput,
        previewHash: workoutPreview.data.previewHash,
        operationId: "workouts:f6cee809-1a50-49f1-9b09-a6dd9f5e7acc",
      };
      const workoutCommitted = await http(
        "POST",
        workoutEndpoint + "/confirm",
        workoutRequest,
        ownerToken,
      );
      assert.equal(workoutCommitted.status, 200, JSON.stringify(workoutCommitted.data));
      const workoutState = await http(
        "GET",
        newNativeEndpoint + "/v2/interchange/revision-state",
        undefined,
        ownerToken,
      );
      assert.equal(workoutState.status, 200, JSON.stringify(workoutState.data));
      assert.equal(workoutState.data.revisionCount, 4);
      assert.equal(workoutState.data.relativeDaysEditable, false);
      assert.equal(workoutState.data.workoutsEditable, true);
      assert.deepEqual(
        workoutState.data.model.relativeDays.find((d) => d.dayIndex === 2).prescriptions,
        workoutInput.workouts,
      );
      assert.deepEqual(workoutState.data.model.tracks, []);
      assert.deepEqual(workoutState.data.model.contributions, []);
      assert.equal(
        (await http("POST", workoutEndpoint + "/confirm", workoutRequest, ownerToken)).data
          .replayed,
        true,
      );
      assert.equal(
        (await http("POST", dayEndpoint + "/confirm", dayRequest, ownerToken)).data.replayed,
        true,
      );
      assert.equal(
        (await http("POST", structureEndpoint + "/confirm", hierarchyRequest, ownerToken)).data
          .replayed,
        true,
      );
      assert.deepEqual(
        (await http("GET", newNativeEndpoint + "/v2/anchor", undefined, ownerToken)).data,
        newAnchor.data,
      );
      assert.equal(
        (await http("GET", newNativeEndpoint + "/v2/runtime", undefined, ownerToken)).data.enabled,
        false,
      );
      assert.deepEqual(
        (await http("GET", newNativeEndpoint + "/v2/published-executions", undefined, ownerToken))
          .data.items,
        [],
      );

      // MCP authoring uses the exact same owner-scoped HTTP command handlers.
      const issueAuthoring = async (token, scopes) => {
        const issued = await http(
          "POST",
          "/api/paideuo/v1/service-credentials/issue",
          { label: "Authoring parity", scopes },
          token,
        );
        assert.ok(issued.status === 200 || issued.status === 201, JSON.stringify(issued.data));
        assert.ok(issued.data.plaintextToken);
        return "Bearer " + issued.data.plaintextToken;
      };
      const mcpWriter = await issueAuthoring(ownerToken, ["programs:read", "programs:write"]);
      const mcpReader = await issueAuthoring(ownerToken, ["programs:read"]);
      const mcpOther = await issueAuthoring(otherToken, ["programs:read", "programs:write"]);
      const callAuthoring = async (name, args, token = mcpWriter) => {
        const response = await http(
          "POST",
          "/api/paideuo/v1/service/mcp",
          { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
          token,
        );
        assert.equal(response.status, 200, JSON.stringify(response.data));
        return response.data.result;
      };
      const author = async (name, args, token = mcpWriter) => {
        const result = await callAuthoring(name, args, token);
        assert.equal(result.isError, false, JSON.stringify(result));
        return result.structuredContent;
      };
      const creation = {
        name: "MCP authoring parity",
        objective: "Test repeatable native draft",
        startLocalDate: "2027-02-01",
        timezone: "UTC",
        microcycleDays: 9,
        repeatCount: 2,
        operationId: "3e455673-1fb0-4bb3-8ab2-d947170feae9",
      };
      assert.equal(
        (await callAuthoring("create_native_program", creation, mcpReader)).structuredContent
          .status,
        403,
      );
      const native = await author("create_native_program", creation);
      assert.equal((await author("create_native_program", creation)).id, native.id);
      const nativeEndpoint = "/api/paideuo/programs/" + native.id + "/v2";
      assert.deepEqual(
        await author("get_program_schedule_anchor", { programId: native.id }, mcpReader),
        native.anchor,
      );
      const mcpPreview = async (suffix, route, command) => {
        const result = await author(
          "preview_program_" + suffix,
          { programId: native.id, ...command },
          mcpReader,
        );
        const rest = await http("POST", nativeEndpoint + route + "/preview", command, ownerToken);
        assert.equal(rest.status, 200, JSON.stringify(rest.data));
        assert.deepEqual(result, rest.data);
        return result;
      };
      const mcpConfirm = async (suffix, route, command, operationId, previewHash) => {
        const body = { ...command, operationId, previewHash },
          args = { programId: native.id, ...body };
        assert.equal(
          (await callAuthoring("confirm_program_" + suffix, args, mcpReader)).structuredContent
            .status,
          403,
        );
        const confirmed = await author("confirm_program_" + suffix, args);
        assert.equal(confirmed.previewHash, previewHash);
        const replay = await http("POST", nativeEndpoint + route + "/confirm", body, ownerToken);
        assert.equal(replay.status, 200, JSON.stringify(replay.data));
        assert.equal(replay.data.replayed, true);
      };
      const wrapInput = { mesocycleKey: "capacity", macrocycleKey: "season" };
      const wrapPreview = await mcpPreview("cycle_structure", "/cycle-structure", wrapInput);
      await mcpConfirm(
        "cycle_structure",
        "/cycle-structure",
        wrapInput,
        "hierarchy:3e455673-1fb0-4bb3-8ab2-d947170feae9",
        wrapPreview.previewHash,
      );
      const daysPreview = await mcpPreview("relative_days", "/relative-days", dayInput);
      await mcpConfirm(
        "relative_days",
        "/relative-days",
        dayInput,
        "relative-days:3e455673-1fb0-4bb3-8ab2-d947170feae9",
        daysPreview.previewHash,
      );
      const otherPreview = await callAuthoring(
        "preview_program_workouts",
        { programId: native.id, ...workoutInput },
        mcpOther,
      );
      assert.equal(otherPreview.isError, true);
      assert.equal(otherPreview.structuredContent.status, 404);
      const mcpWorkoutPreview = await mcpPreview("workouts", "/workouts", workoutInput);
      await mcpConfirm(
        "workouts",
        "/workouts",
        workoutInput,
        "workouts:3e455673-1fb0-4bb3-8ab2-d947170feae9",
        mcpWorkoutPreview.previewHash,
      );
      const trackInput = {
        cycleKey: "initial-microcycle",
        tracks: [
          {
            key: "track-00000000-0000-4000-8000-000000000001",
            name: "Climbing",
            workoutKeys: [workoutInput.workouts[0].key],
          },
          {
            key: "track-00000000-0000-4000-8000-000000000002",
            name: "Strength",
            workoutKeys: [workoutInput.workouts[1].key],
          },
        ],
      };
      const trackPreview = await mcpPreview("tracks", "/tracks", trackInput);
      assert.equal(trackPreview.boundWorkouts, 2);
      assert.equal(trackPreview.unboundWorkouts, 0);
      await mcpConfirm(
        "tracks",
        "/tracks",
        trackInput,
        "tracks:3e455673-1fb0-4bb3-8ab2-d947170feae9",
        trackPreview.previewHash,
      );
      const finalMcpState = await author(
        "export_v2_program_revision_state",
        { programId: native.id },
        mcpReader,
      );
      const finalRestState = await http(
        "GET",
        nativeEndpoint + "/interchange/revision-state",
        undefined,
        ownerToken,
      );
      assert.equal(finalRestState.status, 200, JSON.stringify(finalRestState.data));
      assert.deepEqual(finalMcpState, finalRestState.data);
      assert.equal(finalMcpState.revisionCount, 5);
      assert.equal(finalMcpState.workoutsEditable, true);
      assert.equal(finalMcpState.tracksEditable, true);
      assert.equal(finalMcpState.model.tracks.length, 2);
      assert.deepEqual(finalMcpState.model.contributions, []);
      for (const t of finalMcpState.model.tracks) assert.deepEqual(t.recurrence.dayIndices, [2]);
      const bound = finalMcpState.model.relativeDays.find((d) => d.dayIndex === 2).prescriptions;
      assert.deepEqual(
        bound.map((w) => w.binding.trackKey),
        trackInput.tracks.map((t) => t.key),
      );
      assert.equal(finalMcpState.executionEnabled, false);
      assert.deepEqual(
        (await http("GET", nativeEndpoint + "/published-executions", undefined, ownerToken)).data
          .items,
        [],
      );

      // A saved track need not contain a session. Edit bound intentions and
      // assignments in one transaction, without creating runtime authority.
      const emptyTrack = {
        key: "track-00000000-0000-4000-8000-000000000003",
        name: "Mobility",
        workoutKeys: [],
      };
      const expanded = { ...trackInput, tracks: [...trackInput.tracks, emptyTrack] };
      const emptyPreview = await mcpPreview("tracks", "/tracks", expanded);
      await mcpConfirm(
        "tracks",
        "/tracks",
        expanded,
        "tracks:3e455673-1fb0-4bb3-8ab2-d947170feaea",
        emptyPreview.previewHash,
      );
      const revised = {
        ...expanded,
        dayEdit: {
          dayIndex: 2,
          workouts: workoutInput.workouts.map((w, i) =>
            i === 0 ? { ...w, title: "Revised climbing" } : w,
          ),
        },
      };
      const revisedPreview = await mcpPreview("tracks", "/tracks", revised);
      await mcpConfirm(
        "tracks",
        "/tracks",
        revised,
        "tracks:3e455673-1fb0-4bb3-8ab2-d947170feaeb",
        revisedPreview.previewHash,
      );
      const revisedState = await author(
        "export_v2_program_revision_state",
        { programId: native.id },
        mcpReader,
      );
      assert.equal(revisedState.revisionCount, 7);
      assert.deepEqual(
        revisedState.model.tracks.find((t) => t.key === emptyTrack.key).recurrence.dayIndices,
        [],
      );
      assert.equal(
        revisedState.model.tracks.find((t) => t.key === trackInput.tracks[0].key)
          .prescriptionRules[0].snapshot.title,
        "Revised climbing",
      );
      assert.equal(
        revisedState.model.relativeDays.find((d) => d.dayIndex === 2).prescriptions[0].key,
        workoutInput.workouts[0].key,
      );
      assert.equal(revisedState.executionEnabled, false);
      assert.deepEqual(revisedState.model.contributions, []);
      await mcpConfirm(
        "tracks",
        "/tracks",
        trackInput,
        "tracks:3e455673-1fb0-4bb3-8ab2-d947170feae9",
        trackPreview.previewHash,
      );
      assert.deepEqual(
        (await http("GET", nativeEndpoint + "/published-executions", undefined, ownerToken)).data
          .items,
        [],
      );

      // Details-only creation and genuine independent phase append through the same REST/MCP authority.
      const phaseDetails = {
        name: "Independent phase authoring",
        objective: "Plan",
        startLocalDate: "2027-01-04",
        timezone: "America/New_York",
        operationId: "7e455673-1fb0-4bb3-8ab2-d947170feae9",
      };
      const phaseCreated = await http(
        "POST",
        "/api/paideuo/v2/programs/details",
        phaseDetails,
        ownerToken,
      );
      assert.equal(phaseCreated.status, 201, JSON.stringify(phaseCreated.data));
      const phasedId = phaseCreated.data.id,
        phaseRoot = "/api/paideuo/programs/" + phasedId + "/v2";
      assert.equal((await author("create_program_details", phaseDetails)).id, phasedId);
      assert.equal((await http("GET", phaseRoot + "/anchor", undefined, ownerToken)).status, 404);
      const createPhase = async (
        name,
        microcycleDays,
        repeatCount,
        operationId,
        startingPattern = "empty",
      ) => {
        const command = { name, microcycleDays, repeatCount, startingPattern };
        const p = await author(
          "preview_program_mesocycle",
          { programId: phasedId, ...command },
          mcpReader,
        );
        const result = await http(
          "POST",
          phaseRoot + "/mesocycles/confirm",
          { ...command, previewHash: p.previewHash, operationId },
          ownerToken,
        );
        assert.equal(result.status, 200, JSON.stringify(result.data));
        return result.data;
      };
      const basePhase = await createPhase(
        "Base",
        8,
        4,
        "phase-append:7e455673-1fb0-4bb3-8ab2-d947170feae9",
        "two-on-v1",
      );
      assert.deepEqual(
        basePhase.patterns["phase-1"].days.map((d) => d.kind),
        ["training", "training", "rest", "training", "training", "rest", "training", "rest"],
      );
      assert.equal(basePhase.endLocalDate, "2027-02-04");
      const phasePattern = {
        phaseKey: "phase-1",
        days: [
          {
            dayIndex: 1,
            kind: "training",
            protectedRest: false,
            workouts: [workoutInput.workouts[0]],
          },
        ],
        tracks: [
          {
            key: "track-00000000-0000-4000-8000-000000000009",
            name: "Climbing",
            workoutKeys: [workoutInput.workouts[0].key],
          },
        ],
      };
      const phasePreview = await http(
        "POST",
        phaseRoot + "/phase-pattern/preview",
        phasePattern,
        ownerToken,
      );
      assert.equal(phasePreview.status, 200, JSON.stringify(phasePreview.data));
      const phaseSaved = await author("confirm_program_phase_pattern", {
        programId: phasedId,
        ...phasePattern,
        previewHash: phasePreview.data.previewHash,
        operationId: "phase-pattern:7e455673-1fb0-4bb3-8ab2-d947170feae9",
      });
      assert.equal(phaseSaved.patterns["phase-1"].tracks[0].name, "Climbing");
      const buildPhase = await createPhase(
        "Build",
        9,
        2,
        "phase-append:7e455673-1fb0-4bb3-8ab2-d947170feaea",
      );
      assert.equal(buildPhase.phases[1].startLocalDate, "2027-02-05");
      assert.equal(buildPhase.endLocalDate, "2027-02-22");
      assert.deepEqual(buildPhase.patterns["phase-1"], phaseSaved.patterns["phase-1"]);
      const firstTrack = phasePattern.tracks[0],
        secondTrack = {
          key: "track-00000000-0000-4000-8000-000000000010",
          name: "Strength",
          workoutKeys: [],
        };
      const orderedPattern = {
        ...phasePattern,
        tracks: [firstTrack, secondTrack],
        trackOrder: [secondTrack.key, firstTrack.key],
      };
      const orderPreview = await author(
        "preview_program_phase_pattern",
        { programId: phasedId, ...orderedPattern },
        mcpReader,
      );
      const orderResult = await http(
        "POST",
        phaseRoot + "/phase-pattern/confirm",
        {
          ...orderedPattern,
          previewHash: orderPreview.previewHash,
          operationId: "phase-pattern:7e455673-1fb0-4bb3-8ab2-d947170feaea",
        },
        ownerToken,
      );
      assert.equal(orderResult.status, 200, JSON.stringify(orderResult.data));
      assert.deepEqual(orderResult.data.patterns["phase-1"].trackOrder, orderedPattern.trackOrder);

      assert.deepEqual(
        await author("get_program_phase_plan", { programId: phasedId }, mcpReader),
        (await http("GET", phaseRoot + "/phase-plan", undefined, ownerToken)).data,
      );
      assert.equal(
        (await http("GET", phaseRoot + "/phase-plan", undefined, otherToken)).status,
        404,
      );
      assert.equal(
        (await http("GET", phaseRoot + "/runtime", undefined, ownerToken)).data.enabled,
        false,
      );
      assert.deepEqual(
        (await http("GET", phaseRoot + "/published-executions", undefined, ownerToken)).data.items,
        [],
      );

      // Fixed-day phase publication uses the existing immutable stage/reserve/seal authority.
      const blockedReview = await author(
        "preview_program_phase_schedule",
        { programId: phasedId, cycleIndex: 1 },
        mcpReader,
      );
      assert.equal(blockedReview.publicationReady, false);
      assert.ok(blockedReview.blockers.some((b) => b.code === "missing_components"));
      const exerciseCreated = await http(
        "POST",
        "/api/paideuo/exercises",
        {
          name: "Native phase regression exercise",
          isLoaded: true,
          instructions: "Controlled movement",
        },
        ownerToken,
      );
      assert.equal(exerciseCreated.status, 201, JSON.stringify(exerciseCreated.data));
      const authoredTargets = {
        sets: 3,
        reps: "5",
        load: { value: 20, unit: "kg" },
        rest_seconds: 60,
        requiredMeasurements: ["sets", "reps", "load"],
      };
      const aerobicTargets = {
        repetitions: 4,
        work_seconds: 240,
        rest_seconds: 180,
        requiredMeasurements: ["aerobicWatts"],
      };
      const aerobicProtocol = { kind: "cycling_4x4", requiredCueMeasurements: ["watts"] };
      const completePattern = {
        ...orderedPattern,
        days: [
          {
            ...orderedPattern.days[0],
            workouts: [
              {
                ...workoutInput.workouts[0],
                durationMinutes: 60,
                priority: "required",
                sessionType: "strength",
                trainingPeriod: "am",
                components: [
                  {
                    key: "component-00000000-0000-4000-8000-000000000001",
                    title: "Warm-up",
                    routine: { id: "circuit-1", name: "Circuit", round: 1 },
                    durationMinutes: 15,
                    classification: "strength",
                    exerciseId: exerciseCreated.data.id,
                    instructions: "Controlled movement",
                    targets: authoredTargets,
                  },
                  {
                    key: "component-00000000-0000-4000-8000-000000000002",
                    title: "Bike intervals",
                    routine: { id: "circuit-1", name: "Circuit", round: 1 },
                    durationMinutes: 30,
                    classification: "aerobic",
                    targets: aerobicTargets,
                    samplingProtocol: aerobicProtocol,
                  },
                ],
              },
            ],
          },
          { dayIndex: 3, kind: "rest", protectedRest: true, workouts: [] },
        ],
      };
      const compositionPreview = await author(
        "preview_program_phase_pattern",
        { programId: phasedId, ...completePattern },
        mcpReader,
      );
      await author("confirm_program_phase_pattern", {
        programId: phasedId,
        ...completePattern,
        previewHash: compositionPreview.previewHash,
        operationId: "phase-pattern:7e455673-1fb0-4bb3-8ab2-d947170feaeb",
      });
      // Real PocketBase: adopt an empty native draft using the canonical graph,
      // commit only authoring authority across REST/MCP, and delete that draft
      // without leaving immutable proposal rows behind.
      const canonicalDetails = await author("create_program_details", {
        ...phaseDetails,
        name: "Canonical draft regression",
        operationId: "9e455673-1fb0-4bb3-8ab2-d947170feae9",
      });
      const canonicalId = canonicalDetails.id;
      const canonicalRoot = "/api/paideuo/programs/" + canonicalId + "/v2";
      const canonicalBase = await author(
        "get_program_structural_revision",
        { programId: canonicalId },
        mcpReader,
      );
      assert.equal(canonicalBase.publicationVersion, 0);
      assert.equal(canonicalBase.anchor.endLocalDate, null);
      const canonicalModel = {
        ...canonicalBase.model,
        cycles: [{ key: "canonical-micro", kind: "micro", position: 1, durationDays: 3 }],
        instances: [
          {
            key: "canonical-instance",
            cycleKey: "canonical-micro",
            ordinal: 1,
            startRelativeDay: 1,
            endRelativeDayExclusive: 4,
          },
        ],
        relativeDays: [
          {
            cycleKey: "canonical-micro",
            dayIndex: 2,
            kind: "rest",
            protectedRest: true,
            prescriptions: [],
          },
        ],
      };
      const canonicalSaved = await author("save_program_structural_draft", {
        programId: canonicalId,
        model: canonicalModel,
        operationId: "canonical-initial-save",
        expectedPublicationVersion: 0,
        expectedAuthorityBasis: canonicalBase.authorityBasis,
        effectiveLocalDate: "2027-04-01",
      });
      const canonicalReviewed = await http(
        "POST",
        canonicalRoot + "/structural-revision/preview",
        { draftId: canonicalSaved.draftId },
        ownerToken,
      );
      assert.equal(canonicalReviewed.status, 200, JSON.stringify(canonicalReviewed.data));
      assert.equal(canonicalReviewed.data.commitEnabled, true);
      assert.ok(
        canonicalReviewed.data.publicationBlockers.some((b) => b.code === "no_assignments"),
      );
      const canonicalCommit = await author("commit_program_structural_revision", {
        programId: canonicalId,
        draftId: canonicalSaved.draftId,
        operationId: "canonical-initial-commit",
        previewId: canonicalReviewed.data.previewId,
        previewHash: canonicalReviewed.data.previewHash,
      });
      assert.equal(canonicalCommit.publicationVersion, 0);
      assert.equal(canonicalCommit.draftRevision, 1);
      const canonicalCalendar = await author(
        "preview_program_phase_schedule",
        {
          programId: canonicalId,
          cycleIndex: 1,
        },
        mcpReader,
      );
      assert.equal(canonicalCalendar.cycle.startLocalDate, "2027-04-01");
      assert.equal(canonicalCalendar.cycle.days[1].protectedRest, true);
      assert.equal(canonicalCalendar.publicationReady, false);
      assert.equal(
        (await http("GET", canonicalRoot + "/published-executions", undefined, ownerToken)).data
          .items.length,
        0,
      );
      await author("delete_unpublished_program", { programId: canonicalId, confirm: true });
      assert.equal(
        (await http("GET", canonicalRoot + "/structural-revision", undefined, ownerToken)).status,
        404,
      );

      const fullReview = await http(
        "POST",
        phaseRoot + "/phase-schedule/preview",
        { cycleIndex: 1 },
        ownerToken,
      );
      assert.equal(fullReview.status, 200, JSON.stringify(fullReview.data));
      assert.equal(
        fullReview.data.publicationReady,
        true,
        JSON.stringify(fullReview.data.blockers),
      );
      assert.equal(fullReview.data.counts.assignments, 4);
      assert.deepEqual(
        fullReview.data,
        await author(
          "preview_program_phase_schedule",
          { programId: phasedId, cycleIndex: 1 },
          mcpReader,
        ),
      );
      const phasePublish = {
        expectedPreviewHash: fullReview.data.publicationPreviewHash,
        operationId: "phase-publish:7e455673-1fb0-4bb3-8ab2-d947170feae9",
      };
      assert.equal(
        (await http("POST", phaseRoot + "/phase-publication/confirm", phasePublish, otherToken))
          .status,
        404,
      );
      assert.equal(
        (
          await http(
            "POST",
            phaseRoot + "/phase-publication/confirm",
            { ...phasePublish, expectedPreviewHash: "0".repeat(64) },
            ownerToken,
          )
        ).status,
        409,
      );
      const publishedPhase = await http(
        "POST",
        phaseRoot + "/phase-publication/confirm",
        phasePublish,
        ownerToken,
      );
      assert.equal(publishedPhase.status, 201, JSON.stringify(publishedPhase.data));
      assert.equal(publishedPhase.data.publishedCount, 4);
      assert.equal(publishedPhase.data.executionEnabled, false);
      const replayPhase = await author("confirm_program_phase_publication", {
        programId: phasedId,
        ...phasePublish,
      });
      assert.deepEqual(replayPhase, { ...publishedPhase.data, replayed: true });
      const phaseInventory = await http(
        "GET",
        phaseRoot + "/published-executions",
        undefined,
        ownerToken,
      );
      assert.equal(phaseInventory.status, 200, JSON.stringify(phaseInventory.data));
      assert.equal(phaseInventory.data.items.length, 4);
      for (const item of phaseInventory.data.items) {
        const prescription = item.members[0].prescriptionSnapshot;
        assert.equal(prescription.sessionType, "strength");
        assert.equal(prescription.components[0].exerciseId, exerciseCreated.data.id);
        assert.deepEqual(prescription.components[0].targets, authoredTargets);
        assert.deepEqual(prescription.components[1].targets, aerobicTargets);
        assert.deepEqual(prescription.components[1].samplingProtocol, aerobicProtocol);
      }
      assert.equal(
        (await http("GET", phaseRoot + "/runtime", undefined, ownerToken)).data.enabled,
        false,
      );
      assert.equal(
        (await http("GET", phaseRoot + "/phase-plan", undefined, ownerToken)).status,
        409,
      );

      // Keep the unactivated migration fixture intact. The selection ledger's
      // down migration correctly refuses to destroy activated execution history.
      await new Promise((done) => {
        server.once("exit", done);
        server.kill("SIGTERM");
      });
      const rollbackDir = mkdtempSync(join(tmpdir(), "pmv2-unactivated-rollback-"));
      t.after(() => rmSync(rollbackDir, { recursive: true, force: true }));
      cpSync(dir, rollbackDir, { recursive: true });
      serverOutput = "";
      server = spawn(
        "pocketbase",
        [
          "serve",
          "--http=127.0.0.1:" + port,
          "--dir=" + dir,
          "--migrationsDir=" + migrations,
          "--hooksDir=" + hooks,
        ],
        { cwd: root, stdio: ["ignore", "pipe", "pipe"], env: activationEnv },
      );
      for (const stream of [server.stdout, server.stderr])
        stream.on("data", (data) => {
          serverOutput = (serverOutput + String(data)).slice(-15000);
        });
      ready = false;
      for (let i = 0; i < 100; i++) {
        if (server.exitCode !== null) break;
        try {
          if ((await fetch(base + "/api/health")).ok) {
            ready = true;
            break;
          }
        } catch {}
        await sleep(150);
      }
      assert.ok(ready, "Authored runtime fixture did not start: " + serverOutput);

      // An authored routine publication can be activated, downloaded, completed
      // with actual member evidence, replayed and reviewed via both MCP and calendar.
      {
        const phaseActivation = await http(
          "GET",
          phaseRoot + "/runtime-activation/preview",
          undefined,
          ownerToken,
        );
        assert.equal(phaseActivation.status, 200, JSON.stringify(phaseActivation.data));
        assert.equal(phaseActivation.data.status, "ready");
        const activation = await http(
          "POST",
          phaseRoot + "/runtime-activation/confirm",
          {
            operationId: "activate-authored-routine",
            expectedBasisHash: phaseActivation.data.basisHash,
            expectedAuthorityVersion: 0,
          },
          ownerToken,
        );
        assert.equal(activation.status, 201, JSON.stringify(activation.data));
        const executor = await issueAuthoring(ownerToken, ["workouts:read", "workouts:write"]);
        const downloaded = await author("download_v2_workouts", { programId: phasedId }, executor);
        assert.deepEqual(downloaded, phaseInventory.data);
        const execution = downloaded.items[0],
          member = execution.members[0];
        assert.equal(member.prescriptionSnapshot.trainingPeriod, "am");
        const start = Date.parse(execution.plannedLocalDate + "T12:00:00Z"),
          stop = start + 300000;
        const aerobic = member.prescriptionSnapshot.components.find(
          (c) => c.classification === "aerobic",
        );
        const result = {
          kind: "v2_workout_member_result",
          components: member.prescriptionSnapshot.components.map((component) => ({
            componentKey: component.key,
            status: "completed",
            execution: {
              status:
                component.classification === "strength" ? "completed_as_prescribed" : "modified",
              resolvedAt: stop,
            },
            ...(component.classification === "strength"
              ? {
                  actual: {
                    componentKey: component.key,
                    sets: 1,
                    reps: "5",
                    strengthSets: [{ setNumber: 1, reps: "5", load: { value: 20, unit: "kg" } }],
                  },
                }
              : { actual: { componentKey: component.key, durationMin: 4 } }),
          })),
          completion: {
            completedDate: execution.plannedLocalDate,
            notes: "Authored routine execution",
            sessionRpe: 7,
            aerobicMeasurements: [
              {
                componentKey: aerobic.key,
                protocol: { kind: "cycling_4x4" },
                samples: [
                  {
                    elapsedSeconds: 60,
                    sectionStartedAt: start + 60000,
                    bout: 1,
                    phase: "work",
                    minute: 1,
                    watts: 160,
                  },
                ],
              },
            ],
            timing: {
              startedAt: start,
              stoppedAt: stop,
              activeDurationMs: 300000,
              sections: [
                {
                  target: { kind: "routine", id: "circuit-1", round: 1 },
                  startedAt: start,
                  stoppedAt: start + 60000,
                  activeDurationMs: 60000,
                },
                {
                  target: { kind: "component", key: aerobic.key },
                  startedAt: start + 60000,
                  stoppedAt: stop,
                  activeDurationMs: 240000,
                },
              ],
            },
          },
        };
        const attempt = {
          schemaVersion: 2,
          kind: "v2_completion_attempt",
          programId: phasedId,
          executionId: execution.executionId,
          logicalKey: execution.logicalKey,
          executionRevision: execution.revision,
          attemptId: "authored-routine-attempt",
          operationId: "complete:authored-routine-attempt",
          state: "finished",
          snapshotHash: downloaded.seals.find((seal) => seal.executionId === execution.executionId)
            .snapshotHash,
          finishedAt: new Date(stop).toISOString(),
          elapsedMs: 300000,
          componentResults: [
            {
              componentKey: member.componentKey,
              contributionIdentity: member.contributionIdentity,
              result,
              resultHash: createHash("sha256").update(domain.serialize(result)).digest("hex"),
            },
          ],
        };
        const args = { programId: phasedId, executionId: execution.executionId, attempt };
        const accepted = await author("submit_v2_workout_completion", args, executor);
        const replayed = await author("submit_v2_workout_completion", args, executor);
        assert.equal(accepted.status, "accepted");
        assert.equal(replayed.status, "replayed");
        assert.equal(replayed.receiptId, accepted.receiptId);
        const reviewed = await author(
          "get_workout",
          { id: "v2-runtime:" + execution.executionId },
          executor,
        );
        assert.equal(reviewed.status, "completed");
        assert.equal(reviewed.prescription.trainingPeriod, "am");
        assert.equal(reviewed.completion.timing.sections[0].target.kind, "routine");
        assert.equal(reviewed.completion.timing.sections[0].label, "Circuit · Round 1");
        assert.equal(reviewed.componentResults[0].strengthSets[0].load.value, 20);
        assert.equal(reviewed.completion.actualDurationMin, 5);
        assert.equal(
          reviewed.completion.aerobicMeasurements[0].componentKey,
          reviewed.prescription.components[1].key,
        );
        assert.equal(reviewed.completion.aerobicMeasurements[0].samples[0].watts, 160);
        assert.equal(reviewed.componentResults[1].durationMin, 4);
        const reviewDate = execution.plannedLocalDate;
        const webReview = await http(
          "GET",
          "/api/paideuo/calendar?start=" + reviewDate + "&end=" + reviewDate,
          undefined,
          ownerToken,
        );
        assert.equal(webReview.status, 200);
        assert.equal(
          webReview.data.filter((s) => s.id === reviewed.id && s.status === "completed").length,
          1,
        );
        const trainingContext = await http(
          "GET",
          "/api/paideuo/v2/training-context?date=" + reviewDate,
          undefined,
          ownerToken,
        );
        assert.equal(trainingContext.status, 200, JSON.stringify(trainingContext.data));
        assert.equal(trainingContext.data.unactivated, false);
        const dayContext = trainingContext.data.workouts.find((w) => w.sessionId === reviewed.id);
        assert.ok(dayContext.day > 0 && dayContext.day <= dayContext.dayCount);
        assert.ok(dayContext.tracks.length > 0);
        const annualUrl = "/api/paideuo/annual-plan?year=" + reviewDate.slice(0, 4) + "&hours=true";
        const annual = await http("GET", annualUrl, undefined, ownerToken);
        assert.equal(annual.status, 200, JSON.stringify(annual.data));
        const annualNative = annual.data.v2Programs.find((p) => p.id === phasedId);
        assert.ok(annualNative);
        const annualCycle = annualNative.cycles.find(
          (c) => c.start <= reviewDate && reviewDate <= c.end,
        );
        assert.equal(annualCycle.dayCount, dayContext.dayCount);
        assert.ok(annualCycle.protectedRestDays > 0);
        assert.ok(annualCycle.trackNames.length > 0);
        assert.ok(!annual.data.programs.some((p) => p.id === phasedId));
        const foreignAnnual = await http("GET", annualUrl, undefined, otherToken);
        assert.equal(foreignAnnual.status, 200, JSON.stringify(foreignAnnual.data));
        assert.ok(!foreignAnnual.data.v2Programs.some((p) => p.id === phasedId));
        assert.ok(Array.isArray(trainingContext.data.restDays));
        assert.ok(trainingContext.data.restDays.every((day) => day.date !== reviewDate));
        const restDay = trainingContext.data.restDays[0];
        assert.ok(restDay, "The authored publication includes protected rest");
        assert.equal(restDay.protectedRest, true);
        const restContext = await http(
          "GET",
          "/api/paideuo/v2/training-context?date=" + restDay.date,
          undefined,
          ownerToken,
        );
        assert.equal(restContext.status, 200, JSON.stringify(restContext.data));
        assert.deepEqual(
          restContext.data.restDays.find((day) => day.date === restDay.date),
          restDay,
        );
        assert.equal(restContext.data.workouts.length, 0);
        // PR B: overview and detail agree with the ordinary canonical read,
        // even for composed routines and actual strength/aerobic evidence.
        const overviewArgs = { start: reviewDate, end: restDay.date };
        const overviewUrl = "/api/paideuo/calendar/overview?" + new URLSearchParams(overviewArgs);
        const overview = await http("GET", overviewUrl, undefined, ownerToken);
        assert.equal(overview.status, 200, JSON.stringify(overview.data));
        assert.deepEqual(
          await author("get_schedule_overview", overviewArgs, executor),
          overview.data,
        );
        const compact = overview.data.sessions.find((s) => s.id === reviewed.id);
        assert.equal(compact.status, "completed");
        assert.equal(compact.revision, webReview.data.find((s) => s.id === reviewed.id).revision);
        assert.equal(compact.trainingPeriod, "am");
        assert.equal(compact.actualDurationMin, 5);
        assert.ok(compact.tracks.length > 0);
        assert.equal(compact.prescription, undefined);
        assert.equal(compact.componentResults, undefined);
        assert.equal(compact.completion, undefined);
        const cycle = overview.data.cycles.find(
          (c) => c.programId === phasedId && c.days.some((day) => day.date === reviewDate),
        );
        assert.equal(cycle.dayCount, dayContext.dayCount);
        assert.equal(cycle.days.find((d) => d.date === reviewDate).day, dayContext.day);
        assert.ok(cycle.days.every((d) => d.date >= reviewDate && d.date <= restDay.date));
        assert.ok(overview.data.restDays.some((d) => d.date === restDay.date && d.protectedRest));
        const detailArgs = { id: reviewed.id, date: reviewDate };
        const detailUrl =
          "/api/paideuo/calendar/sessions/" +
          encodeURIComponent(reviewed.id) +
          "?date=" +
          reviewDate;
        const detail = await http("GET", detailUrl, undefined, ownerToken);
        assert.equal(detail.status, 200, JSON.stringify(detail.data));
        assert.deepEqual(
          detail.data,
          webReview.data.find((s) => s.id === reviewed.id),
        );
        assert.deepEqual(await author("get_schedule_session", detailArgs, executor), detail.data);
        assert.equal((await http("GET", detailUrl, undefined, otherToken)).status, 404);
        const foreignOverview = await http("GET", overviewUrl, undefined, otherToken);
        assert.equal(foreignOverview.status, 200);
        assert.ok(!foreignOverview.data.sessions.some((s) => s.programId === phasedId));
        assert.ok(!foreignOverview.data.cycles.some((c) => c.programId === phasedId));

        for (const view of ["block", "program"]) {
          const nativeReport = await http(
            "GET",
            "/api/paideuo/v1/metrics?analysis=true&view=" + view + "&program=" + phasedId,
            undefined,
            ownerToken,
          );
          assert.equal(nativeReport.status, 200, JSON.stringify(nativeReport.data));
          assert.equal(nativeReport.data.total.measuredRpe, 1);
          assert.equal(nativeReport.data.analysis.measuredSets, 1);
          const source = nativeReport.data.total.componentAdherence.sources.find(
            (s) => s.sessionId === reviewed.id,
          );
          assert.equal(
            source.components.length,
            reviewed.prescription.components.filter((c) => !c.optional).length,
          );
          assert.equal(
            new Set(source.components.map((c) => c.componentKey)).size,
            source.components.length,
          );
          assert.ok(source.components.some((c) => c.status === "completed_as_prescribed"));
          assert.ok(source.components.some((c) => c.status === "modified"));
          assert.ok(nativeReport.data.total.normalization.calendarDays > 0);
          assert.ok(nativeReport.data.trackEvidence.tracks.length > 0);
          assert.ok(nativeReport.data.protectedRestDays > 0);
          assert.equal(nativeReport.data.trackEvidence.measuredSessions, 1);
          if (view === "block") {
            const period = nativeReport.data.periods.find(
              (p) => p.window.start <= reviewDate && reviewDate <= p.window.end,
            );
            assert.ok(period.reviewId.startsWith("v2-cycle:"));
            const reviewList = "/api/paideuo/programs/" + phasedId + "/weekly-reviews";
            const reviewPath = reviewList + "/" + encodeURIComponent(period.reviewId);
            const cycleReview = await http("GET", reviewPath, undefined, ownerToken);
            assert.equal(cycleReview.status, 200, JSON.stringify(cycleReview.data));
            assert.equal(cycleReview.data.periodKind, "cycle");
            assert.equal(cycleReview.data.protectedRestDays, period.protectedRestDays);
            assert.deepEqual(cycleReview.data.window, period.window);
            assert.deepEqual(cycleReview.data.total.normalization, period.normalization);
            assert.equal(cycleReview.data.analysis.measuredSets, 1);
            assert.deepEqual(cycleReview.data.total.componentAdherence, period.componentAdherence);
            assert.ok(
              cycleReview.data.total.componentAdherence.sources.some(
                (s) => s.sessionId === reviewed.id,
              ),
            );
            const savedReview = await http(
              "PUT",
              reviewPath,
              { worked: "Cycle evidence retained" },
              ownerToken,
            );
            assert.equal(savedReview.status, 200, JSON.stringify(savedReview.data));
            assert.equal(savedReview.data.notes.worked, "Cycle evidence retained");
            const readback = await http("GET", reviewPath, undefined, ownerToken);
            assert.equal(readback.data.notes.worked, "Cycle evidence retained");
            const listed = await http("GET", reviewList, undefined, ownerToken);
            assert.equal(listed.status, 200, JSON.stringify(listed.data));
            assert.equal(listed.data.find((r) => r.weekId === period.reviewId).periodKind, "cycle");
            assert.equal((await http("GET", reviewPath, undefined, otherToken)).status, 404);
            assert.equal(
              (await http("PUT", reviewPath, { worked: "Foreign" }, otherToken)).status,
              404,
            );
          }
        }
        const historyPath = "/api/paideuo/exercises/" + exerciseCreated.data.id + "/history";
        const history = await http(
          "GET",
          historyPath + "?program=" + phasedId + "&before=" + reviewDate,
          undefined,
          ownerToken,
        );
        assert.equal(history.status, 200, JSON.stringify(history.data));
        assert.equal(history.data.occurrences.length, 1);
        assert.equal(history.data.occurrences[0].sessionId, reviewed.id);
        assert.equal(history.data.sets[0].load.value, 20);
        assert.equal(history.data.statistics.reps, 5);
        const filtered = await http(
          "GET",
          historyPath + "?program=" + phasedId + "&start=" + reviewDate + "&before=" + reviewDate,
          undefined,
          ownerToken,
        );
        assert.deepEqual(filtered.data, history.data);
        const otherHistory = await http("GET", historyPath, undefined, otherToken);
        assert.equal(otherHistory.status, 404);
        const mcpHistory = await author(
          "get_exercise_history",
          { id: exerciseCreated.data.id, program: phasedId, before: reviewDate },
          mcpReader,
        );
        assert.deepEqual(mcpHistory, history.data);
        assert.deepEqual(
          (await author("get_v2_runtime_access", { programId: phasedId }, executor))
            .completedExecutionIds,
          [execution.executionId],
        );
      }

      // P2: generalized native review, goal evidence and MCP/REST parity.
      {
        const periodRoot = "/api/paideuo/programs/" + phasedId + "/v2/period-reviews";
        const inventory = await author(
          "list_training_period_reviews",
          { programId: phasedId },
          mcpReader,
        );
        assert.ok(inventory.periods.some((p) => p.selector.kind === "calendarWeek"));
        assert.ok(inventory.periods.some((p) => p.selector.kind === "microcycle"));
        assert.ok(inventory.periods.some((p) => p.selector.kind === "mesocycle"));
        const rule = await author("save_athlete_planning_entity", {
          kind: "progressionRule",
          key: "integration-p2-rule",
          expectedVersion: 0,
          operationId: "integration-p2-rule-create",
          payload: {
            title: "Load review",
            programId: phasedId,
            status: "active",
            metric: {
              kind: "component",
              exerciseId: exerciseCreated.data.id,
              field: "maxSetLoad",
              unit: "kg",
            },
            criterion: {
              comparison: "at_least",
              threshold: 20,
              aggregation: "all",
              minimumSamples: 1,
            },
            recommendation: {
              scope: "program",
              action: "increase",
              description: "Evaluate the next block.",
            },
          },
        });
        const period = { kind: "program" };
        const preview = await author(
          "preview_training_period_review",
          { programId: phasedId, period },
          mcpReader,
        );
        const restPreview = await http("POST", periodRoot + "/preview", { period }, ownerToken);
        assert.equal(restPreview.status, 200, JSON.stringify(restPreview.data));
        assert.deepEqual(restPreview.data, preview);
        assert.ok(
          preview.total.componentAdherence.sources.some((s) =>
            s.components.some((c) => c.status === "modified"),
          ),
        );
        assert.equal(preview.evidence.progression[0].rule.contentHash, rule.contentHash);
        assert.ok(preview.evidence.sessions.some((session) => session.status === "completed"));
        const body = {
          period,
          expectedVersion: 0,
          expectedEvidenceHash: preview.evidenceHash,
          operationId: "integration-p2-review",
          notes: {
            worked: "Completed session",
            didNotWork: "",
            recoveryObservations: "",
            adjustments: "Review again.",
          },
        };
        const review = await http("POST", periodRoot + "/save", body, ownerToken);
        assert.equal(review.status, 201, JSON.stringify(review.data));
        assert.equal(
          (await author("save_training_period_review", { programId: phasedId, ...body })).replayed,
          true,
        );
        assert.equal((await http("GET", periodRoot, undefined, otherToken)).status, 404);
        assert.notEqual(
          (
            await http(
              "GET",
              "/api/collections/paideuo_v2_training_period_reviews/records",
              undefined,
              ownerToken,
            )
          ).status,
          200,
        );
        const goal = await author("save_athlete_planning_entity", {
          kind: "trainingGoal",
          key: "integration-p2-goal",
          expectedVersion: 0,
          operationId: "integration-p2-goal-create",
          payload: {
            title: "Technique milestone",
            category: "climbing",
            targetDate: null,
            target: { kind: "milestone", description: "Review technique" },
            status: "active",
            evidenceReferences: [],
          },
        });
        const ref = (v) => ({ key: v.key, version: v.version, contentHash: v.contentHash });
        const assessment = await author("preview_goal_assessment", { goal: ref(goal) }, mcpReader);
        assert.equal(assessment.status, "manual_assessment_required");
        const saved = await author("save_goal_assessment", {
          goal: ref(goal),
          expectedVersion: 0,
          expectedEvidenceHash: assessment.evidenceHash,
          operationId: "integration-p2-assessment",
          interpretation: "Reviewed session evidence",
          attestation: "achieved",
          reviewReferences: [ref(review.data)],
        });
        const restAssessments = await http(
          "GET",
          "/api/paideuo/v2/goal-assessments",
          undefined,
          ownerToken,
        );
        assert.equal(restAssessments.status, 200, JSON.stringify(restAssessments.data));
        assert.deepEqual(
          restAssessments.data,
          await author("list_goal_assessments", {}, mcpReader),
        );
        assert.equal(
          restAssessments.data.assessments.find((g) => g.key === goal.key).latest.contentHash,
          saved.contentHash,
        );
      }

      const retirementDraft = await author("create_native_program", {
        name: "Retirement boundary draft",
        startLocalDate: "2027-08-01",
        timezone: "America/New_York",
        microcycleDays: 3,
        repeatCount: 1,
        operationId: "a7455673-1fb0-4bb3-8ab2-d947170feaea",
      });
      const retirementPath = "/api/paideuo/v2/legacy-retirement";
      const retirementStatus = await http("GET", retirementPath, undefined, ownerToken);
      assert.equal(retirementStatus.status, 200, JSON.stringify(retirementStatus.data));
      assert.deepEqual(
        retirementStatus.data,
        await author("get_legacy_retirement_status", {}, mcpReader),
      );
      assert.equal(
        retirementStatus.data.programs.find((p) => p.programId === retirementDraft.id).disposition,
        "retired_for_program",
      );
      assert.equal(retirementStatus.data.physicalRemovalReady, false);
      const foreignRetirement = await http("GET", retirementPath, undefined, otherToken);
      assert.equal(foreignRetirement.status, 200);
      assert.ok(!foreignRetirement.data.programs.some((p) => p.programId === retirementDraft.id));

      // A formerly single-cycle native program can publish the *committed*
      // canonical graph, including a changed horizon, without enabling execution.
      const structuralNative = await author("create_native_program", {
        name: "Canonical single-cycle publication",
        startLocalDate: "2027-07-01",
        timezone: "America/New_York",
        microcycleDays: 3,
        repeatCount: 1,
        operationId: "9e455673-1fb0-4bb3-8ab2-d947170feaea",
      });
      const structuralNativeId = structuralNative.id;
      const structuralNativeRoot = "/api/paideuo/programs/" + structuralNativeId + "/v2";
      const structuralNativeBase = await author(
        "get_program_structural_revision",
        { programId: structuralNativeId },
        mcpReader,
      );
      const structuralNativeModel = structuredClone(structuralNativeBase.model);
      const structuralCycle = structuralNativeModel.cycles[0].key;
      structuralNativeModel.cycles[0].durationDays = 4;
      structuralNativeModel.instances[0].endRelativeDayExclusive = 5;
      structuralNativeModel.relativeDays = [
        {
          cycleKey: structuralCycle,
          dayIndex: 1,
          kind: "training",
          protectedRest: false,
          prescriptions: [
            {
              key: "canonical-workout",
              type: "workout",
              binding: { trackKey: "canonical-track", ruleKey: "canonical-workout" },
            },
          ],
        },
      ];
      structuralNativeModel.relativeDays.push(
        {
          cycleKey: structuralCycle,
          dayIndex: 2,
          kind: "rest",
          protectedRest: true,
          prescriptions: [],
        },
        {
          cycleKey: structuralCycle,
          dayIndex: 3,
          kind: "rest",
          protectedRest: false,
          prescriptions: [],
        },
      );
      structuralNativeModel.tracks = [
        {
          key: "canonical-track",
          name: "Training",
          scopeCycleKey: structuralCycle,
          temporalBasis: "cycle_relative",
          range: { mode: "inherit" },
          recurrence: { kind: "each_cycle_instance", dayIndices: [1] },
          prescriptionRules: [
            {
              key: "canonical-workout",
              version: 1,
              when: { dayIndex: 1 },
              snapshot: phaseInventory.data.items[0].members[0].prescriptionSnapshot,
            },
          ],
        },
      ];
      // Create an independent reusable prescription, then pin a prior version
      // through canonical structural authority. REST and MCP share one ledger.
      const workoutSnapshot = structuredClone(
        structuralNativeModel.tracks[0].prescriptionRules[0].snapshot,
      );
      delete workoutSnapshot.trainingPeriod;
      workoutSnapshot.plannedDurationMin = 30;
      workoutSnapshot.plannedDurationMax = 30;
      workoutSnapshot.components[0].targets = {
        ...workoutSnapshot.components[0].targets,
        climbing: {
          problemCount: 4,
          maxAttemptsPerProblem: 3,
          restSeconds: 120,
          selectionCriteria: "Controlled movement",
          stoppingConditions: ["Loss of control"],
        },
      };
      structuralNativeModel.tracks[0].prescriptionRules[0].snapshot = workoutSnapshot;
      const libraryRoot = "/api/paideuo/v2/planning-workspace";
      const createPrescription = {
        kind: "sessionPrescription",
        key: "reusable-board",
        expectedVersion: 0,
        operationId: "create-board",
        payload: { title: workoutSnapshot.title, status: "active", prescription: workoutSnapshot },
      };
      const createdPrescription = await http(
        "POST",
        libraryRoot + "/save",
        createPrescription,
        ownerToken,
      );
      assert.equal(createdPrescription.status, 201, JSON.stringify(createdPrescription.data));
      const reused = await author("save_athlete_planning_entity", createPrescription);
      assert.equal(reused.replayed, true);
      const newPrescription = await author("save_athlete_planning_entity", {
        ...createPrescription,
        expectedVersion: 1,
        operationId: "change-board",
        payload: {
          ...createPrescription.payload,
          prescription: { ...workoutSnapshot, notes: "New version" },
        },
      });
      assert.equal(newPrescription.version, 2);
      const library = await author("get_athlete_planning_workspace", {}, mcpReader);
      assert.deepEqual((await http("GET", libraryRoot, undefined, ownerToken)).data, library);
      assert.equal(library.sessionPrescription[0].versions.length, 2);
      assert.deepEqual(
        (await http("GET", libraryRoot, undefined, otherToken)).data.sessionPrescription,
        [],
      );
      const reference = {
        key: reused.key,
        version: reused.version,
        contentHash: reused.contentHash,
      };
      const recoveryInput = {
        kind: "recoveryProtocol",
        key: "mobility-recovery",
        expectedVersion: 0,
        operationId: "create-mobility-recovery",
        payload: {
          title: "Mobility",
          purpose: "Gentle movement",
          status: "active",
          activities: [
            { title: "Easy mobility", durationMinutes: 10 },
            { title: "Breathing", instructions: "Quietly" },
          ],
          assessments: ["Soreness"],
        },
      };
      const recoveryVersion = await author("save_athlete_planning_entity", recoveryInput);
      const recoveryRef = {
        key: recoveryVersion.key,
        version: recoveryVersion.version,
        contentHash: recoveryVersion.contentHash,
      };
      structuralNativeModel.planning = {
        prescriptionLinks: [
          { trackKey: "canonical-track", ruleKey: "canonical-workout", prescription: reference },
        ],
        dayPolicies: [
          {
            cycleKey: structuralCycle,
            dayIndex: 1,
            flexibility: "fixed",
            windows: [
              { key: "am", startLocalTime: "07:00", endLocalTime: "08:00", equipment: ["board"] },
            ],
          },
          {
            cycleKey: structuralCycle,
            dayIndex: 2,
            flexibility: "fixed",
            windows: [],
            recoveryProtocol: recoveryRef,
          },
        ],
        placements: [
          {
            cycleKey: structuralCycle,
            dayIndex: 1,
            assignmentKey: "canonical-workout",
            windowKey: "am",
            startLocalTime: "07:00",
            order: 1,
            durationMinutes: 30,
            flexibility: "fixed",
            equipment: ["board"],
          },
        ],
      };
      const structuralNativeSaved = await author("save_program_structural_draft", {
        programId: structuralNativeId,
        model: structuralNativeModel,
        operationId: "canonical-native-save",
        expectedPublicationVersion: 0,
        expectedAuthorityBasis: structuralNativeBase.authorityBasis,
        effectiveLocalDate: "2027-07-02",
      });
      const structuralNativePreview = await author(
        "preview_program_structural_revision",
        { programId: structuralNativeId, draftId: structuralNativeSaved.draftId },
        mcpReader,
      );
      assert.equal(structuralNativePreview.commitEnabled, true);
      assert.deepEqual(structuralNativePreview.publicationBlockers, []);
      await author("commit_program_structural_revision", {
        programId: structuralNativeId,
        draftId: structuralNativeSaved.draftId,
        operationId: "canonical-native-commit",
        previewId: structuralNativePreview.previewId,
        previewHash: structuralNativePreview.previewHash,
      });
      // Canonical interchange uses the selected graph, not native genesis.
      // REST export / MCP import share the owner-bound transactional handlers.
      const canonicalExportPath = structuralNativeRoot + "/interchange/canonical-draft";
      const canonicalImportPath = "/api/paideuo/v2/programs/import-canonical-draft";
      const exportedCanonical = await http("GET", canonicalExportPath, undefined, ownerToken);
      assert.equal(exportedCanonical.status, 200, JSON.stringify(exportedCanonical.data));
      const canonicalDocument = exportedCanonical.data;
      assert.deepEqual(
        canonicalDocument,
        await author("export_v2_canonical_draft", { programId: structuralNativeId }, mcpReader),
      );
      assert.equal(canonicalDocument.anchor.startLocalDate, "2027-07-02");
      assert.equal(canonicalDocument.model.cycles[0].durationDays, 4);
      assert.deepEqual(canonicalDocument.references.sessionPrescriptions, [reference]);
      assert.deepEqual(canonicalDocument.references.recoveryProtocols, [recoveryRef]);
      assert.equal((await http("GET", canonicalExportPath, undefined, otherToken)).status, 404);
      const canonicalImportInput = {
        name: "Canonical portable copy",
        operationId: "9e455673-1fb0-4bb3-8ab2-d947170feaf0",
        document: canonicalDocument,
        mappings: Object.fromEntries(
          Object.entries(canonicalDocument.references).map(([key, refs]) => [
            key,
            refs.map((ref) => ({ source: ref, target: ref })),
          ]),
        ),
      };
      assert.equal(
        (await http("POST", canonicalImportPath, canonicalImportInput, otherToken)).status,
        400,
      );
      const importedCanonical = await author("import_v2_canonical_draft", canonicalImportInput);
      assert.notEqual(importedCanonical.programId, structuralNativeId);
      assert.equal(importedCanonical.publicationVersion, 0);
      const canonicalCopyRoot = "/api/paideuo/programs/" + importedCanonical.programId + "/v2";
      const canonicalCopy = await http(
        "GET",
        canonicalCopyRoot + "/structural-revision",
        undefined,
        ownerToken,
      );
      assert.equal(canonicalCopy.status, 200, JSON.stringify(canonicalCopy.data));
      assert.equal(canonicalCopy.data.model.cycles[0].durationDays, 4);
      assert.deepEqual(canonicalCopy.data.model.planning, canonicalDocument.model.planning);
      assert.deepEqual(canonicalCopy.data.model.tracks, canonicalDocument.model.tracks);
      const canonicalReplay = await http(
        "POST",
        canonicalImportPath,
        canonicalImportInput,
        ownerToken,
      );
      assert.equal(canonicalReplay.status, 200, JSON.stringify(canonicalReplay.data));
      assert.equal(canonicalReplay.data.programId, importedCanonical.programId);
      assert.equal(canonicalReplay.data.replayed, true);
      const copyReview = await author(
        "preview_program_phase_schedule",
        { programId: importedCanonical.programId, cycleIndex: 1 },
        mcpReader,
      );
      assert.equal(copyReview.publicationReady, true, JSON.stringify(copyReview.blockers));
      assert.equal(
        (await http("GET", canonicalCopyRoot + "/runtime", undefined, ownerToken)).data.enabled,
        false,
      );
      assert.deepEqual(
        (await http("GET", canonicalCopyRoot + "/published-executions", undefined, ownerToken)).data
          .items,
        [],
      );
      await author("delete_unpublished_program", {
        programId: importedCanonical.programId,
        confirm: true,
      });
      const structuralNativeReview = await author(
        "preview_program_phase_schedule",
        { programId: structuralNativeId, cycleIndex: 1 },
        mcpReader,
      );
      assert.equal(
        structuralNativeReview.publicationReady,
        true,
        JSON.stringify(structuralNativeReview.blockers),
      );
      const structuralNativePublished = await author("confirm_program_phase_publication", {
        programId: structuralNativeId,
        expectedPreviewHash: structuralNativeReview.publicationPreviewHash,
        operationId: "phase-publish:9e455673-1fb0-4bb3-8ab2-d947170feaea",
      });
      assert.equal(structuralNativePublished.publishedCount, 1);
      assert.equal(structuralNativePublished.executionEnabled, false);
      assert.equal((await http("GET", canonicalExportPath, undefined, ownerToken)).status, 409);
      const structuralNativeWorkspace = await author(
        "get_published_program_workspace",
        { programId: structuralNativeId },
        mcpReader,
      );
      assert.equal(structuralNativeWorkspace.anchor.startLocalDate, "2027-07-02");
      assert.equal(structuralNativeWorkspace.anchor.endLocalDate, "2027-07-05");
      assert.equal(structuralNativeWorkspace.cycles[0].days.length, 4);
      assert.deepEqual(
        structuralNativeWorkspace.cycles[0].assignments[0].sourcePrescription,
        reference,
      );
      assert.equal(
        structuralNativeWorkspace.cycles[0].assignments[0].sourcePlacement.durationMinutes,
        30,
      );
      const directPlanningRecords = await http(
        "GET",
        "/api/collections/paideuo_v2_session_prescriptions/records",
        undefined,
        ownerToken,
      );
      assert.notEqual(directPlanningRecords.status, 200);
      assert.equal(
        (await http("GET", structuralNativeRoot + "/runtime", undefined, ownerToken)).data.enabled,
        false,
      );

      // A selected rest-day snapshot uses the exact pinned library version,
      // even after that protocol's head is archived. Not a scheduled workout.
      const recoveryActivation = await http(
        "GET",
        structuralNativeRoot + "/runtime-activation/preview",
        undefined,
        ownerToken,
      );
      assert.equal(recoveryActivation.status, 200, JSON.stringify(recoveryActivation.data));
      assert.equal(
        recoveryActivation.data.status,
        "ready",
        JSON.stringify(recoveryActivation.data),
      );
      const recoveryActivated = await http(
        "POST",
        structuralNativeRoot + "/runtime-activation/confirm",
        {
          operationId: "activate-recovery-fixture",
          expectedBasisHash: recoveryActivation.data.basisHash,
          expectedAuthorityVersion: 0,
        },
        ownerToken,
      );
      assert.equal(recoveryActivated.status, 201, JSON.stringify(recoveryActivated.data));
      const recoveryOverview = async (token = ownerToken) =>
        http(
          "GET",
          "/api/paideuo/calendar/overview?start=2027-07-03&end=2027-07-04",
          undefined,
          token,
        );
      const beforeRecovery = await recoveryOverview();
      assert.equal(beforeRecovery.status, 200, JSON.stringify(beforeRecovery.data));
      const recoveryCycle = beforeRecovery.data.cycles.find(
        (c) => c.programId === structuralNativeId,
      );
      const assigned = recoveryCycle.days.find((day) => day.date === "2027-07-03").recovery;
      assert.equal(assigned.state, "assigned");
      assert.deepEqual(recoveryCycle.days.find((day) => day.date === "2027-07-04").recovery, {
        state: "unassigned",
      });
      assert.ok(
        !beforeRecovery.data.sessions.some((session) => session.programId === structuralNativeId),
      );
      const recoveryArgs = {
        occurrenceKey: assigned.occurrenceKey,
        snapshotHash: assigned.snapshotHash,
        date: "2027-07-03",
      };
      const recoveryUrl = (args) =>
        "/api/paideuo/calendar/recovery/" +
        args.occurrenceKey +
        "?" +
        new URLSearchParams({ date: args.date, snapshotHash: args.snapshotHash });
      const snapshot = await http("GET", recoveryUrl(recoveryArgs), undefined, ownerToken);
      assert.equal(snapshot.status, 200, JSON.stringify(snapshot.data));
      assert.equal(snapshot.data.schemaVersion, 1);
      assert.deepEqual(snapshot.data.protocol, recoveryRef);
      assert.equal(snapshot.data.protectedRest, true);
      assert.equal(snapshot.data.activities.length, 2);
      assert.equal(new Set(snapshot.data.activities.map((a) => a.componentKey)).size, 2);
      const recoveryReader = await issueAuthoring(ownerToken, ["workouts:read"]);
      assert.deepEqual(
        await author("get_schedule_recovery", recoveryArgs, recoveryReader),
        snapshot.data,
      );
      assert.equal(
        (await http("GET", recoveryUrl(recoveryArgs), undefined, otherToken)).status,
        404,
      );
      assert.equal(
        (
          await http(
            "GET",
            recoveryUrl({ ...recoveryArgs, date: "2027-07-04" }),
            undefined,
            ownerToken,
          )
        ).status,
        404,
      );
      assert.equal(
        (
          await http(
            "GET",
            recoveryUrl({ ...recoveryArgs, snapshotHash: "0".repeat(64) }),
            undefined,
            ownerToken,
          )
        ).status,
        409,
      );
      await author("save_athlete_planning_entity", {
        ...recoveryInput,
        expectedVersion: 1,
        operationId: "archive-mobility-recovery",
        payload: { ...recoveryInput.payload, title: "Archived mobility", status: "archived" },
      });
      assert.deepEqual(
        (await http("GET", recoveryUrl(recoveryArgs), undefined, ownerToken)).data,
        snapshot.data,
      );

      // Independently log exactly the pinned recovery activities. This must
      // not mutate training adherence, calendar workouts or daily check-ins.
      const recoveryLogsPath = "/api/paideuo/calendar/recovery/logs";
      const recoveryHistoryPath =
        "/api/paideuo/calendar/recovery/" + recoveryArgs.occurrenceKey + "/logs";
      const rangeArgs = { start: recoveryArgs.date, end: recoveryArgs.date };
      const rangeUrl = recoveryLogsPath + "?" + new URLSearchParams(rangeArgs);
      const checkInUrl = "/api/paideuo/check-ins?" + new URLSearchParams(rangeArgs);
      const beforeCheckIn = await http("GET", checkInUrl, undefined, ownerToken);
      assert.equal(beforeCheckIn.status, 200);
      assert.equal(
        (await http("GET", recoveryHistoryPath, undefined, ownerToken)).data.latest,
        null,
      );
      const recoveryLog = {
        ...recoveryArgs,
        schemaVersion: 1,
        expectedVersion: 0,
        operationId: "log-recovery-1",
        activities: [
          {
            componentKey: snapshot.data.activities[0].componentKey,
            status: "completed_as_prescribed",
            resolvedAt: Date.now(),
            actualDurationSeconds: 480,
          },
          {
            componentKey: snapshot.data.activities[1].componentKey,
            status: "unresolved",
            resolvedAt: null,
          },
        ],
        notes: "Partial recovery",
      };
      assert.equal((await http("POST", recoveryLogsPath, recoveryLog, otherToken)).status, 404);
      assert.equal(
        (
          await http(
            "POST",
            recoveryLogsPath,
            { ...recoveryLog, snapshotHash: "0".repeat(64) },
            ownerToken,
          )
        ).status,
        409,
      );
      assert.equal(
        (
          await http(
            "POST",
            recoveryLogsPath,
            { ...recoveryLog, activities: recoveryLog.activities.slice(0, 1) },
            ownerToken,
          )
        ).status,
        400,
      );
      assert.equal(
        (await callAuthoring("save_recovery_log", recoveryLog, recoveryReader)).structuredContent
          .status,
        403,
      );
      const log1 = await http("POST", recoveryLogsPath, recoveryLog, ownerToken);
      assert.equal(log1.status, 200, JSON.stringify(log1.data));
      assert.equal(log1.data.version, 1);
      assert.equal(log1.data.replayed, false);
      assert.deepEqual(log1.data.snapshot, snapshot.data);
      const recoveryWriter = await issueAuthoring(ownerToken, ["workouts:read", "workouts:write"]);
      assert.deepEqual(await author("save_recovery_log", recoveryLog, recoveryWriter), {
        ...log1.data,
        replayed: true,
      });
      assert.equal(
        (await http("POST", recoveryLogsPath, { ...recoveryLog, notes: "Different" }, ownerToken))
          .status,
        409,
      );
      assert.equal(
        (
          await http(
            "POST",
            recoveryLogsPath,
            { ...recoveryLog, operationId: "stale-version" },
            ownerToken,
          )
        ).status,
        409,
      );
      const corrected = {
        ...recoveryLog,
        expectedVersion: 1,
        operationId: "log-recovery-2",
        notes: "Breathing skipped",
        activities: [
          recoveryLog.activities[0],
          {
            componentKey: snapshot.data.activities[1].componentKey,
            status: "skipped",
            resolvedAt: Date.now(),
            reason: "Not available",
          },
        ],
      };
      const log2 = await author("save_recovery_log", corrected, recoveryWriter);
      assert.equal(log2.version, 2);
      const logHistory = await http("GET", recoveryHistoryPath, undefined, ownerToken);
      assert.equal(logHistory.status, 200, JSON.stringify(logHistory.data));
      assert.equal(logHistory.data.versions.length, 2);
      assert.equal(logHistory.data.latest.contentHash, log2.contentHash);
      assert.equal(logHistory.data.versions[0].contentHash, log1.data.contentHash);
      assert.deepEqual(
        await author(
          "get_recovery_log",
          { occurrenceKey: recoveryArgs.occurrenceKey },
          recoveryReader,
        ),
        logHistory.data,
      );
      const logRange = await http("GET", rangeUrl, undefined, ownerToken);
      assert.equal(logRange.status, 200, JSON.stringify(logRange.data));
      assert.deepEqual(logRange.data.logs, [logHistory.data.latest]);
      assert.deepEqual(
        await author("list_recovery_logs", rangeArgs, recoveryReader),
        logRange.data,
      );
      assert.deepEqual((await http("GET", rangeUrl, undefined, otherToken)).data.logs, []);
      assert.equal(
        (await http("GET", recoveryHistoryPath, undefined, otherToken)).data.latest,
        null,
      );
      assert.notEqual(
        (
          await http(
            "GET",
            "/api/collections/paideuo_v2_recovery_logs/records",
            undefined,
            ownerToken,
          )
        ).status,
        200,
      );
      assert.deepEqual((await recoveryOverview()).data, beforeRecovery.data);
      assert.deepEqual(
        (await http("GET", checkInUrl, undefined, ownerToken)).data,
        beforeCheckIn.data,
      );

      // Roll back through the first V2 migration on this disposable DB, including
      // any newer app migrations. PocketBase's down command excludes system migrations.
      // PocketBase must release SQLite locks before the migration CLI runs.
      await new Promise((resolveExit) => {
        server.once("exit", resolveExit);
        server.kill("SIGTERM");
      });
      const recoveryDb = new DatabaseSync(join(dir, "data.db"));
      try {
        assert.equal(
          recoveryDb.prepare("SELECT count(*) AS n FROM paideuo_v2_recovery_logs").get().n,
          2,
        );
        assert.throws(
          () => recoveryDb.prepare("UPDATE paideuo_v2_recovery_logs SET version = 9").run(),
          /Recovery log revision is immutable/,
        );
        assert.throws(
          () => recoveryDb.prepare("DELETE FROM paideuo_v2_recovery_logs").run(),
          /Recovery log revision is immutable/,
        );
      } finally {
        recoveryDb.close();
      }
      const inspectHistory = () => {
        const database = new DatabaseSync(join(rollbackDir, "data.db"), { readOnly: true });
        try {
          return database
            .prepare("SELECT file FROM _migrations WHERE file LIKE '%.js' ORDER BY file DESC")
            .all()
            .map((x) => x.file);
        } finally {
          database.close();
        }
      };
      const appliedBefore = inspectHistory();
      assert.ok(appliedBefore.includes("1760000067_v2_device_registry.js"));
      assert.ok(appliedBefore.includes("1760000066_v2_device_sync_reports.js"));
      assert.ok(appliedBefore.includes("1760000065_v2_execution_results.js"));
      assert.ok(appliedBefore.includes("1760000064_v2_published_execution_snapshots.js"));
      assert.ok(appliedBefore.includes("1760000063_v2_execution_reservations.js"));
      assert.ok(appliedBefore.includes("1760000062_v2_stage_revision_kind.js"));
      assert.ok(appliedBefore.includes("1760000061_v2_execution_staging.js"));
      assert.ok(appliedBefore.includes("1760000060_v2_composition_bindings.js"));
      assert.ok(appliedBefore.includes("1760000059_v2_availability.js"));
      assert.ok(appliedBefore.includes("1760000058_v2_authoritative_schedule_anchor.js"));
      assert.ok(appliedBefore.includes("1760000057_v2_cycle_policy_overrides.js"));
      const firstV2 = appliedBefore.indexOf("1760000056_program_model_v2.js");
      assert.ok(firstV2 >= 0, "V2 migration was not registered: " + JSON.stringify(appliedBefore));
      const rollbackSteps = firstV2 + 1;
      const retirementDb = new DatabaseSync(join(dir, "data.db"));
      try {
        assert.throws(
          () =>
            retirementDb
              .prepare("INSERT INTO paideuo_blocks (id,program) VALUES (?,?)")
              .run("retiretest00001", retirementDraft.id),
          /Legacy program writes are retired/,
        );
        assert.equal(
          retirementDb
            .prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name LIKE 'pmv2_retire_%'")
            .get().n,
          42,
        );
      } finally {
        retirementDb.close();
      }
      const protectedRollback = spawnSync(
        "pocketbase",
        ["migrate", "down", String(rollbackSteps), "--dir=" + dir, "--migrationsDir=" + migrations],
        { cwd: root, encoding: "utf8", input: "y\n", timeout: 30000 },
      );
      assert.notEqual(protectedRollback.status, 0);
      assert.match(
        protectedRollback.stdout + protectedRollback.stderr,
        /Restore the verified stopped backup instead|Native V2 publication selection history exists/,
      );
      const protectedDb = new DatabaseSync(join(dir, "data.db"));
      try {
        assert.equal(
          protectedDb.prepare("SELECT count(*) AS n FROM paideuo_v2_session_prescriptions").get().n,
          2,
        );
        assert.equal(
          protectedDb.prepare("SELECT count(*) AS n FROM paideuo_v2_training_period_reviews").get()
            .n,
          1,
        );
        assert.equal(
          protectedDb.prepare("SELECT count(*) AS n FROM paideuo_v2_goal_assessments").get().n,
          1,
        );
        assert.throws(
          () =>
            protectedDb.exec("UPDATE paideuo_v2_training_period_reviews SET entity_key = 'forged'"),
          /Review revision is immutable/,
        );
        assert.throws(
          () => protectedDb.exec("DELETE FROM paideuo_v2_goal_assessments"),
          /Review revision is immutable/,
        );
        assert.throws(
          () =>
            protectedDb.exec("UPDATE paideuo_v2_session_prescriptions SET entity_key = 'forged'"),
          /Planning revision is immutable/,
        );
        assert.throws(
          () => protectedDb.exec("DELETE FROM paideuo_v2_session_prescriptions"),
          /Planning revision is immutable/,
        );
        assert.equal(
          protectedDb
            .prepare(
              "SELECT count(*) AS n FROM paideuo_v2_publication_selections WHERE program = ?",
            )
            .get(phasedId).n,
          1,
        );
        assert.equal(
          protectedDb
            .prepare("SELECT count(*) AS n FROM paideuo_v2_execution_results WHERE program = ?")
            .get(phasedId).n,
          1,
        );
      } finally {
        protectedDb.close();
      }
      const rollback = spawnSync(
        "pocketbase",
        [
          "migrate",
          "down",
          String(rollbackSteps),
          "--dir=" + rollbackDir,
          "--migrationsDir=" + migrations,
        ],
        { cwd: root, encoding: "utf8", input: "y\n", timeout: 30000 },
      );
      assert.equal(
        rollback.status,
        0,
        "V2 migration rollback failed: " +
          (rollback.stderr || rollback.stdout || String(rollback.error)),
      );
      const appliedAfter = inspectHistory();
      assert.deepEqual(
        appliedAfter,
        appliedBefore.slice(rollbackSteps),
        "Rollback did not stop at the first V2 migration:\n" + rollback.stdout + rollback.stderr,
      );
      const db = new DatabaseSync(join(rollbackDir, "data.db"), { readOnly: true });
      try {
        const exists = (name) =>
          db.prepare("SELECT 1 FROM _collections WHERE name = ?").get(name) !== undefined;
        assert.equal(exists("paideuo_programs"), true, "Rollback removed V1 program schema");
        assert.equal(
          exists("paideuo_scheduled_sessions"),
          true,
          "Rollback removed historical scheduled session schema",
        );
        assert.equal(
          exists("paideuo_v2_cycles"),
          false,
          "V2 cycle collection survived rollback: " +
            JSON.stringify({
              appliedBefore,
              appliedAfter,
              rollbackOutput: rollback.stdout,
              rollbackError: rollback.stderr,
            }),
        );
        assert.equal(
          exists("paideuo_v2_revisions"),
          false,
          "V2 revision collection survived rollback",
        );
        assert.equal(exists("paideuo_v2_schedule_anchors"), false, "V2 anchor survived rollback");
        assert.equal(exists("paideuo_v2_availability"), false, "V2 availability survived rollback");
        assert.equal(
          exists("paideuo_v2_composition_bindings"),
          false,
          "V2 composition bindings survived rollback",
        );
        assert.equal(
          exists("paideuo_v2_execution_staging"),
          false,
          "V2 execution staging survived rollback",
        );
        assert.equal(
          exists("paideuo_v2_execution_reservations"),
          false,
          "V2 execution reservations survived rollback",
        );
        assert.equal(
          exists("paideuo_v2_published_executions"),
          false,
          "V2 publication snapshots survived rollback",
        );
        assert.equal(
          exists("paideuo_v2_execution_results"),
          false,
          "V2 result evidence survived rollback",
        );
        assert.equal(
          exists("paideuo_v2_device_sync_reports"),
          false,
          "V2 device queue reports survived rollback",
        );
        assert.equal(
          exists("paideuo_v2_device_registry"),
          false,
          "Provisional V2 device inventory survived rollback",
        );
        const session = db
          .prepare("SELECT id, status, scheduled_date FROM paideuo_scheduled_sessions WHERE id = ?")
          .get(original.data.id);
        assert.equal(session.status, "completed");
        assert.equal(session.scheduled_date, "2026-12-07");
      } finally {
        db.close();
      }
    } finally {
      if (server && server.exitCode === null) {
        server.kill("SIGTERM");
        await Promise.race([
          new Promise((resolveExit) => server.once("exit", resolveExit)),
          sleep(3000),
        ]);
        if (server.exitCode === null) server.kill("SIGKILL");
      }
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

// Real, isolated conversion from a V1 schedule to a draft and dated evidence.
// Unlike the API draft test above, this invokes the offline candidate CLI.
for (const restored of [false, true])
  test(
    "disposable candidate migration preserves real PocketBase V1 rows and never allocates execution (" +
      (restored ? "restored schema" : "migration history") +
      ")",
    {
      timeout: 180_000,
      skip: process.env.PMV2_SKIP_POCKETBASE === "1",
    },
    async () => {
      const { copyFileSync, cpSync, mkdirSync, writeFileSync, readFileSync, readdirSync } =
        await import("node:fs");
      const { inspectShadow } = await import("../../../scripts/pmv2-shadow.mjs");
      const { persistIdentityLedger, buildIdentityLedger } =
        await import("../../../scripts/pmv2-shadow-reconcile.mjs");
      const {
        rehearseCandidate,
        restoredV2Migrations,
        buildCandidatePayload,
        verifyCandidateDraft,
      } = await import("../../../scripts/pmv2-candidate-migrate.mjs");
      const home = mkdtempSync(join(tmpdir(), "pmv2-real-conversion-"));
      try {
        const seedMigrations = join(home, "seed-migrations"),
          sourceDir = join(home, "source"),
          candidateDir = join(home, "candidate");
        const emptyHooks = join(home, "hooks");
        mkdirSync(emptyHooks);
        mkdirSync(sourceDir);
        mkdirSync(candidateDir);
        cpSync(migrations, seedMigrations, { recursive: true });
        if (restored) {
          for (const file of restoredV2Migrations) rmSync(join(seedMigrations, file));
          // Recreate the actual pre-native cutover schema. Every future
          // migration after the cutover baseline belongs to the later upgrade,
          // not to this simulated historical source with its journal removed.
          for (const file of readdirSync(seedMigrations))
            if (/^\d{10}_.+\.js$/.test(file) && Number(file.slice(0, 10)) > 1760000074)
              rmSync(join(seedMigrations, file));
        }
        const id = (n) => String(n).padStart(15, "0");
        // Legitimate PB records, including a historical snapshot differing from current authoring.
        const seed = `migrate((app)=>{
      const save=(table,fields)=>{const r=new Record(app.findCollectionByNameOrId("paideuo_"+table),fields);app.save(r);return r;};
      const user=new Record(app.findCollectionByNameOrId("paideuo_users"),{id:"${id(1)}",email:"candidate@example.test"});
      user.setPassword("PocketBase-test-password-2027!");app.save(user);
      save("programs",{id:"${id(2)}",owner:user.id,name:"Candidate test",status:"active"});
      save("blocks",{id:"${id(3)}",program:"${id(2)}",name:"Block",position:1,duration_weeks:1});
      save("program_weeks",{id:"${id(4)}",block:"${id(3)}",position:1,week_type:"normal"});
      save("session_slots",{id:"${id(5)}",block:"${id(3)}",weekday:1,position:1,label:"Strength"});
      save("session_prescriptions",{id:"${id(6)}",program_week:"${id(4)}",slot:"${id(5)}",title:"Current strength",session_type:"strength"});
      save("program_schedules",{id:"${id(7)}",program:"${id(2)}",start_date:"2026-11-30",timezone:"America/New_York",source_revision:"fixture",status:"active"});
      save("scheduled_sessions",{id:"${id(8)}",schedule:"${id(7)}",source_prescription_id:"${id(6)}",
        source_attribution:{blockId:"${id(3)}",weekId:"${id(4)}"},original_date:"2026-11-30",program_date:"2026-11-30",
        scheduled_date:"2026-12-01",slot_position:1,status:"completed",manually_moved:true,
        prescription_snapshot:{title:"Historical strength",sessionType:"strength",components:[]}});
      save("session_completions",{id:"${id(9)}",session:"${id(8)}",completed_date:"2026-12-01",actual_duration_min:55,notes:"Historical fixture"});
      // One-off V1 workout: owned directly, no schedule or program date.
      save("scheduled_sessions",{id:"${id(13)}",owner:user.id,timezone:"America/New_York",
        operation_id:"2f946a91-409c-4646-b62f-010c5adbcd05",request_hash:"a".repeat(64),
        original_date:"2026-11-29",scheduled_date:"2026-11-29",slot_position:1,status:"completed",
        prescription_snapshot:{title:"One-off strength",sessionType:"strength",components:[]}});
      save("session_completions",{id:"${id(14)}",session:"${id(13)}",completed_date:"2026-11-29",actual_duration_min:35});
      ${
        restored
          ? `save("session_slots",{id:"${id(10)}",block:"${id(3)}",weekday:2,position:1,label:"Mobility"});
      save("session_prescriptions",{id:"${id(11)}",program_week:"${id(4)}",slot:"${id(10)}",title:"Mobility",session_type:"mobility"});
      save("scheduled_sessions",{id:"${id(12)}",schedule:"${id(7)}",source_prescription_id:"${id(11)}",
        source_attribution:{blockId:"${id(3)}",weekId:"${id(4)}"},original_date:"2026-12-01",program_date:"2026-12-01",
        scheduled_date:"2026-12-01",slot_position:1,status:"planned",
        prescription_snapshot:{title:"Mobility",sessionType:"mobility",components:[]}});`
          : ""
      }
    });`;
        writeFileSync(join(seedMigrations, "9999999998_test_seed.js"), seed);
        const created = spawnSync(
          "pocketbase",
          [
            "migrate",
            "up",
            "--dir=" + sourceDir,
            "--migrationsDir=" + seedMigrations,
            "--hooksDir=" + emptyHooks,
          ],
          { cwd: root, encoding: "utf8", timeout: 30000 },
        );
        assert.equal(created.status, 0, created.stdout + created.stderr);
        const sourcePath = join(sourceDir, "data.db"),
          candidatePath = join(candidateDir, "data.db");
        const sourceStorage = join(sourceDir, "storage"),
          candidateStorage = join(candidateDir, "storage");
        mkdirSync(sourceStorage, { recursive: true });
        mkdirSync(candidateStorage);
        // PocketBase creates WAL-mode databases. A read-only shadow scan can
        // create a WAL/SHM pair even after the server has stopped. Normalize
        // this private synthetic fixture before making independent copies.
        const fixtureDb = new DatabaseSync(sourcePath);
        try {
          assert.equal(
            fixtureDb.prepare("PRAGMA journal_mode=DELETE").get().journal_mode,
            "delete",
          );
          if (restored) {
            // Simulate collection-import deployment: the V1 schema exists, but the
            // historical repository migration journal does not. Only in this fixture.
            fixtureDb.exec("DELETE FROM _migrations WHERE file LIKE '176000%'");
            assert.equal(
              fixtureDb
                .prepare("SELECT count(*) AS n FROM _collections WHERE name LIKE 'paideuo_v2_%'")
                .get().n,
              0,
            );
            const { currentPrescriptionSnapshot } =
              await import("../../../scripts/pmv2-shadow-authoring.mjs");
            const prescription = fixtureDb
              .prepare("SELECT * FROM paideuo_session_prescriptions WHERE id=?")
              .get(id(11));
            fixtureDb
              .prepare("UPDATE paideuo_scheduled_sessions SET prescription_snapshot=? WHERE id=?")
              .run(JSON.stringify(currentPrescriptionSnapshot(prescription, [])), id(12));
          }
        } finally {
          fixtureDb.close();
        }
        copyFileSync(sourcePath, candidatePath);
        const shadow = inspectShadow(sourcePath, id(2)),
          ledgerPath = join(home, "ledger.db");
        persistIdentityLedger(ledgerPath, buildIdentityLedger(shadow, shadow));
        const before = readFileSync(sourcePath),
          candidateBefore = readFileSync(candidatePath);
        const outputDir = join(home, "rehearsed");
        const options = {
          sourcePath,
          candidatePath,
          programId: id(2),
          shadow,
          ledgerPath,
          sourceStorage,
          candidateStorage,
          outputDir,
          adoptIdentities: restored,
        };
        const report = rehearseCandidate(options);
        assert.equal(report.draftPersisted, true);
        assert.equal(
          report.schemaMigrationMode,
          restored ? "restored_schema_v2_only" : "repository_history",
        );
        assert.equal(report.legacyOccurrenceCount, restored ? 2 : 1);
        assert.equal(report.identityClaimsPersisted, restored);
        assert.equal(report.identityClaimCount, restored ? 2 : 0);
        assert.equal(report.legacyEvidenceLinkCount, restored ? 1 : 0);
        assert.equal(report.legacyEvidenceLinkReadbackVerified, restored);
        assert.equal(report.currentAuthoringReadbackVerified, true);
        assert.equal(report.retentionEvidenceVerified, true);
        assert.equal(report.executionEnabled, false);
        assert.equal(report.productionCutoverAllowed, false);
        assert.deepEqual(readFileSync(sourcePath), before);
        assert.deepEqual(readFileSync(candidatePath), candidateBefore);
        assert.throws(() => rehearseCandidate(options), /must not exist/);
        if (restored) {
          const { reconcileCandidatePublication } =
            await import("../../../scripts/pmv2-publication-reconcile.mjs");
          const adoptedPath = join(outputDir, "data.db"),
            adoptedBefore = readFileSync(adoptedPath);
          const result = reconcileCandidatePublication({
            ...options,
            candidatePath: adoptedPath,
            candidateStorage: join(outputDir, "storage"),
          });
          assert.equal(result.report.identityClaimCount, 2);
          assert.equal(result.report.dispositions.preserve_completed, 1);
          assert.equal(result.report.hypotheticalCandidateCount, 1);
          assert.equal(result.report.publicationReady, false);
          assert.equal(result.report.identityClaimHash, report.identityClaimHash);
          assert.deepEqual(readFileSync(adoptedPath), adoptedBefore);
          assert.deepEqual(readFileSync(sourcePath), before);
          const preparedDir = join(home, "prepared");
          assert.throws(
            () =>
              rehearseCandidate({
                ...options,
                outputDir: preparedDir,
                preparePublication: "0".repeat(64),
              }),
            /hash mismatch/,
          );
          const prepared = rehearseCandidate({
            ...options,
            outputDir: preparedDir,
            preparePublication: result.report.reconciliationPlanHash,
          });
          assert.equal(prepared.publicationPreparationReadbackVerified, true);
          assert.equal(prepared.scheduleAnchorPersisted, true);
          assert.equal(prepared.compositionBindingCount, 1);
          assert.equal(prepared.identityClaimCount, 2);
          assert.equal(
            prepared.preflightDiagnostics.conflicts.authoritative_anchor_required,
            undefined,
          );
          assert.equal(
            prepared.preflightDiagnostics.conflicts.composition_revision_required,
            undefined,
          );
          assert.equal(
            prepared.preflightDiagnostics.conflicts.legacy_identity_claims_require_reconciliation,
            1,
          );
          assert.equal(
            prepared.migrationCompositionDiagnostics.unknown.availability_unconfigured,
            1,
          );
          assert.equal(prepared.publicationReady, false);
          assert.equal(prepared.executionEnabled, false);
          assert.equal(prepared.productionCutoverAllowed, false);
          const preparedDb = new DatabaseSync(join(preparedDir, "data.db"), { readOnly: true });
          try {
            assert.equal(
              preparedDb.prepare("SELECT start_local_date FROM paideuo_v2_schedule_anchors").get()
                .start_local_date,
              "2026-11-30",
            );
            assert.equal(
              preparedDb.prepare("SELECT count(*) AS n FROM paideuo_v2_published_executions").get()
                .n,
              0,
            );
            const receipt = preparedDb
              .prepare("SELECT after_state FROM paideuo_v2_revisions WHERE kind='composition_edit'")
              .get();
            assert.equal(
              JSON.parse(receipt.after_state).migrationEvidence.candidates[0].legacyExecutionId,
              id(12),
            );
          } finally {
            preparedDb.close();
          }
          assert.deepEqual(readFileSync(sourcePath), before);
          assert.deepEqual(readFileSync(candidatePath), candidateBefore);
          assert.deepEqual(readFileSync(adoptedPath), adoptedBefore);
          const { buildLegacyIdentityClaims } =
            await import("../../../scripts/pmv2-legacy-identity-claims.mjs");
          const payload = buildCandidatePayload(shadow, { ledgerHash: report.ledgerHash });
          payload.identityClaims = buildLegacyIdentityClaims(sourcePath, payload);
          payload.publicationPlan = result.plan;
          payload.publicationPlanHash = result.report.reconciliationPlanHash;
          const preparedPath = join(preparedDir, "data.db");
          const tamper = new DatabaseSync(preparedPath);
          try {
            tamper
              .prepare(
                "UPDATE paideuo_v2_revisions SET request_hash=? WHERE kind='composition_edit'",
              )
              .run("0".repeat(64));
          } finally {
            tamper.close();
          }
          assert.throws(
            () => verifyCandidateDraft(preparedPath, payload),
            /receipt readback mismatch/,
          );
          const materializedDir = join(home, "materialized");
          assert.throws(
            () =>
              rehearseCandidate({
                ...options,
                outputDir: materializedDir,
                preparePublication: result.report.reconciliationPlanHash,
                materializeExecutions: "0".repeat(64),
              }),
            /preparation hash mismatch/,
          );
          const materialized = rehearseCandidate({
            ...options,
            outputDir: materializedDir,
            preparePublication: result.report.reconciliationPlanHash,
            materializeExecutions: prepared.publicationPreparationHash,
          });
          assert.equal(materialized.executionIdentityMaterializationReadbackVerified, true);
          assert.equal(materialized.materializedStagingCount, 1);
          assert.equal(materialized.materializedExecutionIdentityCount, 1);
          assert.equal(materialized.preservedUnmaterializedLegacyIdentityCount, 1);
          assert.equal(materialized.identityClaimCount, 2);
          assert.equal(materialized.identityClaimHash, prepared.identityClaimHash);
          assert.equal(
            materialized.publicationPreparationHash,
            prepared.publicationPreparationHash,
          );
          assert.equal(materialized.retentionEvidenceVerified, true);
          assert.equal(materialized.publicationReady, false);
          assert.equal(materialized.executionEnabled, false);
          assert.equal(materialized.completionEnabled, false);
          assert.equal(materialized.productionCutoverAllowed, false);
          const materializedPath = join(materializedDir, "data.db");
          const materializedDb = new DatabaseSync(materializedPath, { readOnly: true });
          try {
            const reservation = materializedDb
              .prepare("SELECT * FROM paideuo_v2_execution_reservations")
              .get();
            assert.equal(reservation.id, id(12));
            const stage = materializedDb
              .prepare("SELECT * FROM paideuo_v2_execution_staging")
              .get();
            assert.equal(reservation.staging, stage.id);
            assert.notEqual(stage.id, id(12));
            assert.equal(
              materializedDb
                .prepare("SELECT count(*) AS n FROM paideuo_v2_published_executions")
                .get().n,
              0,
            );
            assert.equal(
              materializedDb.prepare("SELECT count(*) AS n FROM paideuo_v2_execution_results").get()
                .n,
              0,
            );
            const state = JSON.parse(
              materializedDb
                .prepare("SELECT after_state FROM paideuo_v2_revisions WHERE kind='stage'")
                .get().after_state,
            );
            assert.equal(state.migrationMaterialization.mappings[0].executionId, id(12));
            assert.equal(state.result, undefined);
            assert.equal(state.reservationResult, undefined);
          } finally {
            materializedDb.close();
          }
          assert.deepEqual(readFileSync(sourcePath), before);
          assert.deepEqual(readFileSync(candidatePath), candidateBefore);
          assert.deepEqual(readFileSync(adoptedPath), adoptedBefore);
          payload.materializationPreparationHash = prepared.publicationPreparationHash;
          const materializedTamper = new DatabaseSync(materializedPath);
          try {
            materializedTamper
              .prepare("UPDATE paideuo_v2_execution_reservations SET snapshot_hash=? WHERE id=?")
              .run("0".repeat(64), id(12));
          } finally {
            materializedTamper.close();
          }
          assert.throws(
            () => verifyCandidateDraft(materializedPath, payload),
            /Materialized execution_reservations readback mismatch/,
          );
          const sealedDir = join(home, "sealed");
          const reviewed = {
            ...options,
            outputDir: sealedDir,
            preparePublication: result.report.reconciliationPlanHash,
            materializeExecutions: prepared.publicationPreparationHash,
          };
          assert.throws(
            () => rehearseCandidate({ ...reviewed, sealPublication: "0".repeat(64) }),
            /materialization hash mismatch/,
          );
          const sealed = rehearseCandidate({
            ...reviewed,
            sealPublication: materialized.executionIdentityMaterializationHash,
          });
          assert.equal(sealed.migrationPublicationReadbackVerified, true);
          assert.equal(sealed.publishedExecutionCount, 1);
          assert.equal(sealed.materializedExecutionIdentityCount, 1);
          assert.equal(sealed.identityClaimCount, 2);
          assert.equal(
            sealed.executionIdentityMaterializationHash,
            materialized.executionIdentityMaterializationHash,
          );
          assert.equal(sealed.retentionEvidenceVerified, true);
          assert.equal(sealed.publicationReady, false);
          assert.equal(sealed.executionEnabled, false);
          assert.equal(sealed.completionEnabled, false);
          assert.equal(sealed.productionCutoverAllowed, false);
          const sealedPath = join(sealedDir, "data.db");
          const sealedDb = new DatabaseSync(sealedPath, { readOnly: true });
          try {
            const pub = sealedDb.prepare("SELECT * FROM paideuo_v2_published_executions").get();
            assert.equal(pub.reservation, id(12));
            const snapshot = JSON.parse(pub.snapshot);
            assert.equal(snapshot.executionId, id(12));
            assert.equal(snapshot.executionEnabled, false);
            assert.equal(snapshot.completionEnabled, false);
            assert.equal(
              sealedDb.prepare("SELECT count(*) AS n FROM paideuo_v2_execution_results").get().n,
              0,
            );
            const receipt = JSON.parse(
              sealedDb
                .prepare("SELECT after_state FROM paideuo_v2_revisions WHERE kind='publish'")
                .get().after_state,
            );
            assert.equal(
              receipt.migrationPublication.executionIdentityMaterializationHash,
              materialized.executionIdentityMaterializationHash,
            );
            assert.equal(receipt.publicationResult.published[0].executionId, id(12));
            assert.equal(
              receipt.publicationResult.publicationFingerprint,
              sealed.migrationPublicationFingerprint,
            );
          } finally {
            sealedDb.close();
          }
          assert.deepEqual(readFileSync(sourcePath), before);
          assert.deepEqual(readFileSync(candidatePath), candidateBefore);
          assert.deepEqual(readFileSync(adoptedPath), adoptedBefore);
          const historyDir = join(home, "history");
          const historyOpts = {
            ...reviewed,
            outputDir: historyDir,
            sealPublication: materialized.executionIdentityMaterializationHash,
          };
          assert.throws(
            () => rehearseCandidate({ ...historyOpts, integrateHistory: "0".repeat(64) }),
            /publication hash mismatch/,
          );
          const integrated = rehearseCandidate({
            ...historyOpts,
            integrateHistory: sealed.migrationPublicationHash,
          });
          assert.equal(integrated.legacyHistoryReadbackVerified, true);
          assert.equal(integrated.legacyHistoryCount, 1);
          assert.deepEqual(integrated.legacyHistoryDispositions, { preserve_completed: 1 });
          assert.equal(integrated.legacyHistoryEvidenceLinkCount, 1);
          assert.equal(integrated.migrationPublicationHash, sealed.migrationPublicationHash);
          assert.equal(integrated.retentionEvidenceVerified, true);
          assert.equal(integrated.executionEnabled, false);
          assert.equal(integrated.completionEnabled, false);
          assert.equal(integrated.productionCutoverAllowed, false);
          const historyPath = join(historyDir, "data.db"),
            historyDb = new DatabaseSync(historyPath, { readOnly: true });
          try {
            const row = historyDb.prepare("SELECT * FROM paideuo_v2_legacy_history").get();
            assert.equal(row.id, id(8));
            assert.equal(row.claim, id(8));
            const body = JSON.parse(row.payload);
            assert.equal(body.originalLocalDate, "2026-11-30");
            assert.equal(body.plannedLocalDate, "2026-12-01");
            assert.equal(body.evidenceLinks[0].recordId, id(9));
            assert.equal(
              historyDb.prepare("SELECT count(*) AS n FROM paideuo_v2_execution_results").get().n,
              0,
            );
            assert.equal(
              historyDb.prepare("SELECT count(*) AS n FROM paideuo_v2_execution_reservations").get()
                .n,
              1,
            );
          } finally {
            historyDb.close();
          }
          payload.publicationMaterializationHash =
            materialized.executionIdentityMaterializationHash;
          const { readHistoryEvidence } = await import("../../../scripts/pmv2-legacy-history.mjs");
          payload.historyPublicationHash = sealed.migrationPublicationHash;
          payload.historyEvidence = readHistoryEvidence(sourcePath, payload);
          const privateRows = readHistoryEvidence(historyPath, payload, { includeRows: true });
          assert.deepEqual(privateRows[0].links[0].values.notes, ["text", "Historical fixture"]);
          const { inspectCandidateSemanticParity } =
            await import("../../../scripts/pmv2-candidate-semantic-parity.mjs");
          const auditOpts = {
            ...historyOpts,
            candidatePath: historyPath,
            candidateStorage: join(historyDir, "storage"),
            reviewedHistoryHash: integrated.legacyHistoryHash,
            reviewedRetentionHash: integrated.retentionReportHash,
          };
          const beforeAudit = readFileSync(historyPath);
          const audit = inspectCandidateSemanticParity(auditOpts);
          assert.equal(audit.candidateSemanticParityVerified, true);
          assert.equal(audit.parityVerified, false);
          assert.equal(audit.datedPartitionCount, 2);
          assert.equal(audit.evidenceGraph.inventory.targetDirectLinks, 1);
          assert.equal(audit.evidenceGraph.inventory.targetSessions, 2);
          assert.equal(audit.evidenceGraph.inventory.standaloneSessions, 1);
          assert.equal(audit.evidenceGraph.inventory.standaloneSessionEvidenceRows, 1);
          assert.equal(audit.productionCutoverAllowed, false);
          assert.deepEqual(inspectCandidateSemanticParity(auditOpts), audit);
          const { inspectRuntimeConsumerParity } =
            await import("../../../scripts/pmv2-candidate-runtime-parity.mjs");
          const runtime = inspectRuntimeConsumerParity(auditOpts, audit.semanticParityHash);
          assert.equal(runtime.candidateRuntimeReadModelParityVerified, true);
          assert.equal(runtime.publishedExecutionCount, 1);
          assert.equal(runtime.excludedLegacyIdentityCount, 1);
          assert.equal(runtime.unknownActivityCount, 0);
          assert.equal(runtime.productionCutoverAllowed, false);
          assert.deepEqual(
            inspectRuntimeConsumerParity(auditOpts, audit.semanticParityHash),
            runtime,
          );
          const { inspectJsonCueParity } =
            await import("../../../scripts/pmv2-candidate-json-cue-parity.mjs");
          const jsonCue = inspectJsonCueParity(
            auditOpts,
            audit.semanticParityHash,
            runtime.runtimeParityHash,
          );
          assert.equal(jsonCue.candidateJsonCueParityVerified, true);
          assert.equal(jsonCue.declaredJsonPreservationVerified, true);
          assert.equal(jsonCue.knownCueEvidence.totals.sessions, 2);
          assert.equal(jsonCue.knownCueEvidence.totals.completedSessions, 1);
          assert.equal(jsonCue.arbitraryJsonSemanticsVerified, false);
          assert.equal(jsonCue.productionCutoverAllowed, false);
          const { exportAndroidFixture } =
            await import("../../../scripts/pmv2-candidate-android-fixture.mjs");
          const fixturePath = join(home, "android-private.json");
          const exported = exportAndroidFixture(auditOpts, {
            reviewedSemanticHash: audit.semanticParityHash,
            reviewedRuntimeHash: runtime.runtimeParityHash,
            reviewedJsonCueHash: jsonCue.jsonCueParityHash,
            outputPath: fixturePath,
          });
          const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
          assert.equal(exported.privateFixtureWritten, true);
          assert.equal(exported.androidReadModelVerified, false);
          assert.equal(exported.productionCutoverAllowed, false);
          assert.equal(
            exported.fixtureHash,
            createHash("sha256").update(readFileSync(fixturePath)).digest("hex"),
          );
          assert.equal(fixture.envelope.items[0].executionId, id(12));
          assert.equal(fixture.expectedPublishedCount, 1);
          assert.equal(fixture.excludedLegacyIdentityCount, 1);
          assert.equal(fixture.expectedReview[0].members[0].activity, "workout");
          assert.throws(
            () =>
              exportAndroidFixture(auditOpts, {
                reviewedSemanticHash: audit.semanticParityHash,
                reviewedRuntimeHash: runtime.runtimeParityHash,
                reviewedJsonCueHash: jsonCue.jsonCueParityHash,
                outputPath: join(historyDir, "storage", "private.json"),
              }),
            /outside input storage/,
          );

          assert.throws(
            () => inspectJsonCueParity(auditOpts, audit.semanticParityHash, "0".repeat(64)),
            /Reviewed runtime parity mismatch/,
          );

          assert.throws(
            () => inspectRuntimeConsumerParity(auditOpts, "0".repeat(64)),
            /Reviewed semantic parity mismatch/,
          );

          assert.deepEqual(readFileSync(historyPath), beforeAudit);
          // Test the runtime observation guard with real PocketBase records on
          // another stopped copy, never against the reviewed source/candidate.
          const observationDir = join(home, "observation"),
            observationMigrations = join(home, "observation-migrations");
          mkdirSync(observationDir);
          mkdirSync(observationMigrations);
          cpSync(historyDir, observationDir, { recursive: true });
          copyFileSync(
            join(
              root,
              "scripts/pmv2-completion-rehearsal-migrations/1760000098_v2_rehearsal_results.js",
            ),
            join(observationMigrations, "1760000098_v2_rehearsal_results.js"),
          );
          const observationHelper = join(hooks, "program-model-v2-migration-observation.cjs");
          writeFileSync(
            join(observationMigrations, "1999999999_observation_probe.js"),
            `migrate((app)=>{
        const programId="${id(2)}",owner="${id(1)}";
        const schedules=app.findRecordsByFilter("paideuo_program_schedules","program = {:programId}","id",0,0,{programId});
        require(${JSON.stringify(observationHelper.replaceAll("\\\\", "/"))}).requireMigrationObservation(
          app,programId,owner,schedules,"V1 blocked");
      },()=>{});`,
          );
          const observationProbe = spawnSync(
            "pocketbase",
            [
              "migrate",
              "up",
              "--dir=" + observationDir,
              "--migrationsDir=" + observationMigrations,
              "--hooksDir=" + emptyHooks,
              "--automigrate=false",
            ],
            {
              encoding: "utf8",
              timeout: 30_000,
              env: {
                ...process.env,
                PAIDEUO_PMV2_OBSERVATION_PUBLICATION_HASH: sealed.migrationPublicationHash,
                PAIDEUO_PMV2_OBSERVATION_HISTORY_HASH: integrated.legacyHistoryHash,
              },
            },
          );
          assert.equal(
            observationProbe.status,
            0,
            observationProbe.stdout + "\\n" + observationProbe.stderr,
          );
          assert.deepEqual(readFileSync(historyPath), beforeAudit);
          // Actual HTTP rehearsal on a separate, sealed candidate. No real result
          // rows, publication edits or V1 mutations may be introduced.
          const completionPort = await freePort();
          const completionBase = "http://127.0.0.1:" + completionPort;
          let completionOutput = "";
          const completionServer = spawn(
            "pocketbase",
            [
              "serve",
              "--http=127.0.0.1:" + completionPort,
              "--dir=" + observationDir,
              "--migrationsDir=" + observationMigrations,
              "--hooksDir=" + hooks,
              "--automigrate=false",
            ],
            {
              cwd: root,
              stdio: ["ignore", "pipe", "pipe"],
              env: {
                ...process.env,
                PAIDEUO_PMV2_OBSERVATION_PUBLICATION_HASH: sealed.migrationPublicationHash,
                PAIDEUO_PMV2_OBSERVATION_HISTORY_HASH: integrated.legacyHistoryHash,
                PAIDEUO_PMV2_COMPLETION_REHEARSAL_PROGRAM: id(2),
                PAIDEUO_PMV2_COMPLETION_REHEARSAL_OWNER: id(1),
              },
            },
          );
          for (const stream of [completionServer.stdout, completionServer.stderr])
            stream.on("data", (data) => {
              completionOutput = (completionOutput + String(data)).slice(-10000);
            });
          try {
            let ready = false;
            for (let i = 0; i < 100; i++) {
              if (completionServer.exitCode !== null) break;
              try {
                if ((await fetch(completionBase + "/api/health")).ok) {
                  ready = true;
                  break;
                }
              } catch {}
              await sleep(150);
            }
            assert.ok(ready, "Completion rehearsal server failed: " + completionOutput);
            const http = async (method, path, input, token) => {
              const response = await fetch(completionBase + path, {
                method,
                headers: {
                  ...(input === undefined ? {} : { "Content-Type": "application/json" }),
                  ...(token ? { Authorization: token } : {}),
                },
                ...(input === undefined ? {} : { body: JSON.stringify(input) }),
              });
              return { status: response.status, data: await response.json() };
            };
            const auth = await http("POST", "/api/collections/paideuo_users/auth-with-password", {
              identity: "candidate@example.test",
              password: "PocketBase-test-password-2027!",
            });
            assert.equal(auth.status, 200, JSON.stringify(auth.data));
            const token = auth.data.token,
              program = "/api/paideuo/programs/" + id(2) + "/v2";
            const rehearsal = program + "/completion-rehearsal";
            const plan = await http("GET", rehearsal + "/plan", undefined, token);
            assert.equal(plan.status, 200, JSON.stringify(plan.data));
            assert.equal(plan.data.executionEnabled, false);
            assert.equal(plan.data.completionEnabled, false);
            assert.equal(plan.data.offlineSyncAuthority, "unverified");
            const item = plan.data.items[0],
              seal = plan.data.seals.find((s) => s.executionId === item.executionId);
            const result = { rehearsal: true };
            const attempt = {
              schemaVersion: 2,
              kind: "v2_completion_attempt",
              programId: id(2),
              executionId: item.executionId,
              logicalKey: item.logicalKey,
              executionRevision: item.revision,
              attemptId: "rehearsal-fixture-1",
              operationId: "complete:rehearsal-fixture-1",
              state: "finished",
              snapshotHash: seal.snapshotHash,
              finishedAt: "2026-12-19T12:00:00Z",
              elapsedMs: 0,
              componentResults: item.members.map((m) => ({
                componentKey: m.componentKey,
                contributionIdentity: m.contributionIdentity,
                result,
                resultHash: createHash("sha256").update(JSON.stringify(result)).digest("hex"),
              })),
            };
            const submit = rehearsal + "/executions/" + item.executionId;
            const ordinary = program + "/executions/" + item.executionId + "/completion";
            assert.equal((await http("POST", ordinary, attempt, token)).status, 409);
            assert.equal((await http("GET", rehearsal + "/plan")).status, 401);
            assert.equal(
              (await http("POST", submit, { ...attempt, snapshotHash: "0".repeat(64) }, token))
                .status,
              409,
            );
            const first = await http("POST", submit, attempt, token);
            assert.equal(first.status, 201, JSON.stringify(first.data));
            assert.equal(first.data.status, "accepted");
            assert.match(first.data.receiptId, /^[a-z0-9]{15}$/);
            const request = {
              schemaVersion: 2,
              kind: "v2_receipt_parity_request",
              entries: [
                {
                  executionId: item.executionId,
                  attemptId: attempt.attemptId,
                  operationId: attempt.operationId,
                  localState: "pending",
                  localReceiptId: null,
                  payload: attempt,
                },
              ],
              reports: [],
            };
            const preview = await http("POST", rehearsal + "/receipt-parity", request, token);
            assert.equal(preview.status, 200, JSON.stringify(preview.data));
            assert.equal(preview.data.results[0].status, "matched_pending");
            assert.equal(preview.data.results[0].serverReceiptId, first.data.receiptId);
            assert.equal(preview.data.serverReceiptCount, 1);
            assert.equal(preview.data.unverifiableServerReceiptCount, 0);
            assert.equal(preview.data.executionEnabled, false);
            const normalPreview = await http(
              "POST",
              program + "/receipt-parity/preview",
              request,
              token,
            );
            assert.equal(normalPreview.status, 200);
            assert.equal(normalPreview.data.serverReceiptCount, 0);
            assert.equal(normalPreview.data.results[0].status, "missing_server_receipt");
            const replay = await http("POST", submit, attempt, token);
            assert.equal(replay.status, 200, JSON.stringify(replay.data));
            assert.equal(replay.data.status, "replayed");
            assert.equal(replay.data.receiptId, first.data.receiptId);
            const acknowledged = await http(
              "POST",
              rehearsal + "/receipt-parity",
              {
                ...request,
                entries: [
                  {
                    ...request.entries[0],
                    localState: "acknowledged",
                    localReceiptId: first.data.receiptId,
                  },
                ],
              },
              token,
            );
            assert.equal(acknowledged.status, 200, JSON.stringify(acknowledged.data));
            assert.equal(acknowledged.data.results[0].status, "matched_acknowledged");
            assert.equal(acknowledged.data.results[0].serverReceiptId, first.data.receiptId);
            for (const changed of [
              { ...attempt, finishedAt: "2026-12-19T12:00:01Z" },
              { ...attempt, executionId: "foreign" },
              {
                ...attempt,
                componentResults: attempt.componentResults.map((c) => ({
                  ...c,
                  result: { rehearsal: false },
                })),
              },
            ])
              assert.equal((await http("POST", submit, changed, token)).status, 409);
            assert.equal((await http("POST", ordinary, attempt, token)).status, 409);
            assert.equal(
              (await http("GET", rehearsal + "/plan", undefined, token)).status,
              200,
              "Rehearsal receipts must not invalidate the original migration seal",
            );
            const db = new DatabaseSync(join(observationDir, "data.db"), { readOnly: true });
            try {
              assert.equal(
                db.prepare("SELECT count(*) AS n FROM paideuo_v2_rehearsal_results").get().n,
                1,
              );
              const row = db
                .prepare("SELECT id, acknowledgement FROM paideuo_v2_rehearsal_results")
                .get();
              assert.equal(row.id, first.data.receiptId);
              assert.deepEqual(JSON.parse(row.acknowledgement), first.data);
              assert.equal(
                db.prepare("SELECT count(*) AS n FROM paideuo_v2_execution_results").get().n,
                0,
              );
            } finally {
              db.close();
            }
          } finally {
            if (completionServer.exitCode === null) {
              completionServer.kill("SIGTERM");
              await Promise.race([
                new Promise((done) => completionServer.once("exit", done)),
                sleep(3000),
              ]);
              if (completionServer.exitCode === null) completionServer.kill("SIGKILL");
            }
          }
          assert.deepEqual(readFileSync(historyPath), beforeAudit);

          // Production-shaped cutover uses fresh stopped copies, not the prior
          // rehearsal output. Exercise persisted authority with no runtime env.
          const { prepareCutover } = await import("../../../scripts/pmv2-production-cutover.mjs");
          const cutoverDir = join(home, "cutover");
          const cutover = prepareCutover({
            sourcePath,
            candidatePath,
            programId: id(2),
            sourceStorage,
            candidateStorage,
            outputDir: cutoverDir,
          });
          assert.equal(cutover.v2AuthorityPersisted, true);
          assert.equal(cutover.publishedExecutionCount, 1);
          assert.equal(cutover.legacyHistoryCount, 1);
          const { retiredCollections } =
            await import("../../../scripts/pmv2-retire-observations.mjs");
          assert.deepEqual(
            [...cutover.retiredObservationCollections].sort(),
            retiredCollections.filter((n) => n !== "paideuo_v2_rehearsal_results").sort(),
          );
          const cutoverDb = new DatabaseSync(join(cutoverDir, "data.db"));
          try {
            for (const name of retiredCollections) {
              assert.equal(
                cutoverDb.prepare("SELECT 1 FROM _collections WHERE name=?").get(name),
                undefined,
              );
              assert.equal(
                cutoverDb
                  .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
                  .get(name),
                undefined,
              );
            }
            for (const name of [
              "paideuo_v2_execution_results",
              "paideuo_v2_published_executions",
              "paideuo_v2_legacy_history",
              "paideuo_v2_legacy_execution_identities",
              "paideuo_v2_cutover_authority",
            ])
              assert.ok(cutoverDb.prepare("SELECT 1 FROM _collections WHERE name=?").get(name));
            assert.throws(
              () =>
                cutoverDb
                  .prepare("UPDATE paideuo_scheduled_sessions SET status='skipped' WHERE id=?")
                  .run(id(12)),
              /V1 workout writes are disabled/,
            );
            assert.throws(
              () =>
                cutoverDb
                  .prepare("UPDATE paideuo_session_completions SET notes='changed' WHERE id=?")
                  .run(id(9)),
              /V1 workout writes are disabled/,
            );
            cutoverDb
              .prepare("UPDATE paideuo_session_completions SET notes='standalone works' WHERE id=?")
              .run(id(14));
          } finally {
            cutoverDb.close();
          }
          const cutoverPort = await freePort(),
            cutoverBase = "http://127.0.0.1:" + cutoverPort;
          const env = { ...process.env };
          for (const name of Object.keys(env))
            if (name.startsWith("PAIDEUO_PMV2_")) delete env[name];
          // Restored collection-import schemas have no V1 migration journal.
          // --automigrate=false does not prevent replay of files in migrationsDir.
          const cutoverServeMigrations = join(home, "cutover-serve-migrations");
          mkdirSync(cutoverServeMigrations);
          if (restored) {
            // Explicit forward-only native upgrade on the already activated,
            // restored-schema fixture. Do not replay the V1 or initial V2 journal.
            const db = new DatabaseSync(join(cutoverDir, "data.db"), { readOnly: true });
            let before, oldFences;
            try {
              before = db.prepare("SELECT * FROM paideuo_v2_cutover_authority").all();
              oldFences = db
                .prepare(
                  "SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND name LIKE 'pmv2_fence_%' ORDER BY name",
                )
                .all();
            } finally {
              db.close();
            }
            assert.ok(before.length && oldFences.length);
            const plan = () => {
              const result = spawnSync(
                "python3",
                [
                  join(root, "scripts/pocketbase-deployment-plan.py"),
                  join(cutoverDir, "data.db"),
                  migrations,
                ],
                { encoding: "utf8" },
              );
              assert.equal(result.status, 0, result.stderr);
              return result.stdout.trim().split("\n");
            };
            const [mode, ...pending] = plan();
            assert.equal(mode, "native");
            assert.ok(pending.includes("1760000075_v2_native_authority.js"));
            assert.ok(pending.includes("1760000076_v2_publication_selection_ledger.js"));
            assert.ok(pending.includes("1760000100_v2_health_connect_recordings.js"));
            assert.ok(pending.includes("1760000103_v2_structural_revision_drafts.js"));
            assert.ok(pending.includes("1760000104_v2_athlete_planning.js"));
            assert.ok(pending.includes("1760000105_v2_review_loop.js"));
            assert.ok(pending.includes("1760000106_v2_legacy_retirement_boundary.js"));
            assert.ok(pending.includes("1760000201_library_images.js"));
            assert.ok(pending.every((name) => Number(name.slice(0, 10)) > 1760000074));
            for (const name of pending)
              copyFileSync(join(migrations, name), join(cutoverServeMigrations, name));
            const upgraded = spawnSync(
              "pocketbase",
              [
                "migrate",
                "up",
                "--dir=" + cutoverDir,
                "--migrationsDir=" + cutoverServeMigrations,
                "--hooksDir=" + emptyHooks,
              ],
              { cwd: root, encoding: "utf8", timeout: 30000 },
            );
            assert.equal(upgraded.status, 0, upgraded.stdout + upgraded.stderr);
            assert.deepEqual(plan(), ["native"], "subsequent releases require no migrations");
            const checked = new DatabaseSync(join(cutoverDir, "data.db"), { readOnly: true });
            try {
              assert.deepEqual(
                checked.prepare("SELECT * FROM paideuo_v2_cutover_authority").all(),
                before,
              );
              assert.deepEqual(
                checked
                  .prepare(
                    "SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND name LIKE 'pmv2_fence_%' ORDER BY name",
                  )
                  .all(),
                oldFences,
              );
              assert.equal(
                checked.prepare("SELECT count(*) AS n FROM paideuo_v2_native_authority").get().n,
                0,
              );
              assert.equal(
                checked.prepare("SELECT count(*) AS n FROM paideuo_v2_publication_selections").get()
                  .n,
                0,
              );
              assert.equal(
                checked.prepare("SELECT count(*) AS n FROM paideuo_v2_legacy_history").get().n,
                1,
              );
            } finally {
              checked.close();
            }
          }
          const cutoverServer = spawn(
            "pocketbase",
            [
              "serve",
              "--http=127.0.0.1:" + cutoverPort,
              "--dir=" + cutoverDir,
              "--migrationsDir=" + cutoverServeMigrations,
              "--hooksDir=" + hooks,
              "--automigrate=false",
            ],
            { cwd: root, stdio: ["ignore", "pipe", "pipe"], env },
          );
          let cutoverOutput = "";
          for (const stream of [cutoverServer.stdout, cutoverServer.stderr])
            stream.on("data", (data) => {
              cutoverOutput = (cutoverOutput + String(data)).slice(-10000);
            });
          try {
            let ready = false;
            for (let i = 0; i < 100; i++) {
              if (cutoverServer.exitCode !== null) break;
              try {
                if ((await fetch(cutoverBase + "/api/health")).ok) {
                  ready = true;
                  break;
                }
              } catch {}
              await sleep(150);
            }
            assert.ok(ready, "Cutover fixture failed: " + cutoverOutput);
            const http = async (method, path, input, token) => {
              const response = await fetch(cutoverBase + path, {
                method,
                headers: {
                  ...(input === undefined ? {} : { "Content-Type": "application/json" }),
                  ...(token ? { Authorization: token } : {}),
                },
                ...(input === undefined ? {} : { body: JSON.stringify(input) }),
              });
              return { status: response.status, data: await response.json() };
            };
            const auth = await http("POST", "/api/collections/paideuo_users/auth-with-password", {
              identity: "candidate@example.test",
              password: "PocketBase-test-password-2027!",
            });
            assert.equal(auth.status, 200, JSON.stringify(auth.data));
            const token = auth.data.token,
              v2 = "/api/paideuo/programs/" + id(2) + "/v2";
            const runtime = await http("GET", v2 + "/runtime", undefined, token);
            assert.equal(runtime.status, 200, JSON.stringify(runtime.data));
            assert.deepEqual(runtime.data, {
              programId: id(2),
              enabled: true,
              completedExecutionIds: [],
            });
            const published = await http("GET", v2 + "/published-executions", undefined, token);
            assert.equal(published.status, 200);
            assert.equal(published.data.items[0].executionId, id(12));
            assert.equal(published.data.executionEnabled, false);
            const workspace = await http("GET", v2 + "/published-workspace", undefined, token);
            assert.equal(workspace.status, 200, JSON.stringify(workspace.data));
            assert.equal(workspace.data.programId, id(2));
            const assignments = workspace.data.cycles.flatMap((c) => c.assignments);
            assert.deepEqual(
              assignments.map((a) => a.contributionIdentity).sort(),
              published.data.items
                .flatMap((item) => item.members.map((m) => m.contributionIdentity))
                .sort(),
            );
            assert.ok(
              workspace.data.cycles.some((c) => c.days.some((d) => d.date === "2026-12-01")),
            );
            const renamed = await http(
              "PATCH",
              "/api/paideuo/programs/" + id(2),
              { name: "Renamed migrated program" },
              token,
            );
            assert.equal(renamed.status, 200, JSON.stringify(renamed.data));
            assert.equal(
              (await http("GET", "/api/paideuo/programs/" + id(2), undefined, token)).data.name,
              "Renamed migrated program",
            );
            assert.equal(
              (await http("POST", "/api/paideuo/programs/" + id(2) + "/delete", undefined, token))
                .status,
              409,
            );
            assert.deepEqual(
              (await http("GET", v2 + "/published-executions", undefined, token)).data,
              published.data,
            );
            const day = "/api/paideuo/calendar?start=2026-12-01&end=2026-12-01";
            const beforeCalendar = await http("GET", day, undefined, token);
            assert.equal(beforeCalendar.status, 200, JSON.stringify(beforeCalendar.data));
            const beforeSessions = Array.isArray(beforeCalendar.data)
              ? beforeCalendar.data
              : beforeCalendar.data.sessions;
            const history = beforeSessions.find((s) => s.id === "v2-history:" + id(8));
            assert.equal(history.completion.actualDurationMin, 55);
            assert.equal(
              beforeSessions.find((s) => s.id === "v2-runtime:" + id(12)).status,
              "planned",
            );
            assert.equal(beforeSessions.length, 2);
            const compactDay = await http(
              "GET",
              "/api/paideuo/calendar/overview?start=2026-12-01&end=2026-12-01",
              undefined,
              token,
            );
            assert.equal(compactDay.status, 200, JSON.stringify(compactDay.data));
            assert.deepEqual(
              new Set(compactDay.data.sessions.map((s) => s.id)),
              new Set(beforeSessions.map((s) => s.id)),
            );
            assert.equal(
              compactDay.data.sessions.find((s) => s.id === history.id).actualDurationMin,
              55,
            );
            const migratedCycle = compactDay.data.cycles.find((c) => c.programId === id(2));
            assert.equal(migratedCycle.source, "migrated");
            assert.equal(migratedCycle.programName, "Renamed migrated program");
            assert.equal(migratedCycle.days.length, 1);
            const legacyDetail = await http(
              "GET",
              "/api/paideuo/calendar/sessions/" +
                encodeURIComponent(history.id) +
                "?date=2026-12-01",
              undefined,
              token,
            );
            assert.equal(legacyDetail.status, 200);
            assert.deepEqual(legacyDetail.data, history);
            const annual = await http(
              "GET",
              "/api/paideuo/annual-plan?year=2026&hours=true",
              undefined,
              token,
            );
            assert.equal(annual.status, 200, JSON.stringify(annual.data));
            assert.ok(!annual.data.programs.some((p) => p.id === id(2)));
            const lane = annual.data.v2Programs.find((p) => p.id === id(2));
            assert.equal(lane.name, "Renamed migrated program");
            assert.equal(lane.start, workspace.data.anchor.startLocalDate);
            assert.equal(lane.end, workspace.data.anchor.endLocalDate);
            assert.equal(lane.cycles[0].phaseName, "Block");
            assert.equal(lane.cycles[0].executionCount, 1);
            const context = await http(
              "GET",
              "/api/paideuo/v2/training-context?date=2026-12-01",
              undefined,
              token,
            );
            assert.equal(context.status, 200, JSON.stringify(context.data));
            assert.equal(context.data.unactivated, false);
            assert.deepEqual(
              context.data.workouts.map((w) => w.sessionId),
              ["v2-runtime:" + id(12)],
            );
            assert.equal(context.data.workouts[0].day, 2);
            assert.equal(context.data.workouts[0].dayCount, 7);
            const item = published.data.items[0],
              seal = published.data.seals[0];
            const startedAt = Date.parse("2026-12-01T12:00:00Z"),
              stoppedAt = startedAt + 600000;
            const result = {
              kind: "v2_workout_member_result",
              components: [],
              completion: {
                completedDate: "2026-12-01",
                notes: "Migrated workout",
                sessionRpe: 7,
                aerobicMeasurements: [],
                timing: { startedAt, stoppedAt, activeDurationMs: 600000, sections: [] },
              },
            };
            const attempt = {
              schemaVersion: 2,
              kind: "v2_completion_attempt",
              programId: id(2),
              executionId: item.executionId,
              logicalKey: item.logicalKey,
              executionRevision: item.revision,
              attemptId: "migrated-actual-1",
              operationId: "complete:migrated-actual-1",
              state: "finished",
              snapshotHash: seal.snapshotHash,
              finishedAt: new Date(stoppedAt).toISOString(),
              elapsedMs: 600000,
              componentResults: item.members.map((m) => ({
                componentKey: m.componentKey,
                contributionIdentity: m.contributionIdentity,
                result,
                resultHash: createHash("sha256").update(domain.serialize(result)).digest("hex"),
              })),
            };
            const complete = v2 + "/executions/" + item.executionId + "/completion";
            const accepted = await http("POST", complete, attempt, token);
            assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
            const replay = await http("POST", complete, attempt, token);
            assert.equal(replay.status, 200, JSON.stringify(replay.data));
            assert.equal(replay.data.receiptId, accepted.data.receiptId);
            const afterCalendar = await http("GET", day, undefined, token);
            assert.equal(afterCalendar.status, 200, JSON.stringify(afterCalendar.data));
            const afterSessions = Array.isArray(afterCalendar.data)
              ? afterCalendar.data
              : afterCalendar.data.sessions;
            assert.equal(afterSessions.length, 2);
            assert.deepEqual(
              afterSessions.find((s) => s.id === history.id),
              history,
            );
            const actual = afterSessions.find((s) => s.id === "v2-runtime:" + id(12));
            assert.equal(actual.status, "completed");
            assert.equal(actual.completion.actualDurationMin, 10);
            assert.equal(actual.completion.notes, "Migrated workout");
            const report = await http(
              "GET",
              "/api/paideuo/v1/metrics?view=block&program=" + id(2) + "&block=" + id(3),
              undefined,
              token,
            );
            assert.equal(report.status, 200, JSON.stringify(report.data));
            assert.equal(report.data.blockId, id(3));
            assert.equal(report.data.periods[0].id, id(4));
            assert.equal(report.data.window.start, workspace.data.anchor.startLocalDate);
            const legacyReviewPath = "/api/paideuo/programs/" + id(2) + "/weekly-reviews/" + id(4);
            const legacyReview = await http("GET", legacyReviewPath, undefined, token);
            assert.equal(legacyReview.status, 200, JSON.stringify(legacyReview.data));
            assert.equal(legacyReview.data.weekId, id(4));
            assert.deepEqual(legacyReview.data.total.compliance, report.data.periods[0].compliance);
            assert.deepEqual(
              legacyReview.data.total.normalization,
              report.data.periods[0].normalization,
            );

            const denied = await http(
              "PATCH",
              "/api/paideuo/calendar/sessions/" + id(12) + "/execution",
              { action: "skip", revision: "old-client" },
              token,
            );
            assert.equal(denied.status, 409, JSON.stringify(denied.data));
            assert.match(denied.data.message, /V1 workout writes are disabled/);
            assert.equal(
              (await http("GET", v2 + "/completion-rehearsal/plan", undefined, token)).status,
              403,
            );
            for (const path of [
              v2 + "/devices/declared",
              v2 + "/device-sync/preflight",
              "/api/paideuo/v2/devices/account-inventory",
            ])
              assert.equal((await http("GET", path, undefined, token)).status, 403);
            assert.equal((await http("POST", v2 + "/devices/declare", {}, token)).status, 403);
            assert.equal(
              (await http("POST", v2 + "/receipt-parity/preview", {}, token)).status,
              403,
            );
          } finally {
            if (cutoverServer.exitCode === null) {
              cutoverServer.kill("SIGTERM");
              await Promise.race([
                new Promise((done) => cutoverServer.once("exit", done)),
                sleep(3000),
              ]);
              if (cutoverServer.exitCode === null) cutoverServer.kill("SIGKILL");
            }
          }
          assert.deepEqual(readFileSync(sourcePath), before);
          assert.deepEqual(readFileSync(candidatePath), candidateBefore);

          assert.throws(
            () =>
              inspectCandidateSemanticParity({ ...auditOpts, reviewedHistoryHash: "0".repeat(64) }),
            /history hash mismatch/,
          );
          assert.throws(
            () =>
              inspectCandidateSemanticParity({
                ...auditOpts,
                reviewedRetentionHash: "0".repeat(64),
              }),
            /retention evidence mismatch/,
          );
          // Reject a changed additive history seal at either audit gate. Verify
          // the downstream readback independently so an earlier retention
          // rejection cannot conceal a missing record-level check.
          const v2Tamper = new DatabaseSync(historyPath);
          let originalHistoryHash;
          try {
            originalHistoryHash = v2Tamper
              .prepare("SELECT payload_hash FROM paideuo_v2_legacy_history WHERE id=?")
              .get(id(8)).payload_hash;
            v2Tamper
              .prepare("UPDATE paideuo_v2_legacy_history SET payload_hash=? WHERE id=?")
              .run("0".repeat(64), id(8));
          } finally {
            v2Tamper.close();
          }
          assert.throws(
            () => verifyCandidateDraft(historyPath, payload),
            /Materialized legacy_history readback mismatch/,
          );
          assert.throws(
            () => inspectCandidateSemanticParity(auditOpts),
            /Reviewed retention evidence mismatch|Materialized legacy_history readback mismatch/,
          );
          const restoreHistory = new DatabaseSync(historyPath);
          try {
            restoreHistory
              .prepare("UPDATE paideuo_v2_legacy_history SET payload_hash=? WHERE id=?")
              .run(originalHistoryHash, id(8));
          } finally {
            restoreHistory.close();
          }
          const historyTamper = new DatabaseSync(historyPath);
          try {
            historyTamper
              .prepare("UPDATE paideuo_session_completions SET notes=? WHERE id=?")
              .run("Changed", id(9));
          } finally {
            historyTamper.close();
          }
          assert.throws(
            () => verifyCandidateDraft(historyPath, payload),
            /Historical source evidence hash mismatch/,
          );
          assert.throws(
            () => inspectCandidateSemanticParity(auditOpts),
            /retention evidence mismatch|standalone database required/,
          );
          delete payload.historyPublicationHash;
          delete payload.historyEvidence;
          assert.deepEqual(readFileSync(sourcePath), before);
          assert.deepEqual(readFileSync(candidatePath), candidateBefore);
          const sealTamper = new DatabaseSync(sealedPath);
          try {
            sealTamper
              .prepare(
                "UPDATE paideuo_v2_published_executions SET snapshot_hash=? WHERE reservation=?",
              )
              .run("0".repeat(64), id(12));
          } finally {
            sealTamper.close();
          }
          assert.throws(
            () => verifyCandidateDraft(sealedPath, payload),
            /Materialized published_executions readback mismatch/,
          );
        }
        const db = new DatabaseSync(join(outputDir, "data.db"), { readOnly: true });
        try {
          assert.equal(
            db.prepare("SELECT status FROM paideuo_scheduled_sessions WHERE id=?").get(id(8))
              .status,
            "completed",
          );
          if (restored) {
            assert.equal(
              db
                .prepare("SELECT count(*) AS n FROM _migrations WHERE file=?")
                .get("1760000001_prefix_collections.js").n,
              0,
            );
            assert.equal(
              db.prepare("SELECT count(*) AS n FROM _collections WHERE name='planner_users'").get()
                .n,
              0,
            );
            assert.equal(
              db
                .prepare("SELECT count(*) AS n FROM _migrations WHERE file=?")
                .get("1760000071_v2_legacy_occurrence_evidence.js").n,
              1,
            );
          }
          const archive = db
            .prepare(
              "SELECT id,legacy_session_id,payload FROM paideuo_v2_legacy_occurrence_evidence WHERE legacy_session_id=?",
            )
            .get(id(8));
          if (restored) {
            const claim = db
              .prepare("SELECT * FROM paideuo_v2_legacy_execution_identities WHERE id=?")
              .get(id(8));
            assert.equal(claim.id, id(8));
            assert.equal(claim.legacy_session, id(8));
            assert.equal(claim.archive, archive.id);
            assert.equal(claim.disposition, "completed");
            assert.deepEqual(JSON.parse(claim.payload).links, [
              { table: "paideuo_session_completions", field: "session", recordId: id(9) },
            ]);
            assert.equal(
              db.prepare("SELECT notes FROM paideuo_session_completions WHERE id=?").get(id(9))
                .notes,
              "Historical fixture",
            );
          }
          assert.equal(archive.legacy_session_id, id(8));
          assert.equal(
            JSON.parse(JSON.parse(archive.payload).source.row.prescription_snapshot).title,
            "Historical strength",
          );
          assert.equal(
            db.prepare("SELECT count(*) AS n FROM paideuo_v2_execution_reservations").get().n,
            0,
          );
        } finally {
          db.close();
        }
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
