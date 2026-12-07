export const text = { type: "string" };
export const boolean = { type: "boolean" };
export const number = { type: "number" };
export const integer = { type: "integer", format: "int64" };
export const date = { ...text, format: "date" };
export const timestamp = { ...integer, description: "Unix milliseconds." };
export const choice = (...values) => ({
  type: typeof values[0] === "number" ? "integer" : "string",
  enum: values,
});
export const array = (items) => ({ type: "array", items });
export const object = (properties, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  ...(required.length && { required }),
});
export const ref = (name) => ({ $ref: "#/components/schemas/" + name });
export const nullable = (schema) =>
  schema.type && !schema.enum
    ? { ...schema, type: [schema.type, "null"] }
    : { anyOf: [schema, { type: "null" }] };
export const parameter = (name, schema, location = "path", required = true) => ({
  name,
  in: location,
  required,
  schema,
});
export const idParameter = parameter("id", text);
export const dateRange = [parameter("start", date, "query"), parameter("end", date, "query")];
export const json = (schema) => ({ "application/json": { schema } });
export const noStore = {
  "Cache-Control": {
    schema: { type: "string", const: "no-store" },
    description: "Response must not be cached.",
  },
};
export const operation = (operationId, tag, summary, response, options = {}) => ({
  operationId,
  tags: [tag],
  summary,
  ...(options.description && { description: options.description }),
  ...(options.parameters && { parameters: options.parameters }),
  ...(options.security && { security: options.security }),
  ...(options.body && { requestBody: { required: true, content: json(options.body) } }),
  responses: {
    [response ? "200" : "204"]: {
      description: response ? "Success." : "Success without a response body.",
      ...(response && { content: json(response) }),
      ...(options.headers && { headers: options.headers }),
    },
    401: { $ref: "#/components/responses/Unauthorized" },
    ...Object.fromEntries(
      (options.errors ?? []).map((status) => [
        status,
        { $ref: "#/components/responses/" + status },
      ]),
    ),
  },
});
