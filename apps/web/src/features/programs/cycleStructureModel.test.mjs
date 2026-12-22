import test from "node:test";
import assert from "node:assert/strict";
import { cycleStructureCommand, inspectCycleStructure } from "./cycleStructureModel.ts";
const command = { mesocycleKey: "capacity", macrocycleKey: "season" };
const preview = {
  programId: "p",
  previewHash: "a".repeat(64),
  durationDays: 18,
  microcycleCount: 2,
  command,
  cycles: [
    { key: "season", kind: "macro", durationDays: 18 },
    { key: "capacity", kind: "meso", durationDays: 18 },
    { key: "initial-microcycle", kind: "micro", durationDays: 9 },
  ],
};
test("cycle key validation rejects conflicts and allows optional macrocycle", () => {
  assert.deepEqual(cycleStructureCommand("capacity", "season", "initial-microcycle"), command);
  assert.deepEqual(cycleStructureCommand("capacity", "", "initial-microcycle"), {
    mesocycleKey: "capacity",
    macrocycleKey: null,
  });
  assert.equal(cycleStructureCommand("capacity", "capacity", "initial-microcycle"), undefined);
  assert.equal(cycleStructureCommand("initial-microcycle", "", "initial-microcycle"), undefined);
  assert.equal(cycleStructureCommand("bad key", "", "initial-microcycle"), undefined);
});
test("only a matching authoritative cycle hierarchy preview is accepted", () => {
  assert.deepEqual(inspectCycleStructure(preview, "p", command), preview);
  assert.throws(() => inspectCycleStructure(preview, "foreign", command));
  assert.throws(() => inspectCycleStructure({ ...preview, previewHash: "invalid" }, "p", command));
  assert.throws(() => inspectCycleStructure({ ...preview, microcycleCount: 3 }, "p", command));
  assert.throws(() =>
    inspectCycleStructure({ ...preview, cycles: preview.cycles.slice(1) }, "p", command),
  );
  assert.throws(() =>
    inspectCycleStructure(
      { ...preview, command: { ...command, mesocycleKey: "other" } },
      "p",
      command,
    ),
  );
});

test("mesocycle grouping preview verifies equal lengths, repeat count and exact command", () => {
  const grouped = cycleStructureCommand("capacity", "season", "initial-microcycle", 1, 2);
  assert.equal(grouped.microcyclesPerMesocycle, 1);
  assert.equal(cycleStructureCommand("capacity", "season", "initial-microcycle", 3, 2), undefined);
  const p = {
    ...preview,
    command: grouped,
    microcyclesPerMesocycle: 1,
    mesocycleCount: 2,
    cycles: preview.cycles.map((c) => (c.kind === "meso" ? { ...c, durationDays: 9 } : c)),
  };
  assert.deepEqual(inspectCycleStructure(p, "p", grouped, 2), p);
  assert.throws(() => inspectCycleStructure({ ...p, mesocycleCount: 1 }, "p", grouped, 2));
  assert.throws(() => inspectCycleStructure({ ...p, microcyclesPerMesocycle: 2 }, "p", grouped, 2));
  assert.throws(() => inspectCycleStructure(p, "p", grouped, 4));
  assert.throws(() => inspectCycleStructure({ ...p, cycles: preview.cycles }, "p", grouped, 2));
});
