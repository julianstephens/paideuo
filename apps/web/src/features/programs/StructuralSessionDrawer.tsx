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
  defaultPriorityForTrack?: (key: string) => "required" | "optional";
  tracks: StructuralTrack[];
  scope: EditScope;
  canPattern: boolean;
  canInstance: boolean;
  editing: boolean;
  context: string;
  scopeDates: { key: string; date: string; duration: number | null }[];
  selectedCycle: string;
  placementSummary?: string;
  onOpenPlacement?: () => void;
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
  defaultPriorityForTrack,
  tracks,
  scope: initialScope,
  canPattern,
  canInstance,
  editing,
  context,
  scopeDates,
  selectedCycle,
  placementSummary,
  onOpenPlacement,
  onClose,
  onApply,
}: Props) => {
  const [value, setValue] = useState(() => structuredClone(initial));
  const [track, setTrack] = useState(selectedTrack || tracks[0]?.key || "");
  const [priorityEdited, setPriorityEdited] = useState(false);
  const [scope, setScope] = useState<EditScope>(canPattern ? initialScope : "instance");
  const [active, setActive] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [review, setReview] = useState(false);
  const [beforeComponents, setBeforeComponents] = useState<SourceComponent[]>([]);
  const [dragged, setDragged] = useState<number | null>(null);
  const components = value.components ?? [];
  const patch = (delta: Partial<SourcePrescription>) => setValue((p) => ({ ...p, ...delta }));
  const component = active === null ? undefined : components[active];
  const patchComponent = (delta: Partial<PhaseComponent>) =>
    patch({ components: components.map((c, n) => (n === active ? componentPatch(c, delta) : c)) });
  const add = () => {
    setBeforeComponents(components);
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
  const editComponent = (n: number) => {
    setBeforeComponents(components);
    setActive(n);
  };
  const backComponent = () => {
    patch({ components: beforeComponents });
    setActive(null);
  };
  const affected =
    scope === "pattern" ? scopeDates : scopeDates.filter((d) => d.key === selectedCycle);
  const durationDelta =
    value.plannedDurationMin != null && affected.every((d) => d.duration != null)
      ? affected.reduce((n, d) => n + value.plannedDurationMin! - d.duration!, 0)
      : null;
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
              <Stack gap="1">
                <Drawer.Title>
                  {review
                    ? "Apply session change"
                    : component
                      ? component.name || "Component prescription"
                      : editing
                        ? initial.title || "Edit session"
                        : "Create session"}
                </Drawer.Title>
                <Text fontSize="sm" color="fg.muted">
                  {component ? value.title + " · Session-local prescription" : context}
                </Text>
              </Stack>
              <Drawer.CloseTrigger asChild>
                <Button size="xs" variant="ghost" aria-label="Close session editor">
                  ×
                </Button>
              </Drawer.CloseTrigger>
            </Drawer.Header>
            <Drawer.Body>
              {review ? (
                <Stack gap="4">
                  <Text fontWeight="medium">Change</Text>
                  <Box bg="bg.subtle" borderRadius="md" p="3">
                    <Text>
                      {editing ? initial.title + " → " : ""}
                      {value.title}
                    </Text>
                    <Text fontSize="sm">
                      {initial.plannedDurationMin ?? "Unspecified"} →{" "}
                      {value.plannedDurationMin ?? "Unspecified"} min ·{" "}
                      {value.components?.length ?? 0} components
                    </Text>
                  </Box>
                  <Text fontWeight="medium">Apply changes to</Text>
                  {(
                    [
                      {
                        key: "pattern",
                        label: "All " + scopeDates.length + " shared-pattern repeats",
                        enabled: canPattern,
                      },
                      { key: "instance", label: "Only this microcycle", enabled: canInstance },
                    ] as const
                  ).map((option) => (
                    <Button
                      key={option.key}
                      h="auto"
                      minH="14"
                      p="3"
                      whiteSpace="normal"
                      justifyContent="start"
                      variant="outline"
                      borderColor={scope === option.key ? "teal.400" : "border"}
                      aria-pressed={scope === option.key}
                      disabled={!option.enabled}
                      onClick={() => setScope(option.key)}
                    >
                      <Stack gap="1" align="start">
                        <Text>{option.label}</Text>
                        <Text fontSize="xs" fontWeight="normal">
                          {(option.key === "pattern"
                            ? scopeDates
                            : scopeDates.filter((d) => d.key === selectedCycle)
                          )
                            .map((d) => d.date)
                            .join(" · ")}
                        </Text>
                      </Stack>
                    </Button>
                  ))}
                  <Text fontWeight="medium">Impact on saved draft</Text>
                  <Box p="3" borderWidth="1px" borderRadius="md">
                    <Text>{affected.length} affected assignments</Text>
                    <Text fontSize="sm">
                      {durationDelta === null
                        ? "Total duration change unspecified"
                        : (durationDelta > 0 ? "+" : "") + durationDelta + " min total"}
                    </Text>
                  </Box>
                  <Notice>
                    Publication unchanged. Existing published executions and historical results are
                    not modified.
                  </Notice>
                </Stack>
              ) : component ? (
                <Stack gap="3">
                  <Button alignSelf="start" variant="ghost" onClick={backComponent}>
                    ‹ {value.title || "Session"} / Components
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
                        Duration target (min)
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
                  {!editing &&
                    select(
                      track,
                      "Training track",
                      [
                        { value: "", label: "Choose a track" },
                        ...tracks.map((t) => ({ value: t.key, label: t.name ?? t.key })),
                      ],
                      (key) => {
                        setTrack(key);
                        if (!priorityEdited && defaultPriorityForTrack)
                          patch({ optional: defaultPriorityForTrack(key) === "optional" });
                      },
                    )}
                  {select(
                    value.optional ? "optional" : "required",
                    "Priority",
                    [
                      { value: "required", label: "Required" },
                      { value: "optional", label: "Optional" },
                    ],
                    (v) => {
                      setPriorityEdited(true);
                      patch({ optional: v === "optional" });
                    },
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
                  <Flex gap="2">
                    <Box flex="1">
                      <FormField>
                        Duration target (min)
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

                  <Disclosure label="Notes, intensity and measurements">
                    <Stack gap="3">
                      <FormField>
                        Notes
                        <Textarea
                          rows={3}
                          maxLength={10000}
                          value={value.notes ?? ""}
                          onChange={(e) => patch({ notes: e.target.value })}
                        />
                      </FormField>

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
                  <Text fontWeight="medium">Components ({components.length})</Text>
                  <Text fontSize="xs" color="fg.muted">
                    Drag to reorder. Open a component to edit its prescription.
                  </Text>
                  {!components.length && (
                    <Notice>At least one component is required before publication.</Notice>
                  )}
                  {components.map((c, n) => (
                    <Box
                      key={c.key ?? n}
                      p="3"
                      borderWidth="1px"
                      borderRadius="md"
                      draggable={!c.routine}
                      onDragStart={() => setDragged(n)}
                      onDragEnd={() => setDragged(null)}
                      onDragOver={(e) => {
                        if (dragged !== null && !c.routine) e.preventDefault();
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (
                          dragged !== null &&
                          dragged !== n &&
                          !components
                            .slice(Math.min(dragged, n), Math.max(dragged, n) + 1)
                            .some((c) => c.routine)
                        ) {
                          const next = [...components];
                          const [item] = next.splice(dragged, 1);
                          next.splice(n, 0, item);
                          patch({ components: next });
                        }
                        setDragged(null);
                      }}
                    >
                      <Text fontWeight="medium">{c.name || "Unnamed component"}</Text>
                      <Text fontSize="xs" color="fg.muted">
                        {c.routine
                          ? "Routine"
                          : c.classification === "movement"
                            ? "Climbing / movement"
                            : (c.classification ?? "Component")}
                        {c.durationMin != null ? " · " + c.durationMin + " min" : ""}
                        {c.targets?.sets
                          ? " · " + c.targets.sets + " × " + (c.targets.reps ?? "")
                          : ""}
                      </Text>
                      {c.routine && (
                        <Text fontSize="xs" color="fg.muted">
                          {c.routine.name} · Round {c.routine.round}
                        </Text>
                      )}
                      <Flex gap="1" wrap="wrap" mt="2">
                        <Button size="xs" onClick={() => editComponent(n)}>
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
                  <Button size="sm" variant="outline" onClick={add}>
                    + Add component
                  </Button>
                  {select(
                    value.trainingPeriod ?? "",
                    "Training period (AM/PM)",
                    [
                      { value: "", label: "Any time" },
                      { value: "am", label: "AM" },
                      { value: "pm", label: "PM" },
                    ],
                    (v) => patch({ trainingPeriod: v || undefined }),
                  )}
                  <Text fontSize="sm" color="fg.muted">
                    Placement · {placementSummary ?? "No explicit time reserved"}
                  </Text>
                  {onOpenPlacement && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={JSON.stringify(value) !== JSON.stringify(initial)}
                      onClick={onOpenPlacement}
                    >
                      Edit placement
                    </Button>
                  )}
                  {select(
                    scope,
                    "Apply changes to",
                    [
                      ...(canPattern
                        ? [
                            {
                              value: "pattern",
                              label: "Shared pattern · " + scopeDates.length + " repeats",
                            },
                          ]
                        : []),
                      ...(canInstance
                        ? [{ value: "instance", label: "This microcycle only" }]
                        : []),
                    ],
                    (v) => setScope(v as EditScope),
                  )}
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
              <Button
                variant="outline"
                onClick={
                  review
                    ? () => {
                        setReview(false);
                        setError("");
                      }
                    : component
                      ? backComponent
                      : onClose
                }
              >
                {review ? "Back" : component ? "Cancel" : "Cancel"}
              </Button>
              {component ? (
                <Button
                  colorPalette="teal"
                  disabled={!component.name.trim()}
                  onClick={() => setActive(null)}
                >
                  Save prescription
                </Button>
              ) : (
                <Button
                  colorPalette="teal"
                  disabled={
                    !value.title.trim() ||
                    (!editing && !track) ||
                    (scope === "pattern" ? !canPattern : !canInstance)
                  }
                  onClick={() => {
                    if (!review) {
                      setReview(true);
                      setError("");
                      return;
                    }
                    try {
                      onApply({ ...value, title: value.title.trim() }, track, scope);
                    } catch (e) {
                      setError(e instanceof Error ? e.message : "Unable to edit session.");
                    }
                  }}
                >
                  {review ? "Apply to draft" : editing ? "Save session" : "Continue to placement"}
                </Button>
              )}
            </Drawer.Footer>
          </Drawer.Content>
        </Drawer.Positioner>
      </Portal>
    </Drawer.Root>
  );
};
