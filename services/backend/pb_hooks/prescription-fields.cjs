const sessionFields = (workout) => ({
  title: workout.title,
  description: workout.description,
  session_type: workout.sessionType,
  optional: workout.optional === true,
  required_measurements: require(__hooks + "/session-measurements.cjs").parseSessionMeasurements(
    workout.requiredMeasurements,
  ),
  notes: workout.notes ?? "",
  planned_duration_min: workout.plannedDurationMin ?? 0,
  duration_specified: workout.plannedDurationMin != null,
  planned_duration_max: workout.plannedDurationMax ?? 0,
  duration_max_specified: workout.plannedDurationMax != null,
  planned_rpe_min: workout.plannedRpeMin ?? 0,
  planned_rpe_max: workout.plannedRpeMax ?? 0,
  planned_intensity: workout.plannedIntensity ?? "",
});

const componentFields = (component, index) => ({
  position: index + 1,
  routine: component.routine ?? null,
  key: component.key,
  name: component.name,
  exercise_id: component.exerciseId ?? null,
  instructions: component.instructions,
  duration_min: component.durationMin ?? 0,
  duration_specified: component.durationMin != null,
  duration_max: component.durationMax ?? 0,
  duration_max_specified: component.durationMax != null,
  classification: component.classification ?? null,
  optional: component.optional === true,
  targets: component.targets ?? null,
  sampling_protocol: component.samplingProtocol ?? null,
});

const presentComponent = (component) => ({
  ...(component.routine ? { routine: component.routine } : {}),
  key: component.key,
  name: component.name,
  ...(component.exercise_id ? { exerciseId: component.exercise_id } : {}),
  instructions: component.instructions,
  durationMin:
    component.duration_specified || component.duration_min > 0 ? component.duration_min : null,
  durationMax: component.duration_max_specified ? component.duration_max : null,
  classification: component.classification || null,
  optional: component.optional === true,
  targets: component.targets,
  ...(component.sampling_protocol ? { samplingProtocol: component.sampling_protocol } : {}),
});

const templateSnapshot = (record) => ({
  name: record.getString("name"),
  description: record.getString("description"),
  sessionType: record.getString("session_type"),
  ...(record.getBool("optional") ? { optional: true } : {}),
  requiredMeasurements: JSON.parse(record.getString("required_measurements") || "null") ?? [],
  plannedDurationMin: JSON.parse(record.getString("planned_duration_min") || "null"),
  plannedDurationMax: JSON.parse(record.getString("planned_duration_max") || "null"),
  plannedRpeMin: JSON.parse(record.getString("planned_rpe_min") || "null"),
  plannedRpeMax: JSON.parse(record.getString("planned_rpe_max") || "null"),
  plannedIntensity: record.getString("planned_intensity") || null,
  components: JSON.parse(record.getString("components") || "[]"),
});

// oxlint-disable-next-line import/no-commonjs
module.exports = { sessionFields, componentFields, presentComponent, templateSnapshot };
