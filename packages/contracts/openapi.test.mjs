import { createConfig, lintFromString } from "@redocly/openapi-core";
import Ajv from "ajv/dist/2020.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import catalog from "../../services/backend/pb_hooks/nutrition-contracts.cjs";
import { openapi } from "./openapi.mjs";

test("the bundled API passes OpenAPI validation", async () => {
  const config = await createConfig({
    extends: ["minimal"],
    rules: { "no-unused-components": "error" },
  });
  const source = await readFile(new URL("./dist/openapi.json", import.meta.url), "utf8");
  const problems = await lintFromString({ source, config });
  assert.deepEqual(
    problems.map(({ ruleId, message, location }) => ({
      ruleId,
      message,
      pointer: location[0]?.pointer,
    })),
    [],
  );
});

test("published nutrition routes use the backend catalog's methods and schemas", () => {
  const methods = new Set();
  for (const name of catalog.publishedOperations) {
    const contract = catalog.restContract(name);
    const { path } = contract;
    const method = contract.method.toLowerCase();
    const service = path.replace("/v1/", "/v1/service/");
    for (const publishedPath of [path, service]) {
      const operation = openapi.paths[publishedPath][method];
      methods.add(method + " " + publishedPath);
      const request = operation.requestBody.content["application/json"].schema;
      const response = operation.responses[200].content["application/json"].schema;
      const dereference = (schema) =>
        schema.$ref ? openapi.components.schemas[schema.$ref.split("/").at(-1)] : schema;
      assert.deepEqual(
        dereference(request),
        path.endsWith("/predict-macros") && publishedPath === path
          ? { ...contract.inputSchema, additionalProperties: true }
          : contract.inputSchema,
      );
      assert.deepEqual(dereference(response), contract.outputSchema);
      assert.deepEqual(
        operation.security,
        publishedPath === service ? [{ nutritionServiceToken: [] }] : undefined,
      );
    }
  }
  assert.deepEqual(
    new Set(
      Object.entries(openapi.paths)
        .filter(([path]) => path.includes("/nutrition/") && !path.endsWith("/food-categories"))
        .flatMap(([path, operations]) =>
          Object.keys(operations).map((method) => method + " " + path),
        ),
    ),
    methods,
  );
});

test("PMv2 revision contract covers every command and exact successor release lifecycle", () => {
  const commandNames = openapi.components.schemas.V2RevisionCommand.oneOf.map(
    ({ $ref }) => openapi.components.schemas[$ref.split("/").at(-1)].properties.kind.enum[0],
  );
  assert.deepEqual(commandNames, [
    "move",
    "postpone",
    "skip",
    "insert",
    "replace-prescription",
    "edit-source",
    "resize-cycle",
    "compensate",
  ]);
  const base = "/api/paideuo/programs/{programId}/v2/revisions";
  assert.deepEqual(
    openapi.paths[base + "/commit-successor"].post.requestBody.content["application/json"].schema,
    { $ref: "#/components/schemas/V2SuccessorRevisionCommitRequest" },
  );
  assert.match(
    openapi.paths[base + "/commit-successor"].post.description,
    /exact previewed command set/i,
  );
  const downloadBase = "/api/paideuo/programs/{programId}/v2/download-authority";
  assert.ok(openapi.paths[downloadBase + "/download"].post);
  const release = openapi.components.schemas.V2DownloadReleaseRequest;
  assert.ok(release.properties.deviceKey);
  assert.ok(release.properties.downloadSequence);
  assert.equal(release.properties.deviceId, undefined);
  assert.ok(openapi.paths[downloadBase + "/release"].post);
});

test("nutrition layer writes preserve omitted values, null overrides and known zero", () => {
  const { inputSchema } = catalog.restContract("plans.upsert");
  const validate = new Ajv({ strict: false }).compile(inputSchema);
  const required = { operationId: "nutrition-layer-write", programId: "abcdefghijklmno" };
  for (const data of [{}, { macros: { protein: null } }, { macros: { protein: 0 } }]) {
    assert.ok(validate({ ...required, data }), JSON.stringify(validate.errors));
  }
  assert.equal(validate({ ...required, data: { macros: { protein: "0" } } }), false);
});

