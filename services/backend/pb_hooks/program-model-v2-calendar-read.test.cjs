/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { projectResult } = require("./program-model-v2-calendar-read.cjs");

test("calendar selects sealed prescription and derives completion duration from one receipt", () => {
  const prescription = { title: "Mobility", components: [] };
  const publication = { members: [{ prescriptionSnapshot: prescription }] };
  assert.deepEqual(projectResult(publication), {
    prescription,
    status: "planned",
    completion: null,
    componentResults: [],
  });
  const attempt = {
    componentResults: [
      {
        result: {
          components: [],
          completion: {
            notes: "Done",
            sessionRpe: 7,
            timing: { activeDurationMs: 600000 },
          },
        },
      },
    ],
  };
  const projected = projectResult(publication, attempt);
  assert.equal(projected.status, "completed");
  assert.equal(projected.completion.actualDurationMin, 10);
  assert.equal(projected.completion.notes, "Done");
  assert.equal(projected.prescription, prescription);
  assert.throws(
    () => projectResult({ members: [...publication.members, ...publication.members] }),
    /single migrated member/,
  );
});
