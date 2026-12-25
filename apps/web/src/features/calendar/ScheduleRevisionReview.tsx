import { Badge, Button, Flex, Grid, Heading, Stack, Text } from "@chakra-ui/react";
import { PrescriptionChangeBadges, PrescriptionDiff } from "../prescriptions/PrescriptionDiff";
import { prescriptionChanges } from "../prescriptions/prescriptionChanges";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Disclosure, Notice, Panel } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { metricsKey } from "../compliance/metrics";
import { programKeys } from "../programs/programs";
import { fullDate } from "./dates";
import { PrescriptionSnapshot } from "./PrescriptionSnapshot";
import { calendarKey, schedulingApi } from "./scheduling";
import type { ApplyRevisions, RevisionPreview, ScheduleChange } from "./scheduling";

const reviewKey = (ownerId: string, programId: string) =>
  [...calendarKey(ownerId), "revisions", programId] as const;

export const ScheduleRevisionReview = ({
  ownerId,
  programId,
  close,
}: {
  ownerId: string;
  programId: string;
  close: () => void;
}) => {
  const [applied, setApplied] = useState<number>();
  const query = useQuery({
    queryKey: reviewKey(ownerId, programId),
    queryFn: ({ signal }) => schedulingApi.previewRevisions(programId, signal),
    retry: false,
  });

  return (
    <Panel as="section" alignSelf="stretch" p="3" gap="3" borderRadius="md">
      <Heading as="h2" size="md">
        Review calendar changes
      </Heading>
      {query.isPending && <Notice role="status">Loading calendar changes…</Notice>}
      {query.isError && (
        <Notice role="alert">
          {errorMessage(query.error, "Unable to load calendar changes.")}
        </Notice>
      )}
      {applied !== undefined && (
        <Notice role="status">
          {applied} calendar {applied === 1 ? "change" : "changes"} applied.
        </Notice>
      )}
      {query.data?.changes.length === 0 && <Notice>No calendar changes to review.</Notice>}
      {query.data && query.data.changes.length > 0 && (
        <RevisionSelection
          key={query.data.revision}
          review={query.data}
          ownerId={ownerId}
          programId={programId}
          onApplied={setApplied}
          refreshing={query.isFetching}
        />
      )}
      <Flex gap="2" wrap="wrap">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          Refresh calendar review
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={close}>
          Close calendar review
        </Button>
      </Flex>
    </Panel>
  );
};

const RevisionSelection = ({
  review,
  ownerId,
  programId,
  onApplied,
  refreshing,
}: {
  review: RevisionPreview;
  ownerId: string;
  programId: string;
  onApplied: (count: number) => void;
  refreshing: boolean;
}) => {
  const [selected, setSelected] = useState<string[]>([]);
  const queryClient = useQueryClient();
  const apply = useMutation({
    mutationFn: (selection: ApplyRevisions) => schedulingApi.applyRevisions(programId, selection),
    onSuccess: async ({ applied }) => {
      onApplied(applied);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: calendarKey(ownerId) }),
        queryClient.invalidateQueries({ queryKey: metricsKey(ownerId) }),
        queryClient.invalidateQueries({ queryKey: programKeys.detail(ownerId, programId) }),
      ]);
    },
  });
  const available = review.changes.filter((change) => !change.blockedReason);
  const blocked = review.changes.filter((change) => change.blockedReason);

  return (
    <Stack gap="3">
      <Flex align="center" justify="space-between" gap="2" wrap="wrap">
        <Text fontSize="sm" fontWeight="semibold">
          {available.length} available · {blocked.length} blocked · {selected.length} selected
        </Text>
        <Badge colorPalette="orange">Not applied</Badge>
      </Flex>
      {available.length > 0 && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (selected.length && !apply.isPending && !refreshing) {
              apply.mutate(
                apply.variables ?? {
                  changeIds: selected,
                  revision: review.revision,
                  operationId: crypto.randomUUID(),
                },
              );
            }
          }}
        >
          <Stack gap="3">
            <Button
              type="button"
              size="sm"
              variant="outline"
              alignSelf="start"
              aria-label="Select all available calendar changes"
              disabled={
                apply.isPending || refreshing || available.every(({ id }) => selected.includes(id))
              }
              onClick={() => {
                setSelected(available.map(({ id }) => id));
                apply.reset();
              }}
            >
              Select all
            </Button>
            {available.map((change) => (
              <Panel key={change.id} bg="bg.inset" p="3" gap="2">
                <Flex as="label" align="baseline" gap="2" cursor="pointer">
                  <input
                    type="checkbox"
                    disabled={apply.isPending || refreshing}
                    checked={selected.includes(change.id)}
                    onChange={(event) => {
                      setSelected(
                        event.currentTarget.checked
                          ? [...selected, change.id]
                          : selected.filter((id) => id !== change.id),
                      );
                      apply.reset();
                    }}
                  />
                  <Text fontWeight="medium">{changeLabel(change)}</Text>
                </Flex>
                <RevisionDetails change={change} />
              </Panel>
            ))}
            {apply.isError && (
              <Notice role="alert">
                {errorMessage(apply.error, "Unable to apply calendar changes. Try again.")}
              </Notice>
            )}
            <Button
              type="submit"
              alignSelf="start"
              loading={apply.isPending}
              disabled={!selected.length || refreshing}
            >
              Apply selected changes
            </Button>
          </Stack>
        </form>
      )}
      {blocked.length > 0 && (
        <Stack gap="2">
          <Heading size="sm">Unavailable changes ({blocked.length})</Heading>
          <Stack gap="2">
            {blocked.map((change) => (
              <Panel key={change.id} bg="bg.inset" p="3" gap="2">
                <Text fontWeight="medium">{changeLabel(change)}</Text>
                <Text color="fg.muted">{change.blockedReason}</Text>
                <RevisionDetails change={change} />
              </Panel>
            ))}
          </Stack>
        </Stack>
      )}
    </Stack>
  );
};

