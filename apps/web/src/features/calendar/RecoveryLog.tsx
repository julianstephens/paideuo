import { Button, Flex, Input, NativeSelect, Stack, Text, Textarea } from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Disclosure, FormField, Notice } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import {
  calendarKey,
  schedulingApi,
  type RecoveryActivityLog,
  type RecoveryLogReceipt,
  type RecoveryLogWrite,
  type ScheduleRecoverySnapshot,
} from "./scheduling";

import {
  outcomes,
  initialActivities,
  validActivity,
  receiptMatches,
  changeOutcome,
} from "./recoveryLogModel";

const logKey = (ownerId: string, occurrenceKey: string) =>
  [...calendarKey(ownerId), "recovery-log", occurrenceKey] as const;
const rangeKey = (ownerId: string, date: string) =>
  [...calendarKey(ownerId), "recovery-logs", date] as const;
const summary = (receipt: RecoveryLogReceipt) =>
  Object.entries(outcomes)
    .map(([status, label]) => {
      const count = receipt.activities.filter((entry) => entry.status === status).length;
      return count ? count + " " + label.toLowerCase() : "";
    })
    .filter(Boolean)
    .join(" · ");

const Editor = ({
  ownerId,
  snapshot,
  latest,
}: {
  ownerId: string;
  snapshot: ScheduleRecoverySnapshot;
  latest: RecoveryLogReceipt | null;
}) => {
  const queryClient = useQueryClient();
  const [entries, setEntries] = useState(() => initialActivities(snapshot, latest));
  const [notes, setNotes] = useState(latest?.notes ?? "");
  // An ambiguous transport failure must retry the exact operation, not create
  // another revision. Changing the draft uses a new operation and the same
  // optimistic version, which conflicts if the prior request was accepted.
  const operation = useRef<{ fingerprint: string; id: string } | null>(null);
  const save = useMutation({
    mutationFn: (request: RecoveryLogWrite) => schedulingApi.saveRecoveryLog(request),
    onSuccess: async () => {
      // A replay may be older than the current head; only the authoritative
      // history read can update the displayed version.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: logKey(ownerId, snapshot.occurrenceKey) }),
        queryClient.invalidateQueries({ queryKey: rangeKey(ownerId, snapshot.date) }),
      ]);
    },
  });
  const change = (index: number, next: RecoveryActivityLog) =>
    setEntries((prior) => prior.map((entry, i) => (i === index ? next : entry)));
  const dirty =
    JSON.stringify(entries) !== JSON.stringify(initialActivities(snapshot, latest)) ||
    notes !== (latest?.notes ?? "");
  const valid = entries.every(validActivity);
  const submit = () => {
    if (!valid || !dirty || save.isPending) return;
    const input = {
      schemaVersion: 1 as const,
      occurrenceKey: snapshot.occurrenceKey,
      snapshotHash: snapshot.snapshotHash,
      date: snapshot.date,
      expectedVersion: latest?.version ?? 0,
      activities: entries,
      notes,
    };
    const fingerprint = JSON.stringify(input);
    if (operation.current?.fingerprint !== fingerprint)
      operation.current = { fingerprint, id: crypto.randomUUID() };
    save.mutate({ ...input, operationId: operation.current.id });
  };
  return (
    <Stack gap="2">
      {latest && (
        <Text fontSize="xs" color="fg.muted">
          Saved version {latest.version} · {summary(latest)}
        </Text>
      )}
      {snapshot.activities.map((activity, index) => {
        const entry = entries[index];
        const tookPart = entry.status === "completed_as_prescribed" || entry.status === "modified";
        return (
          <Stack key={activity.componentKey} gap="1.5" borderBottomWidth="1px" pb="2">
            <Text fontSize="sm" fontWeight="medium">
              {activity.title}
              {activity.durationMinutes ? " · " + activity.durationMinutes + " min" : ""}
            </Text>
            {activity.instructions && (
              <Text fontSize="xs" color="fg.muted">
                {activity.instructions}
              </Text>
            )}
            <FormField>
              Outcome
              <NativeSelect.Root size="sm" disabled={save.isPending}>
                <NativeSelect.Field
                  value={entry.status}
                  onChange={(event) => {
                    const status = event.target.value as RecoveryActivityLog["status"];
                    change(index, changeOutcome(entry, status, Date.now()));
                  }}
                >
                  {Object.entries(outcomes).map(([status, label]) => (
                    <option key={status} value={status}>
                      {label}
                    </option>
                  ))}
                </NativeSelect.Field>
                <NativeSelect.Indicator />
              </NativeSelect.Root>
            </FormField>
            {tookPart && (
              <FormField>
                Actual duration (seconds, optional)
                <Input
                  size="sm"
                  type="number"
                  min={0}
                  max={86400}
                  step={1}
                  value={entry.actualDurationSeconds ?? ""}
                  disabled={save.isPending}
                  onChange={(event) => {
                    const { actualDurationSeconds: _duration, ...rest } = entry;
                    change(
                      index,
                      event.target.value === ""
                        ? rest
                        : { ...rest, actualDurationSeconds: Number(event.target.value) },
                    );
                  }}
                />
              </FormField>
            )}
            {["modified", "skipped"].includes(entry.status) && (
              <FormField>
                Reason (optional)
                <Input
                  size="sm"
                  maxLength={10000}
                  value={entry.reason ?? ""}
                  disabled={save.isPending}
                  onChange={(event) => {
                    const { reason: _reason, ...rest } = entry;
                    change(
                      index,
                      event.target.value.trim() ? { ...rest, reason: event.target.value } : rest,
                    );
                  }}
                />
              </FormField>
            )}
          </Stack>
        );
      })}
      <FormField>
        Notes
        <Textarea
          size="sm"
          rows={2}
          maxLength={10000}
          value={notes}
          disabled={save.isPending}
          onChange={(event) => setNotes(event.target.value)}
        />
      </FormField>
      <Flex align="center" gap="2" wrap="wrap">
        <Button
          size="sm"
          colorPalette="teal"
          disabled={!valid || !dirty || save.isPending}
          loading={save.isPending}
          onClick={submit}
        >
          {latest ? "Save correction" : "Save recovery log"}
        </Button>
        {latest && (
          <Button
            size="sm"
            variant="ghost"
            disabled={!dirty || save.isPending}
            onClick={() => {
              setEntries(initialActivities(snapshot, latest));
              setNotes(latest.notes);
            }}
          >
            Discard changes
          </Button>
        )}
      </Flex>
      {save.isError && (
        <Stack gap="2">
          <Notice role="alert">
            {errorMessage(
              save.error,
              "Recovery log was not confirmed. Retry or refresh before editing.",
            )}
          </Notice>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setEntries(initialActivities(snapshot, latest));
              setNotes(latest?.notes ?? "");
              save.reset();
              void queryClient.invalidateQueries({
                queryKey: logKey(ownerId, snapshot.occurrenceKey),
              });
            }}
          >
            Reload saved log (discard local edits)
          </Button>
        </Stack>
      )}
    </Stack>
  );
};

