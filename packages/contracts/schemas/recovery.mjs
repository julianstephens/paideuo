import {
  array,
  boolean,
  choice,
  date,
  dateRange,
  integer,
  nullable,
  number,
  object,
  operation,
  parameter,
  ref,
  text,
} from "./shared.mjs";

const rating = nullable({ ...integer, minimum: 1, maximum: 5 });
const nonnegative = nullable({ ...number, minimum: 0 });
const notes = { ...text, maxLength: 10000 };
const recovery = {
  sleepHours: nullable({ ...number, minimum: 0, maximum: 24 }),
  sleepQuality: rating,
  fatigue: rating,
  soreness: rating,
  readiness: rating,
  restingHeartRate: nullable({ ...integer, minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  notes,
};
const nutrition = {
  nutritionAdequacy: nullable(choice("adequate", "likely_insufficient", "unsure")),
  trainingFueling: nullable(choice("adequate", "inadequate", "not_applicable", "unsure")),
  calories: nonnegative,
  mealTiming: notes,
  skippedMeals: nullable({ ...integer, minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  morningWeightKg: nullable({ ...number, minimum: 0.01 }),
  hunger: rating,
  digestion: rating,
  energy: rating,
  trainingRecovery: rating,
  proteinGrams: nonnegative,
  nutritionNotes: notes,
};
const checkInFields = { ...recovery, ...nutrition };
const writeFields = (fields) =>
  object(
    Object.fromEntries(
      Object.entries(fields).map(([name, schema]) => [
        name,
        schema === notes ? nullable(schema) : schema,
      ]),
    ),
    [],
  );
const durationUnit = choice("hours", "minutes");
const nutritionView = choice("dashboard", "planner");
const tolerance = object({
  withinPercent: { ...number, minimum: 0 },
  warningPercent: { ...number, exclusiveMinimum: 0 },
});

const visibility = {
  group: choice("disabled", "hiddenCharts", "hiddenSummary"),
  key: text,
  keys: { ...array(text), minItems: 1 },
  enabled: boolean,
};

export const schemas = {
  RecoveryEntry: object({ date, ...recovery }, ["date"]),
  RecoveryWrite: writeFields(recovery),
  CheckInEntry: object({ date, ...checkInFields }),
  CheckInWrite: writeFields(checkInFields),
  CheckInPreferences: object({
    disabled: array(choice(...Object.keys(checkInFields))),
    hiddenCharts: array(text),
    hiddenSummary: array(text),
    durationUnit,
    planNutritionView: nutritionView,
    calendarMacroTolerance: tolerance,
  }),
  CalendarToleranceUpdate: object({
    group: choice("calendarMacroTolerance"),
    calendarMacroTolerance: tolerance,
  }),
  NutritionViewUpdate: object({
    group: choice("planNutritionView"),
    planNutritionView: nutritionView,
  }),
  DurationUnitUpdate: object({ group: choice("durationUnit"), durationUnit }),
  VisibilityUpdate: { anyOf: [ref("VisibilityKeyUpdate"), ref("VisibilityKeysUpdate")] },
  VisibilityKeyUpdate: object(visibility, ["enabled", "key"]),
  VisibilityKeysUpdate: object(visibility, ["enabled", "keys"]),
};

const tag = "Recovery";
const checkIns = "/api/paideuo/check-ins";
const legacy = "/api/paideuo/recovery";
const dated = { parameters: [parameter("date", date)], errors: [400] };
const range = { parameters: dateRange, errors: [400] };

export const paths = {
  [checkIns]: {
    get: operation(
      "listCheckIns",
      tag,
      "List daily check-ins for up to 56 inclusive dates",
      array(ref("CheckInEntry")),
      range,
    ),
  },
  [checkIns + "/{date}"]: {
    put: operation(
      "saveCheckIn",
      tag,
      "Merge supplied daily check-in fields",
      ref("CheckInEntry"),
      {
        ...dated,
        body: ref("CheckInWrite"),
        description:
          "Omitted and disabled fields preserve saved values. Null clears a supplied field.",
      },
    ),
    delete: operation("deleteCheckIn", tag, "Clear all check-in fields on a date", null, dated),
  },
  [legacy]: {
    get: operation(
      "listRecovery",
      tag,
      "List legacy recovery measurements for up to 56 inclusive dates",
      array(ref("RecoveryEntry")),
      range,
    ),
  },
  [legacy + "/{date}"]: {
    put: operation(
      "replaceRecovery",
      tag,
      "Replace legacy recovery measurements",
      ref("RecoveryEntry"),
      {
        ...dated,
        body: ref("RecoveryWrite"),
        description:
          "Omitted recovery fields are cleared. A response with no remaining check-in may also include blank nutrition fields.",
      },
    ),
    delete: operation(
      "deleteRecovery",
      tag,
      "Clear legacy recovery measurements on a date",
      null,
      dated,
    ),
  },
  "/api/paideuo/check-in-preferences": {
    get: operation(
      "getCheckInPreferences",
      tag,
      "Read check-in and metric display preferences",
      ref("CheckInPreferences"),
    ),
    put: operation(
      "updateCheckInPreferences",
      tag,
      "Change one preference group",
      ref("CheckInPreferences"),
      {
        body: {
          oneOf: [
            ref("VisibilityUpdate"),
            ref("DurationUnitUpdate"),
            ref("NutritionViewUpdate"),
            ref("CalendarToleranceUpdate"),
          ],
        },
        errors: [400],
        description:
          "Visibility changes default to the disabled group. The macro warning percentage must exceed the within-range percentage.",
      },
    ),
  },
};
