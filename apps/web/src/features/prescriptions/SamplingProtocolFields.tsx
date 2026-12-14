import { NativeSelect } from "@chakra-ui/react";
import { FormField } from "../../components/ui";
import {
  samplingProtocolLabels,
  supportedCueMeasurements,
  type SamplingKind,
  type SamplingProtocol,
} from "./samplingProtocols";

export const SamplingProtocolFields = ({
  value,
  change,
  disabled,
  authorRequirements = false,
}: {
  value?: SamplingProtocol | null;
  change: (protocol: SamplingProtocol | null) => void;
  disabled?: boolean;
  authorRequirements?: boolean;
}) => (
  <>
    <FormField>
      Aerobic sampling protocol
      <NativeSelect.Root size="sm" disabled={disabled}>
        <NativeSelect.Field
          value={value?.kind ?? ""}
          onChange={(event) => {
            const kind = event.target.value as SamplingKind | "";
            change(kind ? { kind } : null);
          }}
        >
          <option value="">No sampling protocol</option>
          {Object.entries(samplingProtocolLabels).map(([kind, label]) => (
            <option key={kind} value={kind}>
              {label}
            </option>
          ))}
        </NativeSelect.Field>
        <NativeSelect.Indicator />
      </NativeSelect.Root>
    </FormField>
    {value?.kind === "walking" && (
      <FormField>
        Walking talk-test interval
        <NativeSelect.Root size="sm" disabled={disabled}>
          <NativeSelect.Field
            value={value.intervalMinutes ?? 10}
            onChange={(event) =>
              change({
                ...value,
                kind: "walking",
                intervalMinutes: event.target.value === "5" ? 5 : 10,
              })
            }
          >
            <option value="5">Every 5 minutes</option>
            <option value="10">Every 10 minutes</option>
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      </FormField>
    )}
    {authorRequirements &&
      value &&
      supportedCueMeasurements(value.kind).map((field) => (
        <label key={field}>
          <input
            type="checkbox"
            disabled={disabled}
            checked={value.requiredCueMeasurements?.includes(field) ?? false}
            onChange={(event) =>
              change({
                ...value,
                requiredCueMeasurements: event.target.checked
                  ? [...(value.requiredCueMeasurements ?? []), field]
                  : (value.requiredCueMeasurements ?? []).filter((item) => item !== field),
              })
            }
          />{" "}
          Require {field === "watts" ? "power" : "talk test"} at each applicable reached cue
        </label>
      ))}
  </>
);
