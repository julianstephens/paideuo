import { Button, Flex, Grid, Heading, NativeSelect, Stack, Text } from "@chakra-ui/react";
import { useMutation } from "@tanstack/react-query";
import { ClientResponseError } from "pocketbase";
import { useState } from "react";
import { FormField, Notice } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { errorMessage } from "./programs";
import {
  choiceFor,
  commandFor,
  dayChanges,
  dayOptions,
  inspectRelativeDayPreview,
  labelFor,
} from "./relativeDayModel";
import type {
  DayChoice,
  DayClassification,
  RelativeDayCommand,
  RelativeDayPreview,
} from "./relativeDayModel";

const pageSize = 12;
export const RelativeDayEditor = ({
  programId,
  cycleKey,
  durationDays,
  initialDays,
  hierarchyEditable,
  onConfirmed,
}: {
  programId: string;
  cycleKey: string;
  durationDays: number;
  initialDays: DayClassification[];
  hierarchyEditable: boolean;
  onConfirmed: () => Promise<unknown>;
}) => {
  const [choices, setChoices] = useState<Record<number, DayChoice>>(() =>
    Object.fromEntries(initialDays.map((d) => [d.dayIndex, choiceFor(d)])),
  );
  const [page, setPage] = useState(0);
  const [review, setReview] = useState<{ preview: RelativeDayPreview; operationId: string }>();
  const [uncertain, setUncertain] = useState(false),
    [finished, setFinished] = useState(false);
  const command = commandFor(cycleKey, durationDays, choices);
  const changedCount = dayChanges(initialDays, command.days).length;
  const url = `/api/paideuo/programs/${encodeURIComponent(programId)}/v2/relative-days`;
  const preview = useMutation({
    retry: false,
    mutationFn: async (input: RelativeDayCommand) =>
      inspectRelativeDayPreview(
        await apiRequest<unknown>(url + "/preview", "POST", input),
        programId,
        durationDays,
        input,
        initialDays,
      ),
    onSuccess: (p) => {
      setReview({ preview: p, operationId: "relative-days:" + crypto.randomUUID() });
      setUncertain(false);
    },
  });
  const confirm = useMutation({
    retry: false,
    mutationFn: async (input: NonNullable<typeof review>) => {
      const p = input.preview;
      const result = inspectRelativeDayPreview(
        await apiRequest<unknown>(url + "/confirm", "POST", {
          ...p.command,
          previewHash: p.previewHash,
          operationId: input.operationId,
        }),
        programId,
        durationDays,
        p.command,
        initialDays,
      );
      if (result.previewHash !== p.previewHash)
        throw Error("The confirmation did not match the reviewed day pattern.");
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
  const start = page * pageSize + 1,
    end = Math.min(durationDays, start + pageSize - 1);
  return (
    <Stack gap="3" borderTopWidth="1px" pt="3">
      <Heading as="h4" size="sm">
        Relative-day pattern
      </Heading>
      <Text fontSize="sm" color="fg.muted">
        Define the day types once for every repeat of {cycleKey}. Protected rest prevents training
        placement; unspecified leaves the day unclassified.
      </Text>
      {hierarchyEditable && (
        <Notice>
          Add containing cycles first if needed. Saving the first day pattern locks initial
          hierarchy creation.
        </Notice>
      )}
      <Text fontSize="sm" color="fg.muted">
        {command.days.length} of {durationDays} classified ·{" "}
        {command.days.filter((d) => d.protectedRest).length} protected rest · {changedCount} changed
      </Text>
      <Grid
        templateColumns={{
          base: "minmax(0, 1fr)",
          sm: "repeat(2, minmax(0, 1fr))",
          lg: "repeat(3, minmax(0, 1fr))",
        }}
        gap="3"
      >
        {Array.from({ length: end - start + 1 }, (_, i) => i + start).map((day) => (
          <FormField key={day}>
            Day {day}
            <NativeSelect.Root disabled={busy || !!review}>
              <NativeSelect.Field
                value={choices[day] ?? "unspecified"}
                onChange={(e) =>
                  setChoices((prev) => ({ ...prev, [day]: e.target.value as DayChoice }))
                }
              >
                {dayOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </NativeSelect.Field>
              <NativeSelect.Indicator />
            </NativeSelect.Root>
          </FormField>
        ))}
      </Grid>
      {durationDays > pageSize && (
        <Flex gap="2" align="center" wrap="wrap">
          <Button
            size="sm"
            variant="outline"
            disabled={page === 0}
            onClick={() => setPage((p) => p - 1)}
          >
            Previous days
          </Button>
          <Text fontSize="sm">
            Days {start}–{end} of {durationDays}
          </Text>
          <Button
            size="sm"
            variant="outline"
            disabled={end === durationDays}
            onClick={() => setPage((p) => p + 1)}
          >
            Next days
          </Button>
        </Flex>
      )}
      {!review && (
        <Button
          alignSelf="start"
          size="sm"
          disabled={!changedCount || busy}
          loading={preview.isPending}
          onClick={() => preview.mutate(command)}
        >
          Preview day changes
        </Button>
      )}
      {preview.isError && (
        <Notice role="alert">
          {errorMessage(preview.error, "Unable to preview day changes.")}
        </Notice>
      )}
      {review && (
        <Stack gap="2" borderWidth="1px" borderRadius="md" p="3">
          <Heading as="h5" size="sm">
            Review day changes
          </Heading>
          <Text fontSize="sm">
            {review.preview.changes.length} pattern changes · {review.preview.instanceCount} repeats
            · {review.preview.affectedOccurrences} affected dates
          </Text>
          <Stack
            maxH="15rem"
            overflowY="auto"
            tabIndex={0}
            gap="2"
            aria-label="Reviewed day changes"
          >
            {review.preview.changes.map((c) => (
              <Stack key={c.dayIndex} gap="0">
                <Text fontSize="sm">
                  Day {c.dayIndex}: {labelFor(c.before)} → {labelFor(c.after)}
                </Text>
                <Text fontSize="xs" color="fg.muted">
                  {c.firstDate}
                  {c.firstDate !== c.lastDate ? " – " + c.lastDate : ""}
                </Text>
              </Stack>
            ))}
          </Stack>
          <Notice>No sessions will be created, changed or published.</Notice>
          {confirm.isError && (
            <Notice role="alert">
              {uncertain
                ? "The outcome is unknown. Retry the same confirmation to avoid duplicate edits."
                : errorMessage(confirm.error, "Unable to confirm the day pattern.")}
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
              {uncertain ? "Retry confirmation" : "Confirm day pattern"}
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
