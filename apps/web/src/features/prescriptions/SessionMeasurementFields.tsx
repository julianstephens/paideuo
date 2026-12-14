import { Stack, Heading, Text } from "@chakra-ui/react";

type Field = "duration" | "rpe";
export const SessionMeasurementFields = ({
  value = [],
  change,
  disabled,
}: {
  value?: Field[];
  change: (value: Field[]) => void;
  disabled: boolean;
}) => (
  <Stack gap="2">
    <Heading size="sm">Required session measurements</Heading>
    <Text fontSize="sm" color="fg.muted">
      Missing selected outcomes appear in Planning overview after completion.
    </Text>
    {(["duration", "rpe"] as const).map((field) => (
      <label key={field}>
        <input
          type="checkbox"
          disabled={disabled}
          checked={value.includes(field)}
          onChange={(event) =>
            change(
              event.target.checked
                ? [...value, field].sort()
                : value.filter((item) => item !== field),
            )
          }
        />{" "}
        {field === "duration" ? "Actual duration" : "Session RPE"}
      </label>
    ))}
  </Stack>
);
