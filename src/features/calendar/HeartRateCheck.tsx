import { Button, Link, Stack, Text } from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link as RouterLink } from "react-router";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { Notice } from "../../components/ui";
import { apiRequest, errorMessage } from "../../lib/api/request";

const outcomes = {
  samples_found: "Heart-rate samples found.",
  empty:
    "Google Health returned no heart-rate samples for this workout. Sync your recording and try again.",
  reconnect_required: "Google Health authorization expired or was revoked. Reconnect in Settings.",
  permission_denied:
    "Google Health denied access to heart-rate data. Check the connection permissions in Settings.",
  request_failed: "The Google Health request failed. Try again.",
  incomplete: "The sync stopped before all pages were fetched. Try again.",
  recording_too_large: "The recording exceeds the storage limit.",
};

type RecordingCoverage = {
  sampleCount: number;
  firstSampleAt: number;
  lastSampleAt: number;
  sources: string[];
};

type CheckStatus = {
  available: boolean;
  connected: boolean;
  eligible: boolean;
  recording: (RecordingCoverage & { syncedAt: number; stale: boolean }) | null;
  summary: {
    attemptedAt: number;
    outcome: keyof typeof outcomes;
    lastSuccess: {
      completedAt: number;
      sampleCount: number;
      firstSampleAt: number | null;
      lastSampleAt: number | null;
      sources: string[];
    } | null;
  } | null;
};

const dateTime = (time: number) => new Date(time).toLocaleString();

export const HeartRateCheck = ({ ownerId, sessionId }: { ownerId: string; sessionId: string }) => {
  const client = useQueryClient();
  const removeButton = useRef<HTMLButtonElement>(null);
  const syncButton = useRef<HTMLButtonElement>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const key = ["google-health-workout-check", ownerId, sessionId];
  const endpoint = `/api/paideuo/v1/google-health/workouts/${encodeURIComponent(sessionId)}`;
  const status = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => apiRequest<CheckStatus>(endpoint + "/check", "GET", undefined, signal),
    retry: false,
  });
  const check = useMutation({
    mutationFn: () => apiRequest<CheckStatus>(endpoint + "/check", "POST"),
    onSuccess: (result) => client.setQueryData(key, result),
  });
  const remove = useMutation({
    mutationFn: () => apiRequest<void>(endpoint + "/recording", "DELETE"),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: key });
      syncButton.current?.focus();
    },
  });
  const summary = status.data?.summary;
  const recording = status.data?.recording;
  const needsSettings =
    !status.data?.connected ||
    summary?.outcome === "reconnect_required" ||
    summary?.outcome === "permission_denied";

  if (status.data && !recording && (!status.data.available || !status.data.eligible)) return null;
  return (
    <Stack gap="1" align="start" fontSize="sm">
      {status.isPending && <Text role="status">Loading heart-rate sync status…</Text>}
      {status.isError && <Notice role="alert">Unable to load heart-rate sync status.</Notice>}
      {status.data?.available && status.data.connected && status.data.eligible && (
        <Button
          ref={syncButton}
          size="sm"
          variant="outline"
          disabled={remove.isPending}
          loading={check.isPending}
          onClick={() => check.mutate()}
        >
          Sync heart rate
        </Button>
      )}
      {check.isError && (
        <Notice role="alert">{errorMessage(check.error, "Unable to sync heart rate.")}</Notice>
      )}
      {summary && (
        <Text role="status">
          {outcomes[summary.outcome]}{" "}
          {summary.outcome === "empty" && recording && "The previous recording was kept. "}
          Last checked {dateTime(summary.attemptedAt)}.
        </Text>
      )}
      {recording && (
        <>
          <Text>
            Saved {dateTime(recording.syncedAt)} · {recording.sampleCount} samples
          </Text>
          <Text>
            Observed sample span {dateTime(recording.firstSampleAt)} to{" "}
            {dateTime(recording.lastSampleAt)}
          </Text>
          {recording.sources.length > 0 && <Text>Sources {recording.sources.join(", ")}</Text>}
          {recording.stale && (
            <Notice>This recording belongs to an earlier workout timer window.</Notice>
          )}
          <Button
            ref={removeButton}
            size="sm"
            variant="outline"
            disabled={check.isPending}
            loading={remove.isPending}
            onClick={() => setConfirmRemove(true)}
          >
            Remove recording
          </Button>
        </>
      )}
      {remove.isError && (
        <Notice role="alert">
          {errorMessage(remove.error, "Unable to remove the recording.")}
        </Notice>
      )}
      {confirmRemove && (
        <ConfirmationDialog
          title="Remove heart-rate recording?"
          description="This removes the saved copy in Paideuo. You can sync it again while it is available in Google Health."
          confirmLabel="Remove recording"
          destructive
          returnFocus={() => removeButton.current}
          onDismiss={() => setConfirmRemove(false)}
          onConfirm={() => remove.mutate()}
        />
      )}
      {status.data?.available && needsSettings && (
        <Link asChild variant="underline">
          <RouterLink to="/settings">Google Health settings</RouterLink>
        </Link>
      )}
    </Stack>
  );
};
