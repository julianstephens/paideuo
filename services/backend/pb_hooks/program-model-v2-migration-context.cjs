/* oxlint-disable import/no-commonjs */
// JSVM's migration VM does not necessarily provide the HTTP error constructors
// or timezone APIs exposed by the serving VM. Only a stopped, verified migration
// may use the explicitly pinned source timezone. Never use this in a route.
let expectedTimezone;
const timezoneDecision = (value) =>
  expectedTimezone === undefined ? undefined : value === expectedTimezone;
const run = (timezone, fn) => {
  const previous = expectedTimezone;
  const introduced = [];
  class MigrationBadRequest extends Error {}
  class MigrationNotFound extends Error {}
  class MigrationApiError extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  }
  try {
    expectedTimezone = timezone;
    for (const [name, implementation] of Object.entries({
      BadRequestError: MigrationBadRequest,
      NotFoundError: MigrationNotFound,
      ApiError: MigrationApiError,
    })) {
      if (typeof globalThis[name] === "undefined") {
        introduced.push({ name, existed: Object.hasOwn(globalThis, name) });
        globalThis[name] = implementation;
      }
    }
    return fn();
  } finally {
    expectedTimezone = previous;
    for (const { name, existed } of introduced) {
      if (existed) globalThis[name] = undefined;
      else delete globalThis[name];
    }
  }
};
module.exports = { run, timezoneDecision };
