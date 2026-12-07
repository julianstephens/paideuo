import { Button, Flex, Heading, Input, NativeSelect, Stack, Text } from "@chakra-ui/react";
import { useEffect, useId, useRef, useState } from "react";
import { Disclosure, FormField } from "../../components/ui";
import {
  hasMeasurement,
  intervalSettingsIndex,
  isCycling,
  sampleTime,
  talkLabels,
  type AerobicLog,
  type AerobicSample,
  type ObservationEntry,
  type TalkScore,
} from "./aerobicMeasurements";

const metrics = [
  { field: "watts", label: "Watts", max: 10000 },
  { field: "rpm", label: "RPM", max: 1000 },
  { field: "resistance", label: "Resistance", max: 10000 },
] as const;

type Errors = Partial<Record<keyof AerobicSample | "measurement", string>>;

export const observationLabel = ({
  elapsedSeconds,
  bout,
  minute,
  phase,
}: Pick<AerobicSample, "elapsedSeconds" | "bout" | "minute" | "phase">) =>
  [
    bout != null && `Interval ${bout}`,
    minute != null && `Minute ${minute}`,
    phase && (phase === "work" ? "Uphill work" : "Recovery"),
    sampleTime(elapsedSeconds),
  ]
    .filter(Boolean)
    .join(" · ");

const validNumber = (value: number, max: number, min = 0) =>
  Number.isFinite(value) && value >= min && value <= max;

const validate = (entry: ObservationEntry, log: AerobicLog, intervalMinutes: number[]): Errors => {
  const { sample, index } = entry;
  const { elapsedSeconds, bout, minute, phase, watts } = sample;
  const errors: Errors = {};
  const cyclingIntervals = log.protocol.kind === "cycling_4x4";
  const walkingIntervals = log.protocol.kind === "walking_intervals";
  const historical = index == null ? undefined : log.samples[index];
  const originalSlot = historical && historical.bout === bout && historical.minute === minute;
  const other = log.samples.filter((_, position) => position !== index);
  const sharesSettings = intervalSettingsIndex(log, entry) >= 0;
  const settingsOnly = sharesSettings && watts == null && sample.talk == null;
  if (!hasMeasurement(sample)) errors.measurement = "Enter a measurement to save this observation.";
  if (settingsOnly && index != null) {
    errors.watts = "Enter watts to keep this observation, or use Remove observation.";
  }
  if (!Number.isInteger(elapsedSeconds) || !validNumber(elapsedSeconds, 21600)) {
    errors.elapsedSeconds = "Enter 0 to 21600 whole seconds.";
  }
  if (cyclingIntervals || walkingIntervals || bout != null) {
    const max = cyclingIntervals ? intervalMinutes.length : 360;
    if (bout == null || !Number.isInteger(bout) || (!originalSlot && !validNumber(bout, max, 1))) {
      errors.bout =
        log.protocol.kind === "run_walk" ? "Enter a bout from 1 to 360." : "Choose an interval.";
    }
  }
  if (walkingIntervals && phase == null) errors.phase = "Choose work or recovery.";
  if (cyclingIntervals && !errors.bout) {
    if (watts != null && minute == null) errors.minute = "Choose a minute for interval watts.";
    if (minute != null && !settingsOnly) {
      if (!originalSlot && !validNumber(minute, intervalMinutes[(bout ?? 1) - 1], 1)) {
        errors.minute = "Choose a prescribed minute.";
      } else if (other.some((sample) => sample.bout === bout && sample.minute === minute)) {
        errors.minute = "This interval minute already has an observation. Edit it in Observations.";
      }
    }
  }
  for (const { field, label, max } of metrics) {
    const value = sample[field];
    if (value != null && !validNumber(value, max))
      errors[field] = `Enter ${label} from 0 to ${max}.`;
  }
  return errors;
};

const FieldError = ({ children, id }: { children: string; id: string }) => (
  <Text as="span" id={id} color="fg.error" fontSize="sm">
    {children}
  </Text>
);

