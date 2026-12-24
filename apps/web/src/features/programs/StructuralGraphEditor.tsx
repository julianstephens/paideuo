import { startingPatterns, type StartingPatternId } from "./phaseStartingPatterns";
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
import { useState } from "react";
import { FormField, Notice, Panel } from "../../components/ui";
import { colorForTrack, trackColorMap } from "./phaseTrackColors";
import { StructuralSessionDrawer } from "./StructuralSessionDrawer";
import {
  blankPrescription,
  editStructuralModel,
  instanceEditable,
  patternEditable,
  type EditBasis,
  type EditScope,
  type StructuralEdit,
} from "./structuralEditingModel";
import {
  civilOffset,
  instanceName,
  microcycles,
  sourceDays,
  type SourcePrescription,
  type StructuralModel,
} from "./structuralWorkspaceModel";

type Props = {
  model: StructuralModel;
  basis: EditBasis;
  locked: boolean;
  initialCycle?: string | null;
  initialDay?: string | null;
  onChange: (m: StructuralModel) => void;
};
type Modal = {
  kind:
    | "appendPhase"
    | "appendMacro"
    | "renameMacro"
    | "renamePhase"
    | "resizePattern"
    | "appendIndependent"
    | "addTrack"
    | "renameTrack"
    | "moveSession"
    | "assignSession"
    | "removeCycle"
    | "removeTrack"
    | "removeSession"
    | "clearDays";
  key?: string;
  name?: string;
  days?: number;
};
type SelectedSession = { key?: string; track: string; snapshot: SourcePrescription };
export const StructuralGraphEditor = ({
  model,
  basis,
  locked,
  initialCycle,
  initialDay,
  onChange,
}: Props) => {
  const cycles = microcycles(model);
  const [selected, setSelected] = useState(
    initialCycle ?? cycles.find((i) => instanceEditable(i, basis))?.key ?? "",
  );
  const cycle =
    cycles.find((i) => i.key === selected) ??
    cycles.find((i) => instanceEditable(i, basis)) ??
    cycles[0];
  const phase = model.instances.find((i) => i.key === cycle?.parentKey);
  const macro = model.instances.find((i) => i.key === phase?.parentKey);
  const macros = model.instances.filter(
    (i) => model.cycles.find((c) => c.key === i.cycleKey)?.kind === "macro",
  );
  const [selectedDay, setSelectedDay] = useState(Number(initialDay) || 1);
  const [multi, setMulti] = useState<number[]>([]);
  const [scopeWanted, setScope] = useState<EditScope>("pattern");
  const [offset, setOffset] = useState(0);
  const [modal, setModal] = useState<Modal>();
  const [session, setSession] = useState<SelectedSession>();
  const [name, setName] = useState("");
  const [phaseName, setPhaseName] = useState("");
  const [length, setLength] = useState("7");
  const [repeat, setRepeat] = useState("1");
  const [preset, setPreset] = useState<StartingPatternId>("empty");
  const [destination, setDestination] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const canInstance = !!cycle && !locked && instanceEditable(cycle, basis);
  const canPattern = canInstance && patternEditable(model, cycle!.cycleKey, basis);
  const scope = canPattern ? scopeWanted : "instance";
  const tracks = model.tracks.filter((t) => t.scopeCycleKey === cycle?.cycleKey);
  const palette = trackColorMap(tracks.map((t) => t.name ?? t.key));
  const days = cycle ? sourceDays(model, cycle) : [];
  const detail = days.find((d) => d.index === selectedDay) ?? days[0];
  const page = Math.max(0, Math.min(offset, Math.floor((days.length - 1) / 10) * 10));
  const shown = days.slice(page, page + 10);
  const pickCycle = (key: string) => {
    setSelected(key);
    setSelectedDay(1);
    setMulti([]);
    setOffset(0);
    setError("");
  };
  const apply = (e: StructuralEdit) => {
    if (locked) throw Error("This working copy is locked.");
    const next = editStructuralModel(model, basis, e);
    onChange(next);
    setError("");
    setMessage("Change applied to working copy. Save and review to update the plan.");
  };
  const run = (e: StructuralEdit) => {
    try {
      apply(e);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to edit this structure.");
      return false;
    }
  };
  const open = (value: Modal) => {
    setModal(value);
    setName(value.name ?? "");
    setPhaseName("");
    setLength(String(value.days ?? 7));
    setRepeat("1");
    setPreset("empty");
    setDestination(value.kind === "appendPhase" ? (macro?.key ?? "") : "");
    setError("");
  };
  const close = () => {
    setModal(undefined);
    setError("");
  };
  const modalEdit = (): StructuralEdit | undefined => {
    if (!modal) return;
    if (modal.kind === "appendPhase")
      return {
        kind: modal.kind,
        name,
        days: Number(length),
        repeats: Number(repeat),
        preset,
        macro: destination || undefined,
      };
    if (modal.kind === "appendMacro")
      return {
        kind: modal.kind,
        name,
        phaseName,
        days: Number(length),
        repeats: Number(repeat),
        preset,
      };
    if (!cycle) return;
    const instance = cycle.key,
      day = detail?.index ?? 1;
    switch (modal.kind) {
      case "renameMacro":
      case "renamePhase":
      case "addTrack":
        return {
          kind: modal.kind,
          instance:
            modal.kind === "renamePhase"
              ? phase!.key
              : modal.kind === "renameMacro"
                ? macro!.key
                : instance,
          name,
        };
      case "renameTrack":
        return { kind: modal.kind, instance, track: modal.key!, name };
      case "resizePattern":
        return { kind: modal.kind, instance, days: Number(length) };
      case "appendIndependent":
        return { kind: modal.kind, instance: phase!.key, days: Number(length), preset };
      case "moveSession":
        return {
          kind: modal.kind,
          instance,
          day,
          assignment: modal.key!,
          toDay: Number(destination),
          scope,
        };
      case "assignSession":
        return {
          kind: modal.kind,
          instance,
          day,
          assignment: modal.key!,
          track: destination,
          scope,
        };
      case "removeSession":
        return { kind: modal.kind, instance, day, assignment: modal.key!, scope };
      case "removeTrack":
        return { kind: modal.kind, instance, track: modal.key! };
      case "removeCycle":
        return { kind: modal.kind, instance: modal.key! };
      case "clearDays":
        return { kind: modal.kind, instance, days: multi, scope };
    }
  };
  const caption = (i: (typeof cycles)[number]) =>
    civilOffset(basis.startLocalDate, i.startRelativeDay - 1) +
    " – " +
    civilOffset(basis.startLocalDate, i.endRelativeDayExclusive - 2);
  const title = {
    appendPhase: "Add mesocycle",
    appendMacro: "Add macrocycle",
    renameMacro: "Rename macrocycle",
    renamePhase: "Rename mesocycle",
    resizePattern: "Change microcycle length",
    appendIndependent: "Add independent microcycle",
    addTrack: "Add training track",
    renameTrack: "Rename track",
    moveSession: "Move session",
    assignSession: "Change training track",
    removeCycle: "Remove period?",
    removeTrack: "Remove track?",
    removeSession: "Remove session?",
    clearDays: "Clear selected training sessions?",
  } as const;
  const destructive =
    modal && ["removeCycle", "removeTrack", "removeSession", "clearDays"].includes(modal.kind);
  const scopeLabel = scope === "pattern" ? "Shared pattern" : "This microcycle only";
  const date = (index: number) =>
    civilOffset(basis.startLocalDate, cycle!.startRelativeDay + index - 2);
  return (
    <Stack gap="4" minW="0">
      <Flex gap="2" wrap="wrap" align="center" justify="space-between">
        <Heading size="md">Program structure</Heading>
        <Flex gap="2" wrap="wrap">
          <Button
            size="sm"
            variant="outline"
            disabled={locked}
            onClick={() => open({ kind: "appendMacro" })}
          >
            + Add macrocycle
          </Button>
          <Button
            size="sm"
            colorPalette="teal"
            disabled={locked}
            onClick={() => open({ kind: "appendPhase" })}
          >
            + Add mesocycle
          </Button>
        </Flex>
      </Flex>
      <Grid
        gap="3"
        templateColumns={{ base: "1fr", xl: "minmax(220px, 1fr) minmax(0, 3fr)" }}
        minW="0"
      >
        <Panel gap="3" minW="0">
          <Heading size="sm">Cycle hierarchy</Heading>
          {!cycles.length && <Notice>Add a mesocycle to start planning.</Notice>}
          <Box maxH={{ base: "260px", xl: "540px" }} overflowY="auto">
            <Stack gap="2">
              {cycles.map((i, n) => {
                const p = model.instances.find((p) => p.key === i.parentKey);
                const startsPhase = p && cycles[n - 1]?.parentKey !== p.key;
                const group = model.instances.find((x) => x.key === p?.parentKey);
                const previousParent = model.instances.find(
                  (x) => x.key === cycles[n - 1]?.parentKey,
                );
                const startsMacro = group && group.key !== previousParent?.parentKey;
                return (
                  <Box key={i.key}>
                    {startsMacro && (
                      <Text fontSize="sm" fontWeight="bold" color="teal.500" mt="2">
                        {instanceName(model, group)}
                      </Text>
                    )}
                    {startsPhase && (
                      <Text fontSize="sm" fontWeight="semibold" mt="2" mb="1">
                        {instanceName(model, p)}
                      </Text>
                    )}
                    <Button
                      justifyContent="start"
                      whiteSpace="normal"
                      h="auto"
                      minH="12"
                      w="full"
                      p="2"
                      variant={cycle?.key === i.key ? "solid" : "outline"}
                      colorPalette={cycle?.key === i.key ? "teal" : "gray"}
                      aria-pressed={cycle?.key === i.key}
                      onClick={() => pickCycle(i.key)}
                    >
                      <Stack gap="0" align="start">
                        <Text>
                          Cycle {n + 1} · {i.endRelativeDayExclusive - i.startRelativeDay} days
                        </Text>
                        <Text fontSize="xs" fontWeight="normal">
                          {caption(i)}
                          {!instanceEditable(i, basis) ? " · Locked" : ""}
                        </Text>
                      </Stack>
                    </Button>
                  </Box>
                );
              })}
            </Stack>
          </Box>
        </Panel>
        {cycle && (
          <Panel gap="3" minW="0">
            <Flex align="center" justify="space-between" wrap="wrap" gap="2">
              <Stack gap="0">
                <Heading size="md">
                  {phase ? instanceName(model, phase) : "Microcycle"} · Cycle{" "}
                  {cycles.indexOf(cycle) + 1}
                </Heading>
                <Text fontSize="sm" color="fg.muted">
                  {days.length} relative days · {caption(cycle)} ·{" "}
                  {cycles.filter((i) => i.cycleKey === cycle.cycleKey).length} pattern instances
                </Text>
              </Stack>
              <Badge colorPalette={canInstance ? "teal" : "gray"}>
                {canInstance ? "Editing" : "Read only"}
              </Badge>
            </Flex>
            {macro && (
              <Flex gap="2" wrap="wrap" align="center">
                <Text fontSize="sm" fontWeight="semibold">
                  {instanceName(model, macro)}
                </Text>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={locked || !patternEditable(model, macro.cycleKey, basis)}
                  onClick={() => open({ kind: "renameMacro", name: instanceName(model, macro) })}
                >
                  Rename macrocycle
                </Button>
                {([-1, 1] as const).map((direction) => (
                  <Button
                    key={direction}
                    size="xs"
                    variant="outline"
                    disabled={locked || !instanceEditable(macro, basis)}
                    onClick={() => run({ kind: "moveCycle", instance: macro.key, direction })}
                  >
                    Move macrocycle {direction < 0 ? "earlier" : "later"}
                  </Button>
                ))}
                <Button
                  size="xs"
                  colorPalette="red"
                  variant="outline"
                  disabled={locked || !instanceEditable(macro, basis)}
                  onClick={() => open({ kind: "removeCycle", key: macro.key })}
                >
                  Remove macrocycle
                </Button>
              </Flex>
            )}
            {phase && (
              <Flex gap="2" wrap="wrap">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={locked || !patternEditable(model, phase.cycleKey, basis)}
                  onClick={() => open({ kind: "renamePhase", name: instanceName(model, phase) })}
                >
                  Rename phase
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={locked || !instanceEditable(phase, basis)}
                  onClick={() => open({ kind: "appendIndependent" })}
                >
                  + Independent cycle
                </Button>
                {([-1, 1] as const).map((direction) => (
                  <Button
                    key={direction}
                    size="xs"
                    variant="outline"
                    disabled={locked || !instanceEditable(phase, basis)}
                    onClick={() => run({ kind: "moveCycle", instance: phase.key, direction })}
                  >
                    Move phase {direction < 0 ? "earlier" : "later"}
                  </Button>
                ))}
                <Button
                  size="xs"
                  variant="outline"
                  colorPalette="red"
                  disabled={locked || !instanceEditable(phase, basis)}
                  onClick={() => open({ kind: "removeCycle", key: phase.key })}
                >
                  Remove phase
                </Button>
              </Flex>
            )}
            <Flex gap="2" wrap="wrap">
              <Button
                size="xs"
                disabled={!canPattern}
                onClick={() => open({ kind: "resizePattern", days: days.length })}
              >
                Change length
              </Button>
              <Button
                size="xs"
                disabled={!canInstance}
                onClick={() => run({ kind: "appendRepeat", instance: cycle.key })}
              >
                + Repeat pattern
              </Button>
              {([-1, 1] as const).map((direction) => (
                <Button
                  key={direction}
                  size="xs"
                  variant="outline"
                  disabled={!canInstance}
                  onClick={() => run({ kind: "moveCycle", instance: cycle.key, direction })}
                >
                  Move cycle {direction < 0 ? "earlier" : "later"}
                </Button>
              ))}
              <Button
                size="xs"
                variant="outline"
                colorPalette="red"
                disabled={!canInstance}
                onClick={() => open({ kind: "removeCycle", key: cycle.key })}
              >
                Remove cycle
              </Button>
            </Flex>
            <Flex gap="2" wrap="wrap" align="center">
              <Heading size="sm">Training tracks</Heading>
              <Button
                size="xs"
                variant="outline"
                disabled={!canPattern}
                onClick={() => open({ kind: "addTrack" })}
              >
                + Add training track
              </Button>
            </Flex>
            {!tracks.length && (
              <Text fontSize="sm" color="fg.muted">
                Add a track to assign training sessions.
              </Text>
            )}
            {tracks.map((t) => {
              const color = colorForTrack(palette, t.name ?? t.key);
              return (
                <Flex
                  key={t.key}
                  align="center"
                  justify="space-between"
                  gap="2"
                  wrap="wrap"
                  borderStartWidth="3px"
                  borderStartColor={{ base: color.accent, _dark: color.darkAccent }}
                  bg={{ base: color.light, _dark: color.dark }}
                  p="2"
                  borderRadius="sm"
                >
                  <Text fontSize="sm" fontWeight="medium">
                    {t.name ?? t.key}
                  </Text>
                  <Flex gap="1">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canPattern}
                      onClick={() => open({ kind: "renameTrack", key: t.key, name: t.name })}
                    >
                      Rename
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canPattern}
                      onClick={() => open({ kind: "removeTrack", key: t.key })}
                    >
                      Remove
                    </Button>
                  </Flex>
                </Flex>
              );
            })}
          </Panel>
        )}
      </Grid>
      {cycle && detail && (
        <Panel gap="3" minW="0">
          <Flex justify="space-between" align="center" wrap="wrap" gap="2">
            <Heading size="md">Microcycle editor</Heading>
            <Flex gap="2" align="center">
              <Button
                size="sm"
                variant={scope === "pattern" ? "solid" : "outline"}
                aria-pressed={scope === "pattern"}
                disabled={!canPattern}
                onClick={() => setScope("pattern")}
              >
                Shared pattern
              </Button>
              <Button
                size="sm"
                variant={scope === "instance" ? "solid" : "outline"}
                aria-pressed={scope === "instance"}
                disabled={!canInstance}
                onClick={() => setScope("instance")}
              >
                This microcycle only
              </Button>
            </Flex>
          </Flex>
          {!canPattern && canInstance && (
            <Notice>
              This pattern contains earlier cycles. Session overrides may target this microcycle,
              but shared day and track settings are locked.
            </Notice>
          )}
          {days.length > 10 && (
            <Flex align="center" gap="2">
              <Button size="xs" disabled={!page} onClick={() => setOffset(page - 10)}>
                Previous days
              </Button>
              <Text fontSize="sm">
                {page + 1}–{page + shown.length} of {days.length}
              </Text>
              <Button
                size="xs"
                disabled={page + shown.length >= days.length}
                onClick={() => setOffset(page + 10)}
              >
                Next days
              </Button>
            </Flex>
          )}
          <Grid
            templateColumns={{ base: "repeat(2,minmax(0,1fr))", md: "repeat(5,minmax(0,1fr))" }}
            gap="2"
          >
            {shown.map((d) => (
              <Box
                key={d.index}
                p="2"
                bg="bg.subtle"
                borderWidth="1px"
                borderRadius="md"
                borderColor={detail.index === d.index ? "teal.500" : "border"}
                minW="0"
              >
                <Button
                  variant="ghost"
                  h="auto"
                  minH="16"
                  p="1"
                  w="full"
                  whiteSpace="normal"
                  justifyContent="start"
                  aria-pressed={detail.index === d.index}
                  onClick={() => {
                    setSelectedDay(d.index);
                    setError("");
                  }}
                >
                  <Stack align="start" gap="0" minW="0">
                    <Text fontSize="xs" color="fg.muted">
                      DAY {d.index} · {date(d.index)}
                    </Text>
                    <Text fontWeight="medium" overflowWrap="anywhere">
                      {d.protectedRest
                        ? "Protected rest"
                        : d.kind === "rest"
                          ? "Rest"
                          : (d.sessions[0]?.prescription.title ??
                            (d.kind === "unplanned" ? "Unplanned" : "Training"))}
                    </Text>
                    <Text fontSize="xs">
                      {d.sessions.length} {d.sessions.length === 1 ? "session" : "sessions"}
                    </Text>
                  </Stack>
                </Button>
                <label>
                  <input
                    aria-label={"Select day " + d.index}
                    type="checkbox"
                    disabled={!canInstance}
                    checked={multi.includes(d.index)}
                    onChange={(e) =>
                      setMulti((s) =>
                        e.target.checked ? [...s, d.index] : s.filter((n) => n !== d.index),
                      )
                    }
                  />{" "}
                  <Text as="span" fontSize="xs">
                    Select
                  </Text>
                </label>
              </Box>
            ))}
          </Grid>
          {multi.length > 0 && (
            <Panel gap="2">
              <Flex gap="2" wrap="wrap" align="center">
                <Text fontWeight="medium" fontSize="sm">
                  {multi.length} selected · {scopeLabel}
                </Text>
                <Button size="xs" variant="outline" onClick={() => setMulti([])}>
                  Clear selection
                </Button>
                <Button
                  size="xs"
                  disabled={!canInstance || !detail.sessions.length || multi.includes(detail.index)}
                  onClick={() =>
                    run({
                      kind: "copyDays",
                      instance: cycle.key,
                      from: detail.index,
                      to: multi,
                      scope,
                    })
                  }
                >
                  Copy Day {detail.index} sessions to selected
                </Button>
                <Button
                  size="xs"
                  disabled={!canPattern || scope !== "pattern"}
                  onClick={() =>
                    run({
                      kind: "dayKind",
                      instance: cycle.key,
                      days: multi,
                      dayKind: "rest",
                      protectedRest: true,
                    })
                  }
                >
                  Set protected rest
                </Button>
                <Button
                  size="xs"
                  colorPalette="red"
                  variant="outline"
                  disabled={!canInstance}
                  onClick={() => open({ kind: "clearDays" })}
                >
                  Clear sessions
                </Button>
              </Flex>
              <Text fontSize="xs" color="fg.muted">
                Copy appends independent session assignments; it does not overwrite existing
                sessions.
              </Text>
            </Panel>
          )}
          <Panel gap="3">
            <Flex align="center" justify="space-between" gap="2" wrap="wrap">
              <Heading size="sm">
                Day {detail.index} · {date(detail.index)}
              </Heading>
              <Button
                size="sm"
                colorPalette="teal"
                disabled={!canInstance || detail.kind === "rest" || !tracks.length}
                onClick={() =>
                  setSession({ track: tracks[0]?.key ?? "", snapshot: blankPrescription() })
                }
              >
                + Add session
              </Button>
            </Flex>
            <Flex align="center" gap="2" wrap="wrap">
              {(["training", "mixed", "rest"] as const).map((dayKind) => (
                <Button
                  key={dayKind}
                  size="xs"
                  variant={detail.kind === dayKind ? "solid" : "outline"}
                  disabled={!canPattern || scope !== "pattern"}
                  onClick={() =>
                    run({
                      kind: "dayKind",
                      instance: cycle.key,
                      days: [detail.index],
                      dayKind,
                      protectedRest: false,
                    })
                  }
                >
                  {dayKind === "rest" ? "Rest" : dayKind === "mixed" ? "Mixed" : "Training"}
                </Button>
              ))}
              <Button
                size="xs"
                variant={detail.protectedRest ? "solid" : "outline"}
                disabled={!canPattern || scope !== "pattern"}
                onClick={() =>
                  run({
                    kind: "dayKind",
                    instance: cycle.key,
                    days: [detail.index],
                    dayKind: "rest",
                    protectedRest: !detail.protectedRest,
                  })
                }
              >
                {detail.protectedRest ? "Unprotect rest" : "Protect rest"}
              </Button>
            </Flex>
            {!detail.sessions.length && (
              <Text fontSize="sm" color="fg.muted">
                No sessions on this day.
              </Text>
            )}
            {detail.sessions.map((s) => {
              const color = colorForTrack(palette, s.track);
              return (
                <Box
                  key={s.key}
                  borderStartWidth="3px"
                  borderStartColor={{ base: color.accent, _dark: color.darkAccent }}
                  bg={{ base: color.light, _dark: color.dark }}
                  p="3"
                  borderRadius="md"
                >
                  <Flex align="start" justify="space-between" gap="2" wrap="wrap">
                    <Stack gap="0">
                      <Text fontWeight="semibold">{s.prescription.title}</Text>
                      <Text fontSize="xs">
                        {s.track} · {s.prescription.components?.length ?? 0} components
                        {s.prescription.plannedDurationMin != null
                          ? " · " + s.prescription.plannedDurationMin + " min"
                          : ""}
                      </Text>
                    </Stack>
                    <Flex gap="1" wrap="wrap">
                      <Button
                        size="xs"
                        disabled={!canInstance}
                        onClick={() =>
                          setSession({
                            key: s.key,
                            track: s.trackKey ?? "",
                            snapshot: s.prescription,
                          })
                        }
                      >
                        Edit session
                      </Button>
                      <Button
                        size="xs"
                        disabled={!canInstance}
                        onClick={() => open({ kind: "assignSession", key: s.key })}
                      >
                        Change track
                      </Button>
                      <Button
                        size="xs"
                        disabled={!canInstance}
                        onClick={() => open({ kind: "moveSession", key: s.key })}
                      >
                        Move
                      </Button>
                      <Button
                        size="xs"
                        colorPalette="red"
                        variant="outline"
                        disabled={!canInstance}
                        onClick={() => open({ kind: "removeSession", key: s.key })}
                      >
                        Remove
                      </Button>
                    </Flex>
                  </Flex>
                </Box>
              );
            })}
          </Panel>
        </Panel>
      )}
      {!modal && error && <Notice role="alert">{error}</Notice>}
      {message && (
        <Text role="status" color="fg.muted" fontSize="sm">
          {message}
        </Text>
      )}
      {modal && (
        <Dialog.Root
          open
          onOpenChange={(e) => {
            if (!e.open) close();
          }}
        >
          <Portal>
            <Dialog.Backdrop />
            <Dialog.Positioner>
              <Dialog.Content>
                <Dialog.Header>
                  <Dialog.Title>{title[modal.kind]}</Dialog.Title>
                </Dialog.Header>
                <Dialog.Body>
                  <Stack gap="3">
                    {[
                      "appendMacro",
                      "renameMacro",
                      "appendPhase",
                      "renamePhase",
                      "addTrack",
                      "renameTrack",
                    ].includes(modal.kind) && (
                      <FormField>
                        {modal.kind.includes("Track")
                          ? "Track name"
                          : modal.kind.includes("Macro")
                            ? "Macrocycle name"
                            : "Mesocycle name"}
                        <Input
                          value={name}
                          maxLength={100}
                          onChange={(e) => setName(e.target.value)}
                        />
                      </FormField>
                    )}
                    {modal.kind === "appendMacro" && (
                      <FormField>
                        First mesocycle name
                        <Input
                          value={phaseName}
                          maxLength={100}
                          onChange={(e) => setPhaseName(e.target.value)}
                        />
                      </FormField>
                    )}
                    {modal.kind === "appendPhase" && macros.length > 0 && (
                      <FormField>
                        Containing macrocycle
                        <NativeSelect.Root>
                          <NativeSelect.Field
                            value={destination}
                            onChange={(e) => setDestination(e.target.value)}
                          >
                            <option value="">Standalone mesocycle</option>
                            {macros.map((m) => (
                              <option key={m.key} value={m.key}>
                                {instanceName(model, m)}
                              </option>
                            ))}
                          </NativeSelect.Field>
                          <NativeSelect.Indicator />
                        </NativeSelect.Root>
                      </FormField>
                    )}
                    {["appendMacro", "appendPhase", "resizePattern", "appendIndependent"].includes(
                      modal.kind,
                    ) && (
                      <FormField>
                        Microcycle length (days)
                        <Input
                          type="number"
                          min={1}
                          max={3650}
                          value={length}
                          onChange={(e) => {
                            setLength(e.target.value);
                            if (
                              !startingPatterns(Number(e.target.value)).some((p) => p.id === preset)
                            )
                              setPreset("empty");
                          }}
                        />
                      </FormField>
                    )}
                    {["appendMacro", "appendPhase", "appendIndependent"].includes(modal.kind) && (
                      <FormField>
                        Starting pattern
                        <NativeSelect.Root>
                          <NativeSelect.Field
                            value={preset}
                            onChange={(e) => setPreset(e.target.value as StartingPatternId)}
                          >
                            {startingPatterns(Number(length)).map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.label}
                              </option>
                            ))}
                          </NativeSelect.Field>
                          <NativeSelect.Indicator />
                        </NativeSelect.Root>
                      </FormField>
                    )}
                    {["appendPhase", "appendMacro"].includes(modal.kind) && (
                      <FormField>
                        Number of repeats
                        <Input
                          type="number"
                          min={1}
                          max={520}
                          value={repeat}
                          onChange={(e) => setRepeat(e.target.value)}
                        />
                      </FormField>
                    )}
                    {modal.kind === "moveSession" && (
                      <FormField>
                        Destination day
                        <NativeSelect.Root>
                          <NativeSelect.Field
                            value={destination}
                            onChange={(e) => setDestination(e.target.value)}
                          >
                            <option value="">Choose day</option>
                            {days
                              .filter((d) => d.index !== detail?.index && d.kind !== "rest")
                              .map((d) => (
                                <option key={d.index} value={d.index}>
                                  Day {d.index} · {date(d.index)}
                                </option>
                              ))}
                          </NativeSelect.Field>
                          <NativeSelect.Indicator />
                        </NativeSelect.Root>
                      </FormField>
                    )}
                    {modal.kind === "assignSession" && (
                      <FormField>
                        Training track
                        <NativeSelect.Root>
                          <NativeSelect.Field
                            value={destination}
                            onChange={(e) => setDestination(e.target.value)}
                          >
                            <option value="">Choose track</option>
                            {tracks.map((t) => (
                              <option key={t.key} value={t.key}>
                                {t.name ?? t.key}
                              </option>
                            ))}
                          </NativeSelect.Field>
                          <NativeSelect.Indicator />
                        </NativeSelect.Root>
                      </FormField>
                    )}
                    {["moveSession", "assignSession", "removeSession", "clearDays"].includes(
                      modal.kind,
                    ) && <Text fontSize="sm">Applies to: {scopeLabel}.</Text>}
                    {destructive && (
                      <Notice>
                        This removes the selected source assignments or empty structure from the
                        working copy, not from the current plan. Protected or referenced content
                        cannot be silently removed.
                      </Notice>
                    )}
                    {error && <Notice role="alert">{error}</Notice>}
                  </Stack>
                </Dialog.Body>
                <Dialog.Footer>
                  <Button variant="outline" onClick={close}>
                    Cancel
                  </Button>
                  <Button
                    colorPalette={destructive ? "red" : "teal"}
                    onClick={() => {
                      const e = modalEdit();
                      if (e && run(e)) close();
                    }}
                  >
                    Apply to working copy
                  </Button>
                </Dialog.Footer>
              </Dialog.Content>
            </Dialog.Positioner>
          </Portal>
        </Dialog.Root>
      )}
      {session && cycle && detail && (
        <StructuralSessionDrawer
          programId={model.programKey}
          initial={session.snapshot}
          selectedTrack={session.track}
          tracks={tracks}
          scope={scope}
          canPattern={canPattern}
          canInstance={canInstance && (!session.key || !!session.track)}
          editing={!!session.key}
          onClose={() => setSession(undefined)}
          onApply={(snapshot, track, editScope) => {
            apply(
              session.key
                ? {
                    kind: "editSession",
                    instance: cycle.key,
                    day: detail.index,
                    assignment: session.key,
                    snapshot,
                    scope: editScope,
                  }
                : {
                    kind: "addSession",
                    instance: cycle.key,
                    day: detail.index,
                    track,
                    snapshot,
                    scope: editScope,
                  },
            );
            setSession(undefined);
          }}
        />
      )}
    </Stack>
  );
};
