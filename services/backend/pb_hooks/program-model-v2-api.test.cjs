/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Route and implementation guards prevent the draft endpoint from accidentally
// becoming a second calendar publishing path before #127 is implemented.
const hook = fs.readFileSync(path.join(__dirname, "program-model-v2.cjs"), "utf8");
const routes = fs.readFileSync(path.join(__dirname, "program-model-v2.pb.js"), "utf8");
test("V2 API requires authentication and an owned program", () => {
  const routeBlocks = routes.split(/\brouterAdd\(/).slice(1);
  assert.ok(routeBlocks.length > 0);
  for (const block of routeBlocks) {
    assert.match(block, /\$apis\.requireAuth\("paideuo_users"\)/, block.trim());
  }
  assert.match(hook, /owner = \{:owner\}/);
  assert.match(hook, /model\.programKey !== programId/);
  assert.match(hook, /validateModelGraph\(model\)/);
});
test("Runtime route requires athlete authentication", () => {
  const block = routes
    .split(/\brouterAdd\(/)
    .slice(1)
    .find((value) => value.includes('"/api/paideuo/programs/{programId}/v2/runtime"'));
  assert.ok(block?.trimStart().startsWith('"GET"'));
  assert.match(block, /\$apis\.requireAuth\("paideuo_users"\)/);
});
test("Completion rehearsal routes require athlete authentication individually", () => {
  const routeBlocks = routes.split(/\brouterAdd\(/).slice(1);
  for (const [method, suffix, handler] of [
    ["GET", "/plan", "plan"],
    ["POST", "/executions/{executionId}", "submitRehearsal"],
    ["POST", "/receipt-parity", "compareRehearsal"],
  ]) {
    const endpoint = "/api/paideuo/programs/{programId}/v2/completion-rehearsal" + suffix;
    const block = routeBlocks.filter((value) => value.includes('"' + endpoint + '"'));
    assert.equal(block.length, 1, endpoint);
    assert.ok(block[0].trimStart().startsWith('"' + method + '"'), endpoint);
    assert.ok(block[0].includes("." + handler + "(event)"), endpoint);
    assert.match(block[0], /\$apis\.requireAuth\("paideuo_users"\)/, endpoint);
  }
});
test("V2 draft creation is an atomic, idempotent first revision", () => {
  assert.match(hook, /runInTransaction\(\(tx\) =>/);
  assert.match(hook, /request_hash/);
  assert.match(hook, /replayed: true/);
  assert.match(hook, /new ApiError\(409/);
  assert.match(hook, /state: "draft"/);
});
test("V2 endpoints cannot write calendar or historical training evidence", () => {
  assert.doesNotMatch(
    hook,
    /tx\.save\([^)]*scheduled_sessions|createScheduledSession|prescription_snapshot.*completed/,
  );
  assert.doesNotMatch(hook, /paideuo_schedule_revision_receipts|paideuo_session_completions/);
});

test("native activation routes require athlete authentication individually", () => {
  const blocks = routes.split(/\brouterAdd\(/).slice(1);
  for (const [method, action] of [
    ["GET", "preview"],
    ["POST", "confirm"],
  ]) {
    const block = blocks.find((value) =>
      value.includes('"/api/paideuo/programs/{programId}/v2/activation/' + action + '"'),
    );
    assert.ok(block?.trimStart().startsWith('"' + method + '"'));
    assert.match(block, /\$apis\.requireAuth\("paideuo_users"\)/);
    assert.ok(block.includes("." + action + "(event)"));
  }
});

test("native creation route requires athlete authentication", () => {
  const block = routes
    .split(/\brouterAdd\(/)
    .slice(1)
    .find((value) => value.includes('"/api/paideuo/v2/programs"'));
  assert.ok(
    block && block.includes('"POST"') && block.includes('$apis.requireAuth("paideuo_users")'),
  );
});

test("cycle hierarchy routes require authenticated preview and confirmation", () => {
  for (const action of ["preview", "confirm"]) {
    const block = routes
      .split(/\brouterAdd\(/)
      .slice(1)
      .find((v) =>
        v.includes('"/api/paideuo/programs/{programId}/v2/cycle-structure/' + action + '"'),
      );
    assert.ok(block?.trimStart().startsWith('"POST"'));
    assert.match(block, /\$apis\.requireAuth\("paideuo_users"\)/);
  }
});

test("relative-day preview and confirmation require athlete authentication", () => {
  for (const action of ["preview", "confirm"]) {
    const block = routes
      .split(/\brouterAdd\(/)
      .slice(1)
      .find((v) =>
        v.includes('"/api/paideuo/programs/{programId}/v2/relative-days/' + action + '"'),
      );
    assert.ok(block?.trimStart().startsWith('"POST"'));
    assert.match(block, /\$apis\.requireAuth\("paideuo_users"\)/);
  }
});

test("draft workout preview and confirm require athlete authentication", () => {
  for (const action of ["preview", "confirm"]) {
    const block = routes
      .split(/\brouterAdd\(/)
      .slice(1)
      .find((v) => v.includes('"/api/paideuo/programs/{programId}/v2/workouts/' + action + '"'));
    assert.ok(block?.trimStart().startsWith('"POST"'));
    assert.match(block, /\$apis\.requireAuth\("paideuo_users"\)/);
  }
});

test("track authoring requires athlete authentication", () => {
  for (const action of ["preview", "confirm"]) {
    const block = routes
      .split(/\brouterAdd\(/)
      .slice(1)
      .find((v) => v.includes('"/api/paideuo/programs/{programId}/v2/tracks/' + action + '"'));
    assert.ok(block?.trimStart().startsWith('"POST"'));
    assert.match(block, /\$apis\.requireAuth\("paideuo_users"\)/);
  }
});

test("phase-authoring routes individually require athlete authentication", () => {
  for (const [method, endpoint] of [
    ["POST", "/api/paideuo/v2/programs/details"],
    ["GET", "/api/paideuo/programs/{programId}/v2/phase-plan"],
    ["POST", "/api/paideuo/programs/{programId}/v2/phase-schedule/preview"],
    ["POST", "/api/paideuo/programs/{programId}/v2/phase-publication/confirm"],
    ...["mesocycles", "phase-pattern"].flatMap((name) =>
      ["preview", "confirm"].map((action) => [
        "POST",
        "/api/paideuo/programs/{programId}/v2/" + name + "/" + action,
      ]),
    ),
  ]) {
    const matching = routes
      .split(/\brouterAdd\(/)
      .slice(1)
      .filter((v) => v.includes('"' + endpoint + '"'));
    assert.equal(matching.length, 1, endpoint);
    assert.ok(matching[0].trimStart().startsWith('"' + method + '"'), endpoint);
    assert.match(matching[0], /\$apis\.requireAuth\("paideuo_users"\)/, endpoint);
  }
});
