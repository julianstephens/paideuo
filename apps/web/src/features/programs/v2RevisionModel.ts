import type { V2RevisionCommand, V2RevisionPreview } from "./v2RevisionApi";

const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([key, item]) => [key, canonical(item)]),
    );
};
const commandFingerprint = (commands: V2RevisionCommand[]) => JSON.stringify(canonical(commands));

export const revisionPreviewInput = (
    commands: V2RevisionCommand[],
    publicationVersion: number,
    authorityBasis: string,
) => ({
    commands,
    expectedPublicationVersion: publicationVersion,
    expectedAuthorityBasis: authorityBasis,
});

export const revisionCanCommit = (
    preview: V2RevisionPreview | undefined,
    commands: V2RevisionCommand[],
) =>
    !!preview?.commitEnabled &&
    preview.conflicts.length === 0 &&
    commandFingerprint(preview.commands) === commandFingerprint(commands);

export const revisionCommandKind = (command: V2RevisionCommand) => command.kind;

export const revisionHardConflicts = (preview: V2RevisionPreview | undefined) =>
    preview?.conflicts.filter((conflict) => conflict.severity === "hard") ?? [];

export const reduceRevisionCommands = (
    commands: V2RevisionCommand[],
    blockedCommandIds: Set<string>,
) => commands.filter((command) => !blockedCommandIds.has(command.commandId));

export const revisionCounts = (preview: V2RevisionPreview) => ({
    moved: preview.changes.filter((change) => change.kind === "move" || change.kind === "postpone")
        .length,
    skipped: preview.changes.filter((change) => change.kind === "skip").length,
    changed: preview.changes.filter(
        (change) => change.kind === "replace-prescription" || change.kind === "insert",
    ).length,
    conflicts: preview.conflicts.length,
});