const changeLabel = (change: ScheduleChange) => {
  const title = (change.after ?? change.before)?.prescription.title;
  switch (change.kind) {
    case "add":
      return `Add ${title}`;
    case "remove":
      return `Remove ${title}`;
    case "keep-moved":
      return `Keep ${title} as scheduled`;
    case "update":
      return `${change.before?.scheduledDate === change.after?.scheduledDate ? "Update" : "Move"} ${title}`;
  }
};

const RevisionDetails = ({ change }: { change: ScheduleChange }) => {
  const updates =
    change.before && change.after
      ? prescriptionChanges(change.before.prescription, change.after.prescription)
      : null;
  return (
    <Stack gap="1">
      <Grid templateColumns={{ base: "minmax(0,1fr)", md: "repeat(2,minmax(0,1fr))" }} gap="2">
        {[
          { label: "Before", session: change.before },
          { label: "After", session: change.after },
        ].map(({ label, session }) => (
          <Panel
            key={label}
            p="2"
            gap="1"
            bg={label === "Before" ? "bg.subtle" : "bg.panel"}
            borderRadius="md"
          >
            <Text fontSize="xs" color="fg.muted">
              {label}
            </Text>
            <Text fontSize="sm" fontWeight="semibold">
              {session ? fullDate(session.scheduledDate) : "No session"}
            </Text>
          </Panel>
        ))}
      </Grid>
      {change.kind === "keep-moved" && (
        <Text color="fg.muted">
          The source was removed. Selecting this keeps the manually moved session and its saved
          prescription.
        </Text>
      )}
      {change.manuallyMoved &&
        change.programDate &&
        change.after?.scheduledDate !== change.programDate && (
          <Text color="fg.muted">
            The manual date stays in place. Revised program date {fullDate(change.programDate)}.
          </Text>
        )}
      {updates && (updates.fields.length > 0 || updates.components.length > 0) && (
        <>
          <PrescriptionChangeBadges changes={updates} />
          <PrescriptionDiff changes={updates} />
        </>
      )}
      <Disclosure label="Prescription details">
        <Flex gap="3" wrap="wrap">
          {[
            { label: "Current", session: change.before },
            { label: "Revised", session: change.after },
          ].map(
            ({ label, session }) =>
              session && (
                <Stack key={label} flex="1 1 15rem" minW="0">
                  <Heading as="h3" size="sm">
                    {label}
                  </Heading>
                  <Text>
                    {session.prescription.title} · {session.prescription.sessionType} · Slot{" "}
                    {session.slotPosition}
                  </Text>
                  {session.sourceAttribution && (
                    <Text fontSize="sm" color="fg.muted">
                      {session.sourceAttribution.blockName} · Week{" "}
                      {session.sourceAttribution.weekPosition}
                      {session.sourceAttribution.weekLabel &&
                        ` · ${session.sourceAttribution.weekLabel}`}
                    </Text>
                  )}
                  <PrescriptionSnapshot prescription={session.prescription} />
                </Stack>
              ),
          )}
        </Flex>
      </Disclosure>
    </Stack>
  );
};
