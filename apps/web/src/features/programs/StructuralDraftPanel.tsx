import {
  Badge,
  Box,
  Button,
  Dialog,
  Flex,
  Grid,
  Heading,
  Input,
  NativeSelect,
  Portal,
  Stack,
  Text,
} from "@chakra-ui/react";
import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { FormField, Notice, Panel } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { errorMessage } from "./programs";
import {
  futureBoundaries,
  inspectStructuralPreview,
  instanceDates,
  mesocycles,
  microcycles,
  type SavedStructuralDraft,
  type StructuralAnchor,
  type StructuralModel,
  type StructuralPreview,
  type StructuralWorkspace,
} from "./structuralWorkspaceModel";
const endpoint = (id: string) =>
  "/api/paideuo/programs/" + encodeURIComponent(id) + "/v2/structural-revision";
export const DraftCopy = ({
  workspace,
  draft,
  today,
  onSaved,
  onCancel,
}: {
  workspace: StructuralWorkspace;
  draft?: SavedStructuralDraft;
  today: string;
  onSaved: (id: string) => Promise<void>;
  onCancel: () => void;
}) => {
  const model = draft?.model ?? workspace.model;
  const published = workspace.publicationVersion > 0;
  const bounds = futureBoundaries(workspace, today);
  const [effectiveDate, setEffectiveDate] = useState(
    draft?.effectiveLocalDate ?? (published ? (bounds[0] ?? "") : workspace.anchor.startLocalDate),
  );
  const [timezone, setTimezone] = useState(model.timezone);
  const [phaseKey, setPhaseKey] = useState("");
  const [phaseLabel, setPhaseLabel] = useState("");
  const editablePhases = model.cycles.filter(
    (c) =>
      c.kind === "meso" &&
      model.instances
        .filter((i) => i.cycleKey === c.key)
        .every((i) => !published || instanceDates(workspace.anchor, i).start >= effectiveDate),
  );
  const labelValid =
    !phaseKey ||
    (editablePhases.some((c) => c.key === phaseKey) &&
      !!phaseLabel.trim() &&
      phaseLabel.trim().length <= 100);
  const request = useRef<
    | {
        model: StructuralModel;
        effectiveLocalDate: string;
        operationId: string;
        expectedPublicationVersion: number;
        expectedAuthorityBasis: string;
      }
    | undefined
  >(undefined);
  const save = useMutation({
    retry: false,
    mutationFn: async () => {
      const next = {
        ...model,
        timezone,
        cycles: model.cycles.map((c) =>
          c.key === phaseKey
            ? { ...c, objectives: [phaseLabel.trim(), ...(c.objectives ?? []).slice(1)] }
            : c,
        ),
      };
      const input = {
        model: next,
        effectiveLocalDate: effectiveDate,
        expectedPublicationVersion: workspace.publicationVersion,
        expectedAuthorityBasis: workspace.authorityBasis,
      };
      if (
        !request.current ||
        JSON.stringify({ ...request.current, operationId: undefined }) !== JSON.stringify(input)
      )
        request.current = { ...input, operationId: "structure-save:" + crypto.randomUUID() };
      const result = await apiRequest<{ draftId: string; draftHash: string }>(
        endpoint(model.programKey) + "/save",
        "POST",
        request.current,
      );
      if (!result.draftId || !/^[a-f0-9]{64}$/.test(result.draftHash))
        throw Error("Invalid saved draft receipt.");
      return result.draftId;
    },
    onSuccess: onSaved,
  });
  return (
    <Panel gap="3">
      <Heading size="md">
        {draft ? "Save a new draft snapshot" : "Create a working draft copy"}
      </Heading>
      <Notice>
        {published
          ? "Only future microcycle boundaries are eligible. Saving a copy never changes the selected publication."
          : "Adjust the unpublished program dates or timezone, or save the structure as a separate working copy."}
      </Notice>
      <FormField htmlFor="structural-effective">
        {" "}
        {published ? "Effective from" : "Proposed start date"}
        {published ? (
          <NativeSelect.Root disabled={save.isPending}>
            <NativeSelect.Field
              id="structural-effective"
              value={effectiveDate}
              onChange={(e) => {
                setEffectiveDate(e.target.value);
                setPhaseKey("");
                setPhaseLabel("");
              }}
            >
              {!bounds.length && <option value="">No future boundary</option>}
              {bounds.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
        ) : (
          <Input
            id="structural-effective"
            type="date"
            value={effectiveDate}
            disabled={save.isPending}
            onChange={(e) => setEffectiveDate(e.target.value)}
          />
        )}
      </FormField>
      {!published && (
        <FormField htmlFor="structural-timezone">
          Timezone
          <Input
            id="structural-timezone"
            value={timezone}
            disabled={save.isPending}
            onChange={(e) => setTimezone(e.target.value)}
          />
        </FormField>
      )}
      {editablePhases.length > 0 && (
        <FormField htmlFor="structural-phase">
          Rename a future mesocycle (optional)
          <NativeSelect.Root disabled={save.isPending}>
            <NativeSelect.Field
              id="structural-phase"
              value={phaseKey}
              onChange={(e) => {
                const key = e.target.value;
                setPhaseKey(key);
                const objective = editablePhases.find((c) => c.key === key)?.objectives?.[0];
                setPhaseLabel(typeof objective === "string" ? objective : "");
              }}
            >
              <option value="">Keep existing names</option>
              {editablePhases.map((c) => (
                <option key={c.key} value={c.key}>
                  {typeof c.objectives?.[0] === "string" ? c.objectives[0] : c.key}
                </option>
              ))}
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
        </FormField>
      )}
      {phaseKey && (
        <FormField htmlFor="structural-phase-label">
          Mesocycle name
          <Input
            id="structural-phase-label"
            maxLength={100}
            value={phaseLabel}
            disabled={save.isPending}
            onChange={(e) => setPhaseLabel(e.target.value)}
          />
        </FormField>
      )}
      <Text fontSize="sm" color="fg.muted">
        All source identities, assignments and prescriptions are retained. An unchanged copy cannot
        be applied.
      </Text>
      {save.isError && (
        <Notice role="alert">
          {errorMessage(
            save.error,
            "Could not verify draft save. Retry with the same inputs or return to the current plan.",
          )}
        </Notice>
      )}
      <Flex gap="2">
        <Button variant="outline" disabled={save.isPending} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          colorPalette="teal"
          loading={save.isPending}
          disabled={
            !effectiveDate ||
            !timezone ||
            !labelValid ||
            (published && !bounds.includes(effectiveDate))
          }
          onClick={() => save.mutate()}
        >
          Save draft copy
        </Button>
      </Flex>
    </Panel>
  );
};

const summarizeChange = (value: unknown): string => {
  if (!value || typeof value !== "object") return String(value);
  const record = value as Record<string, unknown>;
  const anchor = record.anchor as StructuralAnchor | undefined;
  if (anchor && typeof anchor.startLocalDate === "string")
    return (
      anchor.startLocalDate +
      (anchor.endLocalDate ? " – " + anchor.endLocalDate : "") +
      " · " +
      anchor.timezone
    );
  const lines = Object.entries(record)
    .filter(([key]) => !/hash$/i.test(key))
    .map(
      ([key, v]) =>
        key.replace(/([a-z])([A-Z])/g, "$1 $2") +
        ": " +
        (typeof v === "object" ? JSON.stringify(v) : String(v)),
    );
  return lines.join("\n") || "Structure changed";
};

export const DraftReview = ({
  workspace,
  draft,
  onCommitted,
  retiresCompatibilityBuilder = false,
}: {
  workspace: StructuralWorkspace;
  draft: SavedStructuralDraft;
  onCommitted: () => Promise<void>;
  retiresCompatibilityBuilder?: boolean;
}) => {
  const [confirmation, setConfirmation] = useState(false);
  const [pending, setPending] = useState<{
    draftId: string;
    operationId: string;
    previewId: string;
    previewHash: string;
  }>();
  const preview = useMutation({
    retry: false,
    mutationFn: async () =>
      inspectStructuralPreview(
        await apiRequest<StructuralPreview>(
          endpoint(workspace.model.programKey) + "/preview",
          "POST",
          { draftId: draft.draftId },
        ),
        workspace,
        draft,
      ),
  });
  const commit = useMutation({
    retry: false,
    mutationFn: async () => {
      if (!pending || !preview.data) throw Error("Review the exact preview first.");
      const result = await apiRequest<{
        draftId?: string;
        draftRevision?: number;
        status?: string;
        operationId?: string;
        previewId?: string;
        previewHash?: string;
        publicationVersion: number;
        authorityBasis?: string;
      }>(endpoint(workspace.model.programKey) + "/commit", "POST", pending);
      if (
        result.publicationVersion !== preview.data.proposedPublicationVersion ||
        (result.publicationVersion === 0
          ? result.draftId !== draft.draftId ||
            result.draftRevision !== preview.data.proposedDraftRevision ||
            !/^[a-f0-9]{64}$/.test(result.authorityBasis ?? "")
          : result.status !== "committed" ||
            result.operationId !== pending.operationId ||
            result.previewId !== pending.previewId ||
            result.previewHash !== pending.previewHash)
      )
        throw Error("Could not verify revision receipt.");
    },
    onSuccess: onCommitted,
  });
  const reviewed = preview.data;
  return (
    <Panel gap="3">
      <Heading size="md">Review proposed revision</Heading>
      <Text color="fg.muted" fontSize="sm">
        {workspace.publicationVersion
          ? "Applying a successor selects its reviewed future schedule. Historical executions stay immutable."
          : "Applying this proposal changes only your unpublished draft. Publication remains separate."}
      </Text>
      {retiresCompatibilityBuilder && (
        <Notice>
          Applying this first canonical change freezes the original builder. You will still be able
          to inspect and publish the saved plan, but the previous pattern editor can no longer edit
          it.
        </Notice>
      )}
      <Stack gap="2">
        <Heading size="sm">Draft structure compared with current plan</Heading>
        <Text fontSize="sm">
          Microcycles: {microcycles(workspace.model).length} → {microcycles(draft.model).length} ·
          Mesocycles: {mesocycles(workspace.model).length} → {mesocycles(draft.model).length}
        </Text>
        {draft.model.cycles
          .filter((c) => c.kind === "meso")
          .map((c) => {
            const before = workspace.model.cycles.find((x) => x.key === c.key);
            const old = before?.objectives?.[0],
              next = c.objectives?.[0];
            return old !== next && typeof next === "string" ? (
              <Text key={c.key} fontSize="sm">
                Mesocycle: {typeof old === "string" ? old : "New"} → {next}
              </Text>
            ) : null;
          })}
      </Stack>
      <Button
        alignSelf="start"
        variant="outline"
        loading={preview.isPending}
        disabled={commit.isPending || !!pending}
        onClick={() => preview.mutate()}
      >
        Preview changes
      </Button>
      {preview.isError && (
        <Notice role="alert">
          {errorMessage(
            preview.error,
            "The saved proposal could not be reviewed. Check the current authority or try again.",
          )}
        </Notice>
      )}
      {reviewed && (
        <>
          <Badge colorPalette={reviewed.commitEnabled ? "teal" : "orange"} alignSelf="start">
            {reviewed.commitEnabled ? "Ready for confirmation" : "Blocked"}
          </Badge>
          <Text>
            {reviewed.changes.length} reviewed changes · Effective {draft.effectiveLocalDate}
          </Text>
          {reviewed.changes.map((change, index) => (
            <Panel key={index} gap="2">
              <Text fontWeight="medium">
                {change.kind} · {change.identity}
              </Text>
              <Grid templateColumns={{ base: "1fr", md: "repeat(2,minmax(0,1fr))" }} gap="2">
                {(
                  [
                    ["Before", change.before],
                    ["After", change.after],
                  ] as const
                ).map(([label, value]) => (
                  <Box key={label} bg="bg.subtle" p="2" borderRadius="md" minW="0">
                    <Text fontSize="xs" color="fg.muted">
                      {label}
                    </Text>
                    <Text fontSize="sm" whiteSpace="pre-wrap" overflowWrap="anywhere">
                      {value === null ? "—" : summarizeChange(value)}
                    </Text>
                  </Box>
                ))}
              </Grid>
            </Panel>
          ))}
          {reviewed.conflicts.map((c, i) => (
            <Notice key={i} role="alert">
              {c.message}
            </Notice>
          ))}
          {!!reviewed.publicationBlockers?.length && (
            <Stack gap="2">
              <Heading size="sm">Publication blockers (draft can still be saved)</Heading>
              {reviewed.publicationBlockers.map((c, i) => (
                <Notice key={i}>{c.message}</Notice>
              ))}
            </Stack>
          )}
          <Button
            alignSelf="start"
            colorPalette="teal"
            disabled={
              !reviewed.commitEnabled || preview.isPending || commit.isPending || commit.isSuccess
            }
            onClick={() => {
              setPending(
                pending ?? {
                  draftId: draft.draftId,
                  operationId: "structure-commit:" + crypto.randomUUID(),
                  previewId: reviewed.previewId,
                  previewHash: reviewed.previewHash,
                },
              );
              setConfirmation(true);
            }}
          >
            {pending
              ? "Retry confirmation"
              : workspace.publicationVersion
                ? "Apply future revision"
                : "Apply to draft"}
          </Button>
        </>
      )}
      <Dialog.Root
        open={confirmation}
        onOpenChange={(e) => {
          if (!commit.isPending) setConfirmation(e.open);
        }}
      >
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content>
              <Dialog.Header>
                <Dialog.Title>Confirm reviewed changes</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Text>
                  {workspace.publicationVersion
                    ? "Select this successor publication for future training? This is not a new program activation."
                    : "Apply the exact reviewed proposal to your unpublished plan?"}
                </Text>
                {commit.isError && (
                  <Notice role="alert">
                    {errorMessage(
                      commit.error,
                      "Could not verify the commit. Retry the same confirmation or reload the current program.",
                    )}
                  </Notice>
                )}
              </Dialog.Body>
              <Dialog.Footer>
                <Button
                  variant="outline"
                  disabled={commit.isPending}
                  onClick={() => setConfirmation(false)}
                >
                  Back
                </Button>
                <Button
                  colorPalette="teal"
                  loading={commit.isPending}
                  onClick={() => commit.mutate()}
                >
                  Confirm
                </Button>
              </Dialog.Footer>
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
    </Panel>
  );
};
