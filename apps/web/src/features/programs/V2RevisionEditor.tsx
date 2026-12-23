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
    onClose: () => void;
};

type Operation = V2RevisionCommand["kind"];
const operations: { kind: Operation; label: string }[] = [
    { kind: "move", label: "Move session" },
    { kind: "postpone", label: "Postpone session" },
    { kind: "skip", label: "Skip session" },
    { kind: "insert", label: "Insert session" },
    { kind: "replace-prescription", label: "Replace prescription" },
    { kind: "edit-source", label: "Edit source prescription" },
    { kind: "resize-cycle", label: "Resize cycle" },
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
    onClose,
}: Props) => {
    const [operation, setOperation] = useState<Operation>("move");
    const [targetId, setTargetId] = useState("");
    const [value, setValue] = useState("");
    const [sourceId, setSourceId] = useState("");
    const [receiptId, setReceiptId] = useState("");
    const [reason, setReason] = useState("");
    const [commands, setCommands] = useState<V2RevisionCommand[]>([]);
    const [preview, setPreview] = useState<V2RevisionPreview>();
    const [reviewing, setReviewing] = useState(false);
    const [showHistory, setShowHistory] = useState(initialHistory);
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
    const target = workouts.find(
        (workout) =>
            workout.executionId === targetId ||
            workout.members.some(
                (member) => member.contributionIdentity === targetId,
            ),
    );
    const member = target?.members.find(
        (item) => item.contributionIdentity === targetId,
    );
    const resetPreview = () => setPreview(undefined);
    const addCommand = () => {
        const id = commandId();
        let command: V2RevisionCommand;
        if (operation === "move") {
            if (!member || !dateValid(value)) return;
            command = {
                commandId: id,
                scope: "contribution",
                kind: "move",
                contributionIdentity: member.contributionIdentity,
                toLocalDate: value,
                ...(reason.trim() ? { reason: reason.trim() } : {}),
            };
        } else if (operation === "postpone") {
            if (!member || !Number.isInteger(Number(value)) || Number(value) < 1)
                return;
            command = {
                commandId: id,
                scope: "contribution",
                kind: "postpone",
                contributionIdentity: member.contributionIdentity,
                postponeDays: Number(value),
                ...(reason.trim() ? { reason: reason.trim() } : {}),
            };
        } else if (operation === "skip") {
            if (!member) return;
            command = {
                commandId: id,
                scope: "contribution",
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
            if (!member || !sourceId.trim() || !sourceApproved) return;
            command = {
                commandId: id,
                scope: "source-prescription",
                kind: "edit-source",
                sourcePrescriptionId: sourceId.trim(),
                futureOccurrenceIds: [member.contributionIdentity],
                ...(reason.trim() ? { reason: reason.trim() } : {}),
            };
        } else if (operation === "resize-cycle") {
            if (
                !value ||
                !Number.isInteger(Number(value)) ||
                Number(value) < 1 ||
                !targetId.trim()
            )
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
    };
    const previewMutation = useMutation({
        mutationFn: () =>
            v2RevisionApi.preview(
                programId,
                revisionPreviewInput(commands, publicationVersion, authorityBasis),
            ),
        onSuccess: (result) => {
            setPreview(result);
            setCommitId(`revision-publish:${crypto.randomUUID()}`);
            setReviewing(true);
        },
    });
    const commitMutation = useMutation({
        mutationFn: () => {
            if (!preview) throw Error("Preview required.");
            return v2RevisionApi.commit(programId, {
                operationId: commitId,
                previewId: preview.previewId,
                previewHash: preview.previewHash,
                expectedPublicationVersion: preview.publicationVersion,
                expectedAuthorityBasis: authorityBasis,
                commands,
            });
        },
        onSuccess: async () => {
            await Promise.all([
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
        [
            "downloaded_unreconciled",
            "offline_execution_evidence_unverified",
        ].includes(item.code),
    );
    const busy = previewMutation.isPending || commitMutation.isPending;
    const insertOnly =
        commands.length > 0 &&
        commands.every((command) => command.kind === "insert");
    const heading = showHistory
        ? "Publication history"
        : reviewing && preview
            ? offlineBlocked
                ? "Resolve revision conflict"
                : insertOnly
                    ? "Add future training"
                    : "Reschedule preview"
            : operation === "insert"
                ? "Add future training"
                : "Revise active program";
    return (
        <Dialog.Root
            open
            onOpenChange={(event) => !event.open && !busy && onClose()}
            size="xl"
            scrollBehavior="inside"
        >
            <Portal>
                <Dialog.Backdrop />
                <Dialog.Positioner>
                    <Dialog.Content w="calc(100vw - 2rem)" maxW="1120px" minW="0">
                        <Dialog.Header>
                            <Stack gap="2" w="full">
                                <Text
                                    color="teal.fg"
                                    fontSize="xs"
                                    fontWeight="semibold"
                                    textTransform="uppercase"
                                >
                                    Active program management
                                </Text>
                                <Flex
                                    align="center"
                                    justify="space-between"
                                    wrap="wrap"
                                    gap="2"
                                >
                                    <Dialog.Title fontSize="2xl">{heading}</Dialog.Title>
                                    <Flex gap="2" wrap="wrap">
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            disabled={busy}
                                            onClick={() => setShowHistory(!showHistory)}
                                        >
                                            {showHistory ? "Back to revision" : "Publication history"}
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            disabled={busy}
                                            onClick={onClose}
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
                                                : "Prepare future changes without modifying previously published seals."}
                                </Text>
                            </Stack>
                        </Dialog.Header>
                        <Dialog.Body>
                            {showHistory ? (
                                <PublicationHistory
                                    history={history.data ?? []}
                                    loading={history.isPending}
                                    error={history.isError}
                                    version={publicationVersion}
                                    workouts={workouts}
                                    completed={completed}
                                    onCompensate={(id) => {
                                        setOperation("compensate");
                                        setReceiptId(id);
                                        setReviewing(false);
                                        setShowHistory(false);
                                        resetPreview();
                                    }}
                                />
                            ) : reviewing && preview ? (
                                <RevisionReview
                                    preview={preview}
                                    commands={commands}
                                    workouts={workouts}
                                    cycles={cycles}
                                    currentVersion={publicationVersion}
                                    offlineBlocked={offlineBlocked}
                                    canRemoveBlocked={blockedIds.size > 0}
                                    pending={busy}
                                    onDiscard={onClose}
                                    onRetry={() => {
                                        resetPreview();
                                        setReviewing(false);
                                        previewMutation.mutate();
                                    }}
                                    error={
                                        commitMutation.isError
                                            ? errorMessage(
                                                commitMutation.error,
                                                "Unable to publish revision.",
                                            )
                                            : previewMutation.isError
                                                ? errorMessage(
                                                    previewMutation.error,
                                                    "Unable to refresh preview.",
                                                )
                                                : undefined
                                    }
                                    onBack={() => setReviewing(false)}
                                    onRemoveBlocked={removeBlocked}
                                    onCommit={() => commitMutation.mutate()}
                                />
                            ) : (
                                <Stack gap="4">
                                    <RevisionSteps
                                        labels={[
                                            "Draft change",
                                            "Preview impact",
                                            "Confirm successor",
                                        ]}
                                        active={0}
                                    />
                                    <Grid
                                        templateColumns={{
                                            base: "minmax(0, 1fr)",
                                            lg: "minmax(0, 2fr) minmax(0, 1fr)",
                                        }}
                                        gap="4"
                                        alignItems="start"
                                    >
                                        <Panel gap="4" minW="0">
                                            <SectionHeading>Versioned change</SectionHeading>
                                            <AuditRow
                                                label="Current authority"
                                                value={"v" + publicationVersion}
                                            />
                                            <AuditRow
                                                label="Proposed authority"
                                                value={"v" + (publicationVersion + 1)}
                                            />
                                            <Notice>
                                                The active publication remains authoritative until the
                                                complete command set is previewed and confirmed.
                                            </Notice>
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
                                                            resetPreview();
                                                        }}
                                                    >
                                                        {operations.map((item) => (
                                                            <option key={item.kind} value={item.kind}>
                                                                {item.label}
                                                            </option>
                                                        ))}
                                                    </NativeSelect.Field>
                                                    <NativeSelect.Indicator />
                                                </NativeSelect.Root>
                                            </Stack>
                                            {operation !== "resize-cycle" &&
                                                operation !== "compensate" && (
                                                    <NativeSelect.Root>
                                                        <NativeSelect.Field
                                                            value={targetId}
                                                            onChange={(event) =>
                                                                setTargetId(event.target.value)
                                                            }
                                                        >
                                                            <option value="">Select session</option>
                                                            {workouts.flatMap((workout) =>
                                                                workout.members.map((item) => (
                                                                    <option
                                                                        key={item.contributionIdentity}
                                                                        value={item.contributionIdentity}
                                                                    >
                                                                        {workout.plannedLocalDate} · {item.title}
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
                                                    value={value}
                                                    onChange={(event) => setValue(event.target.value)}
                                                />
                                            ) : operation === "postpone" ||
                                                operation === "resize-cycle" ? (
                                                <Input
                                                    type="number"
                                                    min="1"
                                                    aria-label={
                                                        operation === "postpone"
                                                            ? "Postpone days"
                                                            : "New cycle day count"
                                                    }
                                                    value={value}
                                                    onChange={(event) => setValue(event.target.value)}
                                                />
                                            ) : null}
                                            {(operation === "insert" ||
                                                operation === "replace-prescription" ||
                                                operation === "edit-source") && (
                                                    <NativeSelect.Root
                                                        disabled={templates.isPending || templates.isError}
                                                    >
                                                        <NativeSelect.Field
                                                            aria-label="Prescription source"
                                                            value={sourceId}
                                                            onChange={(event) =>
                                                                setSourceId(event.target.value)
                                                            }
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
                                                        onChange={(event) =>
                                                            setTargetId(event.target.value)
                                                        }
                                                    >
                                                        <option value="">Select cycle</option>
                                                        {cycles.map((cycle, index) => (
                                                            <option key={cycle.key} value={cycle.key}>
                                                                Cycle {index + 1} · {cycle.startLocalDate} –{" "}
                                                                {cycle.endLocalDate}
                                                            </option>
                                                        ))}
                                                    </NativeSelect.Field>
                                                    <NativeSelect.Indicator />
                                                </NativeSelect.Root>
                                            )}
                                            {operation === "compensate" && (
                                                <NativeSelect.Root
                                                    disabled={history.isPending || history.isError}
                                                >
                                                    <NativeSelect.Field
                                                        aria-label="Revision to compensate"
                                                        value={receiptId}
                                                        onChange={(event) =>
                                                            setReceiptId(event.target.value)
                                                        }
                                                    >
                                                        <option value="">
                                                            {history.isPending
                                                                ? "Loading revision history…"
                                                                : "Select revision"}
                                                        </option>
                                                        {(history.data ?? []).map((revision) => (
                                                            <option
                                                                key={revision.revisionReceiptId}
                                                                value={revision.revisionReceiptId}
                                                            >
                                                                Publication{" "}
                                                                {revision.previousPublicationVersion} →{" "}
                                                                {revision.publicationVersion} ·{" "}
                                                                {revision.changeCount} changes ·{" "}
                                                                {revision.kinds.join(", ")}
                                                            </option>
                                                        ))}
                                                    </NativeSelect.Field>
                                                    <NativeSelect.Indicator />
                                                </NativeSelect.Root>
                                            )}
                                            {operation === "edit-source" && (
                                                <label>
                                                    <input
                                                        type="checkbox"
                                                        checked={sourceApproved}
                                                        onChange={(event) =>
                                                            setSourceApproved(event.target.checked)
                                                        }
                                                    />{" "}
                                                    Apply a reusable source change to the selected future
                                                    occurrence
                                                </label>
                                            )}
                                            <Textarea
                                                aria-label="Revision reason"
                                                placeholder="Reason (optional)"
                                                value={reason}
                                                onChange={(event) => setReason(event.target.value)}
                                            />
                                            <Flex justify="space-between" wrap="wrap" gap="2">
                                                <Text fontSize="sm" color="fg.muted">
                                                    {target ? titleFor(target) : ""}
                                                </Text>
                                                <Button
                                                    size="sm"
                                                    disabled={
                                                        busy ||
                                                        (operation === "edit-source" && !sourceApproved)
                                                    }
                                                    onClick={addCommand}
                                                >
                                                    Add operation
                                                </Button>
                                            </Flex>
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
                                                                {
                                                                    describeCommand(command, workouts, cycles)
                                                                        .title
                                                                }{" "}
                                                                ·{" "}
                                                                {
                                                                    describeCommand(command, workouts, cycles)
                                                                        .detail
                                                                }
                                                            </Text>
                                                            <Button
                                                                size="xs"
                                                                variant="ghost"
                                                                onClick={() => {
                                                                    setCommands((current) =>
                                                                        current.filter(
                                                                            (item) =>
                                                                                item.commandId !== command.commandId,
                                                                        ),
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
                                        <Stack gap="4" minW="0">
                                            <Panel gap="3">
                                                <SectionHeading>Impact</SectionHeading>
                                                <AuditRow
                                                    label="Completed workouts"
                                                    value="Protected"
                                                />
                                                <AuditRow
                                                    label="Offline execution evidence"
                                                    value="Checked at preview"
                                                />
                                                <AuditRow
                                                    label="New executions"
                                                    value="New immutable identities"
                                                />
                                            </Panel>
                                            <Panel gap="3">
                                                <SectionHeading>Decision</SectionHeading>
                                                <Text fontSize="sm">
                                                    No published workout is silently replaced. Confirm
                                                    only after authoritative reconciliation.
                                                </Text>
                                            </Panel>
                                        </Stack>
                                    </Grid>
                                    {previewMutation.isError && (
                                        <Notice role="alert">
                                            {errorMessage(
                                                previewMutation.error,
                                                "Unable to preview revision.",
                                            )}
                                        </Notice>
                                    )}
                                    <Flex justify="end" gap="2" wrap="wrap">
                                        <Button variant="outline" onClick={onClose}>
                                            Cancel
                                        </Button>
                                        <Button
                                            colorPalette="teal"
                                            loading={previewMutation.isPending}
                                            disabled={!commands.length}
                                            onClick={() => previewMutation.mutate()}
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
    <Heading
        size="sm"
        color="teal.fg"
        textTransform="uppercase"
        letterSpacing="wide"
    >
        {children}
    </Heading>
);
const AuditRow = ({ label, value }: { label: string; value: string }) => (
    <Flex
        justify="space-between"
        align="start"
        gap="3"
        wrap="wrap"
        borderBottomWidth="1px"
        pb="2"
    >
        <Text fontSize="sm" color="fg.muted">
            {label}
        </Text>
        <Text fontSize="sm" fontWeight="medium" overflowWrap="anywhere">
            {value}
        </Text>
    </Flex>
);
const RevisionSteps = ({
    labels,
    active,
}: {
    labels: string[];
    active: number;
}) => (
    <Grid
        templateColumns={{
            base: "minmax(0, 1fr)",
            sm: "repeat(3, minmax(0, 1fr))",
        }}
        gap="2"
        bg="bg.subtle"
        borderRadius="md"
        p="3"
        role="list"
        aria-label="Revision steps"
    >
        {labels.map((label, index) => (
            <Text
                key={label}
                role="listitem"
                aria-current={index === active ? "step" : undefined}
                fontSize="sm"
                fontWeight={index === active ? "semibold" : "normal"}
                color={index === active ? "teal.fg" : "fg.muted"}
            >
                {String(index + 1).padStart(2, "0")} · {label}
            </Text>
        ))}
    </Grid>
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
    const workout = workouts.find((w) =>
        w.members.some((m) => m.contributionIdentity === identity),
    );
    const member = workout?.members.find(
        (m) => m.contributionIdentity === identity,
    );
    const label =
        operations.find((item) => item.kind === command.kind)?.label ??
        command.kind;
    let detail = workout ? workout.plannedLocalDate : "";
    if (command.kind === "move") detail += " → " + command.toLocalDate;
    if (command.kind === "postpone")
        detail += " · +" + command.postponeDays + " days";
    if (command.kind === "insert") detail = "Effective date " + command.localDate;
    if (command.kind === "resize-cycle") {
        const cycle = cycles.find((item) => item.key === command.cycleId);
        detail =
            (cycle ? cycle.startLocalDate + " – " + cycle.endLocalDate + " · " : "") +
            command.newDayCount +
            " days";
    }
    if (command.kind === "compensate")
        detail = "Revision receipt " + command.revisionReceiptId;
    return { title: label + (member ? " · " + member.title : ""), detail };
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
    onCompensate: (id: string) => void;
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
                {error && (
                    <Notice role="alert">Publication history could not be loaded.</Notice>
                )}
                {!loading &&
                    !error &&
                    history.map((revision) => (
                        <Box
                            key={revision.revisionReceiptId}
                            bg="bg.subtle"
                            borderRadius="md"
                            p="3"
                        >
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
                                    {revision.kinds
                                        .map((kind) => kind.replaceAll("-", " "))
                                        .join(", ")}
                                </Text>
                                <Text fontSize="xs" color="fg.muted" overflowWrap="anywhere">
                                    Receipt: {revision.revisionReceiptId}
                                </Text>
                                <Button
                                    size="sm"
                                    variant="outline"
                                    alignSelf="start"
                                    onClick={() => onCompensate(revision.revisionReceiptId)}
                                >
                                    Preview compensating revision
                                </Button>
                            </Stack>
                        </Box>
                    ))}
                {!loading && !error && (
                    <AuditRow label="Initial publication" value="v1" />
                )}
            </Panel>
            <Stack gap="4">
                <Panel gap="3" minW="0">
                    <SectionHeading>Historical executions</SectionHeading>
                    <Text fontSize="sm" color="fg.muted">
                        Completed executions in the current published plan retain their
                        original seals.
                    </Text>
                    {workouts.filter((workout) => completed.has(workout.executionId))
                        .length === 0 ? (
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
                        Publication and selection receipts are recorded. Compensating
                        revisions create a new publication; they do not rewrite history.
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
    onRetry,
}: {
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
    onRetry: () => void;
}) => {
    const hard = revisionHardConflicts(preview);
    const blocked =
        !revisionCanCommit(preview, commands) ||
        preview.publicationVersion !== currentVersion;
    const inserts = commands.every((command) => command.kind === "insert");
    return (
        <Stack gap="4">
            <RevisionSteps
                labels={
                    offlineBlocked
                        ? ["Conflict detected", "Review executions", "Choose safe action"]
                        : ["Draft change", "Preview impact", "Confirm successor"]
                }
                active={offlineBlocked ? 0 : 1}
            />
            <Flex justify="space-between" align="center" wrap="wrap" gap="2">
                <Badge colorPalette={blocked ? "red" : "teal"}>
                    {blocked ? "Blocked" : "Ready to confirm"}
                </Badge>
                <Button
                    colorPalette="teal"
                    loading={pending}
                    disabled={blocked || pending}
                    onClick={onCommit}
                >
                    {inserts ? "Confirm addition" : "Confirm revision"}
                </Button>
            </Flex>
            <Panel gap="2" minW="0">
                <Heading size="md">Proposed operation</Heading>
                {commands.map((command) => {
                    const description = describeCommand(command, workouts, cycles);
                    return (
                        <Flex key={command.commandId} gap="3" align="center" wrap="wrap">
                            <Badge colorPalette="blue">
                                {command.scope.replaceAll("-", " ")}
                            </Badge>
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
                <Panel gap="3" minW="0">
                    <Heading size="md">
                        {offlineBlocked ? "Conflict · Blocking" : "Affected occurrences"}
                    </Heading>
                    {preview.changes.map((change) => {
                        const workout = workouts.find((w) =>
                            w.members.some((m) => m.contributionIdentity === change.identity),
                        );
                        const member = workout?.members.find(
                            (m) => m.contributionIdentity === change.identity,
                        );
                        return (
                            <Box
                                key={change.identity + ":" + change.kind}
                                bg="bg.subtle"
                                borderStartWidth="3px"
                                borderStartColor="blue.solid"
                                borderRadius="sm"
                                p="3"
                            >
                                <Text fontWeight="medium" fontSize="sm">
                                    {member?.title ??
                                        (change.kind === "insert"
                                            ? "New execution"
                                            : change.trackKey)}{" "}
                                    · {change.kind.replaceAll("-", " ")}
                                </Text>
                                <Text fontSize="xs" color="fg.muted">
                                    {change.before.plannedLocalDate} →{" "}
                                    {change.after.plannedLocalDate} · {change.after.state}
                                </Text>
                                <Text fontSize="xs" color="fg.muted" overflowWrap="anywhere">
                                    {change.trackKey}
                                </Text>
                            </Box>
                        );
                    })}
                    {!preview.changes.length && (
                        <Text fontSize="sm" color="fg.muted">
                            No eligible occurrence changes returned by the preview.
                        </Text>
                    )}
                    {preview.conflicts.map((conflict, index) => {
                        const command = commands.find(
                            (item) => item.commandId === conflict.commandId,
                        );
                        return (
                            <Box
                                key={index}
                                role="alert"
                                bg="bg.subtle"
                                borderStartWidth="3px"
                                borderStartColor={
                                    conflict.severity === "hard" ? "red.solid" : "orange.solid"
                                }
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
                                        disabled={pending}
                                        onClick={onBack}
                                    >
                                        Edit operations
                                    </Button>
                                    {canRemoveBlocked && (
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            disabled={pending}
                                            onClick={onRemoveBlocked}
                                        >
                                            Retain blocked occurrences
                                        </Button>
                                    )}
                                    {offlineBlocked && (
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            disabled={pending}
                                            onClick={onRetry}
                                        >
                                            Review after sync
                                        </Button>
                                    )}
                                </Flex>
                                <Text fontSize="xs" color="fg.muted">
                                    Nothing changes until reviewed and confirmed. Removing blocked
                                    operations requires a new preview.
                                </Text>
                            </Stack>
                        </Box>
                    )}
                    {error && <Notice role="alert">{error}</Notice>}
                </Panel>
                <Stack gap="4">
                    <Panel gap="3">
                        <Heading size="md">
                            {offlineBlocked
                                ? "Affected execution"
                                : inserts
                                    ? "Impact"
                                    : "Revision audit"}
                        </Heading>
                        <AuditRow
                            label="Current authority"
                            value={"v" + preview.publicationVersion}
                        />
                        <AuditRow
                            label="Proposed authority"
                            value={"v" + preview.proposedPublicationVersion}
                        />
                        <AuditRow
                            label="Change scope"
                            value={[
                                ...new Set(commands.map((c) => c.scope.replaceAll("-", " "))),
                            ].join(", ")}
                        />
                        <AuditRow
                            label="History retained"
                            value="Completed evidence protected"
                        />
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
                                The existing execution remains authoritative. A device may hold
                                an unsynchronized attempt.
                            </Text>
                        )}
                    </Panel>
                    <Panel gap="3">
                        <SectionHeading>
                            {offlineBlocked ? "Resolution" : "Decision"}
                        </SectionHeading>
                        <Text fontSize="sm" color={hard.length ? "orange.fg" : "fg.muted"}>
                            {offlineBlocked
                                ? "Sync the device and release unused authority before re-evaluating. Do not discard pending results."
                                : hard.length
                                    ? "No automatic reflow. Conflicts must be resolved before commit."
                                    : "Review the complete change set before confirming the successor."}
                        </Text>
                        <Flex gap="2" wrap="wrap">
                            {!blocked && (
                                <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={pending}
                                    onClick={onBack}
                                >
                                    Edit operations
                                </Button>
                            )}
                            <Button
                                size="sm"
                                variant="outline"
                                disabled={pending}
                                onClick={onDiscard}
                            >
                                Discard preview
                            </Button>
                        </Flex>
                    </Panel>
                </Stack>
            </Grid>
        </Stack>
    );
};
