import {
  Button,
  Flex,
  Heading,
  Input,
  NativeSelect,
  Stack,
  Text,
  Textarea,
} from "@chakra-ui/react";
import { useMutation } from "@tanstack/react-query";
import { ClientResponseError } from "pocketbase";
import { useState } from "react";
import { FormField, Notice } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { errorMessage } from "./programs";
import { inspectWorkoutPreview, normalizedWorkouts, sameWorkouts } from "./workoutAuthoringModel";
import type { DraftWorkout, WorkoutCommand, WorkoutPreview } from "./workoutAuthoringModel";

type WorkoutDay = { dayIndex: number; kind: "training" | "mixed"; workouts: DraftWorkout[] };
export const WorkoutPrescriptionEditor = ({
  programId,
  cycleKey,
  days,
  dayPatternEditable,
  onConfirmed,
}: {
  programId: string;
  cycleKey: string;
  days: WorkoutDay[];
  dayPatternEditable: boolean;
  onConfirmed: () => Promise<unknown>;
}) => {
  const [dayIndex, setDayIndex] = useState(days[0].dayIndex);
  const day = days.find((d) => d.dayIndex === dayIndex)!;
  const [list, setList] = useState<DraftWorkout[]>(day.workouts);
  const [selected, setSelected] = useState(day.workouts[0]?.key ?? "");
  const [review, setReview] = useState<{ preview: WorkoutPreview; operationId: string }>();
  const [finished, setFinished] = useState(false),
    [uncertain, setUncertain] = useState(false);
  const active = list.find((p) => p.key === selected),
    activeIndex = list.findIndex((p) => p.key === selected);
  const dirty = !sameWorkouts(list, day.workouts);
  let command: WorkoutCommand | undefined;
  try {
    const workouts = normalizedWorkouts(list);
    if (!sameWorkouts(workouts, day.workouts)) command = { cycleKey, dayIndex, workouts };
  } catch {
    /* Required fields must be completed before preview. */
  }
  const url = `/api/paideuo/programs/${encodeURIComponent(programId)}/v2/workouts`;
  const preview = useMutation({
    retry: false,
    mutationFn: async (input: WorkoutCommand) =>
      inspectWorkoutPreview(
        await apiRequest<unknown>(url + "/preview", "POST", input),
        programId,
        input,
        day.workouts,
      ),
    onSuccess: (p) => {
      setReview({ preview: p, operationId: "workouts:" + crypto.randomUUID() });
      setUncertain(false);
    },
  });
  const confirm = useMutation({
    retry: false,
    mutationFn: async (input: NonNullable<typeof review>) => {
      const p = input.preview;
      const confirmed = inspectWorkoutPreview(
        await apiRequest<unknown>(url + "/confirm", "POST", {
          ...p.command,
          previewHash: p.previewHash,
          operationId: input.operationId,
        }),
        programId,
        p.command,
        day.workouts,
      );
      if (confirmed.previewHash !== p.previewHash)
        throw Error("The confirmation did not match the reviewed workouts.");
      return confirmed;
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
  const busy = preview.isPending || confirm.isPending || finished,
    locked = busy || !!review;
  const reset = (d: WorkoutDay) => {
    setDayIndex(d.dayIndex);
    setList(d.workouts);
    setSelected(d.workouts[0]?.key ?? "");
    preview.reset();
    confirm.reset();
  };
  const patch = (value: Partial<DraftWorkout>) =>
    setList((prev) => prev.map((p) => (p.key === selected ? { ...p, ...value } : p)));
  const move = (delta: number) => {
    const target = activeIndex + delta;
    if (activeIndex < 0 || target < 0 || target >= list.length) return;
    const next = [...list];
    [next[activeIndex], next[target]] = [next[target], next[activeIndex]];
    setList(next);
  };
  const renderList = (items: DraftWorkout[]) =>
    items.length ? (
      items.map((p, i) => (
        <Stack key={p.key} gap="0">
          <Text fontSize="sm" fontWeight="medium">
            {i + 1}. {p.title}
          </Text>
          {p.notes && (
            <Text fontSize="xs" color="fg.muted" whiteSpace="pre-wrap" overflowWrap="anywhere">
              {p.notes}
            </Text>
          )}
        </Stack>
      ))
    ) : (
      <Text fontSize="sm">No workouts</Text>
    );
  return (
    <Stack gap="3" borderTopWidth="1px" pt="3">
      <Heading as="h4" size="sm">
        Workout prescriptions
      </Heading>
      <Text fontSize="sm" color="fg.muted">
        Define named workout intentions and notes for each repeat of a training or mixed day. Track
        binding and executable exercise prescriptions are not available yet.
      </Text>
      {dayPatternEditable ? (
        <Notice>
          Save the day pattern first. Confirming the first workout change locks day classifications
          for this draft until a later editing feature.
        </Notice>
      ) : (
        <Text fontSize="sm" color="fg.muted">
          The day pattern is locked. Workout intentions can still be edited or removed.
        </Text>
      )}
      <FormField>
        Relative day
        <NativeSelect.Root disabled={locked || dirty}>
          <NativeSelect.Field
            value={String(dayIndex)}
            onChange={(e) => {
              const d = days.find((x) => x.dayIndex === Number(e.target.value));
              if (d) reset(d);
            }}
          >
            {days.map((d) => (
              <option key={d.dayIndex} value={d.dayIndex}>
                Day {d.dayIndex} · {d.kind} · {d.workouts.length} saved
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      </FormField>
      <Flex gap="2" align="center" wrap="wrap">
        <Text fontSize="sm">{list.length} of 12 workouts</Text>
        <Button
          size="sm"
          variant="outline"
          disabled={locked || list.length >= 12}
          onClick={() => {
            const p: DraftWorkout = {
              key: "session-" + crypto.randomUUID(),
              type: "workout",
              title: "",
              notes: "",
            };
            setList((prev) => [...prev, p]);
            setSelected(p.key);
          }}
        >
          Add workout
        </Button>
      </Flex>
      {list.length > 0 && (
        <FormField>
          Workout
          <NativeSelect.Root disabled={locked}>
            <NativeSelect.Field value={selected} onChange={(e) => setSelected(e.target.value)}>
              {list.map((p, i) => (
                <option key={p.key} value={p.key}>
                  {i + 1}. {p.title || "Untitled workout"}
                </option>
              ))}
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
        </FormField>
      )}
      {active && (
        <Stack gap="3" borderWidth="1px" borderRadius="md" p="3">
          <FormField>
            Workout title
            <Input
              maxLength={100}
              disabled={locked}
              value={active.title}
              onChange={(e) => patch({ title: e.target.value })}
            />
          </FormField>
          <FormField>
            Planning notes (optional)
            <Textarea
              rows={3}
              maxLength={1000}
              disabled={locked}
              value={active.notes}
              onChange={(e) => patch({ notes: e.target.value })}
            />
          </FormField>
          <Flex gap="2" wrap="wrap">
            <Button
              size="sm"
              variant="outline"
              disabled={locked || activeIndex <= 0}
              onClick={() => move(-1)}
            >
              Move earlier
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={locked || activeIndex >= list.length - 1}
              onClick={() => move(1)}
            >
              Move later
            </Button>
            <Button
              size="sm"
              variant="outline"
              colorPalette="red"
              disabled={locked}
              onClick={() => {
                const next = list.filter((p) => p.key !== selected);
                setList(next);
                setSelected(next[Math.min(activeIndex, next.length - 1)]?.key ?? "");
              }}
            >
              Remove workout
            </Button>
          </Flex>
        </Stack>
      )}
      {!review && (
        <Flex gap="2" wrap="wrap">
          <Button
            size="sm"
            disabled={!command || busy}
            loading={preview.isPending}
            onClick={() => {
              if (command) preview.mutate(command);
            }}
          >
            Preview workout changes
          </Button>
          {dirty && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => reset(day)}>
              Discard changes
            </Button>
          )}
        </Flex>
      )}
      {preview.isError && (
        <Notice role="alert">{errorMessage(preview.error, "Unable to preview workouts.")}</Notice>
      )}
      {review && (
        <Stack borderWidth="1px" borderRadius="md" p="3" gap="2">
          <Heading as="h5" size="sm">
            Review day {dayIndex}
          </Heading>
          <Text fontSize="sm">
            {review.preview.repeatCount} repeats · {review.preview.firstDate} –{" "}
            {review.preview.lastDate}
          </Text>
          <Stack maxH="16rem" overflowY="auto" tabIndex={0} gap="2" aria-label="Workout changes">
            <Text fontSize="sm" fontWeight="semibold">
              Before
            </Text>
            {renderList(review.preview.before)}
            <Text fontSize="sm" fontWeight="semibold">
              After
            </Text>
            {renderList(review.preview.after)}
          </Stack>
          <Notice>
            These remain unbound draft intentions. No workouts will be scheduled or published.
          </Notice>
          {confirm.isError && (
            <Notice role="alert">
              {uncertain
                ? "The outcome is unknown. Retry the same confirmation."
                : errorMessage(confirm.error, "Unable to confirm workouts.")}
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
              {uncertain ? "Retry confirmation" : "Confirm workouts"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || uncertain}
              onClick={() => {
                setReview(undefined);
                setUncertain(false);
                preview.reset();
                confirm.reset();
              }}
            >
              Cancel preview
            </Button>
          </Flex>
        </Stack>
      )}
    </Stack>
  );
};