const RecoveryLog = ({
  ownerId,
  snapshot,
}: {
  ownerId: string;
  snapshot: ScheduleRecoverySnapshot;
}) => {
  const query = useQuery({
    queryKey: logKey(ownerId, snapshot.occurrenceKey),
    queryFn: ({ signal }) => schedulingApi.recoveryLog(snapshot.occurrenceKey, signal),
    retry: false,
  });
  if (query.isPending)
    return (
      <Text fontSize="xs" color="fg.muted">
        Loading recovery evidence…
      </Text>
    );
  if (query.isError || !query.data || query.data.occurrenceKey !== snapshot.occurrenceKey)
    return (
      <Stack gap="2">
        <Notice role="alert">
          Recovery evidence unavailable. Do not start a new log until it is loaded.
        </Notice>
        <Button size="sm" onClick={() => void query.refetch()}>
          Retry
        </Button>
      </Stack>
    );
  const latest = query.data.latest;
  if (latest && (latest.snapshotHash !== snapshot.snapshotHash || latest.date !== snapshot.date))
    return (
      <Notice>
        Existing evidence belongs to {latest.snapshot.title} on {latest.date}. It cannot be
        reassigned to this prescription.
      </Notice>
    );
  if (latest && !receiptMatches(snapshot, latest))
    return (
      <Notice role="alert">
        Recovery log does not match its prescription. Refresh before editing.
      </Notice>
    );
  return (
    <Stack gap="2">
      <Editor
        key={snapshot.snapshotHash + ":" + (latest?.contentHash ?? "new")}
        ownerId={ownerId}
        snapshot={snapshot}
        latest={latest}
      />
      {query.data.versions.length > 1 && (
        <Disclosure label="Earlier versions">
          <Stack gap="1">
            {query.data.versions
              .slice(0, -1)
              .reverse()
              .map((version) => (
                <Disclosure
                  key={version.contentHash}
                  label={"Version " + version.version + " · " + summary(version)}
                >
                  <Stack gap="1">
                    {version.activities.map((activity) => (
                      <Text fontSize="xs" key={activity.componentKey}>
                        {
                          version.snapshot.activities.find(
                            (item) => item.componentKey === activity.componentKey,
                          )?.title
                        }
                        : {outcomes[activity.status]}
                        {activity.actualDurationSeconds !== undefined
                          ? " · " + activity.actualDurationSeconds + " s"
                          : ""}
                        {activity.reason ? " · " + activity.reason : ""}
                      </Text>
                    ))}
                    {version.notes && (
                      <Text fontSize="xs" color="fg.muted">
                        {version.notes}
                      </Text>
                    )}
                  </Stack>
                </Disclosure>
              ))}
          </Stack>
        </Disclosure>
      )}
    </Stack>
  );
};