const ObservationNumber = ({
  label,
  value,
  change,
  error,
  whole,
  placeholder,
}: {
  label: string;
  value?: number | null;
  change: (value: number | null) => void;
  error?: string;
  whole?: boolean;
  placeholder?: string;
}) => {
  const id = useId();
  return (
    <FormField>
      {label}
      <Input
        size="lg"
        minH="44px"
        fontSize="md"
        type="number"
        inputMode={whole ? "numeric" : "decimal"}
        step="any"
        value={value ?? ""}
        placeholder={placeholder}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? id : undefined}
        onChange={(event) => change(event.target.value === "" ? null : event.target.valueAsNumber)}
      />
      {error && <FieldError id={id}>{error}</FieldError>}
    </FormField>
  );
};

const ObservationSelect = ({
  label,
  value,
  change,
  error,
  children,
}: {
  label: string;
  value?: string | number | null;
  change: (value: string) => void;
  error?: string;
  children: React.ReactNode;
}) => {
  const id = useId();
  return (
    <FormField>
      {label}
      <NativeSelect.Root size="lg" invalid={Boolean(error)}>
        <NativeSelect.Field
          minH="44px"
          fontSize="md"
          value={value ?? ""}
          aria-describedby={error ? id : undefined}
          onChange={(event) => change(event.target.value)}
        >
          <option value="">Choose {label.toLowerCase()}</option>
          {children}
        </NativeSelect.Field>
        <NativeSelect.Indicator />
      </NativeSelect.Root>
      {error && <FieldError id={id}>{error}</FieldError>}
    </FormField>
  );
};

const numbersThrough = (max: number, current?: number | null) => {
  const values = Array.from({ length: max }, (_, index) => index + 1);
  if (current != null && !values.includes(current)) values.push(current);
  return values.map((value) => (
    <option key={value} value={value}>
      {value}
    </option>
  ));
};

