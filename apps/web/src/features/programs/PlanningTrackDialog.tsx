import {
  Button,
  Dialog,
  Flex,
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
import {
  microcycles,
  instanceName,
  programTrackForLocal,
  type StructuralModel,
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
export const PlanningTrackDialog = ({
  model,
  basis,
  instance,
  local,
  programKey,
  onClose,
  onApply,
}: Props) => {
  const cycles = microcycles(model),
    patterns = cycles.filter((c, n) => cycles.findIndex((x) => x.cycleKey === c.cycleKey) === n);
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
  const start = cycles.find((c) => c.key === instance) ?? patterns[0];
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
  const [bindKey, setBindKey] = useState(existing?.key ?? "");
  const [pattern, setPattern] = useState(start?.key ?? "");
  const [create, setCreate] = useState<string[]>(
    localTrack || existing ? [] : eligible.map((c) => c.cycleKey),
  );
  const [bind, setBind] = useState<string[]>(
    localTrack && !existing && canBindLocal ? [localTrack.key] : [],
  );
  const [unbind, setUnbind] = useState<string[]>([]);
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
    return (
      (p ? instanceName(model, p) + " · " : "") + "Cycle " + (cycles.indexOf(c!) + 1) + " pattern"
    );
  };
  const toggle = (list: string[], id: string, set: (v: string[]) => void) =>
    set(list.includes(id) ? list.filter((k) => k !== id) : [...list, id]);
  const apply = () => {
    try {
      if (mode === "local") {
        if (!pattern && !localTrack) throw Error("Choose a pattern.");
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
      if (mode === "bind" && !target) throw Error("Select a program track.");
      onApply(
        saveProgramTrack(model, basis, {
          key: target?.key,
          name: mode === "bind" ? target!.name : name,
          objective: mode === "bind" ? (target!.objective ?? "") : objective,
          bind,
          createPatterns: create,
          unbind,
        }),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to save track.");
    }
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(e) => {
        if (!e.open) onClose();
      }}
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content maxW={{ base: "calc(100vw - 24px)", md: "560px" }}>
            <Dialog.Header>
              <Dialog.Title>
                {localTrack || existing ? "Edit training track" : "Add training track"}
              </Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap="3">
                {!existing && (
                  <FormField>
                    Track scope
                    <NativeSelect.Root>
                      <NativeSelect.Field
                        value={mode}
                        onChange={(e) => {
                          setMode(e.target.value);
                          setCreate([]);
                          setBind(localTrack && canBindLocal ? [localTrack.key] : []);
                          setError("");
                        }}
                      >
                        <option value="new" disabled={!eligible.length}>
                          Program track · across phases
                        </option>
                        <option
                          value="bind"
                          disabled={!eligible.length || !model.planning?.trainingTracks?.length}
                        >
                          Use existing program track
                        </option>
                        <option value="local">Pattern-local track</option>
                      </NativeSelect.Field>
                      <NativeSelect.Indicator />
                    </NativeSelect.Root>
                  </FormField>
                )}
                {mode === "bind" ? (
                  <FormField>
                    Program track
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
                      maxLength={100}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </FormField>
                )}
                {mode === "local" ? (
                  <>
                    {!localTrack && (
                      <FormField>
                        Pattern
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
                    )}
                    <Notice>
                      Pattern-local tracks have independent identities. Link them to a program track
                      explicitly to group them across phases.
                    </Notice>
                  </>
                ) : (
                  <>
                    {mode !== "bind" && (
                      <FormField>
                        Track focus
                        <Textarea
                          value={objective}
                          maxLength={2000}
                          disabled={metadataLocked}
                          onChange={(e) => setObjective(e.target.value)}
                          rows={3}
                        />
                      </FormField>
                    )}
                    {metadataLocked && (
                      <Notice>
                        Track name and focus are locked by earlier cycles. You can still explicitly
                        bind editable future patterns.
                      </Notice>
                    )}
                    <Text fontWeight="semibold">Phase and pattern bindings</Text>
                    {eligible.map((c) => {
                      const locals = model.tracks.filter((t) => t.scopeCycleKey === c.cycleKey);
                      const linked = locals.filter((t) => boundKeys.includes(t.key));
                      return (
                        <Stack key={c.cycleKey} gap="1" borderWidth="1px" borderRadius="md" p="2">
                          <Text fontSize="sm" fontWeight="medium">
                            {patternTitle(c.cycleKey)}
                          </Text>
                          {linked.map((t) => (
                            <label key={t.key}>
                              <input
                                type="checkbox"
                                checked={!unbind.includes(t.key)}
                                onChange={() => toggle(unbind, t.key, setUnbind)}
                              />{" "}
                              <Text as="span" fontSize="sm">
                                {t.name ?? t.key} · bound
                              </Text>
                            </label>
                          ))}
                          {locals
                            .filter((t) => !programTrackForLocal(model, t.key))
                            .map((t) => (
                              <label key={t.key}>
                                <input
                                  type="checkbox"
                                  checked={bind.includes(t.key)}
                                  disabled={
                                    create.includes(c.cycleKey) ||
                                    linked.some((x) => !unbind.includes(x.key))
                                  }
                                  onChange={() =>
                                    setBind((v) =>
                                      v.includes(t.key)
                                        ? v.filter((x) => x !== t.key)
                                        : [
                                            ...v.filter((x) => !locals.some((l) => l.key === x)),
                                            t.key,
                                          ],
                                    )
                                  }
                                />{" "}
                                <Text as="span" fontSize="sm">
                                  Bind {t.name ?? t.key} (existing)
                                </Text>
                              </label>
                            ))}
                          {!linked.some((t) => !unbind.includes(t.key)) && (
                            <label>
                              <input
                                type="checkbox"
                                checked={create.includes(c.cycleKey)}
                                disabled={locals.some((t) => bind.includes(t.key))}
                                onChange={() => toggle(create, c.cycleKey, setCreate)}
                              />{" "}
                              <Text as="span" fontSize="sm">
                                Create local track in this pattern
                              </Text>
                            </label>
                          )}
                        </Stack>
                      );
                    })}
                    {boundKeys
                      .filter(
                        (k) =>
                          !eligible.some(
                            (c) =>
                              model.tracks.find((t) => t.key === k)?.scopeCycleKey === c.cycleKey,
                          ),
                      )
                      .map((k) => (
                        <Text key={k} fontSize="sm" color="fg.muted">
                          {model.tracks.find((t) => t.key === k)?.name ?? k} · protected binding
                        </Text>
                      ))}
                    <Notice>
                      Program-level identity groups assignments by explicit bindings; equal names
                      never merge tracks. Colors follow the program track automatically.
                    </Notice>
                  </>
                )}
                {((mode === "local" &&
                  localTrack &&
                  !programTrackForLocal(model, localTrack.key)) ||
                  (existing && !boundKeys.length)) && (
                  <BoxRemoval
                    {...{ confirmRemove, setConfirmRemove }}
                    onRemove={() => {
                      try {
                        if (mode === "local" && localTrack) {
                          const ci = cycles.find((c) => c.cycleKey === localTrack.scopeCycleKey);
                          if (!ci) throw Error("Pattern no longer exists.");
                          onApply(
                            editStructuralModel(model, basis, {
                              kind: "removeTrack",
                              instance: ci.key,
                              track: localTrack.key,
                            }),
                          );
                        } else if (existing) {
                          const next = structuredClone(model);
                          next.planning!.trainingTracks = next.planning!.trainingTracks!.filter(
                            (t) => t.key !== existing.key,
                          );
                          onApply(next);
                        }
                      } catch (e) {
                        setError(e instanceof Error ? e.message : "Unable to remove track.");
                      }
                    }}
                  />
                )}
                {error && <Notice role="alert">{error}</Notice>}
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <Flex gap="2">
                <Button variant="outline" onClick={onClose}>
                  Cancel
                </Button>
                <Button colorPalette="teal" onClick={apply}>
                  Apply to working copy
                </Button>
              </Flex>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
};

const BoxRemoval = ({
  confirmRemove,
  setConfirmRemove,
  onRemove,
}: {
  confirmRemove: boolean;
  setConfirmRemove: (v: boolean) => void;
  onRemove: () => void;
}) => (
  <Stack gap="1">
    {confirmRemove ? (
      <>
        <Notice>
          Only an empty unbound track can be removed. Existing assignments must be removed
          separately.
        </Notice>
        <Button size="sm" colorPalette="red" onClick={onRemove}>
          Confirm remove track
        </Button>
      </>
    ) : (
      <Button size="sm" variant="outline" colorPalette="red" onClick={() => setConfirmRemove(true)}>
        Remove track
      </Button>
    )}
  </Stack>
);
