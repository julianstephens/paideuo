import assert from "node:assert/strict";
import test from "node:test";
import { planningDecisions } from "./attention.ts";
const session = {
  id: "s",
  programId: null,
  status: "completed",
  scheduledDate: "2026-12-01",
  timezone: "UTC",
  prescription: {
    title: "Strength",
    sessionType: "strength",
    requiredMeasurements: ["rpe"],
    components: [],
  },
  completion: { completedDate: "2026-12-01", sessionRpe: null },
};
const derive = (s) =>
  planningDecisions({
    sessions: [s],
    programId: null,
    pendingRevisions: false,
    now: new Date("2026-12-13"),
  });
test("persisted projection wins over local evidence inference; old servers retain fallback", () => {
  assert.equal(derive(session).length, 1);
  assert.equal(
    derive({
      ...session,
      measurementCompleteness: {
        state: "complete",
        outcomes: [
          {
            measurement: { scope: "session", field: "rpe" },
            component: "Session",
            state: "recorded",
          },
        ],
        indeterminate: [],
        counts: { eligible: 1, recorded: 1, missing: 0, unavailable: 0, indeterminate: 0 },
      },
    }).length,
    0,
  );
});
