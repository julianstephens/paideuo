import {
  Badge,
  Box,
  Button,
  Dialog,
  Flex,
  Heading,
  Grid,
  Input,
  NativeSelect,
  Portal,
  Stack,
  Text,
  Textarea,
} from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ClientResponseError } from "pocketbase";
import { Notice, Panel } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { templateKey, templatesApi } from "../templates/templates";
import type { PublishedCycle } from "./PublishedProgramMatrix";
import type { PublishedWorkout } from "./v2PublishedPlanModel";
import {
  v2RevisionApi,
  type V2RevisionCommand,
  type V2RevisionPreview,
  type V2RevisionHistoryItem,
  type V2ScheduleDraft,
} from "./v2RevisionApi";
import {
  reduceRevisionCommands,
  revisionCanCommit,
  revisionHardConflicts,
  revisionPreviewInput,
} from "./v2RevisionModel";

type Props = {
  programId: string;
  ownerId: string;
  publicationVersion: number;
  authorityBasis: string;
  workouts: PublishedWorkout[];
  cycles: PublishedCycle[];
  completed: Set<string>;
  initialHistory?: boolean;
  initialDrafts?: boolean;
  initialOperation?: Operation;
  initialDate?: string;
  initialTargetId?: string;
  futureFrom?: string;
  readOnly?: boolean;
  proposalMode?: {
    scope?: "occurrence" | "source-prescription";
    futureFrom: string;
    onPropose: (commands: V2RevisionCommand[], operationId: string) => Promise<unknown>;
  };
  onClose: () => void;
};

type Operation = V2RevisionCommand["kind"];
const operations: { kind: Operation; label: string }[] = [
  { kind: "move", label: "Move" },
  { kind: "postpone", label: "Postpone" },
  { kind: "skip", label: "Skip" },
  { kind: "insert", label: "Insert session" },
  { kind: "replace-prescription", label: "Replace prescription" },
  { kind: "edit-source", label: "Apply source prescription" },
  { kind: "compensate", label: "Compensate revision" },
];

const commandId = () => `revision:${crypto.randomUUID()}`;
const titleFor = (workout: PublishedWorkout | undefined) =>
  workout?.members.map((member) => member.title).join(" · ") || "Session";
const dateValid = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

