const parseSessionMeasurements = (values = []) => {
  if (
    !Array.isArray(values) ||
    new Set(values).size !== values.length ||
    !values.every((value) => ["duration", "rpe"].includes(value))
  ) {
    throw new BadRequestError("Choose valid unique session measurement requirements.");
  }
  return [...values].sort();
};
// oxlint-disable-next-line import/no-commonjs
module.exports = { parseSessionMeasurements };
