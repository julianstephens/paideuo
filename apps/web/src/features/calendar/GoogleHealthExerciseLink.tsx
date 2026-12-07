import { Button, Flex, Stack, Text } from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { Disclosure, Notice } from "../../components/ui";
import { apiRequest, errorMessage } from "../../lib/api/request";

type Exercise = {
  id: string;
  startedAt: string;
  endedAt: string;
  displayName: string;
  exerciseType: string;
  source: { app?: string; device?: string; platform?: string };
};

type Candidate = Exercise & {
  overlapMs: number;
  typeAgrees: boolean;
  linkedTitle: string | null;
  linkedRevision: string | null;
};

type LinkReview = {
  link: { exercise: Exercise; revision: string; method: "automatic" | "confirmed" } | null;
  candidates: Candidate[];
  timezone: string;
  hasTiming: boolean;
};

type LinkAction = {
  action: "link" | "unlink" | "reject";
  exerciseId?: string;
  expectedRevision: string | null;
  moveRevision?: string | null;
};

const exerciseName = (exercise: Exercise) =>
  exercise.displayName || exercise.exerciseType.toLowerCase().replaceAll("_", " ") || "Exercise";

const ExerciseDetails = ({ exercise, timezone }: { exercise: Exercise; timezone: string }) => {
  const options: Intl.DateTimeFormatOptions = {
    dateStyle: "medium",
    timeStyle: "short",
    ...(timezone && { timeZone: timezone }),
  };
  const source = [
    exercise.source.app,
    exercise.source.device,
    exercise.source.platform === "HEALTH_CONNECT" ? "Health Connect" : exercise.source.platform,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Stack gap="0" overflowWrap="anywhere">
      <Text fontWeight="semibold">{exerciseName(exercise)}</Text>
      {exercise.displayName && exercise.exerciseType && (
        <Text color="fg.muted">{exercise.exerciseType.toLowerCase().replaceAll("_", " ")}</Text>
      )}
      <Text>
        {new Date(exercise.startedAt).toLocaleString(undefined, options)} to{" "}
        {new Date(exercise.endedAt).toLocaleString(undefined, options)}
      </Text>
      {source && <Text color="fg.muted">{source}</Text>}
    </Stack>
  );
};

const Review = ({
  ownerId,
  sessionId,
  endpoint,
}: {
  ownerId: string;
  sessionId: string;
  endpoint: string;
}) => {
  const client = useQueryClient();
  const [confirm, setConfirm] = useState<Candidate | null>(null);
  const focus = useRef<HTMLElement | null>(null);
  const key = ["google-health-exercise-link", ownerId, sessionId];
  const review = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => apiRequest<LinkReview>(endpoint, "GET", undefined, signal),
    retry: false,
  });
  const edit = useMutation({
    mutationFn: (action: LinkAction) => apiRequest<void>(endpoint, "POST", action),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ["google-health-exercise-link", ownerId] }),
        client.invalidateQueries({ queryKey: ["google-health-workout-check", ownerId] }),
      ]);
    },
  });
  const { data } = review;
  const linkCandidate = (candidate: Candidate) =>
    edit.mutate({
      action: "link",
      exerciseId: candidate.id,
      expectedRevision: data?.link?.revision ?? null,
      moveRevision: candidate.linkedRevision,
    });
  return (
    <Stack gap="3" align="stretch">
      {review.isPending && <Text role="status">Loading Google Health exercises…</Text>}
      {review.isError && (
        <Stack align="start" gap="2">
          <Notice role="alert">Unable to load Google Health exercises.</Notice>
          <Button size="sm" variant="outline" onClick={() => void review.refetch()}>
            Retry
          </Button>
        </Stack>
      )}
      {edit.isError && (
        <Stack align="start" gap="2">
          <Notice role="alert">
            {errorMessage(edit.error, "Unable to change the exercise link.")}
          </Notice>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              edit.reset();
              void review.refetch();
            }}
          >
            Reload matches
          </Button>
        </Stack>
      )}
      {data?.link && (
        <Stack align="start" gap="1">
          <ExerciseDetails exercise={data.link.exercise} timezone={data.timezone} />
          <Text role="status">
            {data.link.method === "automatic" ? "Linked automatically" : "Link confirmed"}
          </Text>
          <Button
            size="sm"
            variant="outline"
            disabled={edit.isPending}
            onClick={() => edit.mutate({ action: "unlink", expectedRevision: data.link!.revision })}
          >
            Unlink exercise
          </Button>
        </Stack>
      )}
      {data && !data.candidates.length && !data.link && (
        <Text>
          There are no matching imported exercises. Import exercises in Google Health settings.
        </Text>
      )}
      {data?.candidates.map((candidate) => (
        <Stack key={candidate.id} gap="1" borderTopWidth="1px" pt="2">
          <ExerciseDetails exercise={candidate} timezone={data.timezone} />
          <Text color="fg.muted">
            {candidate.overlapMs
              ? `${Math.round(candidate.overlapMs / 60000)} min overlap`
              : data.hasTiming
                ? "Near the workout date"
                : "Workout has no saved timer"}
            {candidate.typeAgrees && " · Matching workout type"}
          </Text>
          {candidate.linkedTitle && <Text>Linked to {candidate.linkedTitle}</Text>}
          <Flex gap="2" wrap="wrap">
            <Button
              size="sm"
              variant="outline"
              disabled={edit.isPending}
              onClick={(event) => {
                if (candidate.linkedRevision || data.link) {
                  focus.current = event.currentTarget;
                  setConfirm(candidate);
                } else linkCandidate(candidate);
              }}
            >
              {candidate.linkedRevision ? "Move link" : data.link ? "Replace link" : "Confirm link"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={edit.isPending}
              onClick={() =>
                edit.mutate({
                  action: "reject",
                  exerciseId: candidate.id,
                  expectedRevision: data.link?.revision ?? null,
                })
              }
            >
              Reject match
            </Button>
          </Flex>
        </Stack>
      ))}
      {confirm && (
        <ConfirmationDialog
          title={confirm.linkedRevision ? "Move exercise link?" : "Replace exercise link?"}
          description={
            confirm.linkedTitle
              ? `Move ${exerciseName(confirm)} from ${confirm.linkedTitle} to this workout.`
              : `Link ${exerciseName(confirm)} to this workout in place of the current exercise.`
          }
          confirmLabel={confirm.linkedRevision ? "Move link" : "Replace link"}
          onDismiss={() => setConfirm(null)}
          onConfirm={() => linkCandidate(confirm)}
          returnFocus={() => focus.current}
        />
      )}
    </Stack>
  );
};

export const GoogleHealthExerciseLink = (props: {
  ownerId: string;
  sessionId: string;
  endpoint: string;
}) => {
  const [open, setOpen] = useState(false);
  return (
    <Disclosure label="Link Google Health exercise" onToggle={setOpen}>
      {open && <Review {...props} />}
    </Disclosure>
  );
};
