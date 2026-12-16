/* oxlint-disable import/no-commonjs */
const dates = require("./calendar-dates.js");
const { sourceMetadata } = require("./google-health-provider.js");

const day = 86400000;
const streams = {
  sleep: { type: "sleep", field: "sleep.interval.civil_end_time" },
  restingHeartRate: { type: "daily-resting-heart-rate", field: "daily_resting_heart_rate.date" },
  hrv: { type: "daily-heart-rate-variability", field: "daily_heart_rate_variability.date" },
  weightImport: { type: "weight", field: "weight.sample_time.physical_time" },
};

const instant = (value) =>
  typeof value === "string" &&
  /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
  Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : null;

const offsetSeconds = (value) => {
  if (typeof value !== "string" || !/^-?\d+(?:\.\d{1,9})?s$/.test(value)) return null;
  const seconds = Number(value.slice(0, -1));
  return Math.abs(seconds) < 86400 ? seconds : null;
};

const local = (iso, timezone) => new DateTime(iso).time().in(new Timezone(timezone));
const localDate = (iso, timezone) => local(iso, timezone).format("2006-01-02");
const civilDate = (date) => {
  if (!["year", "month", "day"].every((key) => Number.isInteger(date?.[key]))) return null;
  const label = [
    String(date.year).padStart(4, "0"),
    ...[date.month, date.day].map((n) => String(n).padStart(2, "0")),
  ].join("-");
  return dates.parse(label) ? label : null;
};
const withOffset = (iso, seconds, timezone) =>
  seconds === null
    ? localDate(iso, timezone)
    : dates.format(new Date(Date.parse(iso) + seconds * 1000));

const shiftDate = (date, days) => dates.format(new Date(dates.parse(date).getTime() + days * day));
const dateRange = (start, end) => {
  const first = dates.parse(start);
  const last = dates.parse(end);
  if (!first || !last || last < first || last - first >= 56 * day || end >= "9999-12-29") {
    throw new BadRequestError("Choose a valid range of up to 56 days.");
  }
  return { start, end };
};

const between = (field, start, end) =>
  field + ' >= "' + start + '" AND ' + field + ' < "' + end + '"';
const filterFor = (category, start, end) => {
  const { field } = streams[category];
  if (category === "weightImport") {
    // Include all UTC offsets, then match each weigh-in to its recorded local date.
    return between(field, shiftDate(start, -1) + "T00:00:00Z", shiftDate(end, 2) + "T00:00:00Z");
  }
  return between(field, start, shiftDate(end, 1));
};

const weightResource = (name, account) =>
  typeof name === "string" &&
  /^users\/[a-zA-Z0-9-]+\/dataTypes\/weight\/dataPoints\/[a-zA-Z0-9_-]{1,100}$/.test(name) &&
  (name.split("/")[1] === account || name.split("/")[1] === "me")
    ? "users/" + account + "/dataTypes/weight/dataPoints/" + name.split("/").at(-1)
    : null;

const stageTypes = new Set(["AWAKE", "LIGHT", "DEEP", "REM", "ASLEEP", "RESTLESS"]);
const asleep = new Set(["LIGHT", "DEEP", "REM", "ASLEEP"]);
const elapsedMinutes = (start, end) => (Date.parse(end) - Date.parse(start)) / 60000;

