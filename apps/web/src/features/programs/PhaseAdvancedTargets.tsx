import { Box, Button, Flex, Input, NativeSelect, Stack, Text } from "@chakra-ui/react";
import { FormField } from "../../components/ui";
import type { PhaseComponent, PhaseComponentTargets } from "./PhasePatternEditor";

type Segment = NonNullable<PhaseComponentTargets["segments"]>[number];
const num = (v: string) => (v === "" ? undefined : Number(v));

export const PhaseAdvancedTargets = ({
  component,
  locked,
  patchTargets,
}: {
  component: PhaseComponent;
  locked: boolean;
  patchTargets: (patch: Partial<PhaseComponentTargets>) => void;
}) => {
  const t = component.targets ?? {};
  const id = (name: string) => component.key + "-" + name;
  const segments = t.segments ?? [];
  const setSegments = (next: Segment[]) =>
    patchTargets({ segments: next.length ? next : undefined });
  const editSegment = (i: number, patch: Partial<Segment>) =>
    setSegments(segments.map((s, index) => (index === i ? { ...s, ...patch } : s)));
  const moveSegment = (i: number, delta: number) => {
    const next = [...segments];
    [next[i], next[i + delta]] = [next[i + delta], next[i]];
    setSegments(next);
  };
  const grade = (key: "min" | "max", value: string) => {
    const next = { ...t.grade, [key]: value || undefined };
    patchTargets({ grade: next.min || next.max ? next : undefined });
  };
  const rpe = (key: "min" | "max", value: string) => {
    const min = key === "min" ? num(value) : (t.intensity?.value ?? t.intensity?.min);
    const max = key === "max" ? num(value) : t.intensity?.max;
    patchTargets({
      intensity:
        min === undefined && max === undefined
          ? undefined
          : max === undefined
            ? { scale: "RPE", value: min }
            : { scale: "RPE", min, max },
    });
  };
  return (
    <Stack gap="3">
      <Flex gap="2">
        <Box flex="1" minW="0">
          <FormField htmlFor={id("rpe-min")}>
            RPE target / minimum
            <Input
              id={id("rpe-min")}
              type="number"
              min={1}
              max={10}
              step="any"
              disabled={locked}
              value={t.intensity?.value ?? t.intensity?.min ?? ""}
              onChange={(e) => rpe("min", e.target.value)}
            />
          </FormField>
        </Box>
        <Box flex="1" minW="0">
          <FormField htmlFor={id("rpe-max")}>
            RPE maximum
            <Input
              id={id("rpe-max")}
              type="number"
              min={1}
              max={10}
              step="any"
              disabled={locked}
              value={t.intensity?.max ?? ""}
              onChange={(e) => rpe("max", e.target.value)}
            />
          </FormField>
        </Box>
      </Flex>
      {(component.classification === "movement" || t.grade || t.angle_degrees !== undefined) && (
        <>
          <Flex gap="2">
            <Box flex="1" minW="0">
              <FormField htmlFor={id("grade-min")}>
                Minimum grade
                <Input
                  id={id("grade-min")}
                  maxLength={64}
                  disabled={locked}
                  value={t.grade?.min ?? ""}
                  onChange={(e) => grade("min", e.target.value)}
                />
              </FormField>
            </Box>
            <Box flex="1" minW="0">
              <FormField htmlFor={id("grade-max")}>
                Maximum grade
                <Input
                  id={id("grade-max")}
                  maxLength={64}
                  disabled={locked}
                  value={t.grade?.max ?? ""}
                  onChange={(e) => grade("max", e.target.value)}
                />
              </FormField>
            </Box>
          </Flex>
          <FormField htmlFor={id("angle")}>
            Wall angle (degrees)
            <Input
              id={id("angle")}
              type="number"
              min={0}
              max={180}
              step="any"
              disabled={locked}
              value={t.angle_degrees ?? ""}
              onChange={(e) => patchTargets({ angle_degrees: num(e.target.value) })}
            />
          </FormField>
        </>
      )}
      {(component.classification === "aerobic" ||
        t.repetitions !== undefined ||
        segments.length > 0) && (
        <Stack gap="2">
          <FormField htmlFor={id("repetitions")}>
            Interval repetitions
            <Input
              id={id("repetitions")}
              type="number"
              min={1}
              max={360}
              disabled={locked}
              value={t.repetitions ?? ""}
              onChange={(e) => patchTargets({ repetitions: num(e.target.value) })}
            />
          </FormField>
          <Text fontWeight="medium" fontSize="sm">
            Ordered interval segments
          </Text>
          <Text fontSize="xs" color="fg.muted">
            Use either repeated work/rest intervals or a complete ordered sequence. Segments are not
            repeated automatically.
          </Text>
          {segments.map((segment, i) => (
            <Stack key={i} borderWidth="1px" borderRadius="md" p="2" gap="2">
              <Flex gap="2" align="center">
                <Text fontSize="sm" flex="1">
                  Segment {i + 1}
                </Text>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={`Move segment ${i + 1} up`}
                  disabled={locked || i === 0}
                  onClick={() => moveSegment(i, -1)}
                >
                  ↑
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={`Move segment ${i + 1} down`}
                  disabled={locked || i === segments.length - 1}
                  onClick={() => moveSegment(i, 1)}
                >
                  ↓
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={`Remove segment ${i + 1}`}
                  disabled={locked}
                  onClick={() => setSegments(segments.filter((_, index) => index !== i))}
                >
                  Remove
                </Button>
              </Flex>
              <FormField htmlFor={id("segment-type-" + i)}>
                Segment type
                <NativeSelect.Root disabled={locked}>
                  <NativeSelect.Field
                    id={id("segment-type-" + i)}
                    aria-label={`Segment ${i + 1} type`}
                    value={segment.type}
                    onChange={(e) => editSegment(i, { type: e.target.value as Segment["type"] })}
                  >
                    <option value="warmup">Warm-up</option>
                    <option value="work">Work</option>
                    <option value="recovery">Recovery</option>
                    <option value="cooldown">Cool-down</option>
                  </NativeSelect.Field>
                  <NativeSelect.Indicator />
                </NativeSelect.Root>
              </FormField>
              <FormField htmlFor={id("segment-duration-" + i)}>
                Segment duration (sec)
                <Input
                  id={id("segment-duration-" + i)}
                  type="number"
                  min={1}
                  max={86400}
                  disabled={locked}
                  value={segment.duration_seconds || ""}
                  onChange={(e) => editSegment(i, { duration_seconds: Number(e.target.value) })}
                />
              </FormField>
              <FormField htmlFor={id("segment-modality-" + i)}>
                Modality
                <NativeSelect.Root disabled={locked}>
                  <NativeSelect.Field
                    id={id("segment-modality-" + i)}
                    value={segment.modality ?? ""}
                    onChange={(e) =>
                      editSegment(i, {
                        modality: (e.target.value || undefined) as Segment["modality"],
                      })
                    }
                  >
                    <option value="">Not specified</option>
                    <option value="running">Running</option>
                    <option value="walking">Walking</option>
                  </NativeSelect.Field>
                  <NativeSelect.Indicator />
                </NativeSelect.Root>
              </FormField>
            </Stack>
          ))}
          <Button
            alignSelf="start"
            variant="outline"
            size="sm"
            disabled={locked || segments.length >= 100}
            onClick={() => setSegments([...segments, { type: "work", duration_seconds: 60 }])}
          >
            + Add segment
          </Button>
        </Stack>
      )}
    </Stack>
  );
};
