import { Button, Link, Stack, Text } from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink } from "react-router";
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
  incomplete: "The check stopped before all pages were fetched. Try again.",
};

type CheckStatus = {
  available: boolean;
  connected: boolean;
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
  const key = ["google-health-workout-check", ownerId, sessionId];
  const endpoint = `/api/paideuo/v1/google-health/workouts/${encodeURIComponent(sessionId)}/check`;
  const status = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => apiRequest<CheckStatus>(endpoint, "GET", undefined, signal),
    retry: false,
  });
  const check = useMutation({
    mutationFn: () => apiRequest<CheckStatus>(endpoint, "POST"),
    onSuccess: (result) => client.setQueryData(key, result),
  });
  const summary = status.data?.summary;
  const coverage = summary?.lastSuccess;
  const needsSettings =
    !status.data?.connected ||
    summary?.outcome === "reconnect_required" ||
    summary?.outcome === "permission_denied";

  if (status.data && !status.data.available && !summary) return null;
  return (
    <Stack gap="1" align="start" fontSize="sm">
      {status.isPending && <Text role="status">Loading heart-rate sync status…</Text>}
      {status.isError && <Notice role="alert">Unable to load heart-rate sync status.</Notice>}
      {status.data?.available && status.data.connected && (
        <Button
          size="sm"
          variant="outline"
          loading={check.isPending}
          onClick={() => check.mutate()}
        >
          Check heart-rate sync
        </Button>
      )}
      {check.isError && (
        <Notice role="alert">
          {errorMessage(check.error, "Unable to check heart-rate sync.")}
        </Notice>
      )}
      {summary && (
        <Text role="status">
          {outcomes[summary.outcome]} Last checked {dateTime(summary.attemptedAt)}.
        </Text>
      )}
      {coverage && (
        <Text>
          Last successful check {dateTime(coverage.completedAt)} · {coverage.sampleCount} samples
        </Text>
      )}
      {coverage?.firstSampleAt != null && coverage.lastSampleAt != null && (
        <Text>
          Observed sample span {dateTime(coverage.firstSampleAt)} to{" "}
          {dateTime(coverage.lastSampleAt)}
        </Text>
      )}
      {coverage && coverage.sources.length > 0 && (
        <Text>Sources {coverage.sources.join(", ")}</Text>
      )}
      {status.data?.available && needsSettings && (
        <Link asChild variant="underline">
          <RouterLink to="/settings">Google Health settings</RouterLink>
        </Link>
      )}
    </Stack>
  );
};
