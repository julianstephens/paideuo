import assert from "node:assert/strict";
import test from "node:test";
import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";
import planning from "../services/backend/pb_hooks/program-model-v2-athlete-planning.cjs";
import projection from "../services/backend/pb_hooks/program-model-v2-projection.cjs";
import consumer from "../services/backend/pb_hooks/program-model-v2-consumer-contract.cjs";
import {
  blocks,
  historyBlocks,
  buildModel,
  sessionSnapshot,
  mobilitySnapshot,
} from "./seed-program.mjs";

const exerciseId = "abcdefghijklmno";
const entity = (key, prescription) => ({
  key,
  version: 1,
  contentHash: "a".repeat(64),
  payload: { prescription },
});
const library = {
  exerciseId,
  recovery: entity("recovery"),
  prescriptions: Object.fromEntries(
    Object.entries({
      technique: sessionSnapshot(0, false, false, exerciseId),
      "technique-recovery": sessionSnapshot(0, true, true, exerciseId),
      strength: sessionSnapshot(1, false, false, exerciseId),
      "strength-recovery": sessionSnapshot(1, true, true, exerciseId),
      mobility: mobilitySnapshot,
    }).map(([key, snapshot]) => [key, entity(key, snapshot)]),
  ),
};

for (const [name, plan, variable, lengths] of [
  ["current", blocks, true, [9, 7, 6, 6, 6, 6, 7, 9]],
  ["historical", historyBlocks, false, [7, 7, 7, 7, 7, 7, 7, 7]],
]) {
  test(`${name} seed is a canonical, fully placed V2 authoring graph`, () => {
    const model = buildModel(
      "program12345678",
      plan,
      "America/New_York",
      library,
      entity("goal"),
      variable,
    );
    domain.validateModelGraph(model);
    planning.validate(model);
    assert.deepEqual(
      model.cycles.filter((c) => c.kind === "micro").map((c) => c.durationDays),
      lengths,
    );
    assert.equal(model.relativeDays.length, 56);
    assert.equal(model.contributions.length, 0);
    assert.equal(model.planning.trainingTracks.length, 4);
    assert.equal(model.planning.trackPhaseBindings.length, 8);
    assert.equal(model.planning.goalBindings.length, 2);
    assert.equal(model.planning.dayPolicies.length, 56);
    assert.equal(model.planning.placements.length, 32);
    assert.equal(model.planning.prescriptionLinks.length, 24);
    for (const d of model.relativeDays.filter((d) => d.kind === "rest")) {
      assert.equal(d.protectedRest, true);
      const policy = model.planning.dayPolicies.find(
        (p) => p.cycleKey === d.cycleKey && p.dayIndex === d.dayIndex,
      );
      assert.equal(policy.maxDurationMinutes, 0);
      assert.equal(policy.recoveryProtocol.key, "recovery");
    }
    for (const link of model.planning.prescriptionLinks) {
      const { trainingPeriod, ...snapshot } = model.tracks
        .find((t) => t.key === link.trackKey)
        .prescriptionRules.find((r) => r.key === link.ruleKey).snapshot;
      assert.ok(["am", "pm"].includes(trainingPeriod));
      assert.deepEqual(snapshot, library.prescriptions[link.prescription.key].payload.prescription);
    }
    const program = {
      key: model.programKey,
      timezone: model.timezone,
      startLocalDate: "2026-12-07",
      endLocalDate: "2027-01-31",
    };
    const projected = projection.projectSchedule({ program, model });
    assert.deepEqual(projected.conflicts, []);
    assert.deepEqual(projected.unknown, []);
    assert.deepEqual(planning.assess(model, projected), []);
    assert.equal(projected.prescriptionContributions.length, 32);
    assert.equal(
      projected.prescriptionContributions.filter((c) => c.prescriptionSnapshot.optional).length,
      8,
    );
    assert.equal(
      projected.prescriptionContributions.filter(
        (c) => c.prescriptionSnapshot.trainingPeriod === "pm",
      ).length,
      8,
    );
    assert.ok(
      projected.prescriptionContributions.every(({ prescriptionSnapshot }) =>
        consumer.validProjection({
          prescription: prescriptionSnapshot,
          completion: null,
          componentResults: [],
        }),
      ),
    );
  });
}
