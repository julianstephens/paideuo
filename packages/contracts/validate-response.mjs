import assert from "node:assert/strict";
import Ajv from "ajv/dist/2020.js";
import { openapi } from "./openapi.mjs";

const validator = new Ajv({ strict: false, validateFormats: false, multipleOfPrecision: 8 });
const contractId = "https://paideuo.invalid/contract";
validator.addSchema(openapi, contractId);

export const assertResponse = (path, method, status, body) => {
  const pathItem = openapi.paths[path]?.[method.toLowerCase()];
  const response = pathItem?.responses[status];
  assert.ok(response, `${method} ${path} does not document status ${status}`);
  const responsePointer =
    response.$ref ??
    `#/paths/${path.replaceAll("~", "~0").replaceAll("/", "~1")}/${method.toLowerCase()}/responses/${status}`;
  const declaredResponse = response.$ref
    ? openapi.components.responses[response.$ref.split("/").at(-1)]
    : response;
  if (!declaredResponse.content) {
    assert.equal(body, undefined);
    return;
  }

  const pointer = `${responsePointer}/content/application~1json/schema`;
  const validate = validator.getSchema(contractId + pointer);
  assert.ok(
    validate(body),
    `${method} ${path} ${status}: ${validator.errorsText(validate.errors)}`,
  );
};
