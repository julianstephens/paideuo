import {
  Badge,
  Box,
  Button,
  Dialog,
  Drawer,
  Flex,
  Heading,
  Input,
  NativeSelect,
  Portal,
  Stack,
  Table,
  Text,
  Textarea,
  useBreakpointValue,
} from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClientResponseError } from "pocketbase";
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import {
  cellEquals,
  selectMatrixCell,
  matrixRows,
  copyMatrixCells,
  pasteMatrixCells,
} from "./phaseMatrixClipboard";
import type { MatrixCell, MatrixSelection, MatrixClipboard } from "./phaseMatrixClipboard";
import { moveTrack, orderedTracks } from "./phaseTrackOrder";
import { colorForTrack, trackColorMap, unassignedColor } from "./phaseTrackColors";
import { Disclosure, FormField, Notice } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { useSession } from "../auth/session";
import { templateKey, templatesApi } from "../templates/templates";
import { routineKey, routinesApi } from "../prescriptions/routines";
import {
  copyPhaseComponents,
  expandRoutine,
  reorderPhaseComponents,
  removePhaseComponent,
  duplicateRoutineRound,
} from "./phaseRoutineComponents";
import { PhaseComponentFields } from "./PhaseComponentFields";
import { errorMessage } from "./programs";
import type { Phase, PhasePlan } from "./PhaseProgramWorkspace";

import type { ComponentTargets } from "../prescriptions/components";
import type { SamplingProtocol } from "../prescriptions/samplingProtocols";

export type PhaseComponentTargets = Pick<
  ComponentTargets,
  "repetitions" | "segments" | "intensity" | "grade" | "angle_degrees" | "requiredMeasurements"
> & {
  sets?: number;
  reps?: string;
  load?: { value: number; unit: "kg" | "lb" };
  work_seconds?: number;
  rest_seconds?: number;
};
export type PhaseComponent = {
  key: string;
  title: string;
  durationMinutes?: number;
  durationMaxMinutes?: number | null;
  routine?: { id: string; name: string; round: number };
  exerciseId?: string;
  classification?: "strength" | "movement" | "aerobic" | "mobility" | "other";
  instructions?: string;
  optional?: boolean;
  targets?: PhaseComponentTargets;
  samplingProtocol?: SamplingProtocol;
};
export type PhaseWorkout = {
  key: string;
  type: "workout";
  title: string;
  notes: string;
  sessionType?: "climbing" | "strength" | "conditioning" | "mobility" | "other";
  priority?: "required" | "optional";
  trainingPeriod?: "am" | "pm";
  durationMinutes?: number;
  durationMaxMinutes?: number | null;
  plannedIntensity?: "easy" | "moderate" | "hard" | "maximal";
  plannedRpeMin?: number;
  plannedRpeMax?: number;
  requiredMeasurements?: ("duration" | "rpe")[];
  components?: PhaseComponent[];
};
type DurationFields = Pick<PhaseWorkout, "durationMinutes" | "durationMaxMinutes">;
const durationLabel = (v: DurationFields) => {
  const min = v.durationMinutes,
    max = v.durationMaxMinutes;
  if (min === undefined) return max != null ? "Up to " + max + " min" : "";
  if (max === null) return min + "+ min";
  return max !== undefined && max !== min ? min + "–" + max + " min" : min + " min";
};
const durationNumberValid = (n: number | undefined) =>
  n === undefined || (Number.isSafeInteger(n) && n >= 1 && n <= 1440);
const durationValid = (v: DurationFields) =>
  durationNumberValid(v.durationMinutes) &&
  durationNumberValid(v.durationMaxMinutes ?? undefined) &&
  (v.durationMinutes === undefined ||
    v.durationMaxMinutes == null ||
    v.durationMaxMinutes >= v.durationMinutes);
const rpeValid = (w: PhaseWorkout) =>
  [w.plannedRpeMin, w.plannedRpeMax].every(
    (n) => n === undefined || (Number.isFinite(n) && n >= 1 && n <= 10),
  ) &&
  (w.plannedRpeMin === undefined ||
    w.plannedRpeMax === undefined ||
    w.plannedRpeMin <= w.plannedRpeMax);
const DurationMaximum = ({
  id,
  value,
  locked,
  onChange,
}: {
  id: string;
  value: DurationFields;
  locked: boolean;
  onChange: (v: DurationFields) => void;
}) => (
  <Stack gap="1">
    <FormField htmlFor={id}>
      Maximum duration (min)
      <Input
        id={id}
        type="number"
        min={1}
        max={1440}
        value={value.durationMaxMinutes ?? ""}
        placeholder="Same as duration"
        disabled={locked || value.durationMaxMinutes === null}
        onChange={(e) =>
          onChange({
            durationMaxMinutes: e.target.value === "" ? undefined : Number(e.target.value),
          })
        }
      />
    </FormField>
    <label>
      <input
        type="checkbox"
        checked={value.durationMaxMinutes === null}
        disabled={locked || value.durationMinutes === undefined}
        onChange={(e) => onChange({ durationMaxMinutes: e.target.checked ? null : undefined })}
      />{" "}
      Minimum only
    </label>
  </Stack>
);
export type PhaseDay = {
  dayIndex: number;
  kind: "training" | "mixed" | "rest";
  protectedRest: boolean;
  workouts: PhaseWorkout[];
};
export type PhaseTrack = {
  key: string;
  name: string;
  workoutKeys: string[];
  repeatAssignments?: { workoutKey: string; ordinals: number[] }[];
};
export type PhasePattern = { days: PhaseDay[]; tracks: PhaseTrack[]; trackOrder?: string[] };
type Command = PhasePattern & { phaseKey: string };
const emptyPattern: PhasePattern = { days: [], tracks: [] };
const dayLabel = (d: PhaseDay | undefined) =>
  !d
    ? "Unplanned"
    : d.protectedRest
      ? "Protected rest"
      : d.kind === "rest"
        ? "Rest"
        : d.kind === "mixed"
          ? "Mixed"
          : "Training";
