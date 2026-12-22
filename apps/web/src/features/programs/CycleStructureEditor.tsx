import {
  Box,
  Button,
  Flex,
  Grid,
  Heading,
  Input,
  NativeSelect,
  Stack,
  Text,
} from "@chakra-ui/react";
import { useMutation } from "@tanstack/react-query";
import { ClientResponseError } from "pocketbase";
import { useState } from "react";
import { FormField, Notice } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { errorMessage } from "./programs";
import { cycleStructureCommand, inspectCycleStructure } from "./cycleStructureModel";
import type { CycleStructureCommand, CycleStructurePreview } from "./cycleStructureModel";

const kinds = { macro: "Macrocycle", meso: "Mesocycle", micro: "Microcycle" } as const;
export const CycleStructureEditor = ({
  programId,
  microcycleKey,
  repeatCount,
  onConfirmed,
}: {
  programId: string;
  microcycleKey: string;
  repeatCount?: number;
  onConfirmed: () => Promise<unknown>;
}) => {
  const [meso, setMeso] = useState(""),
    [macro, setMacro] = useState("");
  const [review, setReview] = useState<{ preview: CycleStructurePreview; operationId: string }>();
  const [uncertain, setUncertain] = useState(false),
    [finished, setFinished] = useState(false);
  const [groupSize, setGroupSize] = useState("");
  const per = groupSize ? Number(groupSize) : undefined;
  const command = cycleStructureCommand(meso, macro, microcycleKey, per, repeatCount);
  const divisors = repeatCount
    ? Array.from({ length: repeatCount }, (_, i) => i + 1).filter(
        (n) => repeatCount % n === 0 && n !== repeatCount,
      )
    : [];
  const url = `/api/paideuo/programs/${encodeURIComponent(programId)}/v2/cycle-structure`;
  const preview = useMutation({
    retry: false,
    mutationFn: async (input: CycleStructureCommand) =>
      inspectCycleStructure(
        await apiRequest<unknown>(url + "/preview", "POST", input),
        programId,
        input,
        repeatCount,
      ),
    onSuccess: (p) => {
      setReview({ preview: p, operationId: "hierarchy:" + crypto.randomUUID() });
      setUncertain(false);
    },
  });
  const confirm = useMutation({
    retry: false,
    mutationFn: async (input: NonNullable<typeof review>) => {
      const p = input.preview;
      const result = inspectCycleStructure(
        await apiRequest<unknown>(url + "/confirm", "POST", {
          ...p.command,
          previewHash: p.previewHash,
          operationId: input.operationId,
        }),
        programId,
        p.command,
        repeatCount,
      );
      if (result.previewHash !== p.previewHash)
        throw Error("The confirmation did not match the reviewed hierarchy.");
      return result;
    },
    onSuccess: async () => {
      setFinished(true);
      setUncertain(false);
      await onConfirmed();
    },
    onError: (error) =>
      setUncertain(
        !(
          error instanceof ClientResponseError &&
          error.status >= 400 &&
          error.status < 500 &&
          error.status !== 408 &&
          error.status !== 429
        ),
      ),
  });
  const busy = preview.isPending || confirm.isPending || finished;
  const clear = () => {
    setReview(undefined);
    setUncertain(false);
    preview.reset();
    confirm.reset();
  };
  return (
    <Stack gap="3" borderTopWidth="1px" pt="3">
      <Heading as="h4" size="sm">
        Add cycle hierarchy
      </Heading>
      <Text fontSize="sm" color="fg.muted">
        Group repeated microcycles into equal-length mesocycles and optionally a macrocycle. Dates
        and existing cycle identities stay unchanged.
      </Text>
      <Grid templateColumns={{ base: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" }} gap="3">
        <FormField>
          Mesocycle name
          <Input
            value={meso}
            maxLength={80}
            placeholder="capacity"
            disabled={busy || !!review}
            onChange={(e) => setMeso(e.target.value)}
          />
        </FormField>
        <FormField>
          Macrocycle name (optional)
          <Input
            value={macro}
            maxLength={80}
            placeholder="season"
            disabled={busy || !!review}
            onChange={(e) => setMacro(e.target.value)}
          />
        </FormField>
      </Grid>
      {repeatCount !== undefined && divisors.length > 0 && (
        <FormField>
          Microcycles per mesocycle
          <NativeSelect.Root disabled={busy || !!review}>
            <NativeSelect.Field value={groupSize} onChange={(e) => setGroupSize(e.target.value)}>
              <option value="">All {repeatCount} microcycles in one mesocycle</option>
              {divisors.map((n) => (
                <option key={n} value={String(n)}>
                  {n} per mesocycle · {repeatCount / n} mesocycles
                </option>
              ))}
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
        </FormField>
      )}
      <Text fontSize="xs" color="fg.muted">
        Use distinct short names with hyphens instead of spaces.
      </Text>
      {repeatCount !== undefined && (
        <Stack gap="1" aria-label="Proposed phase layout">
          {macro.trim() && (
            <Box bg="bg.muted" borderRadius="md" p="2">
              <Text fontSize="sm">
                {macro} · {repeatCount} cycles
              </Text>
            </Box>
          )}
          <Flex gap="1" wrap="wrap">
            {Array.from({ length: Math.min(8, repeatCount / (per ?? repeatCount)) }, (_, i) => (
              <Box
                key={i}
                bg="teal.subtle"
                borderWidth="1px"
                borderRadius="md"
                p="2"
                flex="1"
                minW="100px"
              >
                <Text fontSize="sm" fontWeight="medium">
                  {meso.trim() || "Mesocycle"} {i + 1}
                </Text>
                <Text fontSize="xs">
                  Cycles {i * (per ?? repeatCount) + 1}–{(i + 1) * (per ?? repeatCount)}
                </Text>
              </Box>
            ))}
            {repeatCount / (per ?? repeatCount) > 8 && (
              <Text fontSize="xs" alignSelf="center">
                + {repeatCount / (per ?? repeatCount) - 8} more
              </Text>
            )}
          </Flex>
        </Stack>
      )}
      {!review && (
        <Button
          alignSelf="start"
          size="sm"
          disabled={!command || busy}
          loading={preview.isPending}
          onClick={() => {
            if (command) preview.mutate(command);
          }}
        >
          Preview hierarchy
        </Button>
      )}
      {preview.isError && (
        <Notice role="alert">
          {errorMessage(preview.error, "Unable to preview the hierarchy.")}
        </Notice>
      )}
      {review && (
        <Stack gap="2" borderWidth="1px" borderRadius="md" p="3">
          <Heading as="h5" size="sm">
            Review hierarchy
          </Heading>
          <Text fontSize="sm">
            {review.preview.durationDays} days · {review.preview.microcycleCount} existing
            microcycles · {review.preview.mesocycleCount ?? 1} mesocycle instances
          </Text>
          {[...review.preview.cycles]
            .sort(
              (a, b) =>
                ["macro", "meso", "micro"].indexOf(a.kind) -
                ["macro", "meso", "micro"].indexOf(b.kind),
            )
            .map((c) => (
              <Text key={c.key} fontSize="sm">
                {kinds[c.kind]}: {c.key} · {c.durationDays} days
              </Text>
            ))}
          <Notice>Only cycle containment changes. No sessions will be created or published.</Notice>
          {confirm.isError && (
            <Notice role="alert">
              {uncertain
                ? "The outcome is unknown. Retry the same confirmation to avoid duplicate edits."
                : errorMessage(confirm.error, "Unable to confirm the hierarchy.")}
            </Notice>
          )}
          <Flex gap="2" wrap="wrap">
            <Button
              size="sm"
              colorPalette="teal"
              disabled={busy}
              loading={confirm.isPending}
              onClick={() => confirm.mutate(review)}
            >
              {uncertain ? "Retry confirmation" : "Confirm hierarchy"}
            </Button>
            <Button size="sm" variant="outline" disabled={busy || uncertain} onClick={clear}>
              Cancel preview
            </Button>
          </Flex>
        </Stack>
      )}
    </Stack>
  );
};
