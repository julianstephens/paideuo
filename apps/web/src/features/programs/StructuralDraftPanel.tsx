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
import { useBeforeUnload, useBlocker } from "react-router";
import { Disclosure, FormField, Notice, Panel } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { errorMessage } from "./programs";
import { dayPolicy, sessionPlacement, clockMinutes, clockText } from "./programPlanningModel";
import { StructuralGraphEditor } from "./StructuralGraphEditor";
import {
  futureBoundaries,
  inspectStructuralPreview,
  mesocycles,
  microcycles,
  sourceDays,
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
  programName,
  draft,
  today,
  initialCycle,
  initialDay,
  initialPhase,
  onSaved,
  onCancel,
  onOpenDrafts,
  onOpenCurrentPlan,
  onOpenProgression,
}: {
  workspace: StructuralWorkspace;
  programName: string;
  draft?: SavedStructuralDraft;
  today: string;
  initialCycle?: string | null;
  initialDay?: string | null;
  initialPhase?: boolean;
  onSaved: (id: string, review: boolean) => Promise<void>;
  onCancel: () => void;
  onOpenDrafts: () => void;
  onOpenCurrentPlan: () => void;
  onOpenProgression: () => void;
}) => {
  const original = draft?.model ?? workspace.model;
  const [model, setModel] = useState(original);
  const [resetKey, setResetKey] = useState(0);
  const published = workspace.publicationVersion > 0;
  const bounds = futureBoundaries(workspace, today);
  const [effectiveDate, setEffectiveDate] = useState(
    draft?.effectiveLocalDate ?? (published ? (bounds[0] ?? "") : workspace.anchor.startLocalDate),
  );
  const [timezone, setTimezone] = useState(model.timezone);
  const changedGraph = model !== original;
  const dirty =
    changedGraph ||
    timezone !== original.timezone ||
    effectiveDate !==
      (draft?.effectiveLocalDate ??
        (published ? (bounds[0] ?? "") : workspace.anchor.startLocalDate));
  const savedNavigation = useRef(false);
  const reviewAfterSave = useRef(false);
  const [showSettings, setShowSettings] = useState(false);
  const blocker = useBlocker(() => dirty && !savedNavigation.current);
  useBeforeUnload((event) => {
    if (dirty && !savedNavigation.current) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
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
      const next = { ...model, timezone };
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
    onSuccess: async (id) => {
      savedNavigation.current = true;
      await onSaved(id, reviewAfterSave.current);
    },
  });
  return (
    <Stack gap="2" minW="0">
      <Dialog.Root open={showSettings} onOpenChange={(e) => setShowSettings(e.open)}>
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content>
              <Dialog.Header>
                <Dialog.Title>Draft settings</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Stack gap="3">
                  <FormField htmlFor="structural-effective">
                    {" "}
                    {published ? "Effective from" : "Proposed start date"}
                    {published ? (
                      <NativeSelect.Root disabled={save.isPending || changedGraph}>
                        <NativeSelect.Field
                          id="structural-effective"
                          value={effectiveDate}
                          onChange={(e) => setEffectiveDate(e.target.value)}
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
                  {published && (
                    <Text fontSize="sm" color="fg.muted">
                      Only future microcycle boundaries are eligible. Saving a draft never changes
                      the selected publication.
                    </Text>
                  )}
                  {changedGraph && published && (
                    <Text fontSize="xs" color="fg.muted">
                      The effective boundary is locked while structural edits are unsaved. Reset the
                      working copy to choose a different boundary.
                    </Text>
                  )}
                </Stack>
              </Dialog.Body>
              <Dialog.Footer>
                <Button colorPalette="teal" onClick={() => setShowSettings(false)}>
                  Done
                </Button>
              </Dialog.Footer>
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
      <StructuralGraphEditor
        key={resetKey}
        programName={programName}
        dates={
          (published ? "Effective " : "Starts ") +
          (effectiveDate || "—") +
          " · " +
          Math.max(0, ...model.instances.map((i) => i.endRelativeDayExclusive - 1)) +
          " days · " +
          timezone
        }
        onSettings={() => setShowSettings(true)}
        onOpenDrafts={onOpenDrafts}
        onOpenCurrentPlan={onOpenCurrentPlan}
        onOpenProgression={onOpenProgression}
        onReset={
          changedGraph
            ? () => {
                setModel(original);
                setResetKey((n) => n + 1);
              }
            : undefined
        }
        savePending={save.isPending}
        model={model}
        basis={{
          startLocalDate: published
            ? workspace.anchor.startLocalDate
            : effectiveDate || workspace.anchor.startLocalDate,
          effectiveLocalDate: effectiveDate,
          published,
        }}
        locked={save.isPending || !effectiveDate || (published && !bounds.includes(effectiveDate))}
        initialCycle={initialCycle}
        initialDay={initialDay}
        initialPhase={initialPhase}
        onChange={setModel}
      />
      {published && !bounds.includes(effectiveDate) && (
        <Notice role="alert">
          No eligible future boundary is selected. Choose an available boundary in Draft settings
          before editing or saving.
        </Notice>
      )}
      {save.isError && (
        <Notice role="alert">
          {errorMessage(
            save.error,
            "Could not verify draft save. Retry with the same inputs or return to the current plan.",
          )}
        </Notice>
      )}
      <Flex
        gap="2"
        wrap="wrap"
        align="center"
        justify="end"
        position="sticky"
        bottom="0"
        zIndex="2"
        bg="bg.chrome"
        borderTopWidth="1px"
        py="2"
      >
        <Text fontSize="sm" color="fg.muted" mr="auto">
          {dirty ? "Unsaved draft changes" : "No unsaved edits"}
          {published && " · Publication unchanged"}
        </Text>
        <Button variant="outline" disabled={save.isPending} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          variant="outline"
          disabled={
            save.isPending ||
            !effectiveDate ||
            !timezone ||
            !dirty ||
            (published && !bounds.includes(effectiveDate))
          }
          onClick={() => {
            reviewAfterSave.current = true;
            save.mutate();
          }}
        >
          Preview schedule
        </Button>
        <Button
          colorPalette="teal"
          loading={save.isPending}
          disabled={
            !effectiveDate || !timezone || !dirty || (published && !bounds.includes(effectiveDate))
          }
          onClick={() => {
            reviewAfterSave.current = false;
            save.mutate();
          }}
        >
          Save draft copy
        </Button>
      </Flex>
      <Dialog.Root
        open={blocker.state === "blocked"}
        onOpenChange={(e) => {
          if (!e.open && blocker.state === "blocked") blocker.reset();
        }}
      >
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content>
              <Dialog.Header>
                <Dialog.Title>Discard unsaved edits?</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                The saved plan and any previous working draft remain unchanged. Edits in this
                working copy will be lost.
              </Dialog.Body>
              <Dialog.Footer>
                <Button
                  variant="outline"
                  onClick={() => {
                    if (blocker.state === "blocked") blocker.reset();
                  }}
                >
                  Keep editing
                </Button>
                <Button
                  colorPalette="red"
                  onClick={() => {
                    if (blocker.state === "blocked") blocker.proceed();
                  }}
                >
                  Discard edits
                </Button>
              </Dialog.Footer>
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
    </Stack>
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

// For unpublished commits the server returns a structural receipt rather
// than occurrence-level changes. Show the actual proposed source differences
// before confirmation, without interpreting them as execution evidence.
const compareSource = (before: StructuralModel, after: StructuralModel) => {
  const old = microcycles(before);
  const next = microcycles(after);
  const lines: string[] = [];
  for (const [index, i] of next.entries()) {
    const prior = old.find((c) => c.key === i.key);
    if (!prior)
      lines.push(
        "Cycle " +
          (index + 1) +
          ": added (" +
          (i.endRelativeDayExclusive - i.startRelativeDay) +
          " days)",
      );
    else if (
      prior.startRelativeDay !== i.startRelativeDay ||
      prior.endRelativeDayExclusive !== i.endRelativeDayExclusive
    )
      lines.push("Cycle " + (index + 1) + ": dates or length changed");
    const oldDays = prior ? sourceDays(before, prior) : [];
    for (const day of sourceDays(after, i)) {
      const previous = oldDays.find((d) => d.index === day.index);
      const labels = (d: typeof day) =>
        d.sessions.map((s) => s.track + " · " + s.prescription.title).join(", ") || "No sessions";
      if (
        previous
          ? JSON.stringify(previous) !== JSON.stringify(day)
          : day.sessions.length || day.kind !== "unplanned"
      ) {
        lines.push(
          "Cycle " +
            (index + 1) +
            " / Day " +
            day.index +
            ": " +
            (previous
              ? (previous.protectedRest ? "Protected rest" : previous.kind) +
                " · " +
                labels(previous)
              : "New day") +
            " → " +
            (day.protectedRest ? "Protected rest" : day.kind) +
            " · " +
            labels(day) +
            (previous &&
            labels(previous) === labels(day) &&
            JSON.stringify(previous.sessions) !== JSON.stringify(day.sessions)
              ? " (prescription or assignment changed)"
              : ""),
        );
      }
    }
  }
  for (const [index, i] of old.entries())
    if (!next.some((x) => x.key === i.key)) lines.push("Cycle " + (index + 1) + ": removed");
  for (const t of after.tracks) {
    const prior = before.tracks.find((x) => x.key === t.key);
    if (!prior || prior.name !== t.name)
      lines.push("Track: " + (prior?.name ?? "New") + " → " + (t.name ?? t.key));
  }
  for (const t of before.tracks)
    if (!after.tracks.some((x) => x.key === t.key))
      lines.push("Track: " + (t.name ?? t.key) + " removed");
  const describePolicy = (m: StructuralModel, cycle: string, day: number) => {
    const p = dayPolicy(m, cycle, day);
    if (!p) return "No day policy";
    return [
      p.flexibility === "movable" ? "Flexible" : "Fixed",
      p.maxDurationMinutes === undefined ? "No daily budget" : p.maxDurationMinutes + " min budget",
      ...p.windows.map(
        (w) =>
          w.startLocalTime +
          "–" +
          w.endLocalTime +
          (w.location ? " · " + w.location : "") +
          (w.equipment?.length ? " · " + w.equipment.join(", ") : ""),
      ),
      p.recoveryProtocol
        ? "Recovery " + p.recoveryProtocol.key + " v" + p.recoveryProtocol.version
        : "Unstructured recovery",
    ].join(" · ");
  };
  for (const [n, i] of next.entries()) {
    const prior = old.find((c) => c.key === i.key);
    for (const d of sourceDays(after, i)) {
      const oldPolicy = prior ? dayPolicy(before, prior.cycleKey, d.index) : undefined,
        newPolicy = dayPolicy(after, i.cycleKey, d.index);
      if (JSON.stringify(oldPolicy) !== JSON.stringify(newPolicy))
        lines.push(
          "Cycle " +
            (n + 1) +
            " / Day " +
            d.index +
            " availability: " +
            (prior ? describePolicy(before, prior.cycleKey, d.index) : "New day") +
            " → " +
            describePolicy(after, i.cycleKey, d.index),
        );
      for (const s of d.sessions) {
        const a = prior ? sessionPlacement(before, prior.cycleKey, d.index, s.key) : undefined,
          b = sessionPlacement(after, i.cycleKey, d.index, s.key);
        const summary = (p: typeof a) =>
          p
            ? p.startLocalTime +
              "–" +
              clockText(clockMinutes(p.startLocalTime) + p.durationMinutes) +
              " · " +
              p.flexibility +
              " · order " +
              p.order +
              (p.minSpacingMinutes ? " · " + p.minSpacingMinutes + " min spacing" : "") +
              (p.location ? " · " + p.location : "") +
              (p.equipment?.length ? " · " + p.equipment.join(", ") : "")
            : "Untimed";
        if (JSON.stringify(a) !== JSON.stringify(b))
          lines.push(
            "Cycle " +
              (n + 1) +
              " / Day " +
              d.index +
              " · " +
              s.prescription.title +
              ": " +
              summary(a) +
              " → " +
              summary(b),
          );
      }
    }
  }
  for (const t of after.planning?.trainingTracks ?? []) {
    const previous = before.planning?.trainingTracks?.find((p) => p.key === t.key);
    const bindings = (m: StructuralModel) =>
      (m.planning?.trackPhaseBindings ?? []).filter((b) => b.trainingTrackKey === t.key);
    if (
      JSON.stringify(previous) !== JSON.stringify(t) ||
      JSON.stringify(bindings(before)) !== JSON.stringify(bindings(after))
    )
      lines.push(
        "Program track: " +
          t.name +
          (t.objective ? " · " + t.objective : "") +
          (t.color ? " · " + t.color : "") +
          " · " +
          (t.defaultPriority ?? "required") +
          " by default" +
          " · " +
          bindings(after).reduce((n, b) => n + b.trackKeys.length, 0) +
          " local pattern bindings",
      );
  }
  for (const t of before.planning?.trainingTracks ?? [])
    if (!after.planning?.trainingTracks?.some((x) => x.key === t.key))
      lines.push("Program track removed: " + t.name);
  return lines;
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
  const sourceChanges = compareSource(workspace.model, draft.model);
  return (
    <Stack gap="2" minW="0">
      <Flex justify="space-between" align="center" gap="2" wrap="wrap">
        <Heading size="xl">Review proposed revision</Heading>
        <Badge>Draft · Effective {draft.effectiveLocalDate}</Badge>
      </Flex>
      <Text color="fg.muted" fontSize="sm">
        {workspace.publicationVersion
          ? "Applying a successor selects its reviewed future schedule. Historical executions stay immutable."
          : "Applying this proposal changes only your unpublished draft. Publication remains separate."}
      </Text>
      {retiresCompatibilityBuilder && (
        <Notice>
          Applying this first canonical change freezes the original builder. You will still be able
          to inspect, edit and publish the saved plan through the canonical workspace.
        </Notice>
      )}
      <Panel gap="2" p="3" borderRadius="md">
        <Heading size="sm">Draft structure compared with current plan</Heading>
        <Text fontSize="sm">
          Microcycles: {microcycles(workspace.model).length} → {microcycles(draft.model).length} ·
          Mesocycles: {mesocycles(workspace.model).length} → {mesocycles(draft.model).length}
        </Text>
        {draft.model.cycles
          .filter((c) => c.kind === "meso" || c.kind === "macro")
          .map((c) => {
            const before = workspace.model.cycles.find((x) => x.key === c.key);
            const old = before?.objectives?.[0],
              next = c.objectives?.[0];
            return old !== next && typeof next === "string" ? (
              <Text key={c.key} fontSize="sm">
                {c.kind === "macro" ? "Macrocycle" : "Mesocycle"}:{" "}
                {typeof old === "string" ? old : "New"} → {next}
              </Text>
            ) : null;
          })}
      </Panel>
      {!!sourceChanges.length && (
        <Disclosure label={"Source changes (" + sourceChanges.length + ")"}>
          <Stack gap="2" maxH="420px" overflowY="auto">
            {sourceChanges.map((line, n) => (
              <Text key={n} fontSize="sm" overflowWrap="anywhere">
                {line}
              </Text>
            ))}
          </Stack>
        </Disclosure>
      )}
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
          <Grid
            gap="2"
            templateColumns={{ base: "repeat(2,minmax(0,1fr))", lg: "repeat(4,minmax(0,1fr))" }}
          >
            {[
              ["Change count", String(reviewed.changes.length)],
              ["Effective date", draft.effectiveLocalDate],
              [
                "Candidate",
                workspace.publicationVersion ? "v" + reviewed.proposedPublicationVersion : "Draft",
              ],
              ["Validation", reviewed.commitEnabled ? "Ready for confirmation" : "Blocked"],
            ].map(([label, value]) => (
              <Panel key={label} gap="1" p="3" borderRadius="md">
                <Text fontSize="xs" color="fg.muted">
                  {label}
                </Text>
                <Heading size="md" overflowWrap="anywhere">
                  {value}
                </Heading>
              </Panel>
            ))}
          </Grid>
          <Grid
            gap="2"
            alignItems="start"
            templateColumns={{ base: "minmax(0,1fr)", lg: "minmax(0,2fr) minmax(0,1fr)" }}
          >
            <Panel gap="2" p="3" borderRadius="md">
              <Heading size="md">Review what changes</Heading>
              {!reviewed.changes.length && (
                <Text fontSize="sm" color="fg.muted">
                  No occurrence changes returned by the preview.
                </Text>
              )}
              {reviewed.changes.map((change, index) => (
                <Box key={index} borderBottomWidth="1px" py="2" minW="0">
                  <Text fontWeight="medium" fontSize="sm" overflowWrap="anywhere">
                    {change.kind} · {change.identity}
                  </Text>
                  <Grid
                    templateColumns={{ base: "minmax(0,1fr)", md: "repeat(2,minmax(0,1fr))" }}
                    gap="2"
                  >
                    {(
                      [
                        ["Before", change.before],
                        ["After", change.after],
                      ] as const
                    ).map(([label, value]) => (
                      <Box key={label} minW="0">
                        <Text fontSize="xs" color="fg.muted">
                          {label}
                        </Text>
                        <Text fontSize="sm" whiteSpace="pre-wrap" overflowWrap="anywhere">
                          {value === null ? "—" : summarizeChange(value)}
                        </Text>
                      </Box>
                    ))}
                  </Grid>
                </Box>
              ))}
            </Panel>
            <Panel gap="2" p="3" borderRadius="md">
              <Heading size="md">Publication checks</Heading>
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
              {!reviewed.conflicts.length && !reviewed.publicationBlockers?.length && (
                <Text fontSize="sm" color="fg.muted">
                  No issues returned by the reviewed preview.
                </Text>
              )}
              <Text fontSize="sm" color="fg.muted">
                {workspace.publicationVersion
                  ? "Historical executions remain immutable. Applying selects the reviewed successor; it is not a new activation."
                  : "Applying changes the unpublished draft only. Publication and activation remain separate."}
              </Text>
            </Panel>
          </Grid>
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
    </Stack>
  );
};