export const V2RevisionEditor = ({
  programId,
  ownerId,
  publicationVersion,
  authorityBasis,
  workouts,
  cycles,
  completed,
  initialHistory = false,
  initialDrafts = false,
  initialOperation,
  initialDate,
  initialTargetId,
  futureFrom,
  readOnly = false,
  proposalMode,
  onClose,
}: Props) => {
  const [operation, setOperation] = useState<Operation>(
    proposalMode?.scope === "source-prescription" ? "edit-source" : (initialOperation ?? "move"),
  );
  const [targetId, setTargetId] = useState(initialTargetId ?? "");
  const [placementScope, setPlacementScope] = useState<"occurrence" | "contribution">("occurrence");
  const [sourceTargets, setSourceTargets] = useState<string[]>([]);
  const [value, setValue] = useState(initialDate ?? "");
  const [sourceId, setSourceId] = useState("");
  const [receiptId, setReceiptId] = useState("");
  const [reason, setReason] = useState("");
  const [commands, setCommands] = useState<V2RevisionCommand[]>([]);
  const [basis] = useState({ publicationVersion, authorityBasis });
  const authorityChanged =
    publicationVersion !== basis.publicationVersion || authorityBasis !== basis.authorityBasis;
  const [showDrafts, setShowDrafts] = useState(initialDrafts);
  const [savedCommands, setSavedCommands] = useState("[]");
  const [leave, setLeave] = useState(false);
  const [saveAttempt, setSaveAttempt] = useState<{ content: string; id: string }>();
  const [inspectedDraft, setInspectedDraft] = useState<V2ScheduleDraft>();
  const directInsert =
    initialOperation === "insert" && operation === "insert" && commands.length === 0;
  const dirty =
    JSON.stringify(commands) !== savedCommands ||
    (directInsert && !!(targetId || sourceId || reason || value !== initialDate));
  const [preview, setPreview] = useState<V2RevisionPreview>();
  const [reviewing, setReviewing] = useState(false);
  const [showHistory, setShowHistory] = useState(initialHistory || readOnly);
  const [sourceApproved, setSourceApproved] = useState(false);
  const [commitId, setCommitId] = useState("");
  const queryClient = useQueryClient();
  const templates = useQuery({
    queryKey: templateKey(ownerId),
    queryFn: ({ signal }) => templatesApi.list(signal),
    retry: false,
  });
  const history = useQuery({
    queryKey: ["programs", ownerId, "v2-revisions", programId],
    queryFn: ({ signal }) => v2RevisionApi.list(programId, signal),
    retry: false,
  });
  const draftsKey = ["programs", ownerId, "v2-schedule-drafts", programId];
  const drafts = useQuery({
    queryKey: draftsKey,
    queryFn: ({ signal }) => v2RevisionApi.drafts(programId, signal),
    enabled: showDrafts && !proposalMode,
    retry: false,
  });
  const requestClose = () => {
    if (!proposalMode && dirty) setLeave(true);
    else onClose();
  };
  const saveMutation = useMutation({
    mutationFn: ({ operationId, set }: { operationId: string; set: V2RevisionCommand[] }) =>
      v2RevisionApi.saveDraft(programId, {
        operationId,
        ...revisionPreviewInput(set, basis.publicationVersion, basis.authorityBasis),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: draftsKey });
      onClose();
    },
  });
  const saveDraft = () => {
    const set = directInsert ? buildInsertSet() : commands;
    if (!set?.length) return;
    const content = JSON.stringify(set);
    const attempt =
      saveAttempt?.content === content
        ? saveAttempt
        : { content, id: "schedule-draft:" + crypto.randomUUID() };
    setSaveAttempt(attempt);
    setCommands(set);
    saveMutation.mutate({ operationId: attempt.id, set });
  };
  const resumeDraft = (draft: V2ScheduleDraft) => {
    if (
      draft.state !== "current" ||
      authorityChanged ||
      readOnly ||
      dirty ||
      draft.expectedPublicationVersion !== publicationVersion ||
      draft.expectedAuthorityBasis !== authorityBasis
    )
      return;
    setCommands(draft.commands);
    setSavedCommands(JSON.stringify(draft.commands));
    setPreview(undefined);
    setReviewing(false);
    setShowDrafts(false);
    setShowHistory(false);
  };
  const target = workouts.find(
    (workout) =>
      workout.executionId === targetId ||
      workout.members.some((member) => member.contributionIdentity === targetId),
  );
  const member = target?.members.find((item) => item.contributionIdentity === targetId);
  const placement = ["move", "postpone", "skip"].includes(operation);
  const wholeWorkout = placement && placementScope === "occurrence";
  const minimumDate = proposalMode?.futureFrom ?? futureFrom;
  const editableWorkouts = workouts.filter(
    (workout) =>
      !completed.has(workout.executionId) &&
      (!minimumDate || workout.plannedLocalDate >= minimumDate),
  );
  const resetPreview = () => setPreview(undefined);
  const insertReady =
    !!member &&
    !!target &&
    editableWorkouts.includes(target) &&
    dateValid(value) &&
    (!minimumDate || value >= minimumDate) &&
    !!sourceId.trim();
  const buildInsertSet = (): V2RevisionCommand[] | undefined =>
    insertReady && member
      ? [
          {
            commandId: commandId(),
            kind: "insert",
            scope: "occurrence",
            targetIdentity: member.contributionIdentity,
            localDate: value,
            prescriptionSourceId: sourceId.trim(),
            ...(reason.trim() ? { reason: reason.trim() } : {}),
          },
        ]
      : undefined;
  const addCommand = () => {
    if (minimumDate && ["move", "insert"].includes(operation) && value < minimumDate) return;
    if (target && !editableWorkouts.includes(target)) return;
    const id = commandId();
    let command: V2RevisionCommand;
    if (operation === "move") {
      if (!member || !dateValid(value)) return;
      command = {
        commandId: id,
        scope: placementScope,
        kind: "move",
        contributionIdentity: member.contributionIdentity,
        toLocalDate: value,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      };
    } else if (operation === "postpone") {
      if (!member || !Number.isInteger(Number(value)) || Number(value) < 1) return;
      command = {
        commandId: id,
        scope: placementScope,
        kind: "postpone",
        contributionIdentity: member.contributionIdentity,
        postponeDays: Number(value),
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      };
    } else if (operation === "skip") {
      if (!member) return;
      command = {
        commandId: id,
        scope: placementScope,
        kind: "skip",
        contributionIdentity: member.contributionIdentity,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      };
    } else if (operation === "insert") {
      if (!member || !dateValid(value) || !sourceId.trim()) return;
      command = {
        commandId: id,
        scope: "occurrence",
        kind: "insert",
        targetIdentity: member.contributionIdentity,
        localDate: value,
        prescriptionSourceId: sourceId.trim(),
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      };
    } else if (operation === "replace-prescription") {
      if (!member || !sourceId.trim()) return;
      command = {
        commandId: id,
        scope: "occurrence",
        kind: "replace-prescription",
        targetIdentity: member.contributionIdentity,
        prescriptionSourceId: sourceId.trim(),
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      };
    } else if (operation === "edit-source") {
      if (
        !sourceTargets.length ||
        sourceTargets.length > 100 ||
        !sourceId.trim() ||
        !sourceApproved
      )
        return;
      command = {
        commandId: id,
        scope: "source-prescription",
        kind: "edit-source",
        sourcePrescriptionId: sourceId.trim(),
        futureOccurrenceIds: sourceTargets,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      };
    } else if (operation === "resize-cycle") {
      if (!value || !Number.isInteger(Number(value)) || Number(value) < 1 || !targetId.trim())
        return;
      command = {
        commandId: id,
        scope: "cycle",
        kind: "resize-cycle",
        cycleId: targetId.trim(),
        newDayCount: Number(value),
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      };
    } else {
      if (!receiptId.trim()) return;
      command = {
        commandId: id,
        scope: "occurrence",
        kind: "compensate",
        revisionReceiptId: receiptId.trim(),
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      };
    }
    setCommands((current) => [...current, command]);
    resetPreview();
    setValue("");
    setReason("");
    setSourceApproved(false);
    setSourceTargets([]);
  };
  const previewMutation = useMutation({
    mutationFn: (set?: V2RevisionCommand[]) =>
      v2RevisionApi.preview(
        programId,
        revisionPreviewInput(set ?? commands, basis.publicationVersion, basis.authorityBasis),
      ),
    onSuccess: (result) => {
      setPreview(result);
      setCommitId(`revision-publish:${crypto.randomUUID()}`);
      setReviewing(true);
    },
  });
  const previewChanges = () => {
    if (directInsert) {
      const set = buildInsertSet();
      if (!set) return;
      setCommands(set);
      previewMutation.mutate(set);
    } else previewMutation.mutate();
  };
  const commitMutation = useMutation({
    mutationFn: () => {
      if (!preview) throw Error("Preview required.");
      if (proposalMode) return proposalMode.onPropose(commands, commitId);
      return v2RevisionApi.commit(programId, {
        operationId: commitId,
        previewId: preview.previewId,
        previewHash: preview.previewHash,
        expectedPublicationVersion: preview.publicationVersion,
        expectedAuthorityBasis: basis.authorityBasis,
        commands,
      });
    },
    onSuccess: async () => {
      if (proposalMode) {
        onClose();
        return;
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["programs", ownerId, "annual-plan"] }),
        queryClient.invalidateQueries({ queryKey: ["calendar", ownerId] }),
        queryClient.invalidateQueries({ queryKey: draftsKey }),
        queryClient.invalidateQueries({ queryKey: ["metrics", ownerId] }),
        queryClient.invalidateQueries({
          queryKey: ["programs", ownerId, "v2-published", programId],
        }),
        queryClient.invalidateQueries({
          queryKey: ["programs", ownerId, "v2-runtime", programId],
        }),
        queryClient.invalidateQueries({
          queryKey: ["programs", ownerId, "published-workspace", programId],
        }),
        queryClient.invalidateQueries({
          queryKey: ["programs", ownerId, "v2-revisions", programId],
        }),
      ]);
      onClose();
    },
  });
  const removeBlocked = () => {
    const blocked = new Set(
      revisionHardConflicts(preview)
        .map((conflict) => conflict.commandId)
        .filter((id): id is string => !!id),
    );
    setCommands((current) => reduceRevisionCommands(current, blocked));
    setPreview(undefined);
    setReviewing(false);
  };
  const blockedIds = new Set(
    revisionHardConflicts(preview)
      .map((item) => item.commandId)
      .filter(Boolean),
  );
  const offlineBlocked = revisionHardConflicts(preview).some((item) =>
    ["downloaded_unreconciled", "offline_execution_evidence_unverified"].includes(item.code),
  );
  const busy = previewMutation.isPending || commitMutation.isPending || saveMutation.isPending;
  const uncertain =
    !!proposalMode &&
    commitMutation.isError &&
    !(
      commitMutation.error instanceof ClientResponseError &&
      commitMutation.error.status >= 400 &&
      commitMutation.error.status < 500
    );
  const insertOnly = commands.length > 0 && commands.every((command) => command.kind === "insert");
  const heading = leave
    ? "Leave unsaved revision?"
    : showDrafts
      ? "Schedule drafts"
      : showHistory
        ? "Publication history"
        : reviewing && preview
          ? offlineBlocked
            ? "Resolve revision conflict"
            : insertOnly
              ? "Add future training"
              : "Reschedule preview"
          : initialTargetId && target
            ? "Adjust " + titleFor(target)
            : operation === "insert"
              ? "Add future training"
              : "Revise active program";
  const docked = !!initialTargetId && !showHistory && !reviewing;
  return (
    <Dialog.Root
      open
      onOpenChange={(event) => !event.open && !busy && !uncertain && requestClose()}
      size="xl"
      scrollBehavior="inside"
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner
          justifyContent={docked ? "end" : undefined}
          alignItems={docked ? "stretch" : undefined}
          p={docked ? "0" : undefined}
        >
          <Dialog.Content
            w={docked ? "100vw" : "calc(100vw - 2rem)"}
            maxW={docked ? "34rem" : "1120px"}
            minW="0"
            h={docked ? "100dvh" : undefined}
            maxH={docked ? "100dvh" : undefined}
            m={docked ? "0" : undefined}
            borderRadius={docked ? "0" : undefined}
          >
            <Dialog.Header>
              <Stack gap="2" w="full">
                <Flex align="center" justify="space-between" wrap="wrap" gap="2">
                  <Dialog.Title fontSize="2xl">{heading}</Dialog.Title>
                  <Flex gap="2" wrap="wrap">
                    {!proposalMode && !leave && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || dirty || uncertain}
                        onClick={() => {
                          setShowDrafts(!showDrafts);
                          setInspectedDraft(undefined);
                        }}
                      >
                        {showDrafts ? "Back to revision" : "Schedule drafts"}
                      </Button>
                    )}
                    {!showDrafts && !leave && !proposalMode && !readOnly && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => setShowHistory(!showHistory)}
                      >
                        {showHistory ? "Back to revision" : "Publication history"}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy || uncertain}
                      onClick={requestClose}
                    >
                      Close
                    </Button>
                  </Flex>
                </Flex>
                <Text fontSize="sm" color="fg.muted">
                  {showHistory
                    ? "Inspect changes to the active plan without rewriting training history."
                    : offlineBlocked && reviewing
                      ? "Do not discard or replace a workout that may be held by an offline device."
                      : reviewing
                        ? "Review downstream changes and hard constraints before committing a schedule revision."
                        : docked && target
                          ? "Current: " +
                            target.plannedLocalDate +
                            " · Publication v" +
                            publicationVersion
                          : "Prepare future changes without modifying previously published seals."}
                </Text>
              </Stack>
            </Dialog.Header>
            <Dialog.Body>
              {saveMutation.isError && (
                <Notice role="alert">
                  {errorMessage(saveMutation.error, "Unable to save schedule draft.")}
                </Notice>
              )}
              {leave ? (
                <Stack gap="3">
                  <Text>
                    Unsaved commands have not changed your program. Save the command set or discard
                    the unsaved changes.
                  </Text>
                  <Flex justify="end" gap="2" wrap="wrap">
                    <Button variant="outline" disabled={busy} onClick={() => setLeave(false)}>
                      Keep editing
                    </Button>
                    <Button variant="outline" disabled={busy} onClick={onClose}>
                      Discard unsaved changes
                    </Button>
                    {(commands.length > 0 || (directInsert && insertReady)) && (
                      <Button
                        colorPalette="teal"
                        loading={saveMutation.isPending}
                        disabled={authorityChanged || busy}
                        onClick={saveDraft}
                      >
                        Save draft
                      </Button>
                    )}
                  </Flex>
                </Stack>
              ) : showDrafts ? (
                <Stack gap="3">
                  <Text color="fg.muted" fontSize="sm">
                    Drafts do not change the published schedule. Resume against the same authority
                    for a fresh preview.
                  </Text>
                  {drafts.isPending && <Notice role="status">Loading schedule drafts…</Notice>}
                  {drafts.isError && (
                    <Notice role="alert">
                      Schedule drafts could not be loaded.{" "}
                      <Button size="xs" onClick={() => void drafts.refetch()}>
                        Retry
                      </Button>
                    </Notice>
                  )}
                  {drafts.data?.length === 0 && <Text>No saved schedule drafts.</Text>}
                  {drafts.data?.map((draft) => {
                    const resumable =
                      !readOnly &&
                      !authorityChanged &&
                      draft.state === "current" &&
                      draft.expectedPublicationVersion === publicationVersion &&
                      draft.expectedAuthorityBasis === authorityBasis;
                    return (
                      <Panel key={draft.draftId} gap="2" p="3">
                        <Flex align="center" gap="2" wrap="wrap">
                          <Heading size="sm">
                            v{draft.expectedPublicationVersion} · {draft.commands.length}{" "}
                            {draft.commands.length === 1 ? "change" : "changes"}
                          </Heading>
                          <Badge colorPalette={resumable ? "teal" : "gray"}>
                            {resumable ? "Current" : "Stale · inspection only"}
                          </Badge>
                        </Flex>
                        <Text fontSize="xs" color="fg.muted">
                          {draft.created}
                        </Text>
                        {draft.commands.map((command) => (
                          <Text key={command.commandId} fontSize="sm">
                            {describeCommand(command, workouts, cycles).title} ·{" "}
                            {describeCommand(command, workouts, cycles).detail}
                          </Text>
                        ))}
                        <Flex gap="2">
                          {resumable && (
                            <Button
                              size="sm"
                              colorPalette="teal"
                              onClick={() => resumeDraft(draft)}
                            >
                              Resume draft
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              setInspectedDraft(
                                inspectedDraft?.draftId === draft.draftId ? undefined : draft,
                              )
                            }
                          >
                            Inspect original commands
                          </Button>
                        </Flex>
                        {inspectedDraft?.draftId === draft.draftId && (
                          <Stack gap="2">
                            {!resumable && (
                              <Notice>
                                Publication authority has changed or is closed. Start a new
                                revision; these commands cannot be rebased automatically.
                              </Notice>
                            )}
                            <Box
                              as="pre"
                              fontSize="xs"
                              whiteSpace="pre-wrap"
                              overflowWrap="anywhere"
                            >
                              {JSON.stringify(draft.commands, null, 2)}
                            </Box>
                          </Stack>
                        )}
                      </Panel>
                    );
                  })}
                </Stack>
              ) : showHistory ? (
                <PublicationHistory
                  history={history.data ?? []}
                  loading={history.isPending}
                  error={history.isError}
                  version={publicationVersion}
                  workouts={workouts}
                  completed={completed}
                  onCompensate={
                    readOnly
                      ? undefined
                      : (id) => {
                          setOperation("compensate");
                          setReceiptId(id);
                          setReviewing(false);
                          setShowHistory(false);
                          resetPreview();
                        }
                  }
                />
              ) : reviewing && preview ? (
                <RevisionReview
                  proposalMode={!!proposalMode}
                  uncertain={uncertain}
                  preview={preview}
                  commands={commands}
                  workouts={workouts}
                  cycles={cycles}
                  currentVersion={authorityChanged ? -1 : publicationVersion}
                  offlineBlocked={offlineBlocked}
                  canRemoveBlocked={blockedIds.size > 0}
                  pending={busy}
                  onDiscard={requestClose}
                  onSave={!proposalMode && !authorityChanged ? saveDraft : undefined}
                  onRetry={() => {
                    if (authorityChanged) return;
                    resetPreview();
                    setReviewing(false);
                    previewMutation.mutate();
                  }}
                  error={
                    commitMutation.isError
                      ? errorMessage(
                          commitMutation.error,
                          uncertain
                            ? "Save outcome is uncertain. Retry the same proposed decision."
                            : proposalMode
                              ? "Unable to save proposed decision."
                              : "Unable to publish revision.",
                        )
                      : previewMutation.isError
                        ? errorMessage(previewMutation.error, "Unable to refresh preview.")
                        : undefined
                  }
                  onBack={() => setReviewing(false)}
                  onRemoveBlocked={removeBlocked}
                  onCommit={() => commitMutation.mutate()}
                />
              ) : (
                <Stack gap="2">
                  {authorityChanged && (
                    <Notice role="alert">
                      The selected publication changed. Close this revision and start a new one.
                    </Notice>
                  )}
                  {!dirty && commands.length > 0 && (
                    <Notice role="status">
                      Saved draft loaded. Preview changes again before confirmation.
                    </Notice>
                  )}
                  <Grid
                    templateColumns={{
                      base: "minmax(0, 1fr)",
                      lg: docked ? "minmax(0,1fr)" : "minmax(0, 2fr) minmax(0, 1fr)",
                    }}
                    gap="2"
                    alignItems="start"
                  >
                    <Panel gap="3" p="3" borderRadius="md" minW="0">
                      {!docked && (
                        <Text fontSize="sm" color="fg.muted">
                          Current v{publicationVersion} · Proposed v{publicationVersion + 1}
                        </Text>
                      )}
                      {!directInsert && (
                        <Stack gap="2">
                          <Heading as="h3" size="sm">
                            Operation
                          </Heading>
                          <NativeSelect.Root>
                            <NativeSelect.Field
                              value={operation}
                              onChange={(event) => {
                                setOperation(event.target.value as Operation);
                                setTargetId("");
                                setValue("");
                                setSourceId("");
                                setSourceApproved(false);
                                setSourceTargets([]);
                                setPlacementScope("occurrence");
                                resetPreview();
                              }}
                            >
                              {operations
                                .filter(
                                  (item) =>
                                    !proposalMode ||
                                    (item.kind !== "compensate" &&
                                      (proposalMode.scope === "source-prescription"
                                        ? item.kind === "edit-source"
                                        : proposalMode.scope === "occurrence"
                                          ? item.kind !== "edit-source"
                                          : true)),
                                )
                                .map((item) => (
                                  <option key={item.kind} value={item.kind}>
                                    {item.label}
                                  </option>
                                ))}
                            </NativeSelect.Field>
                            <NativeSelect.Indicator />
                          </NativeSelect.Root>
                        </Stack>
                      )}
                      {placement && (
                        <NativeSelect.Root>
                          <NativeSelect.Field
                            aria-label="Revision scope"
                            value={placementScope}
                            onChange={(event) => {
                              setPlacementScope(
                                event.target.value as "occurrence" | "contribution",
                              );
                              setTargetId("");
                            }}
                          >
                            <option value="occurrence">Whole workout</option>
                            <option value="contribution">Individual contribution</option>
                          </NativeSelect.Field>
                          <NativeSelect.Indicator />
                        </NativeSelect.Root>
                      )}
                      {placement && !wholeWorkout && (
                        <Text fontSize="xs" color="fg.muted">
                          A non-host member can be skipped or moved independently when scheduling
                          constraints permit. The other members stay in the original workout.
                        </Text>
                      )}
                      {operation !== "resize-cycle" &&
                        operation !== "compensate" &&
                        operation !== "edit-source" && (
                          <NativeSelect.Root>
                            <NativeSelect.Field
                              aria-label="Revision target"
                              value={targetId}
                              onChange={(event) => setTargetId(event.target.value)}
                            >
                              <option value="">
                                {operation === "insert"
                                  ? "Select source track / session"
                                  : wholeWorkout
                                    ? "Select whole workout"
                                    : "Select session"}
                              </option>
                              {wholeWorkout
                                ? editableWorkouts.flatMap((workout) =>
                                    workout.members[0]
                                      ? [
                                          <option
                                            key={workout.executionId}
                                            value={workout.members[0].contributionIdentity}
                                          >
                                            {workout.plannedLocalDate} · {titleFor(workout)}
                                          </option>,
                                        ]
                                      : [],
                                  )
                                : editableWorkouts.flatMap((workout) =>
                                    workout.members
                                      .filter(
                                        (item) =>
                                          !placement ||
                                          workout.members.length === 1 ||
                                          (workout.members.some(
                                            (m) => m.contributionIdentity === workout.hostIdentity,
                                          ) &&
                                            item.contributionIdentity !== workout.hostIdentity),
                                      )
                                      .map((item) => (
                                        <option
                                          key={item.contributionIdentity}
                                          value={item.contributionIdentity}
                                        >
                                          {workout.plannedLocalDate} · {item.title}
                                          {operation === "insert" &&
                                            " · " +
                                              (cycles
                                                .flatMap((cycle) => cycle.assignments)
                                                .find(
                                                  (assignment) =>
                                                    assignment.contributionIdentity ===
                                                    item.contributionIdentity,
                                                )?.trackName ?? item.trackKey)}
                                        </option>
                                      )),
                                  )}
                            </NativeSelect.Field>
                            <NativeSelect.Indicator />
                          </NativeSelect.Root>
                        )}
                      {operation === "move" || operation === "insert" ? (
                        <Input
                          type="date"
                          aria-label="Destination date"
                          min={minimumDate}
                          value={value}
                          onChange={(event) => setValue(event.target.value)}
                        />
                      ) : operation === "postpone" || operation === "resize-cycle" ? (
                        <Input
                          type="number"
                          min="1"
                          aria-label={
                            operation === "postpone" ? "Postpone days" : "New cycle day count"
                          }
                          value={value}
                          onChange={(event) => setValue(event.target.value)}
                        />
                      ) : null}
                      {(operation === "insert" ||
                        operation === "replace-prescription" ||
                        operation === "edit-source") && (
                        <NativeSelect.Root disabled={templates.isPending || templates.isError}>
                          <NativeSelect.Field
                            aria-label="Prescription source"
                            value={sourceId}
                            onChange={(event) => {
                              setSourceId(event.target.value);
                              setSourceApproved(false);
                            }}
                          >
                            <option value="">
                              {templates.isPending
                                ? "Loading prescriptions…"
                                : "Select prescription"}
                            </option>
                            {(templates.data ?? []).map((template) => (
                              <option key={template.id} value={template.id}>
                                {template.name}
                              </option>
                            ))}
                          </NativeSelect.Field>
                          <NativeSelect.Indicator />
                        </NativeSelect.Root>
                      )}
                      {operation === "resize-cycle" && (
                        <NativeSelect.Root>
                          <NativeSelect.Field
                            aria-label="Cycle"
                            value={targetId}
                            onChange={(event) => setTargetId(event.target.value)}
                          >
                            <option value="">Select cycle</option>
                            {cycles.map((cycle, index) => (
                              <option key={cycle.key} value={cycle.key}>
                                Cycle {index + 1} · {cycle.startLocalDate} – {cycle.endLocalDate}
                              </option>
                            ))}
                          </NativeSelect.Field>
                          <NativeSelect.Indicator />
                        </NativeSelect.Root>
                      )}
                      {operation === "compensate" && (
                        <NativeSelect.Root disabled={history.isPending || history.isError}>
                          <NativeSelect.Field
                            aria-label="Revision to compensate"
                            value={receiptId}
                            onChange={(event) => setReceiptId(event.target.value)}
                          >
                            <option value="">
                              {history.isPending ? "Loading revision history…" : "Select revision"}
                            </option>
                            {(history.data ?? []).map((revision) => (
                              <option
                                key={revision.revisionReceiptId}
                                value={revision.revisionReceiptId}
                              >
                                Publication {revision.previousPublicationVersion} →{" "}
                                {revision.publicationVersion} · {revision.changeCount} changes ·{" "}
                                {revision.kinds.join(", ")}
                              </option>
                            ))}
                          </NativeSelect.Field>
                          <NativeSelect.Indicator />
                        </NativeSelect.Root>
                      )}
                      {operation === "edit-source" && (
                        <Stack gap="2">
                          <Text fontSize="sm" fontWeight="medium">
                            Select occurrences to update
                          </Text>
                          <Box
                            maxH="220px"
                            overflowY="auto"
                            borderWidth="1px"
                            p="2"
                            borderRadius="md"
                          >
                            <Stack gap="2">
                              {editableWorkouts.flatMap((workout) =>
                                workout.members.map((item) => (
                                  <label key={item.contributionIdentity}>
                                    <input
                                      type="checkbox"
                                      checked={sourceTargets.includes(item.contributionIdentity)}
                                      disabled={
                                        sourceTargets.length >= 100 &&
                                        !sourceTargets.includes(item.contributionIdentity)
                                      }
                                      onChange={(event) => {
                                        setSourceApproved(false);
                                        setSourceTargets((current) =>
                                          event.target.checked
                                            ? [...current, item.contributionIdentity]
                                            : current.filter(
                                                (id) => id !== item.contributionIdentity,
                                              ),
                                        );
                                      }}
                                    />{" "}
                                    {workout.plannedLocalDate} · {item.title}
                                  </label>
                                )),
                              )}
                            </Stack>
                          </Box>
                          <label>
                            <input
                              type="checkbox"
                              checked={sourceApproved}
                              onChange={(event) => setSourceApproved(event.target.checked)}
                            />{" "}
                            Apply the selected library prescription to {sourceTargets.length}{" "}
                            selected occurrences only. The library template and unselected workouts
                            stay unchanged.
                          </label>
                        </Stack>
                      )}
                      <Textarea
                        aria-label="Revision reason"
                        placeholder="Reason (optional)"
                        value={reason}
                        onChange={(event) => setReason(event.target.value)}
                      />
                      {!directInsert && (
                        <Flex justify="space-between" wrap="wrap" gap="2">
                          <Text fontSize="sm" color="fg.muted">
                            {target ? titleFor(target) : ""}
                          </Text>
                          <Button
                            size="sm"
                            disabled={
                              busy ||
                              (operation === "edit-source" &&
                                (!sourceApproved || !sourceTargets.length || !sourceId))
                            }
                            onClick={addCommand}
                          >
                            Add operation
                          </Button>
                        </Flex>
                      )}
                      {commands.length > 0 && (
                        <Panel gap="2" bg="bg.subtle">
                          <Heading as="h3" size="sm">
                            Command set ({commands.length})
                          </Heading>
                          {commands.map((command) => (
                            <Flex
                              key={command.commandId}
                              justify="space-between"
                              gap="2"
                              align="center"
                            >
                              <Text fontSize="sm">
                                {describeCommand(command, workouts, cycles).title} ·{" "}
                                {describeCommand(command, workouts, cycles).detail}
                              </Text>
                              <Button
                                size="xs"
                                variant="ghost"
                                onClick={() => {
                                  setCommands((current) =>
                                    current.filter((item) => item.commandId !== command.commandId),
                                  );
                                  resetPreview();
                                }}
                              >
                                Remove
                              </Button>
                            </Flex>
                          ))}
                        </Panel>
                      )}
                    </Panel>
                    <Panel gap="2" p="3" borderRadius="md" minW="0">
                      <Heading size="sm">Placement impact</Heading>
                      <Text fontSize="sm" color="fg.muted">
                        Preview validates availability, protected rest and offline execution
                        evidence. Completed workouts stay protected; the active plan does not change
                        until a verified successor is confirmed.
                      </Text>
                    </Panel>
                  </Grid>
                  {previewMutation.isError && (
                    <Notice role="alert">
                      {errorMessage(previewMutation.error, "Unable to preview revision.")}
                    </Notice>
                  )}
                  <Flex justify="end" gap="2" wrap="wrap">
                    <Button variant="outline" onClick={requestClose}>
                      Cancel
                    </Button>
                    {!proposalMode && (
                      <Button
                        variant="outline"
                        loading={saveMutation.isPending}
                        disabled={
                          !(directInsert ? insertReady : commands.length) ||
                          busy ||
                          authorityChanged
                        }
                        onClick={saveDraft}
                      >
                        Save draft
                      </Button>
                    )}
                    <Button
                      colorPalette="teal"
                      loading={previewMutation.isPending}
                      disabled={
                        !(directInsert ? insertReady : commands.length) || busy || authorityChanged
                      }
                      onClick={previewChanges}
                    >
                      Preview changes
                    </Button>
                  </Flex>
                </Stack>
              )}
            </Dialog.Body>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
};

