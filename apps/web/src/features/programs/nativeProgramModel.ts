export type NativeProgramFields = {
  name: string;
  objective: string;
  startLocalDate: string;
  timezone: string;
  microcycleDays: string;
  repeatCount: string;
};

export type NativeProgramInput = Omit<NativeProgramFields, "microcycleDays" | "repeatCount"> & {
  microcycleDays: number;
  repeatCount: number;
};
export type NativeProgramRequest = NativeProgramInput & { operationId: string };
export type FieldErrors = Partial<Record<keyof NativeProgramFields, string>>;
export type ScheduleAnchor = {
  programId: string;
  startLocalDate: string;
  endLocalDate: string;
  timezone: string;
  revision: number;
};

const date = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value + "T00:00:00Z")) &&
  new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;

const validTimezone = (zone: string) => {
  if (zone.length > 100 || !(zone === "UTC" || /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+$/.test(zone)))
    return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone }).format();
    return true;
  } catch {
    return false;
  }
};

export const validateNativeProgramDetails = (fields: NativeProgramFields) => {
  const errors: FieldErrors = {};
  const name = fields.name.trim(),
    objective = fields.objective.trim();
  if (!name || name.length > 100) errors.name = "Enter a name between 1 and 100 characters.";
  if (objective.length > 10000) errors.objective = "Use no more than 10,000 characters.";
  if (!date(fields.startLocalDate)) errors.startLocalDate = "Enter a valid calendar date.";
  if (!validTimezone(fields.timezone)) errors.timezone = "Enter a valid named IANA timezone.";
  return { errors, name, objective };
};

export const validateNativeProgram = (fields: NativeProgramFields) => {
  const { errors, name, objective } = validateNativeProgramDetails(fields);
  const microcycleDays = Number(fields.microcycleDays),
    repeatCount = Number(fields.repeatCount);
  if (!Number.isSafeInteger(microcycleDays) || microcycleDays < 1 || microcycleDays > 365)
    errors.microcycleDays = "Enter 1–365 whole days.";
  if (
    !Number.isSafeInteger(repeatCount) ||
    repeatCount < 1 ||
    repeatCount > 520 ||
    microcycleDays * repeatCount > 3650
  )
    errors.repeatCount = "Enter 1–520 repeats spanning at most 3650 days.";
  let endLocalDate: string | undefined;
  if (!errors.startLocalDate && !errors.microcycleDays && !errors.repeatCount) {
    const end = new Date(
      Date.parse(fields.startLocalDate + "T00:00:00Z") +
        (microcycleDays * repeatCount - 1) * 86400000,
    )
      .toISOString()
      .slice(0, 10);
    if (date(end)) endLocalDate = end;
    else errors.repeatCount = "The end date is outside the supported calendar.";
  }
  const input: NativeProgramInput | undefined = Object.keys(errors).length
    ? undefined
    : {
        name,
        objective,
        startLocalDate: fields.startLocalDate,
        timezone: fields.timezone,
        microcycleDays,
        repeatCount,
      };
  return { errors, input, endLocalDate };
};

export const nativeProgramRequest = (
  input: NativeProgramInput,
  prior: NativeProgramRequest | undefined,
  operationId: () => string,
): NativeProgramRequest => {
  if (
    prior &&
    (Object.keys(input) as (keyof NativeProgramInput)[]).every((key) => prior[key] === input[key])
  )
    return prior;
  return { ...input, operationId: operationId() };
};

const object = (value: unknown) => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Invalid native program response.");
  return value as Record<string, unknown>;
};
export const inspectAnchor = (value: unknown, programId: string): ScheduleAnchor => {
  const a = object(value);
  if (
    a.programId !== programId ||
    !date(a.startLocalDate) ||
    !date(a.endLocalDate) ||
    a.endLocalDate < a.startLocalDate ||
    typeof a.timezone !== "string" ||
    !validTimezone(a.timezone) ||
    typeof a.revision !== "number" ||
    !Number.isSafeInteger(a.revision) ||
    a.revision < 1
  )
    throw Error("Invalid program dates.");
  return {
    programId,
    startLocalDate: a.startLocalDate,
    endLocalDate: a.endLocalDate,
    timezone: a.timezone,
    revision: a.revision,
  };
};

export const inspectNativeCreation = (value: unknown, input: NativeProgramRequest) => {
  const v = object(value);
  if (
    typeof v.id !== "string" ||
    !v.id ||
    v.modelVersion !== 2 ||
    v.status !== "draft" ||
    v.microcycleDays !== input.microcycleDays ||
    v.repeatCount !== input.repeatCount ||
    typeof v.replayed !== "boolean"
  )
    throw Error("Invalid native creation response.");
  const anchor = inspectAnchor(v.anchor, v.id);
  const end = new Date(
    Date.parse(input.startLocalDate + "T00:00:00Z") +
      (input.microcycleDays * input.repeatCount - 1) * 86400000,
  )
    .toISOString()
    .slice(0, 10);
  if (
    anchor.revision !== 1 ||
    anchor.startLocalDate !== input.startLocalDate ||
    anchor.endLocalDate !== end ||
    anchor.timezone !== input.timezone
  )
    throw Error("Created program anchor does not match the requested horizon.");
  return { id: v.id, anchor };
};
