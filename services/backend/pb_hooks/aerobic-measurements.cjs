/* oxlint-disable import/no-commonjs */
const protocolKinds = [
  "cycling_continuous",
  "cycling_endurance",
  "cycling_benchmark",
  "cycling_4x4",
  "walking",
  "walking_intervals",
  "run_walk",
];

const protocolSchema = {
  type: ["object", "null"],
  properties: {
    kind: { enum: protocolKinds },
    intervalMinutes: { enum: [5, 10], description: "For walking only. Defaults to 10." },
    requiredCueMeasurements: {
      type: "array",
      items: { enum: ["watts", "talk"] },
      uniqueItems: true,
    },
  },
  required: ["kind"],
  additionalProperties: false,
};

const invalidProtocol = () => {
  throw new BadRequestError("Choose a valid aerobic sampling protocol.");
};

const protocol = (value, invalid = invalidProtocol) => {
  if (value == null) return null;
  if (
    typeof value !== "object" ||
    !protocolKinds.includes(value.kind) ||
    Object.keys(value).some(
      (key) => key !== "kind" && key !== "intervalMinutes" && key !== "requiredCueMeasurements",
    ) ||
    (value.intervalMinutes !== undefined &&
      (value.kind !== "walking" || ![5, 10].includes(value.intervalMinutes)))
  )
    return invalid();
  const fields = value.requiredCueMeasurements ?? [];
  const supported =
    value.kind === "run_walk"
      ? []
      : value.kind === "cycling_4x4"
        ? ["watts"]
        : value.kind.startsWith("cycling_")
          ? ["watts", "talk"]
          : ["talk"];
  if (
    !Array.isArray(fields) ||
    new Set(fields).size !== fields.length ||
    !fields.every((field) => supported.includes(field))
  )
    return invalid();
  return {
    kind: value.kind,
    ...(value.kind === "walking" ? { intervalMinutes: value.intervalMinutes ?? 10 } : {}),
    ...(fields.length ? { requiredCueMeasurements: [...fields].sort() } : {}),
  };
};

const numeric = (value, label, max, min = 0) => {
  if (value == null) return null;
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new BadRequestError(`Enter a valid ${label}.`);
  }
  return value;
};

const whole = (value, label, max, min = 0) => {
  if (!Number.isInteger(value)) throw new BadRequestError(`Enter a valid ${label}.`);
  return numeric(value, label, max, min);
};

const cyclingWorkDurations = (component) => {
  const targets = component?.targets;
  const work = (targets?.segments ?? []).filter(({ type }) => type === "work");
  return work.length
    ? work.slice(0, 4).map(({ duration_seconds }) => duration_seconds)
    : Array(Math.min(targets?.repetitions || 4, 4)).fill(targets?.work_seconds || 240);
};