export const AerobicObservationForm = ({
  entry,
  log,
  intervalMinutes,
  walkingBouts,
  change,
  save,
  close,
  remove,
}: {
  entry: ObservationEntry;
  log: AerobicLog;
  intervalMinutes: number[];
  walkingBouts: number;
  change: (sample: AerobicSample) => void;
  save: () => void;
  close: () => void;
  remove: () => void;
}) => {
  const [attempted, setAttempted] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const { sample, index } = entry;
  const update = (patch: Partial<AerobicSample>) => change({ ...sample, ...patch });
  const errors = attempted ? validate(entry, log, intervalMinutes) : {};
  const cycling = isCycling(log.protocol.kind);
  const cyclingIntervals = log.protocol.kind === "cycling_4x4";
  const walkingIntervals = log.protocol.kind === "walking_intervals";
  const savedSettings = log.samples[intervalSettingsIndex(log, entry)];
  const saveEntry = () => {
    if (Object.keys(validate(entry, log, intervalMinutes)).length) setAttempted(true);
    else save();
  };

  return (
    <Stack
      borderWidth="1px"
      borderRadius="md"
      p="3"
      gap="3"
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
          event.preventDefault();
          if (!event.repeat) saveEntry();
        }
      }}
    >
      <Heading as="h4" size="sm" ref={heading} tabIndex={-1}>
        {index == null ? "New observation" : "Edit observation"} · {observationLabel(sample)}
      </Heading>
      {cycling && (
        <Stack
          direction={{ base: "column", sm: "row" }}
          gap="3"
          align="start"
          css={{ "& > *": { flex: 1, minWidth: 0, width: "100%" } }}
        >
          {metrics.map(({ field, label }) => (
            <ObservationNumber
              key={field}
              label={cyclingIntervals && field !== "watts" ? `Interval ${label}` : label}
              value={sample[field]}
              placeholder={
                savedSettings?.[field] != null && field !== "watts"
                  ? String(savedSettings[field])
                  : undefined
              }
              error={errors[field]}
              change={(value) => update({ [field]: value })}
            />
          ))}
        </Stack>
      )}
      {cyclingIntervals && (
        <Text fontSize="sm" color="fg.muted">
          Watts are recorded per minute. RPM and resistance apply to the whole interval.
          {savedSettings &&
            " Leave them blank to keep the saved values, or enter a value to update it."}
        </Text>
      )}
      {!cyclingIntervals && (
        <Stack as="fieldset" gap="2">
          <Text as="legend" fontSize="sm">
            Speaking comfort
          </Text>
          <Flex gap="2" wrap="wrap">
            {Object.entries(talkLabels).map(([score, label]) => (
              <Button
                key={score}
                type="button"
                minH="44px"
                aria-label={label}
                aria-pressed={sample.talk === score}
                variant={sample.talk === score ? "solid" : "outline"}
                onClick={() =>
                  update({ talk: sample.talk === score ? null : (score as TalkScore) })
                }
              >
                {score === "POS" ? "Comfortable" : score === "EQ" ? "Uncertain" : "Uncomfortable"}
              </Button>
            ))}
          </Flex>
        </Stack>
      )}
      {(cyclingIntervals || walkingIntervals) && (
        <ObservationSelect
          label="Interval"
          value={sample.bout}
          error={errors.bout}
          change={(value) => {
            const bout = value ? Number(value) : null;
            update({
              bout,
              ...(cyclingIntervals && (sample.minute ?? 0) > (intervalMinutes[(bout ?? 0) - 1] ?? 0)
                ? { minute: null }
                : {}),
            });
          }}
        >
          {numbersThrough(cyclingIntervals ? intervalMinutes.length : walkingBouts, sample.bout)}
        </ObservationSelect>
      )}
      {cyclingIntervals && (
        <ObservationSelect
          label="Minute in interval"
          value={sample.minute}
          error={errors.minute}
          change={(value) => update({ minute: value ? Number(value) : null })}
        >
          {numbersThrough(intervalMinutes[(sample.bout ?? 0) - 1] ?? 0, sample.minute)}
        </ObservationSelect>
      )}
      {walkingIntervals && (
        <ObservationSelect
          label="Phase"
          value={sample.phase}
          error={errors.phase}
          change={(value) =>
            update({ phase: value === "work" || value === "recovery" ? value : undefined })
          }
        >
          <option value="work">Uphill work</option>
          <option value="recovery">Recovery</option>
        </ObservationSelect>
      )}
      {log.protocol.kind === "run_walk" && (
        <ObservationNumber
          label="Jogging bout (optional)"
          value={sample.bout}
          error={errors.bout}
          whole
          change={(bout) => update({ bout })}
        />
      )}
      <Disclosure label="Edit time">
        <ObservationNumber
          label="Elapsed seconds"
          value={sample.elapsedSeconds}
          error={errors.elapsedSeconds}
          whole
          change={(elapsedSeconds) => update({ elapsedSeconds: elapsedSeconds ?? 0 })}
        />
      </Disclosure>
      {attempted && Object.keys(errors).length > 0 && (
        <Text role="alert" color="fg.error" fontSize="sm">
          {errors.measurement ??
            errors.elapsedSeconds ??
            "Check the highlighted measurement or interval fields."}
        </Text>
      )}
      <Flex gap="2" wrap="wrap">
        <Button type="button" minH="44px" onClick={saveEntry}>
          Save observation
        </Button>
        <Button type="button" minH="44px" variant="outline" onClick={close}>
          Discard entry
        </Button>
      </Flex>
      {index != null &&
        (confirmRemove ? (
          <Stack role="group" aria-label="Confirm removal">
            <Text role="alert">Remove observation for {observationLabel(log.samples[index])}?</Text>
            <Flex gap="2" wrap="wrap">
              <Button type="button" minH="44px" colorPalette="red" onClick={remove}>
                Confirm removal
              </Button>
              <Button
                type="button"
                minH="44px"
                variant="outline"
                onClick={() => setConfirmRemove(false)}
              >
                Keep observation
              </Button>
            </Flex>
          </Stack>
        ) : (
          <Button
            type="button"
            variant="plain"
            minH="44px"
            alignSelf="start"
            color="fg.error"
            onClick={() => setConfirmRemove(true)}
          >
            Remove observation
          </Button>
        ))}
    </Stack>
  );
};