const SectionHeading = ({ children }: { children: string }) => (
  <Heading size="sm" color="teal.fg" textTransform="uppercase" letterSpacing="wide">
    {children}
  </Heading>
);
const AuditRow = ({ label, value }: { label: string; value: string }) => (
  <Flex justify="space-between" align="start" gap="3" wrap="wrap" borderBottomWidth="1px" pb="2">
    <Text fontSize="sm" color="fg.muted">
      {label}
    </Text>
    <Text fontSize="sm" fontWeight="medium" overflowWrap="anywhere">
      {value}
    </Text>
  </Flex>
);
const describeCommand = (
  command: V2RevisionCommand,
  workouts: PublishedWorkout[],
  cycles: PublishedCycle[],
) => {
  const identity =
    "contributionIdentity" in command
      ? command.contributionIdentity
      : "targetIdentity" in command
        ? command.targetIdentity
        : "futureOccurrenceIds" in command
          ? command.futureOccurrenceIds[0]
          : undefined;
  const workout = workouts.find((w) => w.members.some((m) => m.contributionIdentity === identity));
  const member = workout?.members.find((m) => m.contributionIdentity === identity);
  const label = operations.find((item) => item.kind === command.kind)?.label ?? command.kind;
  let detail = workout ? workout.plannedLocalDate : "";
  if (command.kind === "move") detail += " → " + command.toLocalDate;
  if (command.kind === "postpone") detail += " · +" + command.postponeDays + " days";
  if (command.kind === "insert") detail = "Effective date " + command.localDate;
  if (command.kind === "resize-cycle") {
    const cycle = cycles.find((item) => item.key === command.cycleId);
    detail =
      (cycle ? cycle.startLocalDate + " – " + cycle.endLocalDate + " · " : "") +
      command.newDayCount +
      " days";
  }
  if (command.kind === "compensate") detail = "Revision receipt " + command.revisionReceiptId;
  if (command.kind === "edit-source")
    detail = command.futureOccurrenceIds.length + " explicitly selected occurrences";
  return {
    title:
      label +
      (member && command.kind !== "edit-source"
        ? " · " +
          (command.scope === "occurrence" && ["move", "postpone", "skip"].includes(command.kind)
            ? titleFor(workout)
            : member.title)
        : ""),
    detail,
  };
};
const PublicationHistory = ({
  history,
  loading,
  error,
  version,
  workouts,
  completed,
  onCompensate,
}: {
  history: V2RevisionHistoryItem[];
  loading: boolean;
  error: boolean;
  version: number;
  workouts: PublishedWorkout[];
  completed: Set<string>;
  onCompensate?: (id: string) => void;
}) => (
  <Stack gap="4">
    <Grid
      templateColumns={{
        base: "minmax(0, 1fr)",
        lg: "minmax(0, 2fr) minmax(0, 1fr)",
      }}
      gap="4"
      alignItems="start"
    >
      <Panel gap="3" minW="0">
        <SectionHeading>Version history</SectionHeading>
        <AuditRow label="Active selection" value={"v" + version} />
        {loading && <Notice role="status">Loading publication history…</Notice>}
        {error && <Notice role="alert">Publication history could not be loaded.</Notice>}
        {!loading &&
          !error &&
          history.map((revision) => (
            <Box key={revision.revisionReceiptId} bg="bg.subtle" borderRadius="md" p="3">
              <Stack gap="2">
                <Flex gap="2" align="center" wrap="wrap">
                  <Heading size="sm">v{revision.publicationVersion}</Heading>
                  {version === revision.publicationVersion && (
                    <Badge colorPalette="teal">Active selection</Badge>
                  )}
                  <Text fontSize="xs" color="fg.muted">
                    {revision.created}
                  </Text>
                </Flex>
                <Text fontSize="sm">
                  {revision.changeCount} changes ·{" "}
                  {revision.kinds.map((kind) => kind.replaceAll("-", " ")).join(", ")}
                </Text>
                <Text fontSize="xs" color="fg.muted" overflowWrap="anywhere">
                  Receipt: {revision.revisionReceiptId}
                </Text>
                {onCompensate && (
                  <Button
                    size="sm"
                    variant="outline"
                    alignSelf="start"
                    onClick={() => onCompensate(revision.revisionReceiptId)}
                  >
                    Preview compensating revision
                  </Button>
                )}
              </Stack>
            </Box>
          ))}
        {!loading && !error && <AuditRow label="Initial publication" value="v1" />}
      </Panel>
      <Stack gap="4">
        <Panel gap="3" minW="0">
          <SectionHeading>Historical executions</SectionHeading>
          <Text fontSize="sm" color="fg.muted">
            Completed executions in the current published plan retain their original seals.
          </Text>
          {workouts.filter((workout) => completed.has(workout.executionId)).length === 0 ? (
            <Text fontSize="sm">No completed executions reported.</Text>
          ) : (
            <Stack gap="2" maxH="240px" overflowY="auto">
              {workouts
                .filter((workout) => completed.has(workout.executionId))
                .map((workout) => (
                  <AuditRow
                    key={workout.executionId}
                    label={workout.plannedLocalDate + " · " + titleFor(workout)}
                    value="Completed"
                  />
                ))}
            </Stack>
          )}
        </Panel>
        <Panel gap="3">
          <SectionHeading>Audit</SectionHeading>
          <Text fontSize="sm">
            Publication and selection receipts are recorded. Compensating revisions create a new
            publication; they do not rewrite history.
          </Text>
        </Panel>
      </Stack>
    </Grid>
  </Stack>
);
const RevisionReview = ({
  preview,
  commands,
  workouts,
  cycles,
  currentVersion,
  offlineBlocked,
  canRemoveBlocked,
  pending,
  error,
  onBack,
  onRemoveBlocked,
  onCommit,
  onDiscard,
  onSave,
  onRetry,
  proposalMode,
  uncertain,
}: {
  proposalMode: boolean;
  uncertain: boolean;
  preview: V2RevisionPreview;
  commands: V2RevisionCommand[];
  workouts: PublishedWorkout[];
  cycles: PublishedCycle[];
  currentVersion: number;
  offlineBlocked: boolean;
  canRemoveBlocked: boolean;
  pending: boolean;
  error?: string;
  onBack: () => void;
  onRemoveBlocked: () => void;
  onCommit: () => void;
  onDiscard: () => void;
  onSave?: () => void;
  onRetry: () => void;
}) => {
  const hard = revisionHardConflicts(preview);
  const blocked =
    !revisionCanCommit(preview, commands) || preview.publicationVersion !== currentVersion;
  const inserts = commands.every((command) => command.kind === "insert");
  return (
    <Stack gap="2">
      <Grid
        templateColumns={{
          base: "minmax(0,1fr)",
          sm: "repeat(2,minmax(0,1fr))",
          lg: "repeat(4,minmax(0,1fr))",
        }}
        gap="2"
      >
        {[
          ["History", "Protected", "Completed evidence retained"],
          ["Future changes", String(preview.changes.length), "Returned by authoritative preview"],
          [
            "Publication",
            "v" + preview.proposedPublicationVersion,
            "Based on v" + preview.publicationVersion,
          ],
          [
            "Validation",
            blocked ? "Blocked" : "Ready to confirm",
            hard.length + " blocking issues",
          ],
        ].map(([label, value, detail]) => (
          <Panel key={label} p="3" gap="1" borderRadius="md">
            <Text fontSize="xs" color="fg.muted">
              {label}
            </Text>
            <Heading size="lg">{value}</Heading>
            <Text fontSize="xs" color="fg.muted">
              {detail}
            </Text>
          </Panel>
        ))}
      </Grid>
      <Panel gap="2" p="3" borderRadius="md" minW="0">
        <Heading size="sm">Proposed operation</Heading>
        {commands.map((command) => {
          const description = describeCommand(command, workouts, cycles);
          return (
            <Flex key={command.commandId} gap="3" align="center" wrap="wrap">
              <Badge colorPalette="blue">{command.scope.replaceAll("-", " ")}</Badge>
              <Text fontSize="sm" fontWeight="medium">
                {description.title} · {description.detail}
              </Text>
            </Flex>
          );
        })}
      </Panel>
      <Grid
        templateColumns={{
          base: "minmax(0, 1fr)",
          lg: "minmax(0, 2fr) minmax(0, 1fr)",
        }}
        gap="4"
        alignItems="start"
      >
        <Panel gap="2" p="3" borderRadius="md" minW="0">
          <Heading size="md">
            {offlineBlocked ? "Conflict · Blocking" : "Review what changes"}
          </Heading>
          {preview.changes.map((change) => {
            const workout = workouts.find((w) =>
              w.members.some((m) => m.contributionIdentity === change.identity),
            );
            const member = workout?.members.find((m) => m.contributionIdentity === change.identity);
            return (
              <Grid
                key={change.identity + ":" + change.kind}
                templateColumns={{
                  base: "minmax(0,1fr)",
                  md: "minmax(0,1.5fr) minmax(0,1fr) minmax(0,1fr)",
                }}
                borderBottomWidth="1px"
                py="2"
                gap="2"
              >
                <Stack gap="0">
                  <Text fontWeight="medium" fontSize="sm">
                    {member?.title ??
                      (change.kind === "insert" ? "New execution" : change.trackKey)}
                  </Text>
                  <Text color="fg.muted" fontSize="xs">
                    {change.kind.replaceAll("-", " ")}
                  </Text>
                </Stack>
                <Stack gap="0">
                  <Text fontSize="xs" color="fg.muted">
                    Before
                  </Text>
                  <Text fontSize="sm">
                    {change.before.plannedLocalDate || "—"} · {change.before.state}
                  </Text>
                </Stack>
                <Stack gap="0">
                  <Text fontSize="xs" color="fg.muted">
                    After
                  </Text>
                  <Text fontSize="sm">
                    {change.after.plannedLocalDate || "—"} · {change.after.state}
                  </Text>
                  {change.after.prescriptionSourceId && (
                    <Text fontSize="xs" color="fg.muted" overflowWrap="anywhere">
                      Source {change.after.prescriptionSourceId}
                    </Text>
                  )}
                </Stack>
              </Grid>
            );
          })}
          {!preview.changes.length && (
            <Text fontSize="sm" color="fg.muted">
              No eligible occurrence changes returned by the preview.
            </Text>
          )}
          {preview.conflicts.map((conflict, index) => {
            const command = commands.find((item) => item.commandId === conflict.commandId);
            return (
              <Box
                key={index}
                role="alert"
                bg="bg.subtle"
                borderStartWidth="3px"
                borderStartColor={conflict.severity === "hard" ? "red.solid" : "orange.solid"}
                p="3"
                borderRadius="sm"
              >
                <Text fontSize="sm" fontWeight="semibold">
                  {conflict.code === "downloaded_unreconciled"
                    ? "Offline execution evidence unverified"
                    : conflict.message || conflict.code.replaceAll("_", " ")}
                </Text>
                {command && (
                  <Text fontSize="xs" color="fg.muted">
                    {describeCommand(command, workouts, cycles).title} ·{" "}
                    {describeCommand(command, workouts, cycles).detail}
                  </Text>
                )}
              </Box>
            );
          })}
          {blocked && (
            <Box bg="bg.subtle" borderRadius="md" p="3">
              <Stack gap="3">
                <Heading size="sm">Choose a resolution</Heading>
                <Flex gap="2" wrap="wrap">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending || uncertain}
                    onClick={onBack}
                  >
                    Edit operations
                  </Button>
                  {canRemoveBlocked && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pending || uncertain}
                      onClick={onRemoveBlocked}
                    >
                      Retain blocked occurrences
                    </Button>
                  )}
                  {offlineBlocked && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pending || uncertain}
                      onClick={onRetry}
                    >
                      Review after sync
                    </Button>
                  )}
                </Flex>
                <Text fontSize="xs" color="fg.muted">
                  Nothing changes until reviewed and confirmed. Removing blocked operations requires
                  a new preview.
                </Text>
              </Stack>
            </Box>
          )}
          {error && <Notice role="alert">{error}</Notice>}
        </Panel>
        <Stack gap="2">
          <Panel gap="2" p="3" borderRadius="md">
            <Heading size="md">
              {offlineBlocked ? "Affected execution" : inserts ? "Impact" : "Publication checks"}
            </Heading>
            <AuditRow label="Current authority" value={"v" + preview.publicationVersion} />
            <AuditRow label="Proposed authority" value={"v" + preview.proposedPublicationVersion} />
            <AuditRow
              label="Change scope"
              value={[...new Set(commands.map((c) => c.scope.replaceAll("-", " ")))].join(", ")}
            />
            <AuditRow label="History retained" value="Completed evidence protected" />
            <AuditRow
              label="Boundary impact"
              value={
                commands.some((c) => c.kind === "resize-cycle")
                  ? "Cycle change requested"
                  : "No cycle resize requested"
              }
            />
            {offlineBlocked && (
              <Text fontSize="sm">
                The existing execution remains authoritative. A device may hold an unsynchronized
                attempt.
              </Text>
            )}
          </Panel>
          <Panel gap="2" p="3" borderRadius="md">
            <SectionHeading>{offlineBlocked ? "Resolution" : "Decision"}</SectionHeading>
            <Text fontSize="sm" color={hard.length ? "orange.fg" : "fg.muted"}>
              {offlineBlocked
                ? "Sync the device and release unused authority before re-evaluating. Do not discard pending results."
                : hard.length
                  ? "No automatic reflow. Conflicts must be resolved before commit."
                  : proposalMode
                    ? "Save the proposal for a separate explicit publication decision."
                    : "Review the complete change set before confirming the successor."}
            </Text>
            <Flex gap="2" wrap="wrap">
              {!blocked && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending || uncertain}
                  onClick={onBack}
                >
                  Edit operations
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={pending || uncertain}
                onClick={onDiscard}
              >
                Discard preview
              </Button>
            </Flex>
          </Panel>
        </Stack>
      </Grid>
      <Flex
        position="sticky"
        bottom="0"
        bg="bg.panel"
        borderTopWidth="1px"
        py="2"
        justify="space-between"
        align="center"
        wrap="wrap"
        gap="2"
      >
        <Badge colorPalette={blocked ? "red" : "teal"}>
          {blocked ? "Blocked" : "Ready to confirm"}
        </Badge>
        <Flex gap="2" wrap="wrap">
          {onSave && (
            <Button variant="outline" disabled={pending || uncertain} onClick={onSave}>
              Save draft
            </Button>
          )}
          <Button
            colorPalette="teal"
            loading={pending}
            disabled={blocked || pending}
            onClick={onCommit}
          >
            {proposalMode
              ? uncertain
                ? "Retry same proposed decision"
                : "Save proposed decision"
              : inserts
                ? "Confirm addition"
                : "Confirm revision"}
          </Button>
        </Flex>
      </Flex>
    </Stack>
  );
};