export const PhasePatternEditor = ({
  plan,
  phase,
  ordinal,
  clipboard,
  onCopy,
  onConfirmed,
  onBack,
}: {
  plan: PhasePlan;
  phase: Phase;
  ordinal: number;
  clipboard?: MatrixClipboard;
  onCopy: (value: MatrixClipboard) => void;
  onConfirmed: () => Promise<unknown>;
  onBack: () => void;
}) => {
  const current = plan.patterns[phase.key] ?? emptyPattern;
  const [draft, setDraft] = useState<PhasePattern>(current);
  const [dialog, setDialog] = useState<"day" | "track" | "session" | "paste" | "reorder" | null>(
    null,
  );
  const [selection, setSelection] = useState<MatrixSelection>();
  const [matrixMessage, setMatrixMessage] = useState("");
  const [pasteCount, setPasteCount] = useState(0);
  const gridRef = useRef<HTMLDivElement>(null);
  const dragKey = useRef<string | undefined>(undefined);
  const [dropTarget, setDropTarget] = useState<{ key: string; after: boolean }>();
  const [selectedDay, setSelectedDay] = useState(1);
  const [activeKey, setActiveKey] = useState("");
  const [repeatText, setRepeatText] = useState("");
  const [customRepeats, setCustomRepeats] = useState(false);
  const [componentDraft, setComponentDraft] = useState<PhaseComponent>();
  // The picker replaces the contents of the existing drawer; no stacked dialogs.
  const [templatePicker, setTemplatePicker] = useState<string>();
  const [templateSearch, setTemplateSearch] = useState("");
  const [routineRounds, setRoutineRounds] = useState("1");
  const [pickerKind, setPickerKind] = useState<"template" | "routine">("template");
  const [templateName, setTemplateName] = useState<string>();
  const [templateMessage, setTemplateMessage] = useState("");
  const templateNameRef = useRef<HTMLInputElement>(null);
  const saveTemplateTrigger = useRef<HTMLButtonElement>(null);
  const routineTrigger = useRef<HTMLButtonElement>(null);
  const queryClient = useQueryClient();
  const templateSearchRef = useRef<HTMLInputElement>(null);
  const templateTriggerRef = useRef<HTMLButtonElement>(null);
  const session = useSession();
  const ownerId = session.status === "signed-in" ? session.ownerId : "";
  const templates = useQuery({
    queryKey: templateKey(ownerId),
    queryFn: ({ signal }) => templatesApi.list(signal),
    enabled:
      !!ownerId &&
      pickerKind === "template" &&
      templatePicker !== undefined &&
      dialog === "session",
  });
  const templatePreview = useQuery({
    queryKey: ["native-session-template-preview", ownerId, templatePicker],
    queryFn: ({ signal }) =>
      apiRequest<{
        session: Omit<PhaseWorkout, "key" | "type" | "components"> & {
          components: Omit<PhaseComponent, "key">[];
        };
      }>(
        "/api/paideuo/templates/" + encodeURIComponent(templatePicker ?? "") + "/native-session",
        "GET",
        undefined,
        signal,
      ),
    enabled: !!ownerId && pickerKind === "template" && !!templatePicker && dialog === "session",
    staleTime: 0,
    retry: false,
  });
  const routines = useQuery({
    queryKey: routineKey(ownerId),
    queryFn: ({ signal }) => routinesApi.list(signal),
    enabled:
      !!ownerId && pickerKind === "routine" && templatePicker !== undefined && dialog === "session",
  });
  const routinePreview = useQuery({
    queryKey: ["native-routine-preview", ownerId, templatePicker],
    queryFn: ({ signal }) =>
      apiRequest<{ name: string; components: Omit<PhaseComponent, "key">[] }>(
        "/api/paideuo/routines/" + encodeURIComponent(templatePicker ?? "") + "/native-components",
        "GET",
        undefined,
        signal,
      ),
    enabled: !!ownerId && pickerKind === "routine" && !!templatePicker && dialog === "session",
    staleTime: 0,
    retry: false,
  });
  const saveTemplate = useMutation({
    retry: false,
    mutationFn: (name: string) =>
      apiRequest<{ id: string; name: string }>(
        "/api/paideuo/templates/from-native-session",
        "POST",
        {
          programId: plan.programId,
          phaseKey: phase.key,
          sessionKey: activeKey,
          stateHash: plan.stateHash,
          name,
        },
      ),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: templateKey(ownerId) });
      setTemplateMessage(result.name + " saved to Library.");
      setTemplateName(undefined);
      requestAnimationFrame(() => saveTemplateTrigger.current?.focus());
    },
  });
  const closeSaveTemplate = () => {
    if (saveTemplate.isPending) return;
    setTemplateName(undefined);
    saveTemplate.reset();
    requestAnimationFrame(() => saveTemplateTrigger.current?.focus());
  };
  const closeTemplatePicker = () => {
    setTemplatePicker(undefined);
    drawerBody.current?.scrollTo({ top: 0 });
    requestAnimationFrame(() =>
      (pickerKind === "routine" ? routineTrigger : templateTriggerRef).current?.focus(),
    );
  };
  const componentDragKey = useRef<string | undefined>(undefined);
  const drawerBody = useRef<HTMLDivElement>(null);
  const componentTitleInput = useRef<HTMLInputElement>(null);
  const componentReturnKey = useRef<string | undefined>(undefined);
  const componentRowRefs = useRef(new Map<string, HTMLButtonElement>());
  const addComponentRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (templatePicker === "") templateSearchRef.current?.focus();
  }, [templatePicker]);
  const savingTemplate = templateName !== undefined;
  useEffect(() => {
    if (savingTemplate) templateNameRef.current?.focus();
  }, [savingTemplate]);
  const editingComponentKey = componentDraft?.key;
  useEffect(() => {
    if (dialog !== "session") return;
    if (editingComponentKey) componentTitleInput.current?.focus();
    else if (componentReturnKey.current) {
      const button =
        componentRowRefs.current.get(componentReturnKey.current) ?? addComponentRef.current;
      componentReturnKey.current = undefined;
      button?.focus();
    }
  }, [dialog, editingComponentKey]);
  const [pending, setPending] = useState<Command & { operationId: string; previewHash: string }>();
  const [uncertain, setUncertain] = useState(false);
  const root = "/api/paideuo/programs/" + encodeURIComponent(plan.programId) + "/v2/phase-pattern";
  const save = useMutation({
    retry: false,
    mutationFn: async (orderedDraft?: PhasePattern) => {
      let request = pending;
      if (!request) {
        const submitted = orderedDraft ?? draft;
        const order = orderedDraft || dialog === "reorder" ? submitted.trackOrder : undefined;
        const command: Command = {
          phaseKey: phase.key,
          days: submitted.days,
          ...(order ? { trackOrder: order } : {}),
          tracks: submitted.tracks.map((t) => {
            const { repeatAssignments, ...rest } = t;
            const selection = (repeatAssignments ?? []).filter(
              (r) => t.workoutKeys.includes(r.workoutKey) && r.workoutKey !== activeKey,
            );
            if (
              !orderedDraft &&
              dialog === "session" &&
              t.workoutKeys.includes(activeKey) &&
              repeatText.trim()
            )
              selection.push({
                workoutKey: activeKey,
                ordinals: repeatText.split(",").map((x) => Number(x.trim())),
              });
            else if (orderedDraft || dialog !== "session") return t;
            return { ...rest, ...(selection.length ? { repeatAssignments: selection } : {}) };
          }),
        };
        const preview = await apiRequest<{
          command: Command;
          previewHash: string;
          repeatCount: number;
        }>(root + "/preview", "POST", command);
        if (
          preview.command.phaseKey !== phase.key ||
          preview.repeatCount !== phase.repeatCount ||
          !/^[a-f0-9]{64}$/.test(preview.previewHash)
        )
          throw Error("Phase changed; refresh and try again.");
        request = {
          ...preview.command,
          operationId: "phase-pattern:" + crypto.randomUUID(),
          previewHash: preview.previewHash,
        };
        setPending(request);
      }
      const result = await apiRequest<PhasePlan>(root + "/confirm", "POST", request);
      if (
        result.programId !== plan.programId ||
        !result.patterns?.[phase.key] ||
        (request.trackOrder &&
          JSON.stringify(result.patterns[phase.key].trackOrder) !==
            JSON.stringify(request.trackOrder))
      )
        throw Error("Saved phase could not be verified.");
      return result;
    },
    onSuccess: async () => {
      await onConfirmed();
      setDialog(null);
      setPending(undefined);
      setUncertain(false);
      setMatrixMessage("");
    },
    onError: (e, orderedDraft) => {
      if (orderedDraft) setDialog("reorder");
      const rejected =
        e instanceof ClientResponseError &&
        e.status >= 400 &&
        e.status < 500 &&
        e.status !== 408 &&
        e.status !== 429;
      setUncertain(!rejected);
      if (rejected) setPending(undefined);
    },
  });
  const locked = save.isPending || uncertain || saveTemplate.isPending;
  const day = draft.days.find((d) => d.dayIndex === selectedDay);
  const active = day?.workouts.find((w) => w.key === activeKey);
  const track = draft.tracks.find((t) => t.key === activeKey);
  const open = (kind: typeof dialog, index = 1, key = "") => {
    if (locked) return;
    setDraft(current);
    setSelectedDay(index);
    setActiveKey(key);
    setRepeatText(
      current.tracks
        .flatMap((t) => t.repeatAssignments ?? [])
        .find((r) => r.workoutKey === key)
        ?.ordinals.join(", ") ?? "",
    );
    setCustomRepeats(
      (current.tracks.flatMap((t) => t.repeatAssignments ?? []).find((r) => r.workoutKey === key)
        ?.ordinals.length ?? 0) > 1,
    );
    setComponentDraft(undefined);
    setTemplatePicker(undefined);
    setTemplateName(undefined);
    setTemplateMessage("");
    saveTemplate.reset();
    setDialog(kind);
    save.reset();
  };
  const close = () => {
    if (!locked) {
      setDialog(null);
      setComponentDraft(undefined);
      setTemplatePicker(undefined);
      setTemplateName(undefined);
      setTemplateMessage("");
      saveTemplate.reset();
      setDraft(current);
      setPending(undefined);
      save.reset();
    }
  };
  const changeDay = (choice: string) => {
    if (day?.workouts.length && ["rest", "protected", "unplanned"].includes(choice)) return;
    setDraft((old) => ({
      ...old,
      days: [
        ...old.days.filter((d) => d.dayIndex !== selectedDay),
        ...(choice === "unplanned"
          ? []
          : [
              {
                dayIndex: selectedDay,
                kind: (choice === "protected" ? "rest" : choice) as PhaseDay["kind"],
                protectedRest: choice === "protected",
                workouts: day?.workouts ?? [],
              },
            ]),
      ].sort((a, b) => a.dayIndex - b.dayIndex),
    }));
  };
  const addSession = (index: number, trackKey = "") => {
    if (locked) return;
    setTemplateName(undefined);
    setTemplateMessage("");
    saveTemplate.reset();
    const w: PhaseWorkout = {
      key: "session-" + crypto.randomUUID(),
      type: "workout",
      title: "",
      notes: "",
    };
    const d = current.days.find((x) => x.dayIndex === index) ?? {
      dayIndex: index,
      kind: "training" as const,
      protectedRest: false,
      workouts: [],
    };
    setDraft({
      ...current,
      days: [
        ...current.days.filter((x) => x.dayIndex !== index),
        { ...d, workouts: [...d.workouts, w] },
      ].sort((a, b) => a.dayIndex - b.dayIndex),
      tracks: current.tracks.map((t) =>
        t.key === trackKey ? { ...t, workoutKeys: [...t.workoutKeys, w.key] } : t,
      ),
    });
    setSelectedDay(index);
    setActiveKey(w.key);
    setRepeatText("");
    setCustomRepeats(false);
    setComponentDraft(undefined);
    setTemplatePicker(undefined);
    setDialog("session");
    save.reset();
  };
  const patchSession = (patch: Partial<PhaseWorkout>) =>
    setDraft((old) => ({
      ...old,
      days: old.days.map((d) =>
        d.dayIndex === selectedDay
          ? {
              ...d,
              workouts: d.workouts.map((w) => (w.key === activeKey ? { ...w, ...patch } : w)),
            }
          : d,
      ),
    }));
  const moveSession = (index: number) => {
    if (!active || index === selectedDay) return;
    const target = draft.days.find((d) => d.dayIndex === index);
    if (target?.kind === "rest" || target?.protectedRest || (target?.workouts.length ?? 0) >= 12)
      return;
    const destination = target ?? {
      dayIndex: index,
      kind: "training" as const,
      protectedRest: false,
      workouts: [],
    };
    setDraft((old) => ({
      ...old,
      days: [
        ...old.days
          .filter((d) => d.dayIndex !== index)
          .map((d) =>
            d.dayIndex === selectedDay
              ? { ...d, workouts: d.workouts.filter((w) => w.key !== activeKey) }
              : d,
          ),
        { ...destination, workouts: [...destination.workouts, active] },
      ].sort((a, b) => a.dayIndex - b.dayIndex),
    }));
    setSelectedDay(index);
  };
  const components = active?.components ?? [];
  const savedSession = current.days.flatMap((d) => d.workouts).find((w) => w.key === activeKey);
  const canSaveTemplate =
    !!active && !!savedSession && JSON.stringify(active) === JSON.stringify(savedSession);
  const replacesPrescription = !!(
    active?.title.trim() ||
    active?.notes.trim() ||
    active?.durationMinutes !== undefined ||
    active?.durationMaxMinutes !== undefined ||
    active?.plannedIntensity ||
    active?.plannedRpeMin !== undefined ||
    active?.plannedRpeMax !== undefined ||
    active?.requiredMeasurements?.length ||
    active?.priority ||
    active?.sessionType ||
    components.length
  );
  const acceptTemplate = () => {
    const source = templatePreview.data?.session;
    if (!source || templatePreview.isFetching || templatePreview.isError || locked || !active)
      return;
    patchSession({
      ...source,
      durationMinutes: source.durationMinutes,
      durationMaxMinutes: source.durationMaxMinutes,
      plannedIntensity: source.plannedIntensity,
      plannedRpeMin: source.plannedRpeMin,
      plannedRpeMax: source.plannedRpeMax,
      requiredMeasurements: source.requiredMeasurements,
      components: copyPhaseComponents(source.components, () => "component-" + crypto.randomUUID()),
    });
    closeTemplatePicker();
  };
  const roundCount = Number(routineRounds);
  const routineComponentCount = routinePreview.data?.components.length ?? 0;
  const routineFits =
    routineComponentCount > 0 &&
    Number.isInteger(roundCount) &&
    roundCount >= 1 &&
    roundCount <= 99 &&
    components.length + routineComponentCount * roundCount <= 24;
  const acceptRoutine = () => {
    const source = routinePreview.data?.components;
    if (
      !source ||
      routinePreview.isFetching ||
      routinePreview.isError ||
      locked ||
      !active ||
      !routineFits
    )
      return;
    patchSession({
      components: [
        ...components,
        ...expandRoutine(
          source,
          routinePreview.data!.name,
          roundCount,
          24 - components.length,
          () => "component-" + crypto.randomUUID(),
        ),
      ],
    });
    closeTemplatePicker();
  };
  const openPicker = (kind: "template" | "routine") => {
    setPickerKind(kind);
    setRoutineRounds("1");
    setTemplateSearch("");
    setTemplatePicker("");
    drawerBody.current?.scrollTo({ top: 0 });
  };
  const showComponent = (component: PhaseComponent) => {
    componentReturnKey.current = component.key;
    setComponentDraft(component);
    drawerBody.current?.scrollTo({ top: 0 });
  };
  const closeComponent = () => {
    setComponentDraft(undefined);
    drawerBody.current?.scrollTo({ top: 0 });
  };
  const editComponent = (patch: Partial<PhaseComponent>) =>
    setComponentDraft((old) => old && { ...old, ...patch });
  const acceptComponent = () => {
    if (!componentDraft || !componentDraft.title.trim() || !durationValid(componentDraft)) return;
    patchSession({
      components: components.some((c) => c.key === componentDraft.key)
        ? components.map((c) => (c.key === componentDraft.key ? componentDraft : c))
        : [...components, componentDraft],
    });
    closeComponent();
  };
  const moveComponent = (index: number, delta: number) => {
    patchSession({ components: reorderPhaseComponents(components, index, index + delta) });
  };
  const removeSession = () => {
    setDraft((old) => ({
      ...old,
      days: old.days.map((d) => ({
        ...d,
        workouts: d.workouts.filter((w) => w.key !== activeKey),
      })),
      tracks: old.tracks.map((t) => ({
        ...t,
        workoutKeys: t.workoutKeys.filter((k) => k !== activeKey),
        repeatAssignments: t.repeatAssignments?.filter((r) => r.workoutKey !== activeKey),
      })),
    }));
    setActiveKey("");
    setRepeatText("");
    setCustomRepeats(false);
  };
  const addTrack = () => {
    if (locked) return;
    const t: PhaseTrack = { key: "track-" + crypto.randomUUID(), name: "", workoutKeys: [] };
    setDraft({ ...current, tracks: [...current.tracks, t] });
    setActiveKey(t.key);
    setDialog("track");
    save.reset();
  };
  const rows = matrixRows(current);
  const reorder = (source: string, target: string, after: boolean) => {
    if (locked || dialog) return;
    const keys = orderedTracks(current).map((t) => t.key),
      next = moveTrack(keys, source, target, after);
    if (next === keys) return;
    const updated = { ...current, trackOrder: next };
    setDraft(updated);
    setSelection(undefined);
    setActiveKey("");
    setRepeatText("");
    setMatrixMessage("Saving track order…");
    save.reset();
    save.mutate(updated);
  };
  const palette = trackColorMap(
    plan.phases.flatMap((p) => (plan.patterns[p.key]?.tracks ?? []).map((t) => t.name)),
  );
  const repeatValues = repeatText.trim() ? repeatText.split(",").map((x) => Number(x.trim())) : [];
  const valid =
    (!customRepeats || dialog !== "session" || !!repeatText.trim()) &&
    repeatValues.every((n) => Number.isSafeInteger(n) && n >= 1 && n <= phase.repeatCount) &&
    new Set(repeatValues).size === repeatValues.length &&
    draft.days.every((d) =>
      d.workouts.every(
        (w) =>
          w.title.trim() &&
          durationValid(w) &&
          rpeValid(w) &&
          (w.components ?? []).every((c) => c.title.trim() && durationValid(c)),
      ),
    ) &&
    draft.tracks.every((t) => t.name.trim()) &&
    new Set(draft.tracks.map((t) => t.name.trim().toLowerCase())).size === draft.tracks.length;
  const saveDisabled =
    !valid ||
    save.isPending ||
    (!uncertain &&
      JSON.stringify(draft) === JSON.stringify(current) &&
      repeatText ===
        (current.tracks
          .flatMap((t) => t.repeatAssignments ?? [])
          .find((r) => r.workoutKey === activeKey)
          ?.ordinals.join(", ") ?? ""));
  const [dayOffset, setDayOffset] = useState(0);
  const pageSize = useBreakpointValue({ base: 1, md: 8 }) ?? 1;
  const dayIndices = Array.from(
    { length: Math.min(pageSize, phase.microcycleDays - dayOffset) },
    (_, i) => dayOffset + i + 1,
  );
  const select = (cell: MatrixCell, shift = false, toggle = false) => {
    if (locked) return;
    setSelection((old) => selectMatrixCell(old, cell, shift, toggle));
    setMatrixMessage("");
  };
  const copy = () => {
    const value = copyMatrixCells(current, selection?.cells ?? []);
    if (!value.count) {
      setMatrixMessage("No sessions in the selected cells.");
      return;
    }
    onCopy(value);
    setMatrixMessage(value.count + " session" + (value.count === 1 ? "" : "s") + " copied.");
  };
  const paste = () => {
    if (!clipboard) return;
    try {
      const result = pasteMatrixCells(
        current,
        clipboard,
        selection?.cells ?? [],
        phase.microcycleDays,
        phase.repeatCount,
        () => "session-" + crypto.randomUUID(),
      );
      setDraft(result.pattern);
      setPasteCount(result.count);
      setActiveKey("");
      setRepeatText("");
      setMatrixMessage("");
      setDialog("paste");
      save.reset();
    } catch (e) {
      setMatrixMessage(e instanceof Error ? e.message : "Cannot paste into the selected cells.");
    }
  };
  const keyboard = (e: KeyboardEvent<HTMLDivElement>) => {
    if (dialog || locked || e.altKey) return;
    if ((e.ctrlKey || e.metaKey) && ["c", "v"].includes(e.key.toLowerCase())) {
      if (e.key.toLowerCase() === "c" && selection?.cells.length) {
        e.preventDefault();
        copy();
      }
      if (e.key.toLowerCase() === "v" && clipboard?.count && selection?.cells.length) {
        e.preventDefault();
        paste();
      }
    }
    if (e.key === "Escape") {
      setSelection(undefined);
      setMatrixMessage("");
    }
  };
  return (
    <Stack gap="3" minW="0">
      <Flex justify="space-between" align="center" wrap="wrap" gap="2">
        <Stack gap="1">
          <Heading size="md">
            {phase.name} · Microcycle {ordinal}
          </Heading>
          <Text fontSize="sm" color="fg.muted">
            {phase.microcycleDays} days ·{" "}
            {phase.repeatCount === 1 ? "1 repeat" : phase.repeatCount + " repeats"} · Shared phase
            pattern
          </Text>
        </Stack>
        <Flex gap="2" wrap="wrap">
          <Button variant="outline" disabled={locked} onClick={onBack}>
            Program timeline
          </Button>
          <Button colorPalette="teal" disabled={locked} onClick={addTrack}>
            + Add training track
          </Button>
        </Flex>
      </Flex>
      <Text fontSize="sm" color="fg.muted">
        Click a cell to select it; Shift-click or Ctrl/⌘-click for multiple cells. Use + Add to
        create a session. Drag track handles to reorder.
      </Text>
      {phase.microcycleDays > pageSize && (
        <Flex gap="2">
          <Button
            size="xs"
            disabled={!dayOffset}
            onClick={() => setDayOffset(Math.max(0, dayOffset - pageSize))}
          >
            Previous days
          </Button>
          <Button
            size="xs"
            disabled={dayOffset + pageSize >= phase.microcycleDays}
            onClick={() => setDayOffset(dayOffset + pageSize)}
          >
            Next days
          </Button>
        </Flex>
      )}
      <Flex align="center" gap="2" wrap="wrap">
        <Button
          size="xs"
          variant="outline"
          disabled={!selection?.cells.length || locked}
          onClick={copy}
        >
          Copy
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={!clipboard?.count || !selection?.cells.length || locked}
          onClick={paste}
        >
          Paste
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={!selection?.cells.length || locked}
          onClick={() => {
            setSelection(undefined);
            setMatrixMessage("");
          }}
        >
          Clear selection
        </Button>
        <Text fontSize="xs" color="fg.muted" role="status">
          {selection?.cells.length ?? 0} selected
          {clipboard?.count ? " · " + clipboard.count + " copied" : ""}
          {matrixMessage ? " · " + matrixMessage : ""}
        </Text>
      </Flex>
      <Box
        ref={gridRef}
        onKeyDown={keyboard}
        overflowX="auto"
        borderWidth="1px"
        borderRadius="md"
        maxW="100%"
      >
        <Table.Root
          size="sm"
          role="grid"
          tableLayout="fixed"
          style={{ minWidth: 180 + dayIndices.length * 126 }}
          aria-label="Microcycle matrix"
        >
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeader w="180px" px="3" py="3" fontSize="xs">
                Training track
              </Table.ColumnHeader>
              {dayIndices.map((i) => (
                <Table.ColumnHeader key={i} px="1" py="1" textAlign="center">
                  <Stack
                    align="center"
                    justify="center"
                    gap="1"
                    h="16"
                    borderRadius="md"
                    bg="bg.muted"
                  >
                    <Button
                      size="xs"
                      variant="ghost"
                      h="auto"
                      minH="6"
                      px="2"
                      fontWeight="semibold"
                      color="fg"
                      onClick={() => open("day", i)}
                    >
                      Day {i}
                    </Button>
                    <Badge
                      colorPalette={
                        current.days.find((d) => d.dayIndex === i)?.kind === "rest"
                          ? "gray"
                          : "teal"
                      }
                      fontSize="xs"
                    >
                      {dayLabel(current.days.find((d) => d.dayIndex === i))}
                    </Badge>
                  </Stack>
                </Table.ColumnHeader>
              ))}
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map((t, row) => {
              const color = t.key ? colorForTrack(palette, t.name) : unassignedColor;
              return (
                <Table.Row
                  key={t.key}
                  data-track-key={t.key}
                  onDragOver={(e) => {
                    if (!t.key || !dragKey.current || dragKey.current === t.key || locked) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    const bounds = e.currentTarget.getBoundingClientRect();
                    setDropTarget({
                      key: t.key,
                      after: e.clientY > bounds.top + bounds.height / 2,
                    });
                  }}
                  onDrop={(e) => {
                    if (!t.key || !dragKey.current || locked) return;
                    e.preventDefault();
                    const source = dragKey.current;
                    dragKey.current = undefined;
                    setDropTarget(undefined);
                    const bounds = e.currentTarget.getBoundingClientRect();
                    reorder(source, t.key, e.clientY > bounds.top + bounds.height / 2);
                  }}
                  style={
                    dropTarget?.key === t.key
                      ? {
                          boxShadow: dropTarget.after
                            ? "inset 0 -2px #77D9CA"
                            : "inset 0 2px #77D9CA",
                        }
                      : undefined
                  }
                >
                  <Table.Cell px="3" py="2" verticalAlign="top">
                    {t.key ? (
                      <Flex align="start" gap="1" minW="0">
                        <Button
                          size="xs"
                          variant="ghost"
                          flexShrink={0}
                          minW="6"
                          boxSize="6"
                          p="0"
                          mt="1"
                          color="fg.muted"
                          cursor="grab"
                          disabled={locked || current.tracks.length < 2}
                          draggable={!locked && current.tracks.length > 1}
                          aria-label={"Reorder " + t.name}
                          title="Drag to reorder, or press Up/Down while focused"
                          onDragStart={(e) => {
                            dragKey.current = t.key;
                            e.dataTransfer.effectAllowed = "move";
                            e.dataTransfer.setData("text/plain", t.key);
                          }}
                          onDragEnd={() => {
                            dragKey.current = undefined;
                            setDropTarget(undefined);
                          }}
                          onKeyDown={(e) => {
                            if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                            e.preventDefault();
                            e.stopPropagation();
                            const next = rows[row + (e.key === "ArrowUp" ? -1 : 1)];
                            if (next?.key) reorder(t.key, next.key, e.key === "ArrowDown");
                          }}
                        >
                          ⠿
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          h="auto"
                          minH="8"
                          px="0"
                          py="1"
                          flex="1"
                          minW="0"
                          w="auto"
                          justifyContent="flex-start"
                          textAlign="left"
                          whiteSpace="normal"
                          overflowWrap="anywhere"
                          lineHeight="short"
                          color="fg"
                          onClick={() => open("track", 1, t.key)}
                        >
                          <Text
                            as="span"
                            minW="0"
                            maxW="full"
                            overflowWrap="anywhere"
                            whiteSpace="normal"
                          >
                            {t.name}
                          </Text>
                        </Button>
                      </Flex>
                    ) : (
                      <Text fontSize="sm" py="2" color="fg.muted">
                        {t.name}
                      </Text>
                    )}
                  </Table.Cell>
                  {dayIndices.map((i) => {
                    const d = current.days.find((x) => x.dayIndex === i),
                      items = d?.workouts.filter((w) => t.workoutKeys.includes(w.key)) ?? [],
                      cell = { row, day: i };
                    const selected = selection?.cells.some((c) => cellEquals(c, cell)) ?? false;
                    return (
                      <Table.Cell
                        key={i}
                        role="gridcell"
                        aria-label={t.name + " · Day " + i}
                        aria-selected={selected}
                        data-matrix-cell={row + ":" + i}
                        tabIndex={0}
                        px="1"
                        py="1"
                        verticalAlign="top"
                        borderLeftWidth="1px"
                        bg={selected ? "teal.subtle" : undefined}
                        outline={selected ? "2px solid" : "none"}
                        outlineColor={selected ? "teal.focusRing" : undefined}
                        outlineOffset="-2px"
                        _focusVisible={{
                          outline: "2px solid",
                          outlineColor: "teal.focusRing",
                          outlineOffset: "-2px",
                        }}
                        cursor="cell"
                        onClickCapture={(e) => {
                          if (e.shiftKey || e.ctrlKey || e.metaKey) {
                            e.preventDefault();
                            e.stopPropagation();
                            e.currentTarget.focus();
                            select(cell, e.shiftKey, e.ctrlKey || e.metaKey);
                          }
                        }}
                        onClick={(e) => {
                          e.currentTarget.focus();
                          select(cell);
                        }}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return;
                          if (e.key === " " || e.key === "Enter") {
                            e.preventDefault();
                            select(cell, e.shiftKey, e.ctrlKey || e.metaKey);
                            return;
                          }
                          const moves: Record<string, [number, number]> = {
                            ArrowLeft: [0, -1],
                            ArrowRight: [0, 1],
                            ArrowUp: [-1, 0],
                            ArrowDown: [1, 0],
                          };
                          const move = moves[e.key];
                          if (!move) return;
                          const next = { row: row + move[0], day: i + move[1] };
                          if (
                            next.row < 0 ||
                            next.row >= rows.length ||
                            !dayIndices.includes(next.day)
                          )
                            return;
                          e.preventDefault();
                          select(next, e.shiftKey, e.ctrlKey || e.metaKey);
                          gridRef.current
                            ?.querySelector<HTMLElement>(
                              '[data-matrix-cell="' + next.row + ":" + next.day + '"]',
                            )
                            ?.focus();
                        }}
                      >
                        <Stack gap="1" minW="0" position="relative">
                          {items.map((w, index) => (
                            <Button
                              key={w.key}
                              variant="plain"
                              data-track-color={color.id}
                              data-matrix-tile="session"
                              w="full"
                              h="20"
                              minH="20"
                              px="2"
                              pt="2"
                              pb={index === items.length - 1 ? "6" : "2"}
                              borderRadius="md"
                              bg={color.light}
                              _dark={{ bg: color.dark }}
                              color="fg"
                              borderWidth="1px"
                              borderColor="transparent"
                              _hover={{
                                borderColor: color.accent,
                                _dark: { borderColor: color.darkAccent },
                              }}
                              alignItems="flex-start"
                              justifyContent="flex-start"
                              textAlign="left"
                              whiteSpace="normal"
                              onClick={(e) => {
                                e.stopPropagation();
                                open("session", i, w.key);
                              }}
                              title={w.title}
                              aria-label={w.title}
                            >
                              <Stack gap="1" align="start" minW="0">
                                <Text
                                  as="span"
                                  fontSize="xs"
                                  fontWeight="semibold"
                                  lineHeight="1.2"
                                  lineClamp={durationLabel(w) ? 2 : 3}
                                  overflowWrap="anywhere"
                                >
                                  {w.title}
                                </Text>
                                {durationLabel(w) && (
                                  <Text as="span" fontSize="2xs" color="fg.muted">
                                    {durationLabel(w)}
                                  </Text>
                                )}
                              </Stack>
                            </Button>
                          ))}
                          {d?.kind === "rest" ? (
                            <Flex
                              data-matrix-tile="rest"
                              h="20"
                              borderWidth="1px"
                              borderRadius="md"
                              bg="bg.muted"
                              align="center"
                              justify="center"
                              color="fg.muted"
                              fontSize="xs"
                            >
                              Rest
                            </Flex>
                          ) : items.length ? (
                            <Button
                              aria-label="+ Add session"
                              title="Add session"
                              size="xs"
                              variant="ghost"
                              position="absolute"
                              bottom="1"
                              right="1"
                              minW="6"
                              boxSize="6"
                              p="0"
                              color="fg"
                              disabled={(d?.workouts.length ?? 0) >= 12}
                              onClick={(e) => {
                                e.stopPropagation();
                                addSession(i, t.key);
                              }}
                            >
                              +
                            </Button>
                          ) : (
                            <Flex
                              data-matrix-tile="empty"
                              h="20"
                              w="full"
                              borderWidth="1px"
                              borderRadius="md"
                              bg={selected ? "teal.subtle" : "bg"}
                              align="flex-end"
                              justify="flex-end"
                              p="1"
                              cursor="cell"
                            >
                              <Button
                                aria-label="+ Add session"
                                size="xs"
                                variant="ghost"
                                minH="6"
                                h="6"
                                px="2"
                                color="fg.muted"
                                disabled={(d?.workouts.length ?? 0) >= 12}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  addSession(i, t.key);
                                }}
                              >
                                + Add
                              </Button>
                            </Flex>
                          )}
                        </Stack>
                      </Table.Cell>
                    );
                  })}
                </Table.Row>
              );
            })}
          </Table.Body>
        </Table.Root>
      </Box>
      <Dialog.Root
        open={dialog !== null && dialog !== "session"}
        onOpenChange={(e) => {
          if (!e.open) close();
        }}
        closeOnEscape={!locked}
        closeOnInteractOutside={false}
        size="lg"
        scrollBehavior="inside"
      >
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content>
              <Dialog.Header>
                <Dialog.Title>
                  {dialog === "day"
                    ? "Day " + selectedDay + " · Day type"
                    : dialog === "track"
                      ? "Training track"
                      : dialog === "paste"
                        ? "Paste sessions"
                        : dialog === "reorder"
                          ? "Reorder tracks"
                          : "Session editor"}
                </Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Stack gap="3">
                  {dialog === "reorder" && (
                    <Text>The track order could not be saved. Retry or cancel the change.</Text>
                  )}
                  {dialog === "paste" && (
                    <Text>
                      Add {pasteCount} copied {pasteCount === 1 ? "session" : "sessions"} to the
                      selected destinations. Existing sessions remain unchanged.
                    </Text>
                  )}
                  {dialog === "day" && (
                    <FormField htmlFor="phase-day-type">
                      Day type
                      <NativeSelect.Root disabled={locked}>
                        <NativeSelect.Field
                          id="phase-day-type"
                          value={!day ? "unplanned" : day.protectedRest ? "protected" : day.kind}
                          onChange={(e) => changeDay(e.target.value)}
                        >
                          <option value="unplanned" disabled={!!day?.workouts.length}>
                            Unplanned
                          </option>
                          <option value="training">Training</option>
                          <option value="mixed">Mixed</option>
                          <option value="rest" disabled={!!day?.workouts.length}>
                            Rest
                          </option>
                          <option value="protected" disabled={!!day?.workouts.length}>
                            Protected rest
                          </option>
                        </NativeSelect.Field>
                        <NativeSelect.Indicator />
                      </NativeSelect.Root>
                    </FormField>
                  )}
                  {dialog === "track" && track && (
                    <>
                      <FormField htmlFor="phase-track-name">
                        Track name
                        <Input
                          id="phase-track-name"
                          value={track.name}
                          disabled={locked}
                          maxLength={100}
                          onChange={(e) =>
                            setDraft((old) => ({
                              ...old,
                              tracks: old.tracks.map((t) =>
                                t.key === activeKey ? { ...t, name: e.target.value } : t,
                              ),
                            }))
                          }
                        />
                      </FormField>
                      <Text fontSize="sm" color="fg.muted">
                        Tracks group related sessions in this phase.
                      </Text>
                      <Button
                        alignSelf="start"
                        variant="outline"
                        colorPalette="red"
                        disabled={locked}
                        onClick={() =>
                          setDraft((old) => ({
                            ...old,
                            tracks: old.tracks.filter((t) => t.key !== activeKey),
                          }))
                        }
                      >
                        Remove track
                      </Button>
                    </>
                  )}
                  {dialog === "track" && !track && (
                    <Text>Sessions in this track will become unassigned.</Text>
                  )}
                  {save.isError && (
                    <Notice role="alert">
                      {uncertain
                        ? "The save outcome is unknown. Retry without changing the pattern."
                        : errorMessage(save.error, "Unable to save the pattern.")}
                    </Notice>
                  )}
                </Stack>
              </Dialog.Body>
              <Dialog.Footer>
                <Button variant="outline" onClick={close} disabled={locked}>
                  Cancel
                </Button>
                <Button
                  colorPalette="teal"
                  loading={save.isPending}
                  disabled={saveDisabled}
                  onClick={() => save.mutate(undefined)}
                >
                  {uncertain ? "Retry save" : "Save changes"}
                </Button>
              </Dialog.Footer>
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
      <Drawer.Root
        open={dialog === "session"}
        onOpenChange={(e) => {
          if (!e.open) {
            if (savingTemplate) closeSaveTemplate();
            else if (templatePicker !== undefined) closeTemplatePicker();
            else if (componentDraft) closeComponent();
            else close();
          }
        }}
        placement="end"
        size="md"
        closeOnEscape={!locked}
        closeOnInteractOutside={false}
      >
        <Portal>
          <Drawer.Backdrop />
          <Drawer.Positioner p="0" justifyContent="flex-end">
            <Drawer.Content
              data-session-drawer
              data-editor-view={
                savingTemplate
                  ? "save-template"
                  : templatePicker !== undefined
                    ? pickerKind
                    : componentDraft
                      ? "component"
                      : "session"
              }
              w={{ base: "100%", md: "440px" }}
              minW="0"
              maxW="100%"
              boxSizing="border-box"
              m="0"
              bg="authoring.panel"
              color="authoring.text"
              borderColor="authoring.border"
              css={{
                "& input:not([type=checkbox]), & textarea, & select": {
                  bg: "authoring.input",
                  borderColor: "authoring.border",
                  borderRadius: "xl",
                  fontSize: "sm",
                },
                "& input:focus-visible, & textarea:focus-visible, & select:focus-visible": {
                  borderColor: "authoring.accent",
                },
                "& label": { fontSize: "sm", color: "authoring.muted" },
              }}
            >
              <Drawer.Header
                borderBottomWidth="1px"
                borderColor="authoring.border"
                px={{ base: "4", md: "6" }}
                py="4"
              >
                <Stack gap="1" pr="8">
                  <Drawer.Title fontSize="2xl" lineHeight="short" overflowWrap="anywhere">
                    {savingTemplate
                      ? "Save as template"
                      : templatePicker !== undefined
                        ? pickerKind === "routine"
                          ? "Library routines"
                          : "Workout templates"
                        : componentDraft
                          ? componentDraft.title.trim() || "New component"
                          : active?.title.trim() || "Session editor"}
                  </Drawer.Title>
                  <Text fontSize="sm" color="authoring.muted">
                    {savingTemplate ? (
                      "Create an independent Library copy"
                    ) : templatePicker !== undefined ? (
                      pickerKind === "routine" ? (
                        "Add a routine with one or more rounds"
                      ) : (
                        "Copy a Library template into this session"
                      )
                    ) : componentDraft ? (
                      (active?.title.trim() || "Session") + " · Component details"
                    ) : (
                      <>
                        {draft.tracks.find((t) => t.workoutKeys.includes(activeKey))?.name ??
                          "Unassigned"}{" "}
                        · Day {selectedDay} · Shared pattern
                      </>
                    )}
                  </Text>
                </Stack>
                <Drawer.CloseTrigger asChild>
                  <Button
                    aria-label={
                      savingTemplate
                        ? "Close save template"
                        : templatePicker !== undefined
                          ? pickerKind === "routine"
                            ? "Close routine picker"
                            : "Close template picker"
                          : componentDraft
                            ? "Close component editor"
                            : "Close session editor"
                    }
                    variant="outline"
                    bg="authoring.raised"
                    borderColor="authoring.border"
                    size="sm"
                    disabled={locked}
                  >
                    ×
                  </Button>
                </Drawer.CloseTrigger>
              </Drawer.Header>
              <Drawer.Body ref={drawerBody} px={{ base: "4", md: "6" }} py="4" overflowY="auto">
                <Stack gap="4">
                  {savingTemplate ? (
                    <Stack gap="3">
                      <FormField htmlFor="phase-template-name">
                        Template name
                        <Input
                          id="phase-template-name"
                          ref={templateNameRef}
                          value={templateName}
                          maxLength={100}
                          disabled={locked}
                          onChange={(e) => setTemplateName(e.target.value)}
                        />
                      </FormField>
                      <Text fontSize="sm" color="authoring.muted">
                        Copies the saved session prescription and its {components.length}{" "}
                        components. Future edits to either copy are independent.
                      </Text>
                      {saveTemplate.isError && (
                        <Notice role="alert">
                          {errorMessage(
                            saveTemplate.error,
                            "Unable to confirm template creation. Check Library before trying again.",
                          )}
                        </Notice>
                      )}
                    </Stack>
                  ) : templatePicker !== undefined && pickerKind === "routine" ? (
                    <Stack gap="3">
                      <FormField htmlFor="phase-template-search">
                        Search routines
                        <Input
                          id="phase-template-search"
                          ref={templateSearchRef}
                          value={templateSearch}
                          onChange={(e) => setTemplateSearch(e.target.value)}
                          placeholder="Search by name"
                        />
                      </FormField>
                      {routines.isPending && <Notice role="status">Loading routines…</Notice>}
                      {routines.isError && (
                        <Notice role="alert">
                          Unable to load routines.{" "}
                          <Button size="xs" onClick={() => void routines.refetch()}>
                            Retry
                          </Button>
                        </Notice>
                      )}
                      {routines.data
                        ?.filter((r) => r.name.toLowerCase().includes(templateSearch.toLowerCase()))
                        .map((r) => (
                          <Button
                            key={r.id}
                            variant="outline"
                            bg={templatePicker === r.id ? "authoring.raised" : "authoring.input"}
                            borderColor={
                              templatePicker === r.id ? "authoring.accent" : "authoring.border"
                            }
                            borderRadius="xl"
                            aria-pressed={templatePicker === r.id}
                            justifyContent="space-between"
                            textAlign="left"
                            whiteSpace="normal"
                            h="auto"
                            py="3"
                            onClick={() => setTemplatePicker(r.id)}
                          >
                            <Stack gap="1" align="start" minW="0">
                              <Text fontWeight="semibold" overflowWrap="anywhere">
                                {r.name}
                              </Text>
                              <Text fontSize="xs" color="authoring.muted">
                                {r.components.length} components
                              </Text>
                            </Stack>
                            <Text aria-hidden="true">›</Text>
                          </Button>
                        ))}
                      {routines.isSuccess &&
                        !routines.data.some((r) =>
                          r.name.toLowerCase().includes(templateSearch.toLowerCase()),
                        ) && (
                          <Text fontSize="sm" color="authoring.muted">
                            No matching routines. Create one in the Library.
                          </Text>
                        )}
                      {templatePicker && routinePreview.isFetching && (
                        <Notice role="status">Checking routine…</Notice>
                      )}
                      {templatePicker && routinePreview.isError && (
                        <Notice role="alert">
                          {errorMessage(routinePreview.error, "Unable to copy this routine.")}
                        </Notice>
                      )}
                      {templatePicker && routinePreview.data && !routinePreview.isError && (
                        <Stack gap="2" borderTopWidth="1px" borderColor="authoring.border" pt="3">
                          <Heading size="sm">Components to append</Heading>
                          {routinePreview.data.components.map((c, i) => (
                            <Text key={i} fontSize="sm">
                              {c.title}
                            </Text>
                          ))}
                          <FormField htmlFor="phase-routine-rounds">
                            Rounds
                            <Input
                              id="phase-routine-rounds"
                              type="number"
                              min={1}
                              max={Math.max(
                                1,
                                Math.floor((24 - components.length) / routineComponentCount),
                              )}
                              value={routineRounds}
                              onChange={(e) => setRoutineRounds(e.target.value)}
                            />
                          </FormField>
                          <Text fontSize="sm" color="authoring.muted">
                            {routineFits
                              ? roundCount * routineComponentCount +
                                " components in " +
                                roundCount +
                                (roundCount === 1 ? " round" : " rounds")
                              : "Choose a valid number of rounds."}
                            {" · Independent routine copy"}
                          </Text>
                          {!routineFits && (
                            <Notice role="alert">
                              Choose rounds that fit the 24 component session limit.
                            </Notice>
                          )}
                        </Stack>
                      )}
                    </Stack>
                  ) : templatePicker !== undefined ? (
                    <Stack gap="3">
                      <FormField htmlFor="phase-template-search">
                        Search templates
                        <Input
                          id="phase-template-search"
                          ref={templateSearchRef}
                          value={templateSearch}
                          onChange={(e) => setTemplateSearch(e.target.value)}
                          placeholder="Search by name"
                        />
                      </FormField>
                      {templates.isPending && <Notice role="status">Loading templates…</Notice>}
                      {templates.isError && (
                        <Notice role="alert">
                          Unable to load templates.{" "}
                          <Button size="xs" onClick={() => void templates.refetch()}>
                            Retry
                          </Button>
                        </Notice>
                      )}
                      {templates.isSuccess && (
                        <>
                          {templates.data
                            .filter((t) =>
                              t.name.toLowerCase().includes(templateSearch.toLowerCase()),
                            )
                            .map((t) => (
                              <Button
                                key={t.id}
                                variant="outline"
                                bg={
                                  templatePicker === t.id ? "authoring.raised" : "authoring.input"
                                }
                                borderColor={
                                  templatePicker === t.id ? "authoring.accent" : "authoring.border"
                                }
                                borderRadius="xl"
                                aria-pressed={templatePicker === t.id}
                                justifyContent="space-between"
                                textAlign="left"
                                whiteSpace="normal"
                                h="auto"
                                py="3"
                                onClick={() => setTemplatePicker(t.id)}
                              >
                                <Stack gap="1" align="start" minW="0">
                                  <Text fontWeight="semibold" overflowWrap="anywhere">
                                    {t.name}
                                  </Text>
                                  <Text fontSize="xs" color="authoring.muted">
                                    {t.sessionType} · {t.components.length} components
                                  </Text>
                                </Stack>
                                <Text aria-hidden="true">›</Text>
                              </Button>
                            ))}
                          {!templates.data.some((t) =>
                            t.name.toLowerCase().includes(templateSearch.toLowerCase()),
                          ) && (
                            <Text color="authoring.muted" fontSize="sm">
                              No matching workout templates. Create one in the Library.
                            </Text>
                          )}
                        </>
                      )}
                      {templatePicker && templatePreview.isFetching && (
                        <Notice role="status">Checking template…</Notice>
                      )}
                      {templatePicker && templatePreview.isError && (
                        <Notice role="alert">
                          {errorMessage(templatePreview.error, "Unable to copy this template.")}
                        </Notice>
                      )}
                      {templatePicker && templatePreview.data && !templatePreview.isError && (
                        <Stack gap="2" borderTopWidth="1px" borderColor="authoring.border" pt="3">
                          <Heading size="sm">Session preview</Heading>
                          <Text>{templatePreview.data.session.title}</Text>
                          {templatePreview.data.session.components.map((c, i) => (
                            <Text key={i} fontSize="sm" color="authoring.muted">
                              {c.title}
                              {durationLabel(c) ? " · " + durationLabel(c) : ""}
                              {c.routine
                                ? " · " + c.routine.name + " · Round " + c.routine.round
                                : ""}
                            </Text>
                          ))}
                          <Text fontSize="sm" color="authoring.muted">
                            Copies the prescription into this draft. Placement and repeat scope stay
                            unchanged; the Library template is not changed.
                          </Text>
                          {replacesPrescription && (
                            <Notice>
                              Using this template replaces the current session details and
                              components.
                            </Notice>
                          )}
                        </Stack>
                      )}
                    </Stack>
                  ) : componentDraft ? (
                    <Stack gap="4" data-component-editor>
                      {componentDraft.routine && (
                        <Text fontSize="sm" color="authoring.muted">
                          {componentDraft.routine.name} · Round {componentDraft.routine.round}
                        </Text>
                      )}
                      <FormField htmlFor={"component-title-" + componentDraft.key}>
                        Component name
                        <Input
                          id={"component-title-" + componentDraft.key}
                          ref={componentTitleInput}
                          value={componentDraft.title}
                          maxLength={100}
                          disabled={locked}
                          onChange={(e) => editComponent({ title: e.target.value })}
                        />
                      </FormField>
                      <FormField htmlFor={"component-duration-" + componentDraft.key}>
                        Component duration (min)
                        <Input
                          id={"component-duration-" + componentDraft.key}
                          type="number"
                          min={1}
                          max={1440}
                          value={componentDraft.durationMinutes ?? ""}
                          disabled={locked}
                          onChange={(e) =>
                            editComponent({
                              durationMinutes:
                                e.target.value === "" ? undefined : Number(e.target.value),
                            })
                          }
                        />
                      </FormField>
                      <DurationMaximum
                        id="phase-component-maximum"
                        value={componentDraft}
                        locked={locked}
                        onChange={editComponent}
                      />
                      <PhaseComponentFields
                        programId={plan.programId}
                        component={componentDraft}
                        locked={locked}
                        onChange={editComponent}
                      />
                      {components.some((c) => c.key === componentDraft.key) && (
                        <Button
                          variant="ghost"
                          colorPalette="red"
                          alignSelf="start"
                          disabled={locked}
                          onClick={() => {
                            patchSession({
                              components: removePhaseComponent(components, componentDraft.key),
                            });
                            closeComponent();
                          }}
                        >
                          Remove component
                        </Button>
                      )}
                      {componentDraft.routine && (
                        <Button
                          variant="outline"
                          alignSelf="start"
                          disabled={
                            locked ||
                            !componentDraft.title.trim() ||
                            !durationValid(componentDraft) ||
                            components.length +
                              components.filter(
                                (c) =>
                                  c.routine?.id === componentDraft.routine?.id &&
                                  c.routine?.round === componentDraft.routine?.round,
                              ).length >
                              24
                          }
                          onClick={() => {
                            const edited = components.map((c) =>
                              c.key === componentDraft.key ? componentDraft : c,
                            );
                            patchSession({
                              components: duplicateRoutineRound(
                                edited,
                                componentDraft.key,
                                () => "component-" + crypto.randomUUID(),
                              ),
                            });
                            closeComponent();
                          }}
                        >
                          Duplicate this round
                        </Button>
                      )}
                      {componentDraft.routine && (
                        <Button
                          variant="ghost"
                          colorPalette="red"
                          alignSelf="start"
                          disabled={locked}
                          onClick={() => {
                            patchSession({
                              components: removePhaseComponent(
                                components,
                                componentDraft.key,
                                true,
                              ),
                            });
                            closeComponent();
                          }}
                        >
                          Remove entire routine
                        </Button>
                      )}
                    </Stack>
                  ) : active ? (
                    <>
                      <Flex gap="2" wrap="wrap">
                        <Button
                          ref={templateTriggerRef}
                          variant="outline"
                          borderColor="authoring.border"
                          size="sm"
                          disabled={locked}
                          onClick={() => openPicker("template")}
                        >
                          Use workout template
                        </Button>
                        <Button
                          ref={saveTemplateTrigger}
                          variant="outline"
                          borderColor="authoring.border"
                          size="sm"
                          disabled={locked || !canSaveTemplate}
                          title={!canSaveTemplate ? "Save the session first" : undefined}
                          onClick={() => {
                            saveTemplate.reset();
                            setTemplateMessage("");
                            setTemplateName(active.title);
                            drawerBody.current?.scrollTo({ top: 0 });
                          }}
                        >
                          Save as template
                        </Button>
                      </Flex>
                      {templateMessage && <Notice role="status">{templateMessage}</Notice>}
                      <FormField htmlFor="phase-session-title">
                        Session name
                        <Input
                          id="phase-session-title"
                          value={active.title}
                          onChange={(e) => patchSession({ title: e.target.value })}
                          maxLength={100}
                          disabled={locked}
                        />
                      </FormField>
                      <Flex gap="3">
                        <Box flex="1" minW="0">
                          <FormField htmlFor="phase-session-priority">
                            Priority
                            <NativeSelect.Root disabled={locked}>
                              <NativeSelect.Field
                                id="phase-session-priority"
                                value={active.priority ?? "required"}
                                onChange={(e) =>
                                  patchSession({
                                    priority: e.target.value as PhaseWorkout["priority"],
                                  })
                                }
                              >
                                <option value="required">Required</option>
                                <option value="optional">Optional</option>
                              </NativeSelect.Field>
                              <NativeSelect.Indicator />
                            </NativeSelect.Root>
                          </FormField>
                        </Box>
                        <Box flex="1" minW="0">
                          <FormField htmlFor="phase-session-duration">
                            Duration (min)
                            <Input
                              id="phase-session-duration"
                              type="number"
                              min={1}
                              max={1440}
                              value={active.durationMinutes ?? ""}
                              placeholder="Not set"
                              disabled={locked}
                              onChange={(e) =>
                                patchSession({
                                  durationMinutes:
                                    e.target.value === "" ? undefined : Number(e.target.value),
                                })
                              }
                            />
                          </FormField>
                        </Box>
                      </Flex>
                      <Stack gap="2">
                        <Heading size="md">Session components</Heading>
                        {!components.length && (
                          <Text fontSize="sm" color="authoring.muted">
                            No components yet.
                          </Text>
                        )}
                        {components.map((c, i) => (
                          <Flex
                            key={c.key}
                            borderWidth="1px"
                            bg="authoring.raised"
                            borderColor="authoring.border"
                            borderRadius="xl"
                            minH="52px"
                            align="center"
                            gap="1"
                            px="2"
                            onDragOver={(e) => {
                              if (!locked && componentDragKey.current) e.preventDefault();
                            }}
                            onDrop={(e) => {
                              e.preventDefault();
                              const from = components.findIndex(
                                (x) => x.key === componentDragKey.current,
                              );
                              componentDragKey.current = undefined;
                              if (!locked && from >= 0 && from !== i) {
                                patchSession({
                                  components: reorderPhaseComponents(components, from, i),
                                });
                              }
                            }}
                          >
                            <Button
                              variant="ghost"
                              size="xs"
                              px="1"
                              color="authoring.muted"
                              cursor={locked ? "default" : "grab"}
                              draggable={!locked}
                              aria-label={
                                "Reorder component " +
                                (i + 1) +
                                (c.routine ? " or routine block" : "") +
                                " (use arrow keys)"
                              }
                              disabled={locked}
                              onDragStart={(e) => {
                                componentDragKey.current = c.key;
                                e.dataTransfer.effectAllowed = "move";
                                e.dataTransfer.setData("text/plain", c.key);
                              }}
                              onDragEnd={() => {
                                componentDragKey.current = undefined;
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                                  e.preventDefault();
                                  moveComponent(i, e.key === "ArrowUp" ? -1 : 1);
                                }
                              }}
                            >
                              ⋮⋮
                            </Button>
                            <Button
                              variant="ghost"
                              flex="1"
                              minW="0"
                              h="auto"
                              py="2"
                              px="1"
                              justifyContent="space-between"
                              textAlign="left"
                              whiteSpace="normal"
                              disabled={locked}
                              aria-label={"Edit " + (c.title || "component")}
                              ref={(node) => {
                                if (node) componentRowRefs.current.set(c.key, node);
                                else componentRowRefs.current.delete(c.key);
                              }}
                              onClick={() => showComponent(c)}
                            >
                              <Stack gap="0" minW="0" align="start">
                                <Text fontSize="sm" fontWeight="semibold" overflowWrap="anywhere">
                                  {c.title || "New component"}
                                </Text>
                                {c.routine && (
                                  <Text fontSize="xs" color="authoring.muted">
                                    {c.routine.name} · Round {c.routine.round}
                                  </Text>
                                )}
                                {durationLabel(c) && (
                                  <Text fontSize="xs" color="authoring.muted">
                                    {durationLabel(c)}
                                  </Text>
                                )}
                              </Stack>
                              <Text aria-hidden="true" fontSize="xl" color="authoring.muted">
                                ›
                              </Text>
                            </Button>
                          </Flex>
                        ))}
                        <Button
                          variant="ghost"
                          colorPalette="teal"
                          color="authoring.accent"
                          alignSelf="start"
                          size="sm"
                          px="0"
                          disabled={locked || components.length >= 24}
                          ref={addComponentRef}
                          onClick={() => {
                            const key = "component-" + crypto.randomUUID();
                            showComponent({ key, title: "" });
                          }}
                        >
                          + Add component
                        </Button>
                        <Button
                          ref={routineTrigger}
                          variant="ghost"
                          color="authoring.accent"
                          size="sm"
                          alignSelf="start"
                          px="0"
                          disabled={locked || components.length >= 24}
                          onClick={() => openPicker("routine")}
                        >
                          + Add routine
                        </Button>
                      </Stack>
                      <Stack borderTopWidth="1px" borderColor="authoring.border" pt="4" gap="3">
                        <FormField htmlFor="phase-session-placement">
                          Placement
                          <NativeSelect.Root disabled={locked}>
                            <NativeSelect.Field
                              id="phase-session-placement"
                              value={selectedDay}
                              onChange={(e) => moveSession(Number(e.target.value))}
                            >
                              {Array.from({ length: phase.microcycleDays }, (_, i) => i + 1).map(
                                (i) => {
                                  const d = draft.days.find((x) => x.dayIndex === i);
                                  return (
                                    <option
                                      key={i}
                                      value={i}
                                      disabled={
                                        i !== selectedDay &&
                                        (d?.kind === "rest" ||
                                          d?.protectedRest ||
                                          (d?.workouts.length ?? 0) >= 12)
                                      }
                                    >
                                      Fixed · Day {i}
                                      {d?.kind === "rest" ? " (rest)" : ""}
                                    </option>
                                  );
                                },
                              )}
                            </NativeSelect.Field>
                            <NativeSelect.Indicator />
                          </NativeSelect.Root>
                        </FormField>
                        <FormField htmlFor="phase-session-scope">
                          Apply changes to
                          <Text
                            id="phase-session-scope"
                            fontSize="sm"
                            borderWidth="1px"
                            borderRadius="md"
                            px="3"
                            py="2"
                          >
                            Shared pattern · {phase.repeatCount}{" "}
                            {phase.repeatCount === 1 ? "repeat" : "repeats"}
                          </Text>
                        </FormField>
                        <Text fontSize="xs" color="authoring.muted">
                          Existing published sessions are not changed.
                        </Text>
                        <Disclosure label="Session settings">
                          <Stack gap="3">
                            <DurationMaximum
                              id="phase-session-maximum"
                              value={active}
                              locked={locked}
                              onChange={patchSession}
                            />
                            <FormField htmlFor="phase-session-intensity">
                              Planned intensity
                              <NativeSelect.Root disabled={locked}>
                                <NativeSelect.Field
                                  id="phase-session-intensity"
                                  value={active.plannedIntensity ?? ""}
                                  onChange={(e) =>
                                    patchSession({
                                      plannedIntensity: (e.target.value ||
                                        undefined) as PhaseWorkout["plannedIntensity"],
                                    })
                                  }
                                >
                                  <option value="">Not set</option>
                                  {["easy", "moderate", "hard", "maximal"].map((v) => (
                                    <option key={v} value={v}>
                                      {v}
                                    </option>
                                  ))}
                                </NativeSelect.Field>
                                <NativeSelect.Indicator />
                              </NativeSelect.Root>
                            </FormField>
                            <Flex gap="3">
                              {(["plannedRpeMin", "plannedRpeMax"] as const).map((k, i) => (
                                <Box key={k} flex="1" minW="0">
                                  <FormField htmlFor={k}>
                                    {i === 0 ? "Minimum RPE" : "Maximum RPE"}
                                    <Input
                                      id={k}
                                      type="number"
                                      min={1}
                                      max={10}
                                      step="any"
                                      value={active[k] ?? ""}
                                      disabled={locked}
                                      onChange={(e) =>
                                        patchSession({
                                          [k]:
                                            e.target.value === ""
                                              ? undefined
                                              : Number(e.target.value),
                                        })
                                      }
                                    />
                                  </FormField>
                                </Box>
                              ))}
                            </Flex>
                            <Stack gap="1">
                              <Text fontSize="sm">Required session measurements</Text>
                              {(["duration", "rpe"] as const).map((m) => (
                                <label key={m}>
                                  <input
                                    type="checkbox"
                                    disabled={locked}
                                    checked={active.requiredMeasurements?.includes(m) ?? false}
                                    onChange={(e) =>
                                      patchSession({
                                        requiredMeasurements: e.target.checked
                                          ? ([
                                              ...(active.requiredMeasurements ?? []),
                                              m,
                                            ].sort() as PhaseWorkout["requiredMeasurements"])
                                          : active.requiredMeasurements?.filter((v) => v !== m),
                                      })
                                    }
                                  />{" "}
                                  {m === "rpe" ? "RPE" : "Duration"}
                                </label>
                              ))}
                            </Stack>
                            <FormField htmlFor="phase-session-type">
                              Session type
                              <NativeSelect.Root disabled={locked}>
                                <NativeSelect.Field
                                  id="phase-session-type"
                                  value={active.sessionType ?? "other"}
                                  onChange={(e) =>
                                    patchSession({
                                      sessionType: e.target.value as PhaseWorkout["sessionType"],
                                    })
                                  }
                                >
                                  {[
                                    "climbing",
                                    "strength",
                                    "conditioning",
                                    "mobility",
                                    "other",
                                  ].map((t) => (
                                    <option key={t} value={t}>
                                      {t[0].toUpperCase() + t.slice(1)}
                                    </option>
                                  ))}
                                </NativeSelect.Field>
                                <NativeSelect.Indicator />
                              </NativeSelect.Root>
                            </FormField>
                            <FormField htmlFor="phase-session-period">
                              Training period
                              <NativeSelect.Root disabled={locked}>
                                <NativeSelect.Field
                                  id="phase-session-period"
                                  value={active.trainingPeriod ?? ""}
                                  onChange={(e) =>
                                    patchSession({
                                      trainingPeriod: (e.target.value ||
                                        undefined) as PhaseWorkout["trainingPeriod"],
                                    })
                                  }
                                >
                                  <option value="">Flexible</option>
                                  <option value="am">Morning (AM)</option>
                                  <option value="pm">Evening (PM)</option>
                                </NativeSelect.Field>
                                <NativeSelect.Indicator />
                              </NativeSelect.Root>
                            </FormField>
                            <FormField htmlFor="phase-session-track">
                              Training track
                              <NativeSelect.Root disabled={locked}>
                                <NativeSelect.Field
                                  id="phase-session-track"
                                  value={
                                    draft.tracks.find((t) => t.workoutKeys.includes(active.key))
                                      ?.key ?? ""
                                  }
                                  onChange={(e) => {
                                    const key = e.target.value;
                                    if (!key) {
                                      setRepeatText("");
                                      setCustomRepeats(false);
                                    }
                                    setDraft((old) => ({
                                      ...old,
                                      tracks: old.tracks.map((t) => ({
                                        ...t,
                                        workoutKeys: [
                                          ...t.workoutKeys.filter((k) => k !== active.key),
                                          ...(t.key === key ? [active.key] : []),
                                        ],
                                      })),
                                    }));
                                  }}
                                >
                                  <option value="">Unassigned</option>
                                  {draft.tracks.map((t) => (
                                    <option key={t.key} value={t.key}>
                                      {t.name}
                                    </option>
                                  ))}
                                </NativeSelect.Field>
                                <NativeSelect.Indicator />
                              </NativeSelect.Root>
                            </FormField>

                            {phase.repeatCount > 1 &&
                              draft.tracks.some((t) => t.workoutKeys.includes(active.key)) && (
                                <FormField htmlFor="phase-session-repeats">
                                  Include in repeats
                                  <NativeSelect.Root disabled={locked}>
                                    <NativeSelect.Field
                                      id="phase-session-repeats"
                                      value={
                                        customRepeats
                                          ? "custom"
                                          : repeatText.trim()
                                            ? String(repeatValues[0])
                                            : "all"
                                      }
                                      onChange={(e) => {
                                        setCustomRepeats(e.target.value === "custom");
                                        setRepeatText(
                                          e.target.value === "all"
                                            ? ""
                                            : e.target.value === "custom"
                                              ? "1, "
                                              : e.target.value,
                                        );
                                      }}
                                    >
                                      <option value="all">All repeats</option>
                                      {Array.from({ length: phase.repeatCount }, (_, i) => (
                                        <option key={i + 1} value={i + 1}>
                                          Cycle {i + 1} only
                                        </option>
                                      ))}
                                      <option value="custom">Custom repeats</option>
                                    </NativeSelect.Field>
                                    <NativeSelect.Indicator />
                                  </NativeSelect.Root>
                                  {customRepeats && (
                                    <Input
                                      aria-label="Custom repeat numbers"
                                      value={repeatText}
                                      placeholder="1, 2"
                                      onChange={(e) => setRepeatText(e.target.value)}
                                      disabled={locked}
                                    />
                                  )}
                                  <Text fontSize="xs" color="authoring.muted">
                                    Session details are shared; this selection controls which
                                    repeats include it.
                                  </Text>
                                </FormField>
                              )}
                            <FormField htmlFor="phase-session-notes">
                              Planning notes
                              <Textarea
                                id="phase-session-notes"
                                value={active.notes}
                                onChange={(e) => patchSession({ notes: e.target.value })}
                                maxLength={1000}
                                disabled={locked}
                              />
                            </FormField>
                            <Button
                              alignSelf="start"
                              variant="ghost"
                              colorPalette="red"
                              disabled={locked}
                              onClick={removeSession}
                            >
                              Remove session
                            </Button>
                          </Stack>
                        </Disclosure>
                      </Stack>
                    </>
                  ) : (
                    <Text>Session will be removed when you save.</Text>
                  )}
                  {save.isError && (
                    <Notice role="alert">
                      {uncertain
                        ? "The save outcome is unknown. Retry without changing the pattern."
                        : errorMessage(save.error, "Unable to save the pattern.")}
                    </Notice>
                  )}
                </Stack>
              </Drawer.Body>
              <Drawer.Footer
                borderTopWidth="1px"
                borderColor="authoring.border"
                px={{ base: "4", md: "6" }}
                py="4"
              >
                {savingTemplate ? (
                  <>
                    <Button
                      variant="outline"
                      borderColor="authoring.border"
                      disabled={locked}
                      onClick={closeSaveTemplate}
                    >
                      Cancel
                    </Button>
                    <Button
                      flex="1"
                      bg="authoring.accent"
                      color="authoring.accentText"
                      loading={saveTemplate.isPending}
                      disabled={locked || !canSaveTemplate || !templateName?.trim()}
                      onClick={() => saveTemplate.mutate(templateName ?? "")}
                    >
                      Create template
                    </Button>
                  </>
                ) : templatePicker !== undefined && pickerKind === "routine" ? (
                  <>
                    <Button
                      variant="outline"
                      borderColor="authoring.border"
                      onClick={closeTemplatePicker}
                    >
                      Back
                    </Button>
                    <Button
                      flex="1"
                      bg="authoring.accent"
                      color="authoring.accentText"
                      disabled={
                        locked ||
                        !templatePicker ||
                        !routinePreview.data ||
                        routinePreview.isFetching ||
                        routinePreview.isError ||
                        !routineFits
                      }
                      onClick={acceptRoutine}
                    >
                      Add routine
                    </Button>
                  </>
                ) : templatePicker !== undefined ? (
                  <>
                    <Button
                      variant="outline"
                      borderColor="authoring.border"
                      onClick={closeTemplatePicker}
                    >
                      Back
                    </Button>
                    <Button
                      flex="1"
                      bg="authoring.accent"
                      color="authoring.accentText"
                      disabled={
                        locked ||
                        !templatePicker ||
                        !templatePreview.data ||
                        templatePreview.isFetching ||
                        templatePreview.isError
                      }
                      onClick={acceptTemplate}
                    >
                      {replacesPrescription ? "Replace prescription" : "Use template"}
                    </Button>
                  </>
                ) : componentDraft ? (
                  <>
                    <Button
                      variant="outline"
                      bg="authoring.raised"
                      borderColor="authoring.border"
                      onClick={closeComponent}
                      disabled={locked}
                    >
                      Cancel component
                    </Button>
                    <Button
                      flex="1"
                      colorPalette="teal"
                      bg="authoring.accent"
                      color="authoring.accentText"
                      onClick={acceptComponent}
                      disabled={
                        locked || !componentDraft.title.trim() || !durationValid(componentDraft)
                      }
                    >
                      Done
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      variant="outline"
                      bg="authoring.raised"
                      borderColor="authoring.border"
                      onClick={close}
                      disabled={locked}
                    >
                      Cancel
                    </Button>
                    <Button
                      flex="1"
                      colorPalette="teal"
                      bg="authoring.accent"
                      color="authoring.accentText"
                      loading={save.isPending}
                      disabled={saveDisabled}
                      onClick={() => save.mutate(undefined)}
                    >
                      {uncertain ? "Retry save" : "Save session"}
                    </Button>
                  </>
                )}
              </Drawer.Footer>
            </Drawer.Content>
          </Drawer.Positioner>
        </Portal>
      </Drawer.Root>
    </Stack>
  );
};
