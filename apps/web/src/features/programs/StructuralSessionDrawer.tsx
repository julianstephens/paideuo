import {
  Box,
  Button,
  Drawer,
  Flex,
  Input,
  NativeSelect,
  Portal,
  Stack,
  Text,
  Textarea,
} from "@chakra-ui/react";
import { useState } from "react";
import { Disclosure, FormField, Notice } from "../../components/ui";
import { PhaseComponentFields } from "./PhaseComponentFields";
import type { PhaseComponent } from "./PhasePatternEditor";
import type {
  SourceComponent,
  SourcePrescription,
  StructuralTrack,
} from "./structuralWorkspaceModel";
import type { EditScope } from "./structuralEditingModel";

type Props = {
  programId: string;
  initial: SourcePrescription;
  selectedTrack: string;
  tracks: StructuralTrack[];
  scope: EditScope;
  canPattern: boolean;
  canInstance: boolean;
  editing: boolean;
  onClose: () => void;
  onApply: (value: SourcePrescription, track: string, scope: EditScope) => void;
};
const number = (value: string) => (value === "" ? null : Number(value));
const select = (
  v: string,
  label: string,
  options: { value: string; label: string }[],
  onChange: (v: string) => void,
) => (
  <FormField>
    {label}
    <NativeSelect.Root>
      <NativeSelect.Field value={v} onChange={(e) => onChange(e.target.value)}>
        {options.map((item) => (
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ))}
      </NativeSelect.Field>
      <NativeSelect.Indicator />
    </NativeSelect.Root>
  </FormField>
);
const componentView = (c: SourceComponent): PhaseComponent => ({
  ...c,
  key: c.key,
  title: c.name,
  durationMinutes: c.durationMin ?? undefined,
  durationMaxMinutes: c.durationMax,
  classification: c.classification ?? undefined,
});
const componentPatch = (c: SourceComponent, patch: Partial<PhaseComponent>): SourceComponent => {
  const { title, durationMinutes, durationMaxMinutes, ...fields } = patch;
  const result = { ...c, ...fields };
  if ("title" in patch) result.name = title ?? "";
  if ("durationMinutes" in patch) result.durationMin = durationMinutes ?? null;
  if ("durationMaxMinutes" in patch) result.durationMax = durationMaxMinutes ?? null;
  return result;
};
export const StructuralSessionDrawer = ({
  programId,
  initial,
  selectedTrack,
  tracks,
  scope: initialScope,
  canPattern,
  canInstance,
  editing,
  onClose,
  onApply,
}: Props) => {
  const [value, setValue] = useState(() => structuredClone(initial));
  const [track, setTrack] = useState(selectedTrack || tracks[0]?.key || "");
  const [scope, setScope] = useState<EditScope>(canPattern ? initialScope : "instance");
  const [active, setActive] = useState<number | null>(null);
  const [error, setError] = useState("");
  const components = value.components ?? [];
  const patch = (delta: Partial<SourcePrescription>) => setValue((p) => ({ ...p, ...delta }));
  const component = active === null ? undefined : components[active];
  const patchComponent = (delta: Partial<PhaseComponent>) =>
    patch({ components: components.map((c, n) => (n === active ? componentPatch(c, delta) : c)) });
  const add = () => {
    setActive(components.length);
    patch({
      components: [
        ...components,
        {
          key: "component-" + crypto.randomUUID(),
          name: "",
          instructions: "",
          durationMin: null,
          durationMax: null,
          classification: "other",
        },
      ],
    });
  };
  const move = (n: number, offset: number) => {
    const next = [...components];
    [next[n], next[n + offset]] = [next[n + offset], next[n]];
    patch({ components: next });
  };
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
        <Drawer.Backdrop />
        <Drawer.Positioner>
          <Drawer.Content
            data-session-drawer
            maxW={{ base: "100vw", md: "470px" }}
            bg="authoring.panel"
            color="authoring.text"
            borderColor="authoring.border"
          >
            <Drawer.Header borderBottomWidth="1px">
              <Drawer.Title>
                {component ? "Component details" : editing ? "Edit session" : "Add session"}
              </Drawer.Title>
            </Drawer.Header>
            <Drawer.Body>
              {component ? (
                <Stack gap="3">
                  <Button alignSelf="start" variant="outline" onClick={() => setActive(null)}>
                    Back to session
                  </Button>
                  <FormField>
                    Component name
                    <Input
                      value={component.name}
                      maxLength={200}
                      onChange={(e) => patchComponent({ title: e.target.value })}
                    />
                  </FormField>
                  <Flex gap="2">
                    <Box flex="1">
                      <FormField>
                        Minimum duration (min)
                        <Input
                          type="number"
                          min={0}
                          max={1440}
                          value={component.durationMin ?? ""}
                          onChange={(e) =>
                            patchComponent({ durationMinutes: number(e.target.value) ?? undefined })
                          }
                        />
                      </FormField>
                    </Box>
                    <Box flex="1">
                      <FormField>
                        Maximum duration (min)
                        <Input
                          type="number"
                          min={0}
                          max={1440}
                          value={component.durationMax ?? ""}
                          onChange={(e) =>
                            patchComponent({ durationMaxMinutes: number(e.target.value) })
                          }
                        />
                      </FormField>
                    </Box>
                  </Flex>
                  <PhaseComponentFields
                    component={componentView(component)}
                    programId={programId}
                    locked={false}
                    onChange={patchComponent}
                  />
                </Stack>
              ) : (
                <Stack gap="4">
                  <FormField>
                    Session name
                    <Input
                      value={value.title}
                      maxLength={200}
                      onChange={(e) => patch({ title: e.target.value })}
                    />
                  </FormField>
                  {select(
                    scope,
                    "Apply to",
                    [
                      ...(canPattern
                        ? [{ value: "pattern", label: "All repeats of this assignment" }]
                        : []),
                      ...(canInstance
                        ? [{ value: "instance", label: "This microcycle only" }]
                        : []),
                    ],
                    (v) => setScope(v as EditScope),
                  )}
                  {!editing &&
                    select(
                      track,
                      "Training track",
                      [
                        { value: "", label: "Choose a track" },
                        ...tracks.map((t) => ({ value: t.key, label: t.name ?? t.key })),
                      ],
                      setTrack,
                    )}
                  {select(
                    value.sessionType ?? "other",
                    "Session type",
                    ["climbing", "strength", "conditioning", "mobility", "other"].map((v) => ({
                      value: v,
                      label: v,
                    })),
                    (v) => patch({ sessionType: v as SourcePrescription["sessionType"] }),
                  )}
                  {select(
                    value.trainingPeriod ?? "",
                    "Training period",
                    [
                      { value: "", label: "Any time" },
                      { value: "am", label: "AM" },
                      { value: "pm", label: "PM" },
                    ],
                    (v) => patch({ trainingPeriod: v || undefined }),
                  )}
                  <FormField>
                    Notes
                    <Textarea
                      rows={3}
                      maxLength={10000}
                      value={value.notes ?? ""}
                      onChange={(e) => patch({ notes: e.target.value })}
                    />
                  </FormField>
                  <Flex gap="2">
                    <Box flex="1">
                      <FormField>
                        Minimum duration (min)
                        <Input
                          type="number"
                          min={0}
                          max={1440}
                          value={value.plannedDurationMin ?? ""}
                          onChange={(e) => patch({ plannedDurationMin: number(e.target.value) })}
                        />
                      </FormField>
                    </Box>
                    <Box flex="1">
                      <FormField>
                        Maximum duration (min)
                        <Input
                          type="number"
                          min={0}
                          max={1440}
                          value={value.plannedDurationMax ?? ""}
                          onChange={(e) => patch({ plannedDurationMax: number(e.target.value) })}
                        />
                      </FormField>
                    </Box>
                  </Flex>
                  <label>
                    <input
                      type="checkbox"
                      checked={value.optional === true}
                      onChange={(e) => patch({ optional: e.target.checked })}
                    />{" "}
                    Optional session
                  </label>
                  <Disclosure label="Intensity and measurement targets">
                    <Stack gap="3">
                      {select(
                        value.plannedIntensity ?? "",
                        "Intensity",
                        [
                          { value: "", label: "Unspecified" },
                          ...["easy", "moderate", "hard", "maximal"].map((v) => ({
                            value: v,
                            label: v,
                          })),
                        ],
                        (v) =>
                          patch({
                            plannedIntensity: (v || null) as SourcePrescription["plannedIntensity"],
                          }),
                      )}
                      <Flex gap="2">
                        <FormField>
                          RPE minimum
                          <Input
                            type="number"
                            min={1}
                            max={10}
                            step="any"
                            value={value.plannedRpeMin ?? ""}
                            onChange={(e) => patch({ plannedRpeMin: number(e.target.value) })}
                          />
                        </FormField>
                        <FormField>
                          RPE maximum
                          <Input
                            type="number"
                            min={1}
                            max={10}
                            step="any"
                            value={value.plannedRpeMax ?? ""}
                            onChange={(e) => patch({ plannedRpeMax: number(e.target.value) })}
                          />
                        </FormField>
                      </Flex>
                      {(["duration", "rpe"] as const).map((item) => (
                        <label key={item}>
                          <input
                            type="checkbox"
                            checked={value.requiredMeasurements?.includes(item) ?? false}
                            onChange={(e) =>
                              patch({
                                requiredMeasurements: e.target.checked
                                  ? [...(value.requiredMeasurements ?? []), item]
                                  : (value.requiredMeasurements ?? []).filter((v) => v !== item),
                              })
                            }
                          />{" "}
                          Require {item}
                        </label>
                      ))}
                    </Stack>
                  </Disclosure>
                  <Flex justify="space-between" align="center">
                    <Text fontWeight="medium">Components ({components.length})</Text>
                    <Button size="sm" onClick={add}>
                      + Add component
                    </Button>
                  </Flex>
                  {!components.length && (
                    <Notice>At least one component is required before publication.</Notice>
                  )}
                  {components.map((c, n) => (
                    <Box key={c.key ?? n} p="3" borderWidth="1px" borderRadius="md">
                      <Text fontWeight="medium">{c.name || "Unnamed component"}</Text>
                      {c.routine && (
                        <Text fontSize="xs" color="fg.muted">
                          {c.routine.name} · Round {c.routine.round}
                        </Text>
                      )}
                      <Flex gap="1" wrap="wrap" mt="2">
                        <Button size="xs" onClick={() => setActive(n)}>
                          Edit
                        </Button>
                        <Button
                          size="xs"
                          disabled={n === 0 || !!c.routine || !!components[n - 1]?.routine}
                          onClick={() => move(n, -1)}
                        >
                          Up
                        </Button>
                        <Button
                          size="xs"
                          disabled={
                            n === components.length - 1 ||
                            !!c.routine ||
                            !!components[n + 1]?.routine
                          }
                          onClick={() => move(n, 1)}
                        >
                          Down
                        </Button>
                        <Button
                          size="xs"
                          colorPalette="red"
                          variant="outline"
                          disabled={!!c.routine}
                          onClick={() =>
                            patch({ components: components.filter((_, index) => index !== n) })
                          }
                        >
                          Remove
                        </Button>
                      </Flex>
                    </Box>
                  ))}
                  {components.some((c) => c.routine) && (
                    <Text fontSize="xs" color="fg.muted">
                      Routine order and round membership are preserved. Reuse editing will handle
                      replacing or removing whole routines.
                    </Text>
                  )}
                </Stack>
              )}
              {error && <Notice role="alert">{error}</Notice>}
            </Drawer.Body>
            <Drawer.Footer borderTopWidth="1px">
              <Button variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button
                colorPalette="teal"
                disabled={
                  !!component ||
                  !value.title.trim() ||
                  (!editing && !track) ||
                  (scope === "pattern" ? !canPattern : !canInstance)
                }
                onClick={() => {
                  try {
                    onApply({ ...value, title: value.title.trim() }, track, scope);
                  } catch (e) {
                    setError(e instanceof Error ? e.message : "Unable to edit session.");
                  }
                }}
              >
                Apply to working copy
              </Button>
            </Drawer.Footer>
          </Drawer.Content>
        </Drawer.Positioner>
      </Portal>
    </Drawer.Root>
  );
};
