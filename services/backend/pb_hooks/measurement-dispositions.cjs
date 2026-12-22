const parseUnavailable = (values, snapshot, completion, results) => {
  if (!Array.isArray(values) || values.length > 2000)
    throw new BadRequestError("Enter valid unavailable measurements.");
  const { evaluateCompleteness, measurementKey } = require(
    typeof __hooks === "undefined"
      ? "./measurement-completeness.cjs"
      : __hooks + "/measurement-completeness.cjs",
  );
  const eligible = new Set(
    evaluateCompleteness({
      prescription: snapshot,
      status: "completed",
      completion,
      componentResults: results ?? [],
    }).outcomes.map((outcome) => measurementKey(outcome.measurement)),
  );
  const seen = new Set();
  return values.map((value) => {
    const measurement = value?.measurement;
    const scope = measurement?.scope;
    const key = measurement ? measurementKey(measurement) : "";
    const valid =
      eligible.has(key) &&
      (scope !== "session" ||
        (!Object.hasOwn(measurement, "componentKey") && !Object.hasOwn(measurement, "cueKey"))) &&
      (scope !== "component" || !Object.hasOwn(measurement, "cueKey"));
    if (
      !valid ||
      snapshot.optional ||
      snapshot.rest ||
      snapshot.sessionType === "rest" ||
      seen.has(key) ||
      typeof value.reason !== "string" ||
      !value.reason.trim() ||
      value.reason.length > 1000
    ) {
      throw new BadRequestError(
        "Choose a unique required measurement and explain why it is unavailable.",
      );
    }
    seen.add(key);
    return {
      measurement: {
        scope,
        ...(scope !== "session" ? { componentKey: measurement.componentKey } : {}),
        ...(scope === "cue" ? { cueKey: measurement.cueKey } : {}),
        field: measurement.field,
      },
      reason: value.reason.trim(),
    };
  });
};
// oxlint-disable-next-line import/no-commonjs
module.exports = { parseUnavailable };
