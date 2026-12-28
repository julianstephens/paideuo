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
import { useRef, useState } from "react";
import { Disclosure, FormField, Notice } from "../../components/ui";
import { ProgramWorkspaceActions } from "./ProgramWorkspaceChrome";
import { PhaseComponentFields } from "./PhaseComponentFields";
import { SessionReusePicker } from "./SessionReusePicker";
import { SessionComponentPicker } from "./SessionComponentPicker";
import {
  useSessionLibrary,
  saveSessionVersion,
  type SaveSessionRequest,
} from "./sessionLibraryApi";
import {
  copySessionContent,
  prescriptionContent,
  sameRef,
  versionRef,
  type SessionVersion,
} from "./sessionReuseModel";
import { reorderPhaseComponents, removePhaseComponent } from "./phaseRoutineComponents";
import type { PhaseComponent } from "./PhasePatternEditor";
import type {
  SourceComponent,
  SourcePrescription,
  StructuralTrack,
  PlanningVersionRef,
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
  pin?: PlanningVersionRef;
  usage?: (v: SessionVersion) => number;
  libraryOnly?: boolean;
  initialVersion?: SessionVersion;
  onValidate?: (
    value: SourcePrescription,
    track: string,
    scope: EditScope,
    reuse?: PlanningVersionRef | null,
  ) => void;
  onApply: (
    value: SourcePrescription,
    track: string,
    scope: EditScope,
    reuse?: PlanningVersionRef | null,
  ) => void;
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
      <NativeSelect.Field aria-label={label} value={v} onChange={(e) => onChange(e.target.value)}>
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
  onValidate,
  pin,
  usage,
  libraryOnly = false,
  initialVersion,
}: Props) => {
  const library = useSessionLibrary();
  const [picking, setPicking] = useState(!editing && !libraryOnly);
  const [chosenVersion, setChosenVersion] = useState<SessionVersion>();
  const [componentPicker, setComponentPicker] = useState(false);
  const [selectedExercise, setSelectedExercise] = useState<SourceComponent>();
  const [reuse, setReuse] = useState<PlanningVersionRef | undefined>(pin);
  const [reuseMode, setReuseMode] = useState<"local" | "linked" | "new" | "revision">(
    libraryOnly ? (initialVersion ? "revision" : "new") : pin ? "linked" : "local",
  );
  const [revisionBase, setRevisionBase] = useState<SessionVersion | undefined>(initialVersion);
  const [pending, setPending] = useState(false);
  const request = useRef<SaveSessionRequest | undefined>(undefined);
  const head = library.data?.find((c) => c.key === reuse?.key)?.latest;
  const pinnedVersion = library.data?.flatMap((c) => c.versions).find((v) => sameRef(v, reuse));
  const [value, setValue] = useState(() => structuredClone(initial));
  const [track, setTrack] = useState(selectedTrack || tracks[0]?.key || "");
  const [priorityEdited, setPriorityEdited] = useState(false);
  const [scope, setScope] = useState<EditScope>(canPattern ? initialScope : "instance");
  const [active, setActive] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [review, setReview] = useState(false);
  const [beforeComponents, setBeforeComponents] = useState<SourceComponent[]>([]);
  const [dragged, setDragged] = useState<number | null>(null);
  const linked = reuseMode === "linked";
  const components = value.components ?? [];
  const patch = (delta: Partial<SourcePrescription>) => setValue((p) => ({ ...p, ...delta }));
  const component = active === null ? undefined : components[active];
  const patchComponent = (delta: Partial<PhaseComponent>) =>
    patch({ components: components.map((c, n) => (n === active ? componentPatch(c, delta) : c)) });
  const addComponents = (entries: SourceComponent[], edit: boolean) => {
    setBeforeComponents(components);
    patch({ components: [...components, ...entries] });
    setComponentPicker(false);
    setSelectedExercise(undefined);
    if (edit) setActive(components.length);
  };
  const addCustom = (classification: NonNullable<SourceComponent["classification"]>) =>
    addComponents(
      [
        {
          key: "component-" + crypto.randomUUID(),
          name: "",
          instructions: "",
          durationMin: null,
          durationMax: null,
          classification,
        },
      ],
      true,
    );
  const selectVersion = (v: SessionVersion) => {
    setValue({ ...structuredClone(v.payload.prescription), trainingPeriod: value.trainingPeriod });
    setReuse(versionRef(v));
    setReuseMode("linked");
    setPicking(false);
    setError("");
  };
  const detach = () => {
    // Preserve component keys on an existing assignment; a new copy gets new
    // local component keys and routine placement IDs.
    if (!editing) setValue(copySessionContent(value));
    setReuseMode("local");
    setError("");
  };
  const save = async () => {
    if (pending) return;
    setError("");
    const candidate = { ...value, title: linked ? value.title : value.title.trim() };
    let ref = reuseMode === "linked" ? reuse : pin ? null : undefined;
    try {
      if ((reuseMode === "new" || reuseMode === "revision") && !components.length)
        throw Error("Add at least one component before saving a reusable session.");
      if (reuseMode === "revision" && !revisionBase)
        throw Error("Refresh the library before creating a revision.");
      if (reuseMode === "new" || reuseMode === "revision") {
        const payload = {
          ...revisionBase?.payload,
          title: candidate.title,
          status: "active" as const,
          prescription: prescriptionContent(candidate),
        };
        const expectedVersion = reuseMode === "revision" ? revisionBase!.version : 0;
        const key =
          reuseMode === "revision"
            ? revisionBase!.key
            : request.current?.expectedVersion === 0
              ? request.current.key
              : "session-" + crypto.randomUUID();
        if (
          !request.current ||
          request.current.key !== key ||
          request.current.expectedVersion !== expectedVersion ||
          JSON.stringify(request.current.payload) !== JSON.stringify(payload)
        ) {
          request.current = {
            kind: "sessionPrescription",
            key,
            expectedVersion,
            operationId: "save-" + crypto.randomUUID(),
            payload,
          };
        }
        onValidate?.(candidate, track, scope, {
          key,
          version: expectedVersion + 1,
          contentHash: "0".repeat(64),
        });
        setPending(true);
        const receipt = await saveSessionVersion(request.current);
        ref = versionRef(receipt);
        void library.refresh();
      } else onValidate?.(candidate, track, scope, ref);
      onApply(candidate, track, scope, ref);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to edit session.");
    } finally {
      setPending(false);
    }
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
    patch({ components: reorderPhaseComponents(components, n, n + offset) });
  };
  return (
    <Drawer.Root
      open
      placement="end"
      size="md"
      onOpenChange={(e) => {
        if (!e.open && !pending) onClose();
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
            data-session-drawer
            maxW={{ base: "100vw", md: "520px" }}
            h="full"
            bg="bg.panel"
            color="fg"
            borderColor="border"
          >
            <Drawer.Header borderBottomWidth="1px">
              <Stack gap="1">
                <Drawer.Title fontSize="xl">
                  {picking
                    ? "Add session"
                    : componentPicker
                      ? "Add component"
                      : review
                        ? libraryOnly
                          ? "Save session definition"
                          : !editing
                            ? "Place " + value.title
                            : "Apply session change"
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
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={pending}
                  aria-label="Close session editor"
                >
                  ×
                </Button>
              </Drawer.CloseTrigger>
            </Drawer.Header>
            <Drawer.Body py="5" overflowY="auto">
              {picking ? (
                <SessionReusePicker
                  onChoose={setChosenVersion}
                  selected={chosenVersion}
                  usage={usage}
                  onCreate={() => {
                    setChosenVersion(undefined);
                    setPicking(false);
                  }}
                  onTemplate={(p) => {
                    setValue(p);
                    setChosenVersion(undefined);
                    setReuse(undefined);
                    setReuseMode("local");
                    setPicking(false);
                  }}
                />
              ) : componentPicker ? (
                <SessionComponentPicker
                  available={24 - components.length}
                  onAdd={addComponents}
                  selectedExercise={selectedExercise}
                  onSelectExercise={setSelectedExercise}
                  onCustom={addCustom}
                />
              ) : review ? (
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
                  {!libraryOnly && (
                    <>
                      {!editing && chosenVersion && (
                        <>
                          <Text fontWeight="medium">Session definition</Text>
                          <Button
                            variant="outline"
                            borderColor={linked ? "focusRing" : "border"}
                            aria-pressed={linked}
                            justifyContent="start"
                            h="auto"
                            py="3"
                            onClick={() => selectVersion(chosenVersion)}
                          >
                            <Stack gap="1" align="start">
                              <Text>Reuse shared definition</Text>
                              <Text fontWeight="normal" fontSize="xs">
                                Future definition edits are scoped separately.
                              </Text>
                            </Stack>
                          </Button>
                          <Button
                            variant="outline"
                            borderColor={!linked ? "focusRing" : "border"}
                            aria-pressed={!linked}
                            justifyContent="start"
                            h="auto"
                            py="3"
                            onClick={() => {
                              if (linked) detach();
                            }}
                          >
                            <Stack gap="1" align="start">
                              <Text>Create local copy</Text>
                              <Text fontWeight="normal" fontSize="xs">
                                Edit independently for this placement.
                              </Text>
                            </Stack>
                          </Button>
                          {!linked && (
                            <Button
                              variant="ghost"
                              alignSelf="start"
                              onClick={() => setReview(false)}
                            >
                              Edit local prescription
                            </Button>
                          )}
                          {select(
                            value.trainingPeriod ?? "",
                            "Training period",
                            [
                              { value: "", label: "Any time" },
                              { value: "am", label: "AM" },
                              { value: "midday", label: "Midday" },
                              { value: "pm", label: "PM" },
                            ],
                            (v) => patch({ trainingPeriod: v || undefined }),
                          )}
                          {linked ? (
                            <Text fontSize="sm">
                              Priority · {value.optional ? "Optional" : "Required"} (from
                              definition)
                            </Text>
                          ) : (
                            select(
                              value.optional ? "optional" : "required",
                              "Priority",
                              [
                                { value: "required", label: "Required" },
                                { value: "optional", label: "Optional" },
                              ],
                              (v) => patch({ optional: v === "optional" }),
                            )
                          )}
                        </>
                      )}
                      <Text fontWeight="medium">Session reuse</Text>
                      <Notice>
                        {reuseMode === "linked"
                          ? "Pins the exact definition version. Future library changes do not propagate automatically."
                          : reuseMode === "local"
                            ? "An independent prescription. Other library sessions remain unchanged."
                            : "Saves an immutable library version and pins the selected assignments. Library versions are saved separately from the program draft."}
                      </Notice>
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
                          borderColor={scope === option.key ? "focusRing" : "border"}
                          aria-pressed={scope === option.key}
                          disabled={!option.enabled || pending}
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
                        Publication unchanged. Existing published executions and historical results
                        are not modified.
                      </Notice>
                    </>
                  )}
                  {libraryOnly && (
                    <Notice>
                      Saving creates a new immutable version. Existing program assignments stay on
                      their pinned versions.
                    </Notice>
                  )}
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
                  {!editing && !libraryOnly && (
                    <Button
                      variant="ghost"
                      alignSelf="start"
                      size="sm"
                      onClick={() => {
                        setValue(structuredClone(initial));
                        setChosenVersion(undefined);
                        setReuse(undefined);
                        setRevisionBase(undefined);
                        setReuseMode("local");
                        setPicking(true);
                      }}
                    >
                      ‹ Choose another session
                    </Button>
                  )}
                  {!libraryOnly && (reuse || reuseMode !== "local") && (
                    <Box p="3" borderWidth="1px" borderRadius="md">
                      <Text fontWeight="medium">
                        {linked
                          ? "Pinned session definition"
                          : reuseMode === "revision"
                            ? "New definition version"
                            : reuseMode === "new"
                              ? "New reusable definition"
                              : "Local copy"}{" "}
                        {reuse && " · v" + reuse.version}
                      </Text>
                      {linked && (
                        <>
                          <Text fontSize="sm" color="fg.muted">
                            {pinnedVersion?.payload.title ?? value.title} · Other placements stay
                            pinned.
                          </Text>
                          {!editing && (
                            <Text fontSize="sm">Use shared definition or a local copy.</Text>
                          )}
                          <Flex gap="2" wrap="wrap" mt="2">
                            <Button size="sm" variant="outline" onClick={detach}>
                              {editing ? "Detach and edit locally" : "Use local copy"}
                            </Button>
                            {editing &&
                              head?.payload.status === "active" &&
                              head.version > reuse!.version && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => selectVersion(head)}
                                >
                                  Use v{head.version}
                                </Button>
                              )}
                            {editing &&
                              head?.payload.status === "active" &&
                              sameRef(head, reuse) && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    setRevisionBase(head);
                                    setReuseMode("revision");
                                  }}
                                >
                                  Create new version
                                </Button>
                              )}
                          </Flex>
                          {library.isError && (
                            <Text fontSize="xs" color="fg.muted">
                              Library version list unavailable. The pinned snapshot is retained.
                            </Text>
                          )}
                        </>
                      )}
                      {!linked && reuse && (
                        <Button
                          size="sm"
                          variant="outline"
                          mt="2"
                          onClick={() => {
                            setValue(structuredClone(initial));
                            setReuse(pin);
                            setReuseMode(pin ? "linked" : "local");
                          }}
                        >
                          Discard content edits
                        </Button>
                      )}
                    </Box>
                  )}
                  {!editing &&
                    !libraryOnly &&
                    select(
                      track,
                      "Training track",
                      [
                        { value: "", label: "Choose a track" },
                        ...tracks.map((t) => ({ value: t.key, label: t.name ?? t.key })),
                      ],
                      (key) => {
                        setTrack(key);
                        if (!linked && !priorityEdited && defaultPriorityForTrack)
                          patch({ optional: defaultPriorityForTrack(key) === "optional" });
                      },
                    )}
                  <fieldset disabled={linked}>
                    <Stack gap="4">
                      <FormField>
                        Session name
                        <Input
                          value={value.title}
                          maxLength={200}
                          onChange={(e) => patch({ title: e.target.value })}
                        />
                      </FormField>
                      <Grid
                        templateColumns={{ base: "minmax(0, 1fr)", sm: "repeat(2,minmax(0,1fr))" }}
                        gap="2"
                      >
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
                          ["climbing", "strength", "conditioning", "mobility", "other"].map(
                            (v) => ({
                              value: v,
                              label: v,
                            }),
                          ),
                          (v) => patch({ sessionType: v as SourcePrescription["sessionType"] }),
                        )}
                      </Grid>
                      <Flex gap="2">
                        <Box flex="1">
                          <FormField>
                            Duration target (min)
                            <Input
                              type="number"
                              min={0}
                              max={1440}
                              value={value.plannedDurationMin ?? ""}
                              onChange={(e) =>
                                patch({ plannedDurationMin: number(e.target.value) })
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
                              value={value.plannedDurationMax ?? ""}
                              onChange={(e) =>
                                patch({ plannedDurationMax: number(e.target.value) })
                              }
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
                                plannedIntensity: (v ||
                                  null) as SourcePrescription["plannedIntensity"],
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
                                      : (value.requiredMeasurements ?? []).filter(
                                          (v) => v !== item,
                                        ),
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
                          draggable={!linked}
                          onDragStart={() => setDragged(n)}
                          onDragEnd={() => setDragged(null)}
                          onDragOver={(e) => {
                            if (dragged !== null && !linked) e.preventDefault();
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            if (dragged !== null && dragged !== n && !linked) {
                              patch({ components: reorderPhaseComponents(components, dragged, n) });
                            }
                            setDragged(null);
                          }}
                        >
                          <Flex gap="2" align="center" justify="space-between">
                            <Stack gap="1" minW="0">
                              <Text fontWeight="medium" overflowWrap="anywhere">
                                {c.name || "Unnamed component"}
                              </Text>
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
                            </Stack>
                            <Flex gap="1" align="center" flexShrink="0">
                              <Button
                                size="xs"
                                variant="plain"
                                colorPalette="teal"
                                disabled={linked}
                                onClick={() => editComponent(n)}
                              >
                                Edit
                              </Button>
                              <ProgramWorkspaceActions
                                withinOverlay
                                label={
                                  "Component actions for " + (c.name || "component " + (n + 1))
                                }
                                disabled={linked}
                                commands={[
                                  {
                                    label: "Move up",
                                    disabled:
                                      n === 0 ||
                                      reorderPhaseComponents(components, n, n - 1) === components,
                                    onSelect: () => move(n, -1),
                                  },
                                  {
                                    label: "Move down",
                                    disabled:
                                      n === components.length - 1 ||
                                      reorderPhaseComponents(components, n, n + 1) === components,
                                    onSelect: () => move(n, 1),
                                  },
                                  {
                                    label: c.routine ? "Remove routine" : "Remove",
                                    onSelect: () =>
                                      patch({
                                        components: removePhaseComponent(
                                          components,
                                          c.key,
                                          !!c.routine,
                                        ),
                                      }),
                                  },
                                ]}
                              />
                            </Flex>
                          </Flex>
                        </Box>
                      ))}
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={components.length >= 24 || linked}
                        onClick={() => setComponentPicker(true)}
                      >
                        + Add component
                      </Button>
                    </Stack>
                  </fieldset>
                  {!libraryOnly && !reuse && (
                    <Disclosure label="Session reuse and storage">
                      {select(
                        reuseMode,
                        "Session storage",
                        [
                          {
                            value: "local",
                            label: editing ? "Keep program-local" : "Save to program only",
                          },
                          {
                            value: "new",
                            label: editing
                              ? "Create reusable definition"
                              : "Save to session library",
                          },
                        ],
                        (v) => setReuseMode(v as "local" | "new"),
                      )}
                    </Disclosure>
                  )}
                  {!libraryOnly &&
                    select(
                      value.trainingPeriod ?? "",
                      "Training period",
                      [
                        { value: "", label: "Any time" },
                        { value: "am", label: "AM" },
                        { value: "midday", label: "Midday" },
                        { value: "pm", label: "PM" },
                      ],
                      (v) => patch({ trainingPeriod: v || undefined }),
                    )}
                  {!libraryOnly && (
                    <Text fontSize="sm" color="fg.muted">
                      Placement · {placementSummary ?? "No explicit time reserved"}
                    </Text>
                  )}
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
                  {!libraryOnly &&
                    select(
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
                      Routine order and round membership are preserved. Remove the whole routine to
                      replace it with another library routine.
                    </Text>
                  )}
                </Stack>
              )}
              {error && <Notice role="alert">{error}</Notice>}
            </Drawer.Body>
            <Drawer.Footer
              borderTopWidth="1px"
              bg="bg.chrome"
              css={{ "& > button:last-child": { flex: 2 }, "& > button:first-child": { flex: 1 } }}
            >
              <Button
                variant="outline"
                disabled={pending}
                onClick={
                  componentPicker
                    ? () => {
                        setComponentPicker(false);
                        setSelectedExercise(undefined);
                      }
                    : review
                      ? () => {
                          setReview(false);
                          if (!editing && chosenVersion) setPicking(true);
                          setError("");
                        }
                      : component
                        ? backComponent
                        : onClose
                }
              >
                {review || componentPicker ? "Back" : "Cancel"}
              </Button>
              {picking ? (
                <Button
                  colorPalette="teal"
                  disabled={!chosenVersion}
                  onClick={() => {
                    if (chosenVersion) {
                      selectVersion(chosenVersion);
                      setReview(true);
                    }
                  }}
                >
                  Continue
                </Button>
              ) : componentPicker ? (
                <Button
                  colorPalette="teal"
                  disabled={!selectedExercise}
                  onClick={() => {
                    if (selectedExercise) addComponents([selectedExercise], true);
                  }}
                >
                  Add selected
                </Button>
              ) : component ? (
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
                    pending ||
                    !value.title.trim() ||
                    (!libraryOnly && !editing && !track) ||
                    (!libraryOnly && (scope === "pattern" ? !canPattern : !canInstance))
                  }
                  loading={pending}
                  onClick={() => {
                    if (!review) {
                      setReview(true);
                      setError("");
                      return;
                    }
                    void save();
                  }}
                >
                  {review
                    ? libraryOnly
                      ? "Save version"
                      : "Apply to draft"
                    : libraryOnly
                      ? "Review definition"
                      : editing
                        ? "Save session"
                        : "Continue to placement"}
                </Button>
              )}
            </Drawer.Footer>
          </Drawer.Content>
        </Drawer.Positioner>
      </Portal>
    </Drawer.Root>
  );
};
