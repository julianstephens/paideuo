import {
  Box,
  Button,
  Dialog,
  Flex,
  Heading,
  Input,
  NativeSelect,
  Portal,
  Stack,
  Text,
} from "@chakra-ui/react";
import { useMutation } from "@tanstack/react-query";
import { ClientResponseError } from "pocketbase";
import { useState } from "react";
import type { ReactNode } from "react";
import { FormField, Notice } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { errorMessage } from "./programs";
import {
  inspectTrackPreview,
  normalizeTracks,
  sameTracks,
  moveWorkout,
  toggleWorkoutRepeat,
  workoutOrdinals,
} from "./trackAuthoringModel";
import { ProgramMatrix } from "./ProgramMatrix";
import { matrixAssignments } from "./programMatrixModel";
import type { buildProgramMatrix, MatrixColumn } from "./programMatrixModel";
import type { TrackCommand, TrackDraft, TrackPreview, TrackWorkout } from "./trackAuthoringModel";

export const ProgrammingTrackEditor = ({
  programId,
  cycleKey,
  initialTracks,
  workouts,
  onConfirmed,
  matrix,
  onOpenCycle,
  tracksOpen = true,
  trackFocus,
  onManageTracks,
  onBuildPattern,
  onAddPhase,
  phaseOpen = false,
  phaseEditor,
}: {
  programId: string;
  cycleKey: string;
  initialTracks: TrackDraft[];
  workouts: TrackWorkout[];
  onConfirmed: () => Promise<unknown>;
  matrix?: NonNullable<ReturnType<typeof buildProgramMatrix>>;
  onOpenCycle?: (c: MatrixColumn, dayIndex?: number) => void;
  onBuildPattern?: () => void;
  tracksOpen?: boolean;
  trackFocus?: string;
  onManageTracks?: () => void;
  onAddPhase?: () => void;
  phaseOpen?: boolean;
  phaseEditor?: ReactNode;
}) => {
  const [tracks, setTracks] = useState(initialTracks);
  const [distributionMode, setDistributionMode] = useState(false);
  const repeatCount = matrix?.columns.length;
  const [selectedTrack, setSelectedTrack] = useState(trackFocus || initialTracks[0]?.key || "");
  const [previousTrackFocus, setPreviousTrackFocus] = useState(trackFocus);
  if (trackFocus !== previousTrackFocus) {
    setPreviousTrackFocus(trackFocus);
    if (trackFocus) setSelectedTrack(trackFocus);
  }
  const [selectedWorkout, setSelectedWorkout] = useState(workouts[0]?.key ?? "");
  const [review, setReview] = useState<{ preview: TrackPreview; operationId: string }>();
  const [uncertain, setUncertain] = useState(false),
    [finished, setFinished] = useState(false);
  const active = tracks.find((t) => t.key === selectedTrack),
    workout = workouts.find((w) => w.key === selectedWorkout);
  const assignment = tracks.find((t) => t.workoutKeys.includes(selectedWorkout))?.key ?? "";
  const assignedCount = tracks.reduce((n, t) => n + t.workoutKeys.length, 0);
  const dirty = !sameTracks(initialTracks, tracks);
  let command: TrackCommand | undefined;
  try {
    const normalized = normalizeTracks(tracks, workouts, repeatCount);
    if (!sameTracks(normalized, initialTracks)) command = { cycleKey, tracks: normalized };
  } catch {
    /* Draft tracks may be empty until assigned. */
  }
  const url = `/api/paideuo/programs/${encodeURIComponent(programId)}/v2/tracks`;
  const preview = useMutation({
    retry: false,
    mutationFn: async (input: { command: TrackCommand; operationId: string }) => ({
      preview: inspectTrackPreview(
        await apiRequest<unknown>(url + "/preview", "POST", input.command),
        programId,
        input.command,
        initialTracks,
        workouts,
        repeatCount,
      ),
      operationId: input.operationId,
    }),
    onSuccess: (r) => {
      setReview(r);
      setUncertain(false);
    },
  });
  const confirm = useMutation({
    retry: false,
    mutationFn: async (input: NonNullable<typeof review>) => {
      const p = input.preview;
      const confirmed = inspectTrackPreview(
        await apiRequest<unknown>(url + "/confirm", "POST", {
          ...p.command,
          previewHash: p.previewHash,
          operationId: input.operationId,
        }),
        programId,
        p.command,
        initialTracks,
        workouts,
        repeatCount,
      );
      if (confirmed.previewHash !== p.previewHash)
        throw Error("Confirmation did not match the reviewed tracks.");
      return confirmed;
    },
    onSuccess: async () => {
      setFinished(true);
      setUncertain(false);
      if (matrix && tracksOpen) onManageTracks?.();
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
  const reviewTracks = () => {
    if (command) preview.mutate({ command, operationId: "tracks:" + crypto.randomUUID() });
  };
  const saveTracks = () => {
    if (command)
      preview.mutate(
        { command, operationId: "tracks:" + crypto.randomUUID() },
        { onSuccess: (r) => confirm.mutate(r) },
      );
  };
  const reset = () => {
    setTracks(initialTracks);
    setSelectedTrack(initialTracks[0]?.key ?? "");
    preview.reset();
    confirm.reset();
  };
  const assign = (next: string) => setTracks((old) => moveWorkout(old, selectedWorkout, next));
  const localMatrix = matrix
    ? { ...matrix, ...matrixAssignments(tracks, workouts, matrix.columns.length) }
    : undefined;
  const displayWorkout = (w: TrackWorkout) => `Day ${w.dayIndex} · ${w.title}`;
  const reviewList = (list: TrackDraft[]) =>
    list.length ? (
      list.map((t) => (
        <Stack key={t.key} gap="0">
          <Text fontSize="sm" fontWeight="medium">
            {t.name}
          </Text>
          <Text fontSize="xs" color="fg.muted" overflowWrap="anywhere">
            {workouts
              .filter((w) => t.workoutKeys.includes(w.key))
              .map(
                (w) =>
                  displayWorkout(w) +
                  (t.repeatAssignments?.some((r) => r.workoutKey === w.key)
                    ? " · Cycles " + workoutOrdinals(t, w.key, repeatCount ?? 520).join(", ")
                    : " · All cycles"),
              )
              .join(" / ")}
          </Text>
        </Stack>
      ))
    ) : (
      <Text fontSize="sm">No tracks</Text>
    );
  const dialogOpen = !!matrix && (tracksOpen || !!review);
  const closeDialog = () => {
    if (busy || uncertain) return;
    setReview(undefined);
    preview.reset();
    confirm.reset();
    if (tracksOpen) onManageTracks?.();
  };
  const editor = (
    <>
      <Box hidden={!!matrix && !tracksOpen} display={matrix && !tracksOpen ? "none" : undefined}>
        <Stack gap="3" borderTopWidth="1px" pt="3">
          <Heading as="h4" size="sm">
            Programming tracks
          </Heading>
          <Text fontSize="sm" color="fg.muted">
            A training track is a named category of sessions, such as Climbing, Strength or
            Mobility. Its row shows where those sessions occur across the program. Create tracks
            first, then add sessions directly to their rows.
          </Text>

          <Flex gap="2" align="center" wrap="wrap">
            <Text fontSize="sm">
              {tracks.length} tracks · {assignedCount} of {workouts.length} workouts assigned
            </Text>
            <Button
              size="sm"
              variant="outline"
              disabled={locked || tracks.length >= 24}
              onClick={() => {
                const key = "track-" + crypto.randomUUID();
                setTracks((old) => [...old, { key, name: "", workoutKeys: [] }]);
                setSelectedTrack(key);
              }}
            >
              Add track
            </Button>
          </Flex>
          {tracks.length > 0 && (
            <FormField>
              Track
              <NativeSelect.Root disabled={locked}>
                <NativeSelect.Field
                  value={selectedTrack}
                  onChange={(e) => setSelectedTrack(e.target.value)}
                >
                  {tracks.map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.name || "Untitled track"} · {t.workoutKeys.length} workouts
                    </option>
                  ))}
                </NativeSelect.Field>
                <NativeSelect.Indicator />
              </NativeSelect.Root>
            </FormField>
          )}
          {active && (
            <Stack gap="2" borderWidth="1px" borderRadius="md" p="3">
              <FormField>
                Track name
                <Input
                  maxLength={100}
                  value={active.name}
                  disabled={locked}
                  onChange={(e) =>
                    setTracks((old) =>
                      old.map((t) => (t.key === active.key ? { ...t, name: e.target.value } : t)),
                    )
                  }
                />
              </FormField>
              <Text fontSize="xs" color="fg.muted">
                Removing a track leaves its workouts unassigned. Use the program matrix to select
                repeats.
              </Text>
              <Button
                size="sm"
                variant="outline"
                colorPalette="red"
                alignSelf="start"
                disabled={locked}
                onClick={() => {
                  const remaining = tracks.filter((t) => t.key !== active.key);
                  setTracks(remaining);
                  setSelectedTrack(remaining[0]?.key ?? "");
                }}
              >
                Remove track
              </Button>
            </Stack>
          )}
          {workouts.length > 0 && (
            <>
              <FormField>
                Workout
                <NativeSelect.Root disabled={locked}>
                  <NativeSelect.Field
                    value={selectedWorkout}
                    onChange={(e) => setSelectedWorkout(e.target.value)}
                  >
                    {workouts.map((w) => (
                      <option key={w.key} value={w.key}>
                        {displayWorkout(w)}
                      </option>
                    ))}
                  </NativeSelect.Field>
                  <NativeSelect.Indicator />
                </NativeSelect.Root>
              </FormField>
              {workout?.notes && (
                <Text fontSize="sm" color="fg.muted" whiteSpace="pre-wrap" overflowWrap="anywhere">
                  {workout.notes}
                </Text>
              )}
              <FormField>
                Assigned track
                <NativeSelect.Root disabled={locked || !tracks.length || !workout}>
                  <NativeSelect.Field value={assignment} onChange={(e) => assign(e.target.value)}>
                    <option value="">Unassigned</option>
                    {tracks.map((t) => (
                      <option key={t.key} value={t.key}>
                        {t.name || "Untitled track"}
                      </option>
                    ))}
                  </NativeSelect.Field>
                  <NativeSelect.Indicator />
                </NativeSelect.Root>
              </FormField>
            </>
          )}
        </Stack>
      </Box>
      {tracks.some((t) => !t.name.trim()) && <Notice>Give each track a name.</Notice>}
      {!review && (!matrix || tracksOpen) && (
        <Flex gap="2" wrap="wrap">
          <Button
            size="sm"
            disabled={!command || busy}
            loading={preview.isPending}
            onClick={reviewTracks}
          >
            Review changes
          </Button>
          {dirty && (
            <Button size="sm" variant="outline" disabled={busy} onClick={reset}>
              Discard changes
            </Button>
          )}
        </Flex>
      )}
      {preview.isError && (
        <Notice role="alert">{errorMessage(preview.error, "Unable to preview tracks.")}</Notice>
      )}
      {review && (
        <Stack gap="2" borderWidth="1px" borderRadius="md" p="3">
          <Heading as="h5" size="sm">
            Review track assignments
          </Heading>
          <Text fontSize="sm">
            {review.preview.boundWorkouts} assigned · {review.preview.unboundWorkouts} unassigned ·{" "}
            {review.preview.repeatCount} repeats
          </Text>
          <Text fontSize="sm">
            Workout assignments across all cycles:{" "}
            {
              matrixAssignments(review.preview.before, workouts, review.preview.repeatCount)
                .totalAssignments
            }{" "}
            →{" "}
            {
              matrixAssignments(review.preview.after, workouts, review.preview.repeatCount)
                .totalAssignments
            }
          </Text>
          <Stack
            maxH="16rem"
            overflowY="auto"
            gap="2"
            tabIndex={0}
            aria-label="Reviewed track changes"
          >
            <Text fontSize="sm" fontWeight="semibold">
              Before
            </Text>
            {reviewList(review.preview.before)}
            <Text fontSize="sm" fontWeight="semibold">
              After
            </Text>
            {reviewList(review.preview.after)}
          </Stack>
          <Notice>
            Only draft track rules and workout assignments change. No sessions are scheduled or
            published.
          </Notice>
          {confirm.isError && (
            <Notice role="alert">
              {uncertain
                ? "The outcome is unknown. Retry the same confirmation."
                : errorMessage(confirm.error, "Unable to confirm tracks.")}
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
              {uncertain ? "Retry confirmation" : "Save changes"}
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
    </>
  );
  return (
    <Stack gap="3" minW="0">
      {localMatrix && onOpenCycle && (
        <ProgramMatrix
          matrix={localMatrix}
          onOpenCycle={onOpenCycle}
          phaseOpen={phaseOpen}
          onAddPhase={onAddPhase}
          phaseEditor={phaseEditor}
          tracksOpen={tracksOpen}
          onManageTracks={onManageTracks}
          onBuildPattern={onBuildPattern}
          onEditTrack={
            onManageTracks && !locked
              ? (key) => {
                  setSelectedTrack(key);
                  if (!tracksOpen) onManageTracks();
                }
              : undefined
          }
          onAssignWorkout={
            onManageTracks && !locked
              ? (key) => {
                  setSelectedWorkout(key);
                  if (!tracksOpen) onManageTracks();
                }
              : undefined
          }
          distributionMode={distributionMode}
          distributionLocked={locked}
          onEditDistribution={
            localMatrix.columns.length > 1 && assignedCount > 0
              ? () => setDistributionMode((v) => !v)
              : undefined
          }
          onToggleRepeat={(key, ordinal) => {
            if (!locked && repeatCount)
              setTracks((old) => toggleWorkoutRepeat(old, key, ordinal, repeatCount));
          }}
        />
      )}
      {matrix ? (
        <>
          {!dialogOpen && preview.isError && (
            <Notice role="alert">{errorMessage(preview.error, "Unable to preview tracks.")}</Notice>
          )}
          <Dialog.Root
            open={dialogOpen}
            onOpenChange={(e) => {
              if (!e.open) closeDialog();
            }}
            closeOnEscape={!busy && !uncertain}
            closeOnInteractOutside={false}
            size="lg"
            scrollBehavior="inside"
          >
            <Portal>
              <Dialog.Backdrop />
              <Dialog.Positioner>
                <Dialog.Content>
                  <Dialog.Header>
                    <Dialog.Title>
                      {review ? "Review track assignments" : "Manage tracks"}
                    </Dialog.Title>
                  </Dialog.Header>
                  <Dialog.Body>
                    <Stack gap="3">{editor}</Stack>
                  </Dialog.Body>
                  <Dialog.Footer>
                    <Button variant="outline" disabled={busy || uncertain} onClick={closeDialog}>
                      Close
                    </Button>
                  </Dialog.Footer>
                </Dialog.Content>
              </Dialog.Positioner>
            </Portal>
          </Dialog.Root>
          <Flex
            position="sticky"
            bottom="0"
            zIndex={3}
            bg="bg.panel"
            borderTopWidth="1px"
            px="3"
            py="3"
            justify="space-between"
            align="center"
            gap="3"
            wrap="wrap"
          >
            <Text fontSize="sm" color="fg.muted">
              {dirty ? "Unsaved draft changes" : "Draft up to date"}
            </Text>
            <Flex gap="2">
              {dirty && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={reset}>
                  Discard
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={!command || busy}
                onClick={reviewTracks}
              >
                Preview impact
              </Button>
              <Button
                size="sm"
                colorPalette="teal"
                disabled={!command || busy}
                loading={busy}
                onClick={saveTracks}
              >
                Save draft
              </Button>
            </Flex>
          </Flex>
        </>
      ) : (
        editor
      )}
    </Stack>
  );
};