export const RecoveryLogDisclosure = ({
  ownerId,
  snapshot,
}: {
  ownerId: string;
  snapshot: ScheduleRecoverySnapshot;
}) => {
  const [open, setOpen] = useState(false);
  return (
    <Disclosure label="Log or review recovery" onToggle={setOpen}>
      {open && <RecoveryLog ownerId={ownerId} snapshot={snapshot} />}
    </Disclosure>
  );
};

const RecordedRecovery = ({
  ownerId,
  date,
  assignedHashes,
}: {
  ownerId: string;
  date: string;
  assignedHashes: string[];
}) => {
  const query = useQuery({
    queryKey: rangeKey(ownerId, date),
    queryFn: ({ signal }) => schedulingApi.recoveryLogs(date, date, signal),
    retry: false,
  });
  if (query.isPending)
    return (
      <Text fontSize="xs" color="fg.muted">
        Loading recorded recovery…
      </Text>
    );
  if (query.isError || !query.data || query.data.start !== date || query.data.end !== date)
    return <Notice role="alert">Recorded recovery unavailable.</Notice>;
  const historical = query.data.logs.filter(
    (receipt) => !assignedHashes.includes(receipt.snapshotHash),
  );
  return historical.length ? (
    <Stack gap="2">
      {historical.map((receipt) => (
        <Stack key={receipt.occurrenceKey} gap="1">
          <Text fontSize="sm" fontWeight="medium">
            {receipt.snapshot.title} · Historical prescription
          </Text>
          <Text fontSize="xs" color="fg.muted">
            {summary(receipt)}
          </Text>
          <RecoveryLogDisclosure ownerId={ownerId} snapshot={receipt.snapshot} />
        </Stack>
      ))}
    </Stack>
  ) : (
    <Text fontSize="xs" color="fg.muted">
      No separate historical recovery logs for this date.
    </Text>
  );
};
export const RecoveryHistoryDisclosure = (props: {
  ownerId: string;
  date: string;
  assignedHashes: string[];
}) => {
  const [open, setOpen] = useState(false);
  return (
    <Disclosure label="Historical recovery logs" onToggle={setOpen}>
      {open && <RecordedRecovery {...props} />}
    </Disclosure>
  );
};