const sleepReading = (sleep, timezone) => {
  const interval = sleep?.interval;
  const startedAt = instant(interval?.startTime);
  const endedAt = instant(interval?.endTime);
  if (!startedAt || !endedAt || endedAt <= startedAt) return null;
  const startOffsetSeconds = offsetSeconds(interval.startUtcOffset);
  const offset = offsetSeconds(interval.endUtcOffset);
  const date = civilDate(interval.civilEndTime?.date) ?? withOffset(endedAt, offset, timezone);
  const stages = (Array.isArray(sleep.stages) ? sleep.stages : [])
    .flatMap((stage) => {
      const start = instant(stage?.startTime);
      const end = instant(stage?.endTime);
      return start &&
        end &&
        start >= startedAt &&
        end <= endedAt &&
        end > start &&
        stageTypes.has(stage.type)
        ? [{ type: stage.type, startedAt: start, endedAt: end }]
        : [];
    })
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const totals = {};
  let cursor = startedAt;
  let covered = 0;
  for (const stage of stages) {
    const start = stage.startedAt > cursor ? stage.startedAt : cursor;
    if (stage.endedAt <= start) continue;
    const duration = elapsedMinutes(start, stage.endedAt);
    totals[stage.type] = (totals[stage.type] ?? 0) + duration;
    covered += duration;
    cursor = stage.endedAt;
  }
  const intervalMinutes = elapsedMinutes(startedAt, endedAt);
  const summary = sleep.summary?.minutesAsleep;
  const reported = typeof summary === "string" && /^\d+$/.test(summary) ? Number(summary) : null;
  return {
    date,
    startedAt,
    measuredAt: endedAt,
    startOffsetSeconds,
    offsetSeconds: offset,
    value:
      reported !== null && reported <= intervalMinutes + 1
        ? reported
        : covered
          ? Object.entries(totals).reduce(
              (sum, [type, minutes]) => sum + (asleep.has(type) ? minutes : 0),
              0,
            )
          : null,
    intervalMinutes,
    stages,
    stageMinutes: totals,
    coverage:
      covered === 0 ? "interval_only" : covered < intervalMinutes - 0.001 ? "partial" : "complete",
    mainSleep: sleep.metadata?.mainSleep === true,
  };
};

const weightReading = (weight, timezone) => {
  const measuredAt = instant(weight?.sampleTime?.physicalTime);
  const grams = weight?.weightGrams;
  if (!measuredAt || !Number.isFinite(grams) || grams < 10 || grams > 1000000) return null;
  const offset = offsetSeconds(weight.sampleTime.utcOffset);
  return {
    measuredAt,
    offsetSeconds: offset,
    date: withOffset(measuredAt, offset, timezone),
    value: grams / 1000,
    coverage: "complete",
  };
};

const dailyReading = (category, point) => {
  const resting = category === "restingHeartRate";
  const metric = resting ? point.dailyRestingHeartRate : point.dailyHeartRateVariability;
  const date = civilDate(metric?.date);
  const bpm = metric?.beatsPerMinute;
  const value =
    resting && typeof bpm === "string" && /^\d+$/.test(bpm)
      ? Number(bpm)
      : metric?.averageHeartRateVariabilityMilliseconds;
  return date &&
    (resting ? Number.isSafeInteger(value) && value > 0 : Number.isFinite(value) && value >= 0)
    ? { date, value, coverage: "complete" }
    : null;
};

const normalize = (category, point, account, timezone) => {
  if (!point || typeof point !== "object") return null;
  const { type } = streams[category];
  const name = point.dataPointName ?? point.name;
  const parts = typeof name === "string" ? name.split("/") : [];
  const source = Object.fromEntries(
    Object.entries(sourceMetadata(point.dataSource)).map(([key, value]) => [
      key,
      value.slice(0, 200),
    ]),
  );
  const resourceName =
    category === "weightImport"
      ? weightResource(point.name, account)
      : parts.length === 6 &&
          parts[0] === "users" &&
          [account, "me"].includes(parts[1]) &&
          parts[2] === "dataTypes" &&
          parts[3] === type &&
          parts[4] === "dataPoints" &&
          parts[5] &&
          name.length <= 500
        ? "users/" + account + "/" + parts.slice(2).join("/")
        : null;
  const reading =
    category === "sleep"
      ? sleepReading(point.sleep, timezone)
      : category === "weightImport"
        ? weightReading(point.weight, timezone)
        : dailyReading(category, point);
  if (!reading || (!resourceName && (category === "weightImport" || category === "sleep")))
    return null;
  return {
    ...reading,
    category,
    source,
    resourceName:
      resourceName ?? "daily:" + reading.date + ":" + $security.sha256(JSON.stringify(source)),
    providerUpdatedAt: instant(point.sleep?.updateTime),
    timezone:
      reading.offsetSeconds == null || (category === "sleep" && reading.startOffsetSeconds === null)
        ? timezone
        : null,
  };
};

module.exports = {
  between,
  dateRange,
  filterFor,
  instant,
  local,
  localDate,
  normalize,
  shiftDate,
  streams,
  weightResource,
};
