import { Button, Flex, Heading, Input, Stack, Text } from "@chakra-ui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { FormField, Notice } from "../../components/ui";
import { apiRequest, errorMessage } from "../../lib/api/request";
import {
  categoryLabels,
  endpoint,
  googleHealthRecoveryKey,
  type RecoveryCategory,
  type RecoverySyncStatus,
  syncLabels,
} from "../recovery/googleHealthRecovery";

const categories = Object.keys(categoryLabels) as RecoveryCategory[];
const descriptions: Record<RecoveryCategory, string> = {
  sleep: "Read Fitbit sleep sessions and available stages.",
  restingHeartRate: "Read Fitbit’s daily resting heart rate.",
  hrv: "Read Fitbit’s daily HRV in milliseconds.",
  weightImport: "Suggest the latest Google Health weigh-in for the check-in date.",
  weightExport: "Send new or edited manual check-in weights to Google Health.",
};

export const GoogleHealthRecoverySettings = ({
  ownerId,
  status,
  busy,
  onAuthorize,
}: {
  ownerId: string;
  status: RecoverySyncStatus;
  busy: boolean;
  onAuthorize: (category: RecoveryCategory, timezone: string) => void;
}) => {
  const queryClient = useQueryClient();
  const [timezoneDraft, setTimezone] = useState<string>();
  const timezone = (
    timezoneDraft ??
    status.timezone ??
    Intl.DateTimeFormat().resolvedOptions().timeZone
  ).trim();
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["google-health", ownerId] }),
      queryClient.invalidateQueries({ queryKey: googleHealthRecoveryKey(ownerId) }),
    ]);
  };
  const save = useMutation({
    mutationFn: (change: { category?: RecoveryCategory; enabled?: boolean; timezone: string }) =>
      apiRequest<RecoverySyncStatus>(endpoint + "/settings", "PATCH", change),
    onSuccess: refresh,
  });
  const sync = useMutation({
    mutationFn: () =>
      apiRequest<RecoverySyncStatus>(
        endpoint + "/sync",
        "POST",
        start && end ? { start, end } : {},
      ),
    onSuccess: refresh,
  });
  const pending = busy || save.isPending || sync.isPending;
  const error = save.error ?? sync.error;
  const enabled = categories.some(
    (category) => status.categories[category].enabled && status.categories[category].granted,
  );
  return (
    <Stack gap="3" borderTopWidth="1px" pt="3" w="full">
      <Heading as="h3" size="sm">
        Recovery and weight
      </Heading>
      <Flex align="end" gap="2" wrap="wrap">
        <FormField>
          Sync timezone
          <Input
            value={timezoneDraft ?? timezone}
            disabled={pending}
            placeholder="America/New_York"
            onChange={(event) => setTimezone(event.target.value)}
          />
        </FormField>
        <Button
          size="sm"
          variant="outline"
          disabled={pending || !timezone || timezone === status.timezone}
          onClick={() => save.mutate({ timezone })}
        >
          Save timezone
        </Button>
      </Flex>
      <Stack gap="2">
        {categories.map((category) => {
          const current = status.categories[category];
          return (
            <Flex gap="3" key={category} align="center" wrap="wrap">
              <Stack gap="0" flex="1">
                <Text fontSize="sm" fontWeight="medium">
                  {categoryLabels[category]}
                </Text>
                <Text fontSize="xs" color="fg.muted">
                  {descriptions[category]}
                </Text>
                <Text fontSize="xs" color="fg.muted">
                  {current.available
                    ? (syncLabels[current.state] ?? "Unavailable")
                    : "Awaiting Fitbit validation"}
                  {current.lastSuccess &&
                    ` · Last synced ${new Date(current.lastSuccess).toLocaleString()}`}
                </Text>
              </Stack>
              {current.available && (
                <>
                  {(!current.granted ||
                    current.state === "permission_denied" ||
                    current.state === "reconnect_required") && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pending || !timezone}
                      onClick={() => onAuthorize(category, timezone)}
                    >
                      Allow {categoryLabels[category].toLowerCase()}
                    </Button>
                  )}
                  {(current.granted || current.enabled) && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pending || !timezone}
                      onClick={() => save.mutate({ category, enabled: !current.enabled, timezone })}
                    >
                      {current.enabled ? "Turn off" : "Turn on"}{" "}
                      {categoryLabels[category].toLowerCase()}
                    </Button>
                  )}
                </>
              )}
            </Flex>
          );
        })}
      </Stack>
      {enabled && (
        <Stack align="start" gap="2">
          <Flex gap="2" wrap="wrap">
            <FormField>
              Start date
              <Input
                type="date"
                value={start}
                disabled={pending}
                onChange={(event) => setStart(event.target.value)}
              />
            </FormField>
            <FormField>
              End date
              <Input
                type="date"
                min={start || undefined}
                value={end}
                disabled={pending}
                onChange={(event) => setEnd(event.target.value)}
              />
            </FormField>
          </Flex>
          <Text fontSize="xs" color="fg.muted">
            Leave dates blank to sync the most recent seven days.
          </Text>
          <Button
            size="sm"
            variant="outline"
            disabled={pending || !!start !== !!end || (!!start && end < start)}
            loading={sync.isPending}
            onClick={() => sync.mutate()}
          >
            Sync now
          </Button>
        </Stack>
      )}
      {error && (
        <Notice role="alert">
          {errorMessage(error, "Unable to update Google Health recovery sync.")}
        </Notice>
      )}
    </Stack>
  );
};