const parseLogs = (logs, components, previous = []) => {
  if (!Array.isArray(logs) || logs.length > components.length) {
    throw new BadRequestError("Enter one measurement log per aerobic component.");
  }
  const eligible = new Map(
    components
      .filter(({ classification }) => classification === "aerobic")
      .map((component) => [component.key, component]),
  );
  return logs.map((log) => {
    const component = eligible.get(log?.componentKey);
    if (
      !eligible.delete(log?.componentKey) ||
      !Array.isArray(log.samples) ||
      log.samples.length > 360
    ) {
      throw new BadRequestError("Choose an aerobic component and enter up to 360 observations.");
    }
    const selected = protocol(log.protocol);
    if (!selected) throw new BadRequestError("Choose a measurement protocol.");
    const intervals = selected.kind === "cycling_4x4";
    const cycling = selected.kind.startsWith("cycling_");
    const walkingIntervals = selected.kind === "walking_intervals";
    const durations = intervals ? cyclingWorkDurations(component) : [];
    const prior = intervals
      ? previous.find(
          ({ componentKey, protocol }) =>
            componentKey === log.componentKey && protocol.kind === selected.kind,
        )
      : null;
    const priorSlots = new Set(prior?.samples.map(({ bout, minute }) => `${bout}:${minute}`));

    const slots = new Set();
    const representatives = new Set();
    const samples = log.samples
      .map((sample) => {
        if (!sample || typeof sample !== "object")
          throw new BadRequestError("Enter a valid observation.");
        const elapsedSeconds = whole(sample.elapsedSeconds, "elapsed time in seconds", 21600);
        const sectionStartedAt =
          sample.sectionStartedAt == null
            ? null
            : whole(sample.sectionStartedAt, "timer section start", 8640000000000000, 1);
        const cueSeconds =
          sample.cueSeconds == null ? null : whole(sample.cueSeconds, "cue time", 21600, 1);
        const bout =
          intervals || walkingIntervals || (selected.kind === "run_walk" && sample.bout != null)
            ? whole(sample.bout, "work bout", intervals ? 4 : 360, 1)
            : null;
        const minute =
          intervals && sample.minute != null ? whole(sample.minute, "interval minute", 4, 1) : null;
        if (intervals && !priorSlots.has(`${bout}:${minute}`)) {
          if (bout > durations.length) throw new BadRequestError("Choose a prescribed work bout.");
          if (minute != null && minute * 60 > durations[bout - 1]) {
            throw new BadRequestError("Choose a prescribed interval minute.");
          }
        }
        if (minute != null) {
          const slot = `${bout}:${minute}`;
          if (slots.has(slot))
            throw new BadRequestError("Enter one power sample per interval minute.");
          slots.add(slot);
        }
        const watts = cycling ? numeric(sample.watts, "power", 10000) : null;
        if (intervals && watts != null && minute == null) {
          throw new BadRequestError("Choose a work minute for interval power.");
        }
        const rpm = cycling ? numeric(sample.rpm, "cadence", 1000) : null;
        const resistance = cycling ? numeric(sample.resistance, "resistance", 10000) : null;
        if (intervals && (rpm != null || resistance != null)) {
          if (representatives.has(bout))
            throw new BadRequestError("Enter cadence and resistance once per interval.");
          representatives.add(bout);
        }
        const talk = sample.talk ?? null;
        if (talk !== null && !["POS", "EQ", "NEG"].includes(talk)) {
          throw new BadRequestError("Choose a valid speaking comfort score.");
        }
        if (walkingIntervals && !["work", "recovery"].includes(sample.phase)) {
          throw new BadRequestError("Choose work or recovery for the walking interval.");
        }
        return {
          ...(walkingIntervals ? { phase: sample.phase } : {}),
          elapsedSeconds,
          sectionStartedAt,
          cueSeconds,
          bout,
          minute,
          watts,
          rpm,
          resistance,
          talk,
        };
      })
      .sort((a, b) => a.elapsedSeconds - b.elapsedSeconds);
    const bike = log.benchmark?.bike?.trim?.();
    if (
      log.benchmark != null &&
      (selected.kind !== "cycling_benchmark" ||
        !bike ||
        bike.length > 200 ||
        log.benchmark.resistance == null ||
        log.benchmark.targetRpm == null)
    ) {
      throw new BadRequestError(
        "Enter a bike label, resistance, and target cadence for the benchmark.",
      );
    }
    return {
      componentKey: log.componentKey,
      protocol: selected,
      samples,
      consoleWatts: cycling ? numeric(log.consoleWatts, "console power", 10000) : null,
      consoleRpm: cycling ? numeric(log.consoleRpm, "console cadence", 1000) : null,
      benchmark:
        log.benchmark == null
          ? null
          : {
              bike,
              resistance: numeric(log.benchmark.resistance, "benchmark resistance", 10000),
              targetRpm: numeric(log.benchmark.targetRpm, "benchmark cadence", 1000, 1),
            },
      benchmarkSeconds:
        selected.kind === "cycling_benchmark" && log.benchmarkSeconds != null
          ? whole(log.benchmarkSeconds, "benchmark duration", 21600, 1)
          : null,
      benchmarkRpe:
        selected.kind === "cycling_benchmark"
          ? numeric(log.benchmarkRpe, "benchmark RPE", 10, 1)
          : null,
    };
  });
};

module.exports = { protocol, protocolSchema, parseLogs, cyclingWorkDurations };
