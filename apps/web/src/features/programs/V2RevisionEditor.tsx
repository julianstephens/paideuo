import {
    Badge,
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
    Textarea,
} from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Notice, Panel } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { templateKey, templatesApi } from "../templates/templates";
import type { PublishedCycle } from "./PublishedProgramMatrix";
import type { PublishedWorkout } from "./v2PublishedPlanModel";
import { v2RevisionApi, type V2RevisionCommand, type V2RevisionPreview } from "./v2RevisionApi";
import {
    reduceRevisionCommands,
    revisionCanCommit,
    revisionCounts,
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
    onClose: () => void;
};

type Operation = V2RevisionCommand["kind"];
const operations: { kind: Operation; label: string; }[] = [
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
            workout.members.some((member) => member.contributionIdentity === targetId),
    );
    const member = target?.members.find((item) => item.contributionIdentity === targetId);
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
            if (!member || !Number.isInteger(Number(value)) || Number(value) < 1) return;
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
            if (!member || !sourceId.trim()) return;
            command = {
                commandId: id,
                scope: "source-prescription",
                kind: "edit-source",
                sourcePrescriptionId: sourceId.trim(),
                futureOccurrenceIds: [member.contributionIdentity],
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
    };
    const previewMutation = useMutation({
        mutationFn: () =>
            v2RevisionApi.preview(
                programId,
                revisionPreviewInput(commands, publicationVersion, authorityBasis),
            ),
        onSuccess: (result) => {
            setPreview(result);
            setReviewing(true);
        },
    });
    const commitMutation = useMutation({
        mutationFn: () => {
            if (!preview) throw Error("Preview required.");
            return v2RevisionApi.commit(programId, {
                operationId: `revision-publish:${crypto.randomUUID()}`,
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
                queryClient.invalidateQueries({ queryKey: ["programs", ownerId, "v2-runtime", programId] }),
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
    return (
        <Dialog.Root open onOpenChange={(event) => !event.open && onClose()} size="xl">
            <Portal>
                <Dialog.Backdrop />
                <Dialog.Positioner>
                    <Dialog.Content maxW="90vw" scrollBehavior="inside">
                        <Dialog.Header>
                            <Dialog.Title>
                                {reviewing ? "Review schedule changes" : "Revise active program"}
                            </Dialog.Title>
                        </Dialog.Header>
                        <Dialog.Body>
                            {reviewing && preview ? (
                                <RevisionReview
                                    preview={preview}
                                    commands={commands}
                                    pending={commitMutation.isPending}
                                    error={
                                        commitMutation.isError
                                            ? errorMessage(commitMutation.error, "Unable to publish revision.")
                                            : undefined
                                    }
                                    onBack={() => setReviewing(false)}
                                    onRemoveBlocked={removeBlocked}
                                    onCommit={() => commitMutation.mutate()}
                                />
                            ) : (
                                <Stack gap="4">
                                    <Notice>
                                        The active publication remains authoritative until the complete command set is
                                        previewed and confirmed.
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
                                    {operation !== "resize-cycle" && operation !== "compensate" && (
                                        <NativeSelect.Root>
                                            <NativeSelect.Field
                                                value={targetId}
                                                onChange={(event) => setTargetId(event.target.value)}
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
                                                    onChange={(event) => setSourceId(event.target.value)}
                                                >
                                                    <option value="">
                                                        {templates.isPending ? "Loading prescriptions…" : "Select prescription"}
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
                                        <Button size="sm" onClick={addCommand}>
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
                                                        {operations.find((item) => item.kind === command.kind)?.label}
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
                                    {previewMutation.isError && (
                                        <Notice role="alert">
                                            {errorMessage(previewMutation.error, "Unable to preview revision.")}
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

const RevisionReview = ({
    preview,
    commands,
    pending,
    error,
    onBack,
    onRemoveBlocked,
    onCommit,
}: {
    preview: V2RevisionPreview;
    commands: V2RevisionCommand[];
    pending: boolean;
    error?: string;
    onBack: () => void;
    onRemoveBlocked: () => void;
    onCommit: () => void;
}) => {
    const counts = revisionCounts(preview);
    const hard = revisionHardConflicts(preview);
    return (
        <Stack gap="4">
            <Text fontSize="sm" color="fg.muted">
                Publication {preview.publicationVersion} → {preview.proposedPublicationVersion}
            </Text>
            <Flex gap="2" wrap="wrap">
                <Badge>Moved {counts.moved}</Badge>
                <Badge>Skipped {counts.skipped}</Badge>
                <Badge>Changed {counts.changed}</Badge>
                <Badge colorPalette={counts.conflicts ? "red" : "gray"}>{counts.conflicts} conflicts</Badge>
            </Flex>
            {hard.length > 0 && (
                <Notice role="alert">
                    Publication blocked until the conflicted commands are removed or resolved.
                </Notice>
            )}
            <Stack gap="2">
                {preview.changes.map((change) => (
                    <Panel key={change.identity + ":" + change.kind} bg="bg.subtle">
                        <Flex justify="space-between" gap="3" wrap="wrap">
                            <Box minW="0">
                                <Text fontWeight="medium">{change.identity}</Text>
                                <Text fontSize="sm">
                                    {change.before.plannedLocalDate} → {change.after.plannedLocalDate}
                                </Text>
                            </Box>
                            <Badge>{change.kind}</Badge>
                        </Flex>
                    </Panel>
                ))}
            </Stack>
            {hard.length > 0 && (
                <Stack gap="2">
                    {hard.map((conflict, index) => (
                        <Notice key={index} role="alert">
                            {conflict.code}: {conflict.message || "Resolve this change before publishing."}
                        </Notice>
                    ))}
                </Stack>
            )}
            {error && <Notice role="alert">{error}</Notice>}
            <Flex justify="space-between" gap="2" wrap="wrap">
                <Button variant="outline" onClick={onBack}>
                    Edit operations
                </Button>
                <Flex gap="2" wrap="wrap">
                    {hard.length > 0 && (
                        <Button variant="outline" onClick={onRemoveBlocked}>
                            Remove blocked operations and preview again
                        </Button>
                    )}
                    <Button
                        colorPalette="teal"
                        loading={pending}
                        disabled={!revisionCanCommit(preview, commands)}
                        onClick={onCommit}
                    >
                        Publish revision
                    </Button>
                </Flex>
            </Flex>
        </Stack>
    );
};
