import { Box, Flex, Input, NativeSelect, Stack, Text, Textarea } from "@chakra-ui/react";
import { useQuery } from "@tanstack/react-query";
import { Disclosure, FormField } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { PhaseAdvancedTargets } from "./PhaseAdvancedTargets";
import { SamplingProtocolFields } from "../prescriptions/SamplingProtocolFields";
import type { PhaseComponent, PhaseComponentTargets } from "./PhasePatternEditor";

type Exercise = { id: string; name: string; isLoaded: boolean; instructions: string };
const measurements = [
  "duration",
  "sets",
  "reps",
  "load",
  "rpe",
  "aerobicWatts",
  "aerobicTalk",
] as const;
const numberValue = (value: string) => (value === "" ? undefined : Number(value));
export const PhaseComponentFields = ({
  component: c,
  programId,
  locked,
  onChange,
}: {
  component: PhaseComponent;
  programId: string;
  locked: boolean;
  onChange: (patch: Partial<PhaseComponent>) => void;
}) => {
  const library = useQuery({
    queryKey: ["phase-component-exercises", programId],
    queryFn: () => apiRequest<Exercise[]>("/api/paideuo/exercises", "GET"),
    retry: false,
    staleTime: 0,
  });
  const options = library.data ?? [];
  const exercise = options.find((e) => e.id === c.exerciseId);
  const unloaded = exercise?.isLoaded === false;
  const t = c.targets ?? {};
  const patchTargets = (patch: Partial<PhaseComponentTargets>) =>
    onChange({ targets: { ...t, ...patch } });
  const id = (key: string) => c.key + "-" + key;
  const input = (
    key: "sets" | "work_seconds" | "rest_seconds",
    label: string,
    min: number,
    max: number,
  ) => (
    <FormField htmlFor={id(key)}>
      {label}
      <Input
        id={id(key)}
        type="number"
        min={min}
        max={max}
        step={1}
        value={t[key] ?? ""}
        disabled={locked}
        onChange={(e) => patchTargets({ [key]: numberValue(e.target.value) })}
      />
    </FormField>
  );
  const strengthFields = (
    <Stack gap="3">
      <Flex gap="2">
        <Box flex="1" minW="0">
          {input("sets", "Sets", 1, 1000)}
        </Box>
        <Box flex="1" minW="0">
          <FormField htmlFor={id("reps")}>
            Reps
            <Input
              id={id("reps")}
              maxLength={100}
              placeholder="e.g. 8–10"
              value={t.reps ?? ""}
              disabled={locked}
              onChange={(e) => patchTargets({ reps: e.target.value || undefined })}
            />
          </FormField>
        </Box>
      </Flex>
      {(!unloaded || t.load !== undefined) && (
        <Flex gap="2">
          <Box flex="1" minW="0">
            <FormField htmlFor={id("load")}>
              Load
              <Input
                id={id("load")}
                type="number"
                min={0}
                max={10000}
                step="any"
                value={t.load?.value ?? ""}
                disabled={locked}
                onChange={(e) =>
                  patchTargets({
                    load:
                      e.target.value === ""
                        ? undefined
                        : { value: Number(e.target.value), unit: t.load?.unit ?? "kg" },
                  })
                }
              />
            </FormField>
          </Box>
          <Box w="24">
            <FormField htmlFor={id("unit")}>
              Unit
              <NativeSelect.Root disabled={locked || !t.load}>
                <NativeSelect.Field
                  id={id("unit")}
                  value={t.load?.unit ?? "kg"}
                  onChange={(e) => {
                    if (t.load)
                      patchTargets({ load: { ...t.load, unit: e.target.value as "kg" | "lb" } });
                  }}
                >
                  <option value="kg">kg</option>
                  <option value="lb">lb</option>
                </NativeSelect.Field>
                <NativeSelect.Indicator />
              </NativeSelect.Root>
            </FormField>
          </Box>
        </Flex>
      )}
      {unloaded && (t.load || t.requiredMeasurements?.includes("load")) && (
        <Text role="alert" color="fg.error" fontSize="xs">
          Remove load targets and required load measurement for this unloaded exercise.
        </Text>
      )}
    </Stack>
  );
  return (
    <Stack gap="3" borderTopWidth="1px" pt="3">
      <FormField htmlFor={id("exercise")}>
        Library exercise
        <NativeSelect.Root disabled={locked || library.isPending || library.isError}>
          <NativeSelect.Field
            id={id("exercise")}
            value={c.exerciseId ?? ""}
            onChange={(e) => {
              const selected = options.find((item) => item.id === e.target.value);
              onChange(
                selected
                  ? {
                      exerciseId: selected.id,
                      title: selected.name.slice(0, 100),
                      instructions: selected.instructions ?? "",
                      classification: c.classification ?? "other",
                    }
                  : { exerciseId: undefined },
              );
            }}
          >
            <option value="">Freeform component</option>
            {c.exerciseId && !exercise && (
              <option value={c.exerciseId}>Existing exercise (not available)</option>
            )}
            {options.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      </FormField>
      {library.isError && (
        <Text role="alert" color="fg.muted" fontSize="xs">
          Exercise library unavailable. Existing details are retained; freeform components can still
          be edited.
        </Text>
      )}
      <FormField htmlFor={id("classification")}>
        Component type
        <NativeSelect.Root disabled={locked}>
          <NativeSelect.Field
            id={id("classification")}
            value={c.classification ?? "other"}
            onChange={(e) =>
              onChange({ classification: e.target.value as PhaseComponent["classification"] })
            }
          >
            {["other", "strength", "movement", "aerobic", "mobility"].map((v) => (
              <option key={v} value={v}>
                {v[0].toUpperCase() + v.slice(1)}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      </FormField>
      <FormField htmlFor={id("instructions")}>
        Instructions
        <Textarea
          id={id("instructions")}
          rows={3}
          maxLength={10000}
          value={c.instructions ?? ""}
          disabled={locked}
          onChange={(e) => onChange({ instructions: e.target.value })}
        />
      </FormField>
      <Text fontWeight="medium" fontSize="sm">
        Prescription targets
      </Text>
      {c.classification === "strength" ||
      t.sets !== undefined ||
      t.reps !== undefined ||
      t.load !== undefined ||
      t.requiredMeasurements?.some((m) => ["sets", "reps", "load"].includes(m)) ? (
        strengthFields
      ) : (
        <Disclosure label="Strength targets">{strengthFields}</Disclosure>
      )}
      <Flex gap="2">
        <Box flex="1" minW="0">
          {input("work_seconds", "Work (sec)", 1, 86400)}
        </Box>
        <Box flex="1" minW="0">
          {input("rest_seconds", "Rest (sec)", 0, 86400)}
        </Box>
      </Flex>
      {(c.classification === "movement" || t.climbing) && (
        <Stack gap="3">
          <Text fontWeight="medium">Climbing prescription</Text>
          {(
            [
              ["problemCount", "Problem target", 1, 1000],
              ["maxAttemptsPerProblem", "Attempt cap per problem", 1, 1000],
              ["maxTotalAttempts", "Total attempt cap", 1, 10000],
              ["restSeconds", "Rest between attempts (sec)", 0, 86400],
            ] as const
          ).map(([key, label, min, max]) => (
            <FormField key={key} htmlFor={id(key)}>
              {label}
              <Input
                id={id(key)}
                type="number"
                min={min}
                max={max}
                value={t.climbing?.[key] ?? ""}
                disabled={locked}
                onChange={(e) => {
                  const next = { ...t.climbing, [key]: numberValue(e.target.value) };
                  patchTargets({
                    climbing: Object.values(next).some((v) => v !== undefined) ? next : undefined,
                  });
                }}
              />
            </FormField>
          ))}
          <FormField htmlFor={id("selectionCriteria")}>
            Difficulty / selection criteria
            <Textarea
              id={id("selectionCriteria")}
              maxLength={2000}
              value={t.climbing?.selectionCriteria ?? ""}
              disabled={locked}
              onChange={(e) => {
                const next = { ...t.climbing, selectionCriteria: e.target.value || undefined };
                patchTargets({
                  climbing: Object.values(next).some((v) => v !== undefined) ? next : undefined,
                });
              }}
            />
          </FormField>
          <FormField htmlFor={id("stoppingConditions")}>
            Stop criterion
            <Textarea
              id={id("stoppingConditions")}
              key={id("stoppingConditions")}
              maxLength={15000}
              defaultValue={t.climbing?.stoppingConditions?.join("\n") ?? ""}
              disabled={locked}
              onChange={(e) => {
                const next = {
                  ...t.climbing,
                  stoppingConditions: e.target.value.trim()
                    ? e.target.value
                        .split("\n")
                        .map((v) => v.trim())
                        .filter(Boolean)
                    : undefined,
                };
                patchTargets({
                  climbing: Object.values(next).some((v) => v !== undefined) ? next : undefined,
                });
              }}
            />
          </FormField>
        </Stack>
      )}
      <PhaseAdvancedTargets component={c} locked={locked} patchTargets={patchTargets} />
      {(c.classification === "aerobic" || c.samplingProtocol) && (
        <Stack gap="2">
          <SamplingProtocolFields
            value={c.samplingProtocol}
            disabled={locked}
            authorRequirements
            change={(protocol) => onChange({ samplingProtocol: protocol ?? undefined })}
          />
          {c.classification !== "aerobic" && c.samplingProtocol && (
            <Text role="alert" fontSize="xs" color="fg.error">
              Choose aerobic classification or remove the sampling protocol.
            </Text>
          )}
        </Stack>
      )}
      <Stack gap="1">
        <Text fontSize="sm" fontWeight="medium">
          Required measurements
        </Text>
        <Flex gap="3" wrap="wrap">
          {measurements
            .filter((m) => m !== "load" || !unloaded || t.requiredMeasurements?.includes("load"))
            .filter(
              (m) =>
                !["aerobicWatts", "aerobicTalk"].includes(m) ||
                c.classification === "aerobic" ||
                t.requiredMeasurements?.includes(m),
            )
            .map((m) => (
              <label key={m}>
                <input
                  type="checkbox"
                  disabled={locked}
                  checked={t.requiredMeasurements?.includes(m) ?? false}
                  onChange={(e) =>
                    patchTargets({
                      requiredMeasurements: e.target.checked
                        ? [...(t.requiredMeasurements ?? []), m]
                        : (t.requiredMeasurements ?? []).filter((v) => v !== m),
                    })
                  }
                />{" "}
                <Text as="span" fontSize="sm">
                  {m === "rpe"
                    ? "RPE"
                    : m === "aerobicWatts"
                      ? "Cycling power"
                      : m === "aerobicTalk"
                        ? "Talk test"
                        : m}
                </Text>
              </label>
            ))}
        </Flex>
      </Stack>
      <label>
        <input
          type="checkbox"
          checked={c.optional ?? false}
          disabled={locked}
          onChange={(e) => onChange({ optional: e.target.checked })}
        />{" "}
        <Text as="span" fontSize="sm">
          Optional component
        </Text>
      </label>
    </Stack>
  );
};