test("V2 revision transfer advertises old envelopes and optional configuration", () => {
  const endpoint =
    openapi.paths["/api/paideuo/programs/{programId}/v2/interchange/revision-transfer"];
  assert.ok(endpoint.get.responses[200]);
  assert.ok(endpoint.post.responses[200]);
  assert.ok(endpoint.post.responses[201]);
  const schemas = openapi.components.schemas;
  const document = schemas.V2RevisionTransferDocument;
  assert.equal(document.additionalProperties, false);
  assert.ok(!document.required.includes("configuration"));
  assert.deepEqual(schemas.V2TransferConfiguration.required, [
    "availability",
    "compositionBindings",
  ]);
  assert.equal(schemas.V2TransferCompositionBinding.properties.mode.enum.includes("attach"), true);
  assert.equal(schemas.V2RevisionTransferImportReceipt.properties.executionEnabled.const, false);
});

test("canonical draft transfer advertises an independent import and explicit private reference mappings", () => {
  const exportPath =
    openapi.paths["/api/paideuo/programs/{programId}/v2/interchange/canonical-draft"];
  const importPath = openapi.paths["/api/paideuo/v2/programs/import-canonical-draft"];
  assert.ok(exportPath.get.responses[200]);
  assert.ok(importPath.post.responses[200]);
  assert.ok(importPath.post.responses[201]);
  assert.ok(importPath.post.responses[413]);
  const schemas = openapi.components.schemas;
  const doc = schemas.V2CanonicalDraftTransferDocument;
  assert.equal(doc.additionalProperties, false);
  assert.deepEqual(doc.properties.schemaVersion.enum, [1]);
  assert.equal(schemas.V2CanonicalDraftGraph.properties.contributions.maxItems, 0);
  const request = schemas.V2CanonicalDraftImportRequest;
  assert.deepEqual(request.required, ["name", "operationId", "document", "mappings"]);
  assert.deepEqual(request.properties.mappings.required, [
    "exercises",
    "sessionPrescriptions",
    "trainingGoals",
    "recoveryProtocols",
  ]);
  assert.deepEqual(request.properties.mappings.properties.exercises.items.required, [
    "source",
    "target",
  ]);
  assert.deepEqual(schemas.V2CanonicalDraftImportReceipt.properties.publicationVersion.enum, [0]);
});

test("recovery log contracts pin versioned evidence and expose separate history and append routes", () => {
  const base = "/api/paideuo/calendar/recovery";
  const { get, post } = openapi.paths[base + "/logs"];
  assert.equal(
    get.responses[200].content["application/json"].schema.$ref,
    "#/components/schemas/RecoveryLogRange",
  );
  assert.equal(
    post.requestBody.content["application/json"].schema.$ref,
    "#/components/schemas/RecoveryLogWrite",
  );
  assert.equal(
    post.responses[200].content["application/json"].schema.$ref,
    "#/components/schemas/RecoveryLogSaveResponse",
  );
  assert.ok(post.responses[409]);
  assert.equal(
    openapi.paths[base + "/{occurrenceKey}/logs"].get.responses[200].content["application/json"]
      .schema.$ref,
    "#/components/schemas/RecoveryLogHistory",
  );
  assert.deepEqual(openapi.components.schemas.RecoveryLogWrite.required, [
    "schemaVersion",
    "occurrenceKey",
    "snapshotHash",
    "date",
    "expectedVersion",
    "operationId",
    "activities",
    "notes",
  ]);
  assert.deepEqual(openapi.components.schemas.RecoveryActivityLog.properties.status.enum, [
    "unresolved",
    "completed_as_prescribed",
    "modified",
    "skipped",
  ]);
});

test("training metrics publish the same component evidence schema as MCP", () => {
  assert.deepEqual(openapi.components.schemas.ComponentAdherence, catalog.componentAdherence);
  for (const path of [
    "/api/paideuo/metrics",
    "/api/paideuo/v1/metrics",
    "/api/paideuo/v1/service/metrics",
  ]) {
    assert.equal(
      openapi.paths[path].get.responses[200].content["application/json"].schema.$ref,
      "#/components/schemas/TrainingMetricsReport",
    );
  }
  const report = openapi.components.schemas.TrainingMetricsReport;
  assert.equal(
    report.properties.total.properties.componentAdherence.$ref,
    "#/components/schemas/ComponentAdherence",
  );
  assert.equal(
    report.properties.periods.items.properties.componentAdherence.$ref,
    "#/components/schemas/ComponentAdherence",
  );
});
