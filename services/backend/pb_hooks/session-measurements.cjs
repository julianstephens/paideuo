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
module.exports = { parseSessionMeasurements };
