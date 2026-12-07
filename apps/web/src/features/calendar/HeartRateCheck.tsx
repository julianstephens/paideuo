import { AerobicMeasurementResults } from "./AerobicMeasurementResults";
import type { AerobicLog } from "./aerobicMeasurements";
import type { PrescriptionComponent } from "../prescriptions/components";
import { Button, Heading, Link, Stack, Text } from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link as RouterLink } from "react-router";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { Disclosure, Notice } from "../../components/ui";
import { apiRequest, errorMessage } from "../../lib/api/request";

import { GoogleHealthExerciseLink } from "./GoogleHealthExerciseLink";
import { HeartRateTrace } from "./HeartRateTrace";
import type { WorkoutTiming } from "./WorkoutTimer";

const outcomes = {
  empty: "Google Health returned no heart-rate samples for this workout.",
  reconnect_required: "Google Health authorization expired or was revoked. Reconnect in Settings.",
  permission_denied:
    "Google Health denied access to heart-rate data. Check the connection permissions in Settings.",
  request_failed: "The Google Health request failed.",
  incomplete: "The sync stopped before all pages were fetched.",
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
  nextSyncAt: number | null;
  recording: (RecordingCoverage & { syncedAt: number; stale: boolean }) | null;
  summary: {
    attemptedAt: number;
    outcome: "samples_found" | keyof typeof outcomes;
    lastSuccess: {
      completedAt: number;
      sampleCount: number;
      firstSampleAt: number | null;
      lastSampleAt: number | null;
      sources: string[];
    } | null;
  } | null;
};

const recordingTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export const HeartRateCheck = ({
  ownerId,
  sessionId,
  timing,
  logs = [],
  components = [],
}: {
  ownerId: string;
  sessionId: string;
  timing?: WorkoutTiming;
  logs?: AerobicLog[];
  components?: PrescriptionComponent[];
}) => {
  const client = useQueryClient();
  const removeButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const traceKey = ["google-health-recording", ownerId, sessionId];
  const key = ["google-health-workout-check", ownerId, sessionId];
  const endpoint = `/api/paideuo/v1/google-health/workouts/${encodeURIComponent(sessionId)}`;
  const status = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => apiRequest<CheckStatus>(endpoint + "/check", "GET", undefined, signal),
    retry: false,
    refetchInterval: (query) => (query.state.data?.nextSyncAt ? 15000 : false),
  });
  const sync = useMutation({
    mutationFn: () => apiRequest<CheckStatus>(endpoint + "/check", "POST"),
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
  });
  const remove = useMutation({
    mutationFn: () => apiRequest<void>(endpoint + "/recording", "DELETE"),
    onSuccess: async () => {
      await client.cancelQueries({ queryKey: key });
      client.setQueryData<CheckStatus>(key, (previous) =>
        previous ? { ...previous, recording: null, nextSyncAt: null } : undefined,
      );
      setConfirmRemove(false);
      client.removeQueries({ queryKey: traceKey });
      await client.invalidateQueries({ queryKey: key });
      panel.current?.focus();
    },
  });
  const summary = status.data?.summary;
  const recording = status.data?.recording;
  const needsSettings =
    !status.data?.connected ||
    summary?.outcome === "reconnect_required" ||
    summary?.outcome === "permission_denied";

  if (
    status.data &&
    !recording &&
    (!status.data.available || (!status.data.eligible && !status.data.connected))
  )
    return <AerobicMeasurementResults logs={logs} components={components} />;
  const canLink = status.data?.connected && status.data.available;
  const outcome = summary?.outcome;
  return (
    <Stack
      as="section"
      aria-label="Heart rate"
      ref={panel}
      tabIndex={-1}
      gap="3"
      minW="0"
      fontSize="sm"
      bg="bg.inset"
      borderRadius="md"
      p="3"
    >
      <Heading as="h3" size="sm">
        Heart rate
      </Heading>
      {status.isPending && <Text role="status">Loading heart-rate sync status…</Text>}
      {status.isError && (
        <Stack align="start" gap="2">
          <Notice role="alert">Unable to load heart-rate sync status.</Notice>
          <Button size="sm" variant="outline" onClick={() => void status.refetch()}>
            Retry
          </Button>
        </Stack>
      )}
      {recording?.stale && <Notice>This recording belongs to an earlier time window.</Notice>}
      {outcome && outcome !== "samples_found" && (
        <Notice role="status">
          {outcomes[outcome]}
          {outcome === "empty" && recording && " The previous recording was kept."}
        </Notice>
      )}
      {status.data &&
        !status.isError &&
        !recording &&
        (!outcome || outcome === "samples_found") && (
          <Text color="fg.muted">
            {status.data.connected
              ? "No heart-rate recording is saved."
              : "Connect Google Health to see heart rate here."}
          </Text>
        )}
      {status.data?.nextSyncAt && (
        <Text role="status" color="fg.muted">
          Next automatic sync {recordingTime.format(status.data.nextSyncAt)}.
        </Text>
      )}
      {canLink && status.data?.eligible && (!recording || recording.stale) && (
        <Button
          size="sm"
          variant="outline"
          alignSelf="start"
          loading={sync.isPending}
          disabled={remove.isPending}
          onClick={() => sync.mutate()}
        >
          Sync heart rate
        </Button>
      )}
      {sync.isError && (
        <Notice role="alert">{errorMessage(sync.error, "Unable to sync heart rate.")}</Notice>
      )}
      {status.data?.available && needsSettings && (
        <Link asChild variant="underline" alignSelf="start">
          <RouterLink to="/settings">Google Health settings</RouterLink>
        </Link>
      )}
      {recording ? (
        <HeartRateTrace
          queryKey={[...traceKey, String(recording.syncedAt)]}
          endpoint={endpoint + "/recording"}
          rangesEndpoint={endpoint + "/component-ranges"}
          timing={timing}
          logs={logs}
          components={components}
        />
      ) : (
        <AerobicMeasurementResults logs={logs} components={components} />
      )}
      {recording ? (
        <Disclosure label="Recording details">
          <Stack align="start" gap="2">
            <Text color="fg.muted">
              {recording.sampleCount.toLocaleString()}{" "}
              {recording.sampleCount === 1 ? "sample" : "samples"}
              {" · "}Saved {recordingTime.format(recording.syncedAt)}
            </Text>
            <Text color="fg.muted">
              Observed {recordingTime.formatRange(recording.firstSampleAt, recording.lastSampleAt)}
            </Text>
            {recording.sources.length > 0 && (
              <Text color="fg.muted" overflowWrap="anywhere">
                {recording.sources.join(", ").replaceAll("HEALTH_CONNECT", "Health Connect")}
              </Text>
            )}
            {summary && outcome !== "samples_found" && (
              <Text color="fg.muted">Last checked {recordingTime.format(summary.attemptedAt)}</Text>
            )}
            {canLink && (
              <GoogleHealthExerciseLink
                ownerId={ownerId}
                sessionId={sessionId}
                endpoint={endpoint + "/exercise-link"}
              />
            )}
            <Button
              ref={removeButton}
              size="sm"
              variant="outline"
              loading={remove.isPending}
              disabled={sync.isPending}
              onClick={() => setConfirmRemove(true)}
            >
              Remove recording
            </Button>
          </Stack>
        </Disclosure>
      ) : (
        canLink && (
          <GoogleHealthExerciseLink
            ownerId={ownerId}
            sessionId={sessionId}
            endpoint={endpoint + "/exercise-link"}
          />
        )
      )}
      {remove.isError && (
        <Notice role="alert">
          {errorMessage(remove.error, "Unable to remove the recording.")}
        </Notice>
      )}
      {confirmRemove && (
        <ConfirmationDialog
          title="Remove heart-rate recording?"
          description="This removes the saved copy in Paideuo. The original recording stays in Google Health."
          confirmLabel="Remove recording"
          destructive
          returnFocus={() => removeButton.current}
          onDismiss={() => setConfirmRemove(false)}
          onConfirm={() => remove.mutate()}
        />
      )}
    </Stack>
  );
};
