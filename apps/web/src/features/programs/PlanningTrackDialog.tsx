import {
  Box,
  Button,
  Drawer,
  Flex,
  Grid,
  Input,
  NativeSelect,
  Portal,
  Stack,
  Text,
  Textarea,
} from "@chakra-ui/react";
import { useState } from "react";
import { FormField, Notice } from "../../components/ui";
import { editStructuralModel, patternEditable, type EditBasis } from "./structuralEditingModel";
import { programTrackEditable, saveProgramTrack } from "./programPlanningModel";
import { suggestedTrackColor, trainingTrackColors } from "./phaseTrackColors";
import {
  microcycles,
  instanceName,
  programTrackForLocal,
  type StructuralModel,
  type TrackColorId,
  type TrackPriority,
} from "./structuralWorkspaceModel";

type Props = {
  model: StructuralModel;
  basis: EditBasis;
  instance?: string;
  local?: string;
  programKey?: string;
  onClose: () => void;
  onApply: (m: StructuralModel) => void;
};
const colorName = (id: string) => id[0].toUpperCase() + id.slice(1);

export const PlanningTrackDialog = ({
  model,
  basis,
  instance,
  local,
  programKey,
  onClose,
  onApply,
}: Props) => {
  const cycles = microcycles(model);
  const patterns = cycles.filter(
    (c, n) => cycles.findIndex((x) => x.cycleKey === c.cycleKey) === n,
  );
  const localTrack = model.tracks.find((t) => t.key === local);
  const existing =
    model.planning?.trainingTracks?.find((t) => t.key === programKey) ??
    programTrackForLocal(model, local);
  const eligible = patterns.filter(
    (c) =>
      model.cycles.some(
        (d) =>
          d.key === c.cycleKey &&
          d.parentKey &&
          model.cycles.some((p) => p.key === d.parentKey && p.kind === "meso"),
      ) && patternEditable(model, c.cycleKey, basis),
  );
  const start =
    cycles.find((c) => c.key === instance) ??
    patterns.find((c) => patternEditable(model, c.cycleKey, basis));
  const canBindLocal = localTrack && eligible.some((c) => c.cycleKey === localTrack.scopeCycleKey);
  const [mode, setMode] = useState(
    existing
      ? "program"
      : localTrack
        ? canBindLocal
          ? "new"
          : "local"
        : eligible.length
          ? "new"
          : "local",
  );
  const [name, setName] = useState(existing?.name ?? localTrack?.name ?? "");
  const [objective, setObjective] = useState(existing?.objective ?? "");
  const [color, setColor] = useState<TrackColorId | undefined>(
    existing?.color ?? (existing ? suggestedTrackColor(existing.name) : undefined),
  );
  const [priority, setPriority] = useState<TrackPriority>(existing?.defaultPriority ?? "required");
  const [bindKey, setBindKey] = useState(existing?.key ?? "");
  const [pattern, setPattern] = useState(start?.key ?? "");
  const [create, setCreate] = useState<string[]>(
    localTrack || existing ? [] : eligible.map((c) => c.cycleKey),
  );
  const [bind, setBind] = useState<string[]>(
    localTrack && !existing && canBindLocal ? [localTrack.key] : [],
  );
  const [unbind, setUnbind] = useState<string[]>([]);
  const [advanced, setAdvanced] = useState(mode === "local");
  const [error, setError] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const target =
    mode === "bind" ? model.planning?.trainingTracks?.find((t) => t.key === bindKey) : existing;
  const boundKeys = (model.planning?.trackPhaseBindings ?? [])
    .filter((b) => b.trainingTrackKey === target?.key)
    .flatMap((b) => b.trackKeys);
  const metadataLocked = !!target && !programTrackEditable(model, basis, target.key);
  const patternTitle = (key: string) => {
    const c = patterns.find((x) => x.cycleKey === key),
      p = model.instances.find((p) => p.key === c?.parentKey);
    return (p ? instanceName(model, p) + " · " : "") + "Cycle " + (cycles.indexOf(c!) + 1);
  };
  const selectedColor = color ?? suggestedTrackColor(name);
  const changeParticipation = (cycleKey: string, value: string) => {
    const locals = model.tracks.filter((t) => t.scopeCycleKey === cycleKey).map((t) => t.key);
    setCreate((v) =>
      value === "create"
        ? [...v.filter((k) => k !== cycleKey), cycleKey]
        : v.filter((k) => k !== cycleKey),
    );
    setBind((v) => [
      ...v.filter((k) => !locals.includes(k)),
      ...(value && value !== "create" && !boundKeys.includes(value) ? [value] : []),
    ]);
    setUnbind((v) => [
      ...v.filter((k) => !locals.includes(k)),
      ...boundKeys.filter((k) => locals.includes(k) && k !== value),
    ]);
    setError("");
  };
  const apply = () => {
    try {
      if (mode === "local") {
        if (!pattern && !localTrack) throw Error("Choose a cycle.");
        onApply(
          editStructuralModel(
            model,
            basis,
            localTrack
              ? {
                  kind: "renameTrack",
                  instance: cycles.find((c) => c.cycleKey === localTrack.scopeCycleKey)!.key,
                  track: localTrack.key,
                  name,
                }
              : { kind: "addTrack", instance: pattern, name },
          ),
        );
        return;
      }
      if (mode === "bind" && !target) throw Error("Choose an existing training track.");
      // Matching names are never silently merged; direct the athlete to the
      // exceptional participation step instead of creating duplicates.
      if (
        mode !== "bind" &&
        create.some((k) =>
          model.tracks.some(
            (t) =>
              t.scopeCycleKey === k && t.name?.trim().toLowerCase() === name.trim().toLowerCase(),
          ),
        )
      ) {
        setAdvanced(true);
        throw Error(
          "A track with this name already exists in one or more cycles. Choose the existing track under Phase participation.",
        );
      }
      onApply(
        saveProgramTrack(model, basis, {
          key: target?.key,
          name: mode === "bind" ? target!.name : name,
          objective: mode === "bind" ? (target!.objective ?? "") : objective,
          ...(mode !== "bind" && !metadataLocked
            ? {
                color: selectedColor,
                defaultPriority: priority,
              }
            : {}),
          bind,
          createPatterns: create,
          unbind,
        }),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to save track.");
    }
  };
  const title = localTrack || existing ? "Edit training track" : "Add training track";
  const scopeLabel = mode === "local" ? "This cycle only" : "Applies across phases";
  const canRemove =
    (mode === "local" && !!localTrack && !programTrackForLocal(model, localTrack.key)) ||
    (!!existing && boundKeys.length === 0);
  return (
    <Drawer.Root
      open
      placement="end"
      size="md"
      onOpenChange={(e) => {
        if (!e.open) onClose();
      }}
    >
      <Portal>
        <Drawer.Backdrop
          top={{ base: 0, lg: "4.5rem" }}
          h={{ base: "100dvh", lg: "calc(100dvh - 4.5rem)" }}
        />
        <Drawer.Positioner
          top={{ base: 0, lg: "4.5rem" }}
          h={{ base: "100dvh", lg: "calc(100dvh - 4.5rem)" }}
        >
          <Drawer.Content
            data-track-drawer
            maxW={{ base: "100vw", md: "520px" }}
            bg="authoring.panel"
            color="authoring.text"
            borderColor="authoring.border"
            borderStartWidth="1px"
          >
            <Drawer.Header borderBottomWidth="1px" alignItems="start">
              <Stack gap="1">
                <Drawer.Title fontSize="xl">{title}</Drawer.Title>
                <Text fontSize="sm" color="fg.muted">
                  {[existing?.name ?? localTrack?.name, scopeLabel].filter(Boolean).join(" · ")}
                </Text>
              </Stack>
              <Drawer.CloseTrigger asChild>
                <Button size="xs" variant="ghost" aria-label="Close training track editor">
                  ×
                </Button>
              </Drawer.CloseTrigger>
            </Drawer.Header>
            <Drawer.Body py="5" overflowY="auto">
              <Stack gap="6">
                {mode === "bind" ? (
                  <FormField>
                    Training track
                    <NativeSelect.Root>
                      <NativeSelect.Field
                        value={bindKey}
                        onChange={(e) => {
                          setBindKey(e.target.value);
                          setCreate([]);
                          setUnbind([]);
                          setBind(localTrack && canBindLocal ? [localTrack.key] : []);
                        }}
                      >
                        <option value="">Choose a track</option>
                        {(model.planning?.trainingTracks ?? []).map((t) => (
                          <option key={t.key} value={t.key}>
                            {t.name}
                          </option>
                        ))}
                      </NativeSelect.Field>
                      <NativeSelect.Indicator />
                    </NativeSelect.Root>
                  </FormField>
                ) : (
                  <FormField>
                    Track name
                    <Input
                      value={name}
                      disabled={metadataLocked}
                      bg="authoring.input"
                      borderColor="authoring.border"
                      placeholder="e.g. Climbing"
                      maxLength={100}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </FormField>
                )}
                {mode !== "local" && mode !== "bind" && (
                  <>
                    <Stack gap="2">
                      <Text fontSize="sm" color="fg.muted" id="track-color-label">
                        Track color
                      </Text>
                      <Flex role="group" aria-labelledby="track-color-label" gap="2" wrap="wrap">
                        {trainingTrackColors.map((c) => (
                          <Button
                            key={c.id}
                            aria-label={colorName(c.id) + " track color"}
                            aria-pressed={selectedColor === c.id}
                            disabled={metadataLocked}
                            variant="outline"
                            size="sm"
                            minW="10"
                            w="11"
                            h="9"
                            bg={{ base: c.light, _dark: c.dark }}
                            borderColor={selectedColor === c.id ? "teal.400" : "authoring.border"}
                            color={{ base: c.accent, _dark: c.darkAccent }}
                            onClick={() => setColor(c.id)}
                          >
                            {selectedColor === c.id ? "✓" : ""}
                          </Button>
                        ))}
                      </Flex>
                    </Stack>
                    <FormField>
                      Placement rhythm
                      <NativeSelect.Root disabled>
                        <NativeSelect.Field aria-label="Placement rhythm" value="cycle_relative">
                          <option value="cycle_relative">Cycle-relative</option>
                        </NativeSelect.Field>
                        <NativeSelect.Indicator />
                      </NativeSelect.Root>
                    </FormField>
                    <Grid templateColumns={{ base: "1fr", sm: "1fr 1fr" }} gap="3">
                      <FormField>
                        Default priority
                        <NativeSelect.Root disabled={metadataLocked}>
                          <NativeSelect.Field
                            value={priority}
                            onChange={(e) => {
                              setPriority(e.target.value as TrackPriority);
                            }}
                          >
                            <option value="required">Required</option>
                            <option value="optional">Optional</option>
                          </NativeSelect.Field>
                          <NativeSelect.Indicator />
                        </NativeSelect.Root>
                      </FormField>
                      <FormField>
                        Default session placement
                        <NativeSelect.Root disabled>
                          <NativeSelect.Field value="standalone">
                            <option value="standalone">Standalone</option>
                          </NativeSelect.Field>
                          <NativeSelect.Indicator />
                        </NativeSelect.Root>
                      </FormField>
                    </Grid>
                    <FormField>
                      Track focus
                      <Textarea
                        value={objective}
                        bg="authoring.input"
                        borderColor="authoring.border"
                        placeholder="What are you developing in this track?"
                        maxLength={2000}
                        disabled={metadataLocked}
                        onChange={(e) => setObjective(e.target.value)}
                        rows={3}
                      />
                    </FormField>
                    <Box
                      bg="authoring.input"
                      borderWidth="1px"
                      borderColor="authoring.border"
                      borderRadius="md"
                      p="3"
                    >
                      <Text color="teal.400" fontSize="sm" fontWeight="semibold">
                        Where it appears
                      </Text>
                      <Text fontSize="sm" color="fg.muted" mt="1">
                        Track rows carry this color in the program matrix and cycle grid. New
                        sessions use the default priority; scheduling rules remain explicit per
                        session.
                      </Text>
                    </Box>
                    {metadataLocked && (
                      <Notice>
                        Earlier cycles use this track. Its name, color, priority and focus are
                        protected; editable future phases can still be added.
                      </Notice>
                    )}
                  </>
                )}
                <Stack gap="2">
                  <Flex justify="space-between" align="center">
                    <Stack gap="0">
                      <Text fontSize="sm" fontWeight="semibold">
                        Phase participation
                      </Text>
                      <Text fontSize="xs" color="fg.muted">
                        {mode === "local"
                          ? "Use this track in a single cycle."
                          : "Choose where this track is used."}
                      </Text>
                    </Stack>
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-expanded={advanced}
                      onClick={() => setAdvanced((v) => !v)}
                    >
                      {advanced ? "Hide" : "Manage"}
                    </Button>
                  </Flex>
                  {advanced && (
                    <Stack
                      gap="3"
                      borderWidth="1px"
                      borderColor="authoring.border"
                      borderRadius="md"
                      p="3"
                    >
                      {!existing && (
                        <FormField>
                          Track scope
                          <NativeSelect.Root>
                            <NativeSelect.Field
                              value={mode}
                              onChange={(e) => {
                                const next = e.target.value;
                                setMode(next);
                                setUnbind([]);
                                setError("");
                                setCreate(
                                  next === "new" && !localTrack
                                    ? eligible.map((c) => c.cycleKey)
                                    : [],
                                );
                                setBind(localTrack && canBindLocal ? [localTrack.key] : []);
                              }}
                            >
                              <option value="new" disabled={!eligible.length}>
                                Program-wide track
                              </option>
                              <option
                                value="bind"
                                disabled={
                                  !eligible.length || !model.planning?.trainingTracks?.length
                                }
                              >
                                Use an existing program track
                              </option>
                              <option value="local">This cycle only</option>
                            </NativeSelect.Field>
                            <NativeSelect.Indicator />
                          </NativeSelect.Root>
                        </FormField>
                      )}
                      {mode === "local" ? (
                        !localTrack && (
                          <FormField>
                            Cycle
                            <NativeSelect.Root>
                              <NativeSelect.Field
                                value={pattern}
                                onChange={(e) => setPattern(e.target.value)}
                              >
                                {patterns
                                  .filter((c) => patternEditable(model, c.cycleKey, basis))
                                  .map((c) => (
                                    <option key={c.key} value={c.key}>
                                      {patternTitle(c.cycleKey)}
                                    </option>
                                  ))}
                              </NativeSelect.Field>
                              <NativeSelect.Indicator />
                            </NativeSelect.Root>
                          </FormField>
                        )
                      ) : (
                        <>
                          {eligible.map((c) => {
                            const locals = model.tracks.filter(
                              (t) => t.scopeCycleKey === c.cycleKey,
                            );
                            const attached = locals.find(
                              (t) => boundKeys.includes(t.key) && !unbind.includes(t.key),
                            );
                            const selected =
                              attached?.key ??
                              bind.find((k) => locals.some((t) => t.key === k)) ??
                              (create.includes(c.cycleKey) ? "create" : "");
                            return (
                              <FormField key={c.cycleKey}>
                                {patternTitle(c.cycleKey)}
                                <NativeSelect.Root>
                                  <NativeSelect.Field
                                    value={selected}
                                    onChange={(e) =>
                                      changeParticipation(c.cycleKey, e.target.value)
                                    }
                                  >
                                    <option value="">Not used in this cycle</option>
                                    <option value="create">Add track to this cycle</option>
                                    {locals
                                      .filter(
                                        (t) =>
                                          boundKeys.includes(t.key) ||
                                          !programTrackForLocal(model, t.key),
                                      )
                                      .map((t) => (
                                        <option key={t.key} value={t.key}>
                                          Use {t.name ?? t.key}
                                        </option>
                                      ))}
                                  </NativeSelect.Field>
                                  <NativeSelect.Indicator />
                                </NativeSelect.Root>
                              </FormField>
                            );
                          })}
                          {boundKeys
                            .filter(
                              (k) =>
                                !eligible.some(
                                  (c) =>
                                    model.tracks.find((t) => t.key === k)?.scopeCycleKey ===
                                    c.cycleKey,
                                ),
                            )
                            .map((k) => (
                              <Text fontSize="sm" key={k} color="fg.muted">
                                {model.tracks.find((t) => t.key === k)?.name ?? k} · Earlier cycle
                                (protected)
                              </Text>
                            ))}
                        </>
                      )}
                      {canRemove &&
                        (confirmRemove ? (
                          <Stack gap="1">
                            <Notice>Only empty tracks without assignments can be removed.</Notice>
                            <Button
                              size="sm"
                              colorPalette="red"
                              onClick={() => {
                                try {
                                  if (mode === "local" && localTrack) {
                                    const ci = cycles.find(
                                      (c) => c.cycleKey === localTrack.scopeCycleKey,
                                    );
                                    if (!ci) throw Error("Cycle no longer exists.");
                                    onApply(
                                      editStructuralModel(model, basis, {
                                        kind: "removeTrack",
                                        instance: ci.key,
                                        track: localTrack.key,
                                      }),
                                    );
                                  } else if (existing) {
                                    const next = structuredClone(model);
                                    next.planning!.trainingTracks =
                                      next.planning!.trainingTracks!.filter(
                                        (t) => t.key !== existing.key,
                                      );
                                    onApply(next);
                                  }
                                } catch (e) {
                                  setError(
                                    e instanceof Error ? e.message : "Unable to remove track.",
                                  );
                                }
                              }}
                            >
                              Confirm remove track
                            </Button>
                          </Stack>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            colorPalette="red"
                            onClick={() => setConfirmRemove(true)}
                          >
                            Remove track
                          </Button>
                        ))}
                    </Stack>
                  )}
                </Stack>
                {error && <Notice role="alert">{error}</Notice>}
              </Stack>
            </Drawer.Body>
            <Drawer.Footer borderTopWidth="1px">
              <Button flex="1" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button flex="2" colorPalette="teal" onClick={apply}>
                Save track
              </Button>
            </Drawer.Footer>
          </Drawer.Content>
        </Drawer.Positioner>
      </Portal>
    </Drawer.Root>
  );
};
