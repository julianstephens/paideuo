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
  Table,
  Text,
  Textarea,
} from "@chakra-ui/react";
import { useState } from "react";
import { FormField, Notice, Panel } from "../../components/ui";
import { canonicalTrackColor, trackColorMap } from "./phaseTrackColors";
import { StructuralProgramMatrix } from "./StructuralProgramMatrix";
import { PlanningTrackDialog } from "./PlanningTrackDialog";
import { DayPlanningDialog } from "./DayPlanningDialog";
import { SessionPlacementDialog } from "./SessionPlacementDialog";
import {
  dayPolicy,
  defaultTrackPriority,
  sessionPlacement,
  placementIssues,
  clockMinutes,
  clockText,
} from "./programPlanningModel";
import { pinForSession, sameRef, type SessionVersion } from "./sessionReuseModel";
import { GoalBindings } from "../annual-plan/GoalBindings";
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
  trackDisplayName,
  type SourcePrescription,
  type PlanningVersionRef,
  type StructuralModel,
} from "./structuralWorkspaceModel";

type Props = {
  model: StructuralModel;
  basis: EditBasis;
  locked: boolean;
  initialCycle?: string | null;
  initialDay?: string | null;
  initialPhase?: boolean;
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
    | "clearDays"
    | "daySettings"
    | "cycleSettings"
    | "macroSettings";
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
  initialPhase,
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
  const [view, setView] = useState<"program" | "phase" | "microcycle" | "day">(
    initialDay ? "day" : initialPhase ? "phase" : initialCycle ? "microcycle" : "program",
  );
  const [structureScope, setStructureScope] = useState<EditScope>("pattern");
  const [objective, setObjective] = useState("");
  const [pending, setPending] = useState<{ model: StructuralModel; title: string }>();
  const [selectedDay, setSelectedDay] = useState(Number(initialDay) || 1);
  const [multi, setMulti] = useState<number[]>([]);
  const [scopeWanted, setScope] = useState<EditScope>("pattern");
  const [offset, setOffset] = useState(0);
  const [modal, setModal] = useState<Modal>();
  const [trackDialog, setTrackDialog] = useState<{
    instance?: string;
    local?: string;
    programKey?: string;
  }>();
  const [dayDialog, setDayDialog] = useState(false);
  const [placementDialog, setPlacementDialog] = useState<{ day: number; assignment: string }>();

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
  const canStructure = canPattern || (canInstance && !basis.published);
  const scope = canPattern ? scopeWanted : "instance";
  const tracks = model.tracks.filter((t) => t.scopeCycleKey === cycle?.cycleKey);
  const palette = trackColorMap(model.tracks.map((t) => trackDisplayName(model, t.key)));
  const days = cycle ? sourceDays(model, cycle) : [];
  const detail = days.find((d) => d.index === selectedDay) ?? days[0];
  const page = Math.max(0, Math.min(offset, Math.floor((days.length - 1) / 10) * 10));
  const shown = days.slice(page, page + 10);
  const pickCycle = (key: string, targetDay = 1) => {
    setSelected(key);
    setSelectedDay(targetDay);
    setMulti([]);
    setOffset(Math.floor((targetDay - 1) / 10) * 10);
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
    if (value.kind === "addTrack" || value.kind === "renameTrack") {
      setTrackDialog({ instance: cycle?.key, local: value.key });
      return;
    }
    if (value.kind === "daySettings") {
      setDayDialog(true);
      return;
    }
    if (value.kind === "moveSession" && canPattern && detail && value.key) {
      setPlacementDialog({ day: detail.index, assignment: value.key });
      return;
    }
    setModal(value);
    setName(value.name ?? "");
    const phaseDef = model.cycles.find((c) => c.key === phase?.cycleKey);
    setObjective(typeof phaseDef?.objectives?.[1] === "string" ? phaseDef.objectives[1] : "");
    setPending(undefined);
    setStructureScope(canPattern && basis.published ? "pattern" : scope);
    setPhaseName("");
    setLength(String(value.days ?? 7));
    setRepeat("1");
    setPreset("empty");
    setDestination(value.kind === "appendPhase" ? (macro?.key ?? "") : "");
    setError("");
  };
  const close = () => {
    setModal(undefined);
    setPending(undefined);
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
                : destination || instance,
          name,
          ...(modal.kind === "renamePhase" ? { objective } : {}),
        };
      case "renameTrack":
        return { kind: modal.kind, instance, track: modal.key!, name };
      case "resizePattern":
        return {
          kind: modal.kind,
          instance,
          days: Number(length),
          scope: structureScope,
          ...(name.trim() ? { name } : {}),
        };
      case "daySettings":
      case "cycleSettings":
      case "macroSettings":
        return;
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
          preserveReuse: true,
        };
      case "assignSession":
        return {
          kind: modal.kind,
          instance,
          day,
          assignment: modal.key!,
          track: destination,
          scope,
          preserveReuse: true,
        };
      case "removeSession":
        return {
          kind: modal.kind,
          instance,
          day,
          assignment: modal.key!,
          scope,
          preserveReuse: true,
        };
      case "removeTrack":
        return { kind: modal.kind, instance, track: modal.key! };
      case "removeCycle":
        return { kind: modal.kind, instance: modal.key! };
      case "clearDays":
        return { kind: modal.kind, instance, days: multi, scope, preserveReuse: true };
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
    renamePhase: "Edit mesocycle",
    resizePattern: "Microcycle settings",
    daySettings: "Relative day settings",
    cycleSettings: "Cycle settings",
    macroSettings: "Macrocycle settings",
    appendIndependent: "Add independent microcycle",
    addTrack: "Add training track",
    renameTrack: "Edit training track",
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
  const repeats = cycles.filter((i) => i.cycleKey === cycle?.cycleKey);
  const phaseCycles = cycles.filter((i) => i.parentKey === phase?.key);
  const dayLabel = (d: (typeof days)[number]) =>
    d.protectedRest
      ? "Protected rest"
      : d.kind === "rest"
        ? "Rest"
        : d.kind === "mixed"
          ? "Mixed"
          : d.kind === "unplanned"
            ? "Unplanned"
            : dayPolicy(model, cycle?.cycleKey ?? "", d.index)?.flexibility === "movable"
              ? "Flexible"
              : "Train";
  const durationLabel = (p: SourcePrescription) =>
    p.plannedDurationMin == null
      ? p.plannedDurationMax == null
        ? ""
        : "Up to " + p.plannedDurationMax + " min"
      : p.plannedDurationMin +
        (p.plannedDurationMax != null && p.plannedDurationMax !== p.plannedDurationMin
          ? "–" + p.plannedDurationMax
          : "") +
        " min";
  const openCycle = (key: string, day?: number) => {
    pickCycle(key, day);
    setView("microcycle");
  };
  const editDay = (index: number) => {
    setSelectedDay(index);
    setError("");
    setView("day");
  };
  const addSession = (index: number, track: string) => {
    setSelectedDay(index);
    setSession({
      track,
      snapshot: {
        ...blankPrescription(),
        optional: defaultTrackPriority(model, track) === "optional",
      },
    });
  };
  const editSession = (index: number, s: (typeof days)[number]["sessions"][number]) => {
    setSelectedDay(index);
    setSession({ key: s.key, track: s.trackKey ?? "", snapshot: s.prescription });
  };
  const sessionEdit = (
    snapshot: SourcePrescription,
    track: string,
    editScope: EditScope,
    reuse?: PlanningVersionRef | null,
  ) => {
    if (locked || !cycle || !detail || !session) throw Error("This working copy is locked.");
    const command: StructuralEdit = session.key
      ? {
          kind: "editSession",
          instance: cycle.key,
          day: detail.index,
          assignment: session.key,
          snapshot,
          scope: editScope,
          reuse,
        }
      : {
          kind: "addSession",
          instance: cycle.key,
          day: detail.index,
          track,
          snapshot,
          scope: editScope,
          reuse,
        };
    return editStructuralModel(model, basis, command);
  };
  const policy = cycle && detail ? dayPolicy(model, cycle.cycleKey, detail.index) : undefined;
  const currentIssues =
    cycle && detail ? placementIssues(model, basis, cycle.cycleKey, detail.index) : [];
  const orderedSessions = detail
    ? [...detail.sessions].sort(
        (a, b) =>
          clockMinutes(
            sessionPlacement(model, cycle!.cycleKey, detail.index, a.key)?.startLocalTime ??
              "24:00",
          ) -
          clockMinutes(
            sessionPlacement(model, cycle!.cycleKey, detail.index, b.key)?.startLocalTime ??
              "24:00",
          ),
      )
    : [];
  const reserved =
    detail?.sessions.reduce(
      (n, s) =>
        n + (sessionPlacement(model, cycle!.cycleKey, detail.index, s.key)?.durationMinutes ?? 0),
      0,
    ) ?? 0;
  const nextRest =
    cycle && detail ? days.find((d) => d.index > detail.index && d.protectedRest) : undefined;
  const phaseDef = model.cycles.find((c) => c.key === phase?.cycleKey);
  const phaseObjective =
    typeof phaseDef?.objectives?.[1] === "string" ? phaseDef.objectives[1] : undefined;
  const sessionCount = (i: (typeof cycles)[number]) =>
    sourceDays(model, i).reduce((n, d) => n + d.sessions.length, 0);
  return (
    <Stack gap="4" minW="0">
      <Flex
        gap="2"
        wrap="wrap"
        borderBottomWidth="1px"
        pb="2"
        align="center"
        as="nav"
        aria-label="Draft editor views"
      >
        <Button
          variant={view === "program" || view === "phase" ? "solid" : "ghost"}
          colorPalette="teal"
          size="sm"
          onClick={() => setView("program")}
        >
          Program
        </Button>
        <Button
          variant={view === "microcycle" || view === "day" ? "solid" : "ghost"}
          colorPalette="teal"
          size="sm"
          disabled={!cycle}
          onClick={() => setView("microcycle")}
        >
          Microcycle
        </Button>
        {phase && view !== "program" && (
          <Button variant="ghost" size="sm" onClick={() => setView("phase")}>
            {instanceName(model, phase)}
          </Button>
        )}
        {view === "day" && detail && (
          <Text fontSize="sm" color="fg.muted">
            / Day {detail.index}
          </Text>
        )}
      </Flex>
      {view === "program" && (
        <GoalBindings model={model} basis={basis} locked={locked} onChange={onChange} />
      )}
      {view === "phase" && phase && (
        <GoalBindings
          key={phase.cycleKey}
          model={model}
          cycleKey={phase.cycleKey}
          basis={basis}
          locked={locked}
          onChange={onChange}
        />
      )}
      {view === "microcycle" && cycle && (
        <GoalBindings
          key={cycle.cycleKey}
          model={model}
          cycleKey={cycle.cycleKey}
          basis={basis}
          locked={locked}
          onChange={onChange}
        />
      )}
      {view === "program" && (
        <>
          <Flex gap="2" wrap="wrap" align="center" justify="space-between">
            <Heading size="md">Program timeline</Heading>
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
              {macro && (
                <Button size="sm" variant="outline" onClick={() => open({ kind: "macroSettings" })}>
                  Macrocycle settings
                </Button>
              )}
            </Flex>
          </Flex>
          {!cycles.length ? (
            <Notice>Add a mesocycle to start planning.</Notice>
          ) : (
            <StructuralProgramMatrix
              model={model}
              basis={basis}
              locked={locked}
              activeCycle={cycle?.key}
              onCycle={openCycle}
              onPhase={(key) => {
                const next = cycles.find((c) => c.parentKey === key);
                if (next) pickCycle(next.key);
                setView("phase");
              }}
              onAddTrack={() => open({ kind: "addTrack" })}
              onTrack={(key, track) => {
                pickCycle(key);
                setTrackDialog({ instance: key, local: track });
              }}
              onProgramTrack={(key) => setTrackDialog({ instance: cycle?.key, programKey: key })}
              onChange={(next) => {
                onChange(next);
                setMessage("Bulk changes applied to working copy.");
              }}
            />
          )}
        </>
      )}
      {view === "phase" && phase && (
        <>
          <Flex justify="space-between" align="center" gap="2" wrap="wrap">
            <Stack gap="0">
              <Heading size="lg">{instanceName(model, phase)}</Heading>
              <Text fontSize="sm" color="fg.muted">
                {caption(phase)} · {phase.endRelativeDayExclusive - phase.startRelativeDay} days ·{" "}
                {phaseCycles.length} microcycles
              </Text>
            </Stack>
            <Flex gap="2" wrap="wrap">
              <Button
                size="sm"
                variant="outline"
                disabled={locked || !patternEditable(model, phase.cycleKey, basis)}
                onClick={() => open({ kind: "renamePhase", name: instanceName(model, phase) })}
              >
                Edit phase
              </Button>
              <Button size="sm" colorPalette="teal" onClick={() => setView("program")}>
                Open program matrix
              </Button>
            </Flex>
          </Flex>
          <Grid
            templateColumns={{ base: "minmax(0,1fr)", lg: "minmax(0,3fr) minmax(0,1fr)" }}
            gap="3"
          >
            <Stack minW="0">
              <Panel gap="2">
                <Heading size="sm">Training emphasis</Heading>
                <Text fontSize="sm">{phaseObjective || "No training objective set."}</Text>
                <Flex gap="2" wrap="wrap">
                  {[
                    ...new Set(
                      model.tracks
                        .filter((t) => phaseCycles.some((c) => c.cycleKey === t.scopeCycleKey))
                        .map((t) => t.name ?? t.key),
                    ),
                  ].map((t) => (
                    <Badge key={t} colorPalette="teal">
                      {t}
                    </Badge>
                  ))}
                </Flex>
                <Button
                  size="xs"
                  variant="ghost"
                  alignSelf="end"
                  disabled={locked || !patternEditable(model, phase.cycleKey, basis)}
                  onClick={() => open({ kind: "renamePhase", name: instanceName(model, phase) })}
                >
                  Edit objectives ›
                </Button>
              </Panel>
              <Panel gap="3" minW="0">
                <Heading size="md">Microcycles</Heading>
                <Text fontSize="sm" color="fg.muted">
                  Select a cycle to place sessions or modify the pattern.
                </Text>
                <Box overflowX="auto" tabIndex={0} role="region" aria-label="Phase microcycles">
                  <Table.Root size="sm" minW="550px">
                    <Table.Header>
                      <Table.Row>
                        {["Cycle", "Dates", "Length", "Pattern", "Sessions", ""].map((t) => (
                          <Table.ColumnHeader key={t}>{t}</Table.ColumnHeader>
                        ))}
                      </Table.Row>
                    </Table.Header>
                    <Table.Body>
                      {phaseCycles.map((i) => (
                        <Table.Row key={i.key}>
                          <Table.Cell>Cycle {cycles.indexOf(i) + 1}</Table.Cell>
                          <Table.Cell>{caption(i)}</Table.Cell>
                          <Table.Cell>
                            {i.endRelativeDayExclusive - i.startRelativeDay} days
                          </Table.Cell>
                          <Table.Cell>
                            {cycles.filter((c) => c.cycleKey === i.cycleKey).length > 1
                              ? "Shared pattern"
                              : "Independent pattern"}
                          </Table.Cell>
                          <Table.Cell>{sessionCount(i)}</Table.Cell>
                          <Table.Cell>
                            <Button size="xs" variant="outline" onClick={() => openCycle(i.key)}>
                              Open ›
                            </Button>
                          </Table.Cell>
                        </Table.Row>
                      ))}
                    </Table.Body>
                  </Table.Root>
                </Box>
                <Flex gap="2" wrap="wrap">
                  <Button
                    size="sm"
                    disabled={locked || !instanceEditable(phase, basis)}
                    onClick={() => open({ kind: "appendIndependent" })}
                  >
                    + Add microcycle
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setView("microcycle")}>
                    Manage shared patterns ›
                  </Button>
                </Flex>
              </Panel>
            </Stack>
            <Panel gap="3">
              <Heading size="sm">Phase assignments</Heading>
              {[
                ...new Set(
                  phaseCycles.flatMap((c) =>
                    sourceDays(model, c).flatMap((d) => d.sessions.map((s) => s.track)),
                  ),
                ),
              ].map((t) => (
                <Box key={t} bg="bg.subtle" p="2" borderRadius="md">
                  <Text fontWeight="medium">{t}</Text>
                  <Text fontSize="sm" color="fg.muted">
                    {
                      phaseCycles
                        .flatMap((c) => sourceDays(model, c).flatMap((d) => d.sessions))
                        .filter((s) => s.track === t).length
                    }{" "}
                    assignments
                  </Text>
                </Box>
              ))}
              <Text fontSize="sm" color="fg.muted">
                {phaseCycles.reduce(
                  (n, c) => n + sourceDays(model, c).filter((d) => d.protectedRest).length,
                  0,
                )}{" "}
                protected rest days
              </Text>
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
            </Panel>
          </Grid>
        </>
      )}
      {cycle && detail && (view === "microcycle" || view === "day") && (
        <>
          <Flex justify="space-between" align="center" wrap="wrap" gap="2">
            <Stack gap="0">
              <Heading size="md">
                {view === "day"
                  ? "Day " + detail.index + " · " + date(detail.index)
                  : (phase ? instanceName(model, phase) + " · " : "") +
                    "Cycle " +
                    (cycles.indexOf(cycle) + 1)}
              </Heading>
              <Text fontSize="sm" color="fg.muted">
                {view === "day"
                  ? "Relative day " + detail.index + " of " + days.length + " · " + dayLabel(detail)
                  : caption(cycle) +
                    " · " +
                    days.length +
                    " days · " +
                    (repeats.length > 1
                      ? "Shared pattern across " + repeats.length + " cycles"
                      : "Independent pattern")}
              </Text>
            </Stack>
            <Flex gap="2" wrap="wrap">
              {view === "microcycle" ? (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => open({ kind: "cycleSettings" })}
                  >
                    Cycle settings
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={cycles.indexOf(cycle) === 0}
                    onClick={() => openCycle(cycles[cycles.indexOf(cycle) - 1].key)}
                  >
                    ‹ Previous
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={cycles.indexOf(cycle) === cycles.length - 1}
                    onClick={() => openCycle(cycles[cycles.indexOf(cycle) + 1].key)}
                  >
                    Next cycle ›
                  </Button>
                </>
              ) : (
                <>
                  <Button size="sm" variant="outline" onClick={() => setView("microcycle")}>
                    Back to cycle
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={detail.index === 1}
                    onClick={() => editDay(detail.index - 1)}
                  >
                    ‹ Day {detail.index - 1}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={detail.index === days.length}
                    onClick={() => editDay(detail.index + 1)}
                  >
                    Day {detail.index + 1} ›
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canStructure}
                    onClick={() => open({ kind: "daySettings" })}
                  >
                    Day settings
                  </Button>
                </>
              )}
            </Flex>
          </Flex>
          <Flex gap="2" wrap="wrap" align="center">
            <Button
              size="sm"
              variant={scope === "pattern" ? "solid" : "outline"}
              disabled={!canPattern}
              aria-pressed={scope === "pattern"}
              onClick={() => setScope("pattern")}
            >
              Shared pattern
            </Button>
            <Button
              size="sm"
              variant={scope === "instance" ? "solid" : "outline"}
              disabled={!canInstance}
              aria-pressed={scope === "instance"}
              onClick={() => setScope("instance")}
            >
              This microcycle only
            </Button>
            <Text fontSize="sm" color="fg.muted">
              {scope === "pattern"
                ? "Editing shared pattern · " + repeats.length + " repeats"
                : "Editing only this microcycle"}
            </Text>
          </Flex>
          {!canPattern && canInstance && (
            <Notice>
              This pattern contains earlier cycles. Session overrides may target this microcycle,
              but shared day and track settings are locked.
            </Notice>
          )}
          {view === "microcycle" && (
            <>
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
              <Box
                overflowX="auto"
                role="region"
                aria-label="Draft microcycle matrix"
                tabIndex={0}
                minW="0"
                borderWidth="1px"
                borderRadius="md"
              >
                <Table.Root size="sm" minW={160 + shown.length * 126 + "px"} tableLayout="fixed">
                  <Table.Header>
                    <Table.Row>
                      <Table.ColumnHeader w="160px">Training track</Table.ColumnHeader>
                      {shown.map((d) => (
                        <Table.ColumnHeader key={d.index} p="1">
                          <Button
                            size="sm"
                            variant="outline"
                            h="auto"
                            p="2"
                            w="full"
                            aria-pressed={d.index === detail.index}
                            borderColor={d.index === detail.index ? "focusRing" : "border"}
                            onClick={() => {
                              setSelectedDay(d.index);
                              setError("");
                            }}
                          >
                            <Stack gap="0">
                              <Text>Day {d.index} ▾</Text>
                              <Text fontSize="2xs" color="fg.muted">
                                {date(d.index)}
                              </Text>
                              <Text
                                fontSize="2xs"
                                color={d.protectedRest ? "fg.warning" : "fg.muted"}
                              >
                                {dayLabel(d)}
                              </Text>
                            </Stack>
                          </Button>
                          <label>
                            <input
                              type="checkbox"
                              aria-label={"Select day " + d.index}
                              disabled={!canInstance}
                              checked={multi.includes(d.index)}
                              onChange={(e) =>
                                setMulti((s) =>
                                  e.target.checked
                                    ? [...s, d.index]
                                    : s.filter((n) => n !== d.index),
                                )
                              }
                            />{" "}
                            <Text as="span" fontSize="2xs">
                              Select
                            </Text>
                          </label>
                        </Table.ColumnHeader>
                      ))}
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {[
                      ...tracks,
                      ...(days.some((d) => d.sessions.some((s) => !s.trackKey))
                        ? [{ key: "", name: "Unassigned" }]
                        : []),
                    ].map((t) => {
                      const color = canonicalTrackColor(
                        model,
                        palette,
                        t.key,
                        trackDisplayName(model, t.key),
                      );
                      return (
                        <Table.Row key={t.key} data-track-color={color.id}>
                          <Table.Cell p="2">
                            <Stack align="start" gap="1">
                              <Button
                                size="sm"
                                variant="ghost"
                                whiteSpace="normal"
                                h="auto"
                                justifyContent="start"
                                px="0"
                                disabled={!canPattern || !t.key}
                                onClick={() =>
                                  open({ kind: "renameTrack", key: t.key, name: t.name })
                                }
                              >
                                {trackDisplayName(model, t.key)}
                              </Button>
                              {t.key && (
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  colorPalette="teal"
                                  disabled={!canInstance || detail.kind === "rest"}
                                  onClick={() => addSession(detail.index, t.key)}
                                >
                                  + Add session
                                </Button>
                              )}
                            </Stack>
                          </Table.Cell>
                          {shown.map((d) => {
                            const ss = d.sessions.filter((s) => (s.trackKey ?? "") === t.key);
                            return (
                              <Table.Cell
                                p="1"
                                key={d.index}
                                bg={d.kind === "rest" ? "bg.rest" : "bg.emptyCell"}
                              >
                                <Stack gap="1">
                                  {ss.map((s) => (
                                    <Button
                                      key={s.key}
                                      h="auto"
                                      minH="14"
                                      p="2"
                                      w="full"
                                      whiteSpace="normal"
                                      justifyContent="start"
                                      textAlign="start"
                                      bg={{ base: color.light, _dark: color.dark }}
                                      color="fg.onTrack"
                                      variant="ghost"
                                      disabled={!canInstance}
                                      onClick={() => editSession(d.index, s)}
                                      aria-label={
                                        "Edit session " + s.prescription.title + ", Day " + d.index
                                      }
                                    >
                                      <Stack gap="1" align="start" minW="0">
                                        <Text fontSize="xs" overflowWrap="anywhere">
                                          {s.prescription.title}
                                        </Text>
                                        <Text fontSize="2xs" fontWeight="normal">
                                          {durationLabel(s.prescription)}
                                        </Text>
                                      </Stack>
                                    </Button>
                                  ))}
                                  {d.kind === "rest" ? (
                                    <Text textAlign="center" fontSize="xs" color="fg.muted">
                                      Rest
                                    </Text>
                                  ) : (
                                    t.key && (
                                      <Button
                                        h="auto"
                                        minH="12"
                                        size="xs"
                                        variant="outline"
                                        disabled={!canInstance}
                                        onClick={() => addSession(d.index, t.key)}
                                        aria-label={
                                          "Add session to " +
                                          trackDisplayName(model, t.key) +
                                          ", Day " +
                                          d.index
                                        }
                                      >
                                        + Add
                                      </Button>
                                    )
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
                <Button
                  m="2"
                  size="sm"
                  colorPalette="teal"
                  variant="ghost"
                  disabled={!canPattern}
                  onClick={() => open({ kind: "addTrack" })}
                >
                  + Add training track
                </Button>
              </Box>
              <Flex gap="2" wrap="wrap" justify="space-between" align="center">
                <Text fontSize="sm" color="fg.muted">
                  Open a day planner to inspect its full plan; select a session cell to edit its
                  prescription.
                </Text>
                <Flex gap="2" wrap="wrap">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!canStructure}
                    onClick={() => open({ kind: "daySettings" })}
                  >
                    Day {detail.index} settings
                  </Button>
                  <Button colorPalette="teal" size="sm" onClick={() => editDay(detail.index)}>
                    Open Day {detail.index} planner
                  </Button>
                </Flex>
              </Flex>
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
                      disabled={
                        !canInstance || !detail.sessions.length || multi.includes(detail.index)
                      }
                      onClick={() =>
                        run({
                          kind: "copyDays",
                          preserveReuse: true,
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
                    Copy appends independent assignments; it does not overwrite existing sessions.
                  </Text>
                </Panel>
              )}
            </>
          )}
          {view === "day" && (
            <Grid
              gap="3"
              templateColumns={{ base: "minmax(0,1fr)", lg: "minmax(0,3fr) minmax(0,1fr)" }}
            >
              <Panel gap="3">
                <Flex justify="space-between" align="center" wrap="wrap">
                  <Heading size="md">Sessions</Heading>
                  <Button
                    size="sm"
                    colorPalette="teal"
                    disabled={!canInstance || detail.kind === "rest" || !tracks.length}
                    onClick={() => addSession(detail.index, tracks[0]?.key ?? "")}
                  >
                    + Add session
                  </Button>
                </Flex>
                {!detail.sessions.length && (
                  <Text fontSize="sm" color="fg.muted">
                    No sessions on this day.
                  </Text>
                )}
                {orderedSessions.map((s) => {
                  const color = canonicalTrackColor(
                    model,
                    palette,
                    s.trackKey ?? "unassigned",
                    s.track,
                  );
                  const placement = sessionPlacement(model, cycle.cycleKey, detail.index, s.key);
                  const window = policy?.windows.find((w) => w.key === placement?.windowKey);
                  return (
                    <Box
                      key={s.key}
                      p="3"
                      borderStartWidth="3px"
                      borderStartColor={{ base: color.accent, _dark: color.darkAccent }}
                      borderRadius="md"
                      bg={{ base: color.light, _dark: color.dark }}
                      color="fg.onTrack"
                    >
                      <Flex gap="2" justify="space-between" align="start" wrap="wrap">
                        <Stack gap="1">
                          <Text fontSize="xs">
                            {placement
                              ? (clockMinutes(placement.startLocalTime) < 720 ? "AM" : "PM") +
                                ((placement.location ?? window?.location)
                                  ? " · " + (placement.location ?? window?.location)
                                  : "")
                              : (s.prescription.trainingPeriod?.toUpperCase() ?? "Any time")}
                          </Text>
                          <Text fontWeight="semibold">{s.prescription.title}</Text>
                          <Text fontSize="xs">
                            {s.track} · {s.prescription.optional ? "Optional" : "Required"} ·{" "}
                            {durationLabel(s.prescription)} ·{" "}
                            {s.prescription.components?.length ?? 0} components
                          </Text>
                          {placement ? (
                            <Text fontSize="sm">
                              {placement.startLocalTime}–
                              {clockText(
                                clockMinutes(placement.startLocalTime) + placement.durationMinutes,
                              )}{" "}
                              ·{" "}
                              {placement.flexibility === "fixed"
                                ? "Fixed placement"
                                : "Flexible placement"}{" "}
                              · order {placement.order}
                            </Text>
                          ) : policy ? (
                            <Text fontSize="sm" color="fg.warning">
                              Placement required
                            </Text>
                          ) : (
                            <Text fontSize="xs">No explicit placement</Text>
                          )}
                        </Stack>
                        <Button
                          size="xs"
                          disabled={!canInstance}
                          onClick={() => editSession(detail.index, s)}
                        >
                          Edit session
                        </Button>
                      </Flex>
                      <Flex gap="1" wrap="wrap" mt="2">
                        <Button
                          size="xs"
                          variant="outline"
                          colorPalette="teal"
                          disabled={!canPattern}
                          onClick={() =>
                            setPlacementDialog({ day: detail.index, assignment: s.key })
                          }
                        >
                          {placement ? "Edit placement" : "Place session"}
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
                          variant="outline"
                          colorPalette="red"
                          disabled={!canInstance}
                          onClick={() => open({ kind: "removeSession", key: s.key })}
                        >
                          Remove
                        </Button>
                      </Flex>
                    </Box>
                  );
                })}
              </Panel>
              <Panel gap="3">
                <Heading size="sm">Daily budget</Heading>
                <Text fontWeight="semibold">
                  {reserved} min reserved
                  {policy?.maxDurationMinutes !== undefined
                    ? " of " + policy.maxDurationMinutes + " min available"
                    : ""}
                </Text>
                <Text fontSize="sm" color="fg.muted">
                  {detail.sessions.reduce(
                    (n, s) => n + (s.prescription.plannedDurationMin ?? 0),
                    0,
                  )}{" "}
                  min minimum prescribed ·{" "}
                  {
                    detail.sessions.filter(
                      (s) => !sessionPlacement(model, cycle.cycleKey, detail.index, s.key),
                    ).length
                  }{" "}
                  untimed
                </Text>
                {detail.sessions.some((s) => s.prescription.plannedDurationMax == null) && (
                  <Text fontSize="xs" color="fg.muted">
                    Some prescriptions have no bounded maximum duration.
                  </Text>
                )}
                <Heading size="sm">Availability</Heading>
                {policy?.windows.length ? (
                  policy.windows.map((w) => (
                    <Text key={w.key} fontSize="sm">
                      {w.startLocalTime}–{w.endLocalTime}
                      {w.location ? " · " + w.location : ""}
                      {w.equipment?.length ? " · " + w.equipment.join(", ") : ""}
                    </Text>
                  ))
                ) : (
                  <Text fontSize="sm" color="fg.muted">
                    No explicit availability windows
                  </Text>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canStructure}
                  onClick={() => setDayDialog(true)}
                >
                  Edit day availability
                </Button>
                <Heading size="sm">Recovery</Heading>
                <Text fontSize="sm">
                  {dayLabel(detail)}
                  {nextRest ? " · Next protected rest: Day " + nextRest.index : ""}
                </Text>
                {policy?.recoveryProtocol && (
                  <Text fontSize="sm">
                    Pinned recovery protocol · v{policy.recoveryProtocol.version}
                  </Text>
                )}
                {currentIssues.length > 0 && (
                  <Stack gap="1">
                    <Heading size="sm">Placement conflicts</Heading>
                    {currentIssues.slice(0, 6).map((i, n) => (
                      <Notice key={n}>
                        {i.date} · {i.message}
                      </Notice>
                    ))}
                    {currentIssues.length > 6 && (
                      <Text fontSize="xs">
                        {currentIssues.length - 6} other issues in this pattern.
                      </Text>
                    )}
                  </Stack>
                )}
                <Heading size="sm">Pattern scope</Heading>
                <Text fontSize="sm" color="fg.muted">
                  {repeats.length} repeats share this day. Session changes can target one cycle or
                  the shared pattern.
                </Text>
              </Panel>
            </Grid>
          )}
        </>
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
                  <Dialog.Title>{pending ? pending.title : title[modal.kind]}</Dialog.Title>
                </Dialog.Header>
                <Dialog.Body>
                  <Stack gap="3">
                    {pending ? (
                      <Notice>
                        Resulting program end:{" "}
                        {civilOffset(
                          basis.startLocalDate,
                          Math.max(
                            1,
                            ...pending.model.instances.map((i) => i.endRelativeDayExclusive),
                          ) - 2,
                        )}
                        . Existing publication and historical results are unchanged.
                      </Notice>
                    ) : (
                      <>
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
                        {modal.kind === "renamePhase" && (
                          <FormField>
                            Training objective
                            <Textarea
                              value={objective}
                              onChange={(e) => setObjective(e.target.value)}
                              maxLength={10000}
                            />
                          </FormField>
                        )}
                        {modal.kind === "resizePattern" && (
                          <>
                            <FormField>
                              Pattern name
                              <Input
                                value={name}
                                maxLength={100}
                                onChange={(e) => setName(e.target.value)}
                              />
                            </FormField>
                            <Notice>
                              Length changes recalculate later dates. Choose whether to edit the
                              shared pattern or separate this cycle.
                            </Notice>
                          </>
                        )}
                        {modal.kind === "resizePattern" && (
                          <FormField>
                            Edit scope
                            <NativeSelect.Root>
                              <NativeSelect.Field
                                value={structureScope}
                                onChange={(e) => setStructureScope(e.target.value as EditScope)}
                              >
                                <option value="pattern" disabled={!canPattern}>
                                  Shared pattern · {repeats.length} repeats
                                </option>
                                <option
                                  value="instance"
                                  disabled={basis.published && repeats.length > 1}
                                >
                                  Only this cycle
                                </option>
                              </NativeSelect.Field>
                              <NativeSelect.Indicator />
                            </NativeSelect.Root>
                          </FormField>
                        )}
                        {modal.kind === "resizePattern" &&
                          structureScope === "instance" &&
                          repeats.length > 1 && (
                            <Notice>
                              This cycle becomes an independent pattern. Other repeats keep their
                              relative days and prescriptions. Linked planning metadata must be
                              edited separately.
                            </Notice>
                          )}
                        {modal.kind === "cycleSettings" && cycle && (
                          <>
                            <Text fontSize="sm">
                              {caption(cycle)} · {days.length} days · {repeats.length} repeats
                            </Text>
                            <Button
                              variant="outline"
                              disabled={!canStructure}
                              onClick={() =>
                                open({
                                  kind: "resizePattern",
                                  days: days.length,
                                  name: instanceName(model, cycle),
                                })
                              }
                            >
                              Edit pattern name and length
                            </Button>
                            <Button
                              variant="outline"
                              disabled={!canInstance}
                              onClick={() => {
                                if (run({ kind: "appendRepeat", instance: cycle.key })) close();
                              }}
                            >
                              + Repeat pattern
                            </Button>
                            {([-1, 1] as const).map((direction) => (
                              <Button
                                key={direction}
                                variant="outline"
                                disabled={!canInstance}
                                onClick={() => {
                                  if (run({ kind: "moveCycle", instance: cycle.key, direction }))
                                    close();
                                }}
                              >
                                Move cycle {direction < 0 ? "earlier" : "later"}
                              </Button>
                            ))}
                            <Button
                              colorPalette="red"
                              variant="outline"
                              disabled={!canInstance}
                              onClick={() => open({ kind: "removeCycle", key: cycle.key })}
                            >
                              Remove cycle
                            </Button>
                          </>
                        )}
                        {modal.kind === "macroSettings" && macro && (
                          <>
                            <Text fontWeight="medium">{instanceName(model, macro)}</Text>
                            <Button
                              variant="outline"
                              disabled={locked || !patternEditable(model, macro.cycleKey, basis)}
                              onClick={() =>
                                open({ kind: "renameMacro", name: instanceName(model, macro) })
                              }
                            >
                              Rename macrocycle
                            </Button>
                            {([-1, 1] as const).map((direction) => (
                              <Button
                                key={direction}
                                variant="outline"
                                disabled={locked || !instanceEditable(macro, basis)}
                                onClick={() => {
                                  if (run({ kind: "moveCycle", instance: macro.key, direction }))
                                    close();
                                }}
                              >
                                Move macrocycle {direction < 0 ? "earlier" : "later"}
                              </Button>
                            ))}
                            <Button
                              colorPalette="red"
                              variant="outline"
                              disabled={locked || !instanceEditable(macro, basis)}
                              onClick={() => open({ kind: "removeCycle", key: macro.key })}
                            >
                              Remove macrocycle
                            </Button>
                          </>
                        )}
                        {[
                          "appendMacro",
                          "appendPhase",
                          "resizePattern",
                          "appendIndependent",
                        ].includes(modal.kind) && (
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
                                  !startingPatterns(Number(e.target.value)).some(
                                    (p) => p.id === preset,
                                  )
                                )
                                  setPreset("empty");
                              }}
                            />
                          </FormField>
                        )}
                        {["appendMacro", "appendPhase", "appendIndependent"].includes(
                          modal.kind,
                        ) && (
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
                                    {trackDisplayName(model, t.key)}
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
                      </>
                    )}
                    {error && <Notice role="alert">{error}</Notice>}
                  </Stack>
                </Dialog.Body>
                <Dialog.Footer>
                  <Button variant="outline" onClick={close}>
                    Cancel
                  </Button>
                  {!["cycleSettings", "macroSettings"].includes(modal.kind) && (
                    <Button
                      colorPalette={destructive ? "red" : "teal"}
                      onClick={() => {
                        if (pending) {
                          onChange(pending.model);
                          setMessage("Change applied to working copy.");
                          close();
                          return;
                        }
                        const e = modalEdit();
                        if (!e) return;
                        if (["resizePattern", "renamePhase"].includes(modal.kind)) {
                          try {
                            setPending({
                              model: editStructuralModel(model, basis, e),
                              title:
                                "Preview " +
                                (modal.kind === "daySettings"
                                  ? "day changes"
                                  : "structural changes"),
                            });
                            setError("");
                          } catch (e) {
                            setError(e instanceof Error ? e.message : "Unable to preview changes.");
                          }
                        } else if (run(e)) close();
                      }}
                    >
                      {pending
                        ? "Apply to draft"
                        : ["resizePattern", "renamePhase"].includes(modal.kind)
                          ? "Preview changes"
                          : "Apply to working copy"}
                    </Button>
                  )}
                </Dialog.Footer>
              </Dialog.Content>
            </Dialog.Positioner>
          </Portal>
        </Dialog.Root>
      )}
      {trackDialog && (
        <PlanningTrackDialog
          model={model}
          basis={basis}
          {...trackDialog}
          onClose={() => setTrackDialog(undefined)}
          onApply={(next) => {
            onChange(next);
            setTrackDialog(undefined);
            setMessage("Training track saved to working copy.");
          }}
        />
      )}
      {dayDialog && cycle && detail && (
        <DayPlanningDialog
          model={model}
          basis={basis}
          cycle={cycle}
          day={detail.index}
          scope={scope}
          canPattern={canPattern}
          onClose={() => setDayDialog(false)}
          onApply={(next) => {
            onChange(next);
            setDayDialog(false);
            setMessage("Day settings applied to working copy.");
          }}
        />
      )}
      {placementDialog && cycle && (
        <SessionPlacementDialog
          model={model}
          basis={basis}
          cycle={cycle}
          day={placementDialog.day}
          assignment={placementDialog.assignment}
          scope={scope}
          onClose={() => setPlacementDialog(undefined)}
          onApply={(next, index) => {
            onChange(next);
            setPlacementDialog(undefined);
            setSelectedDay(index);
            setView("day");
            setMessage("Placement applied to working copy.");
          }}
        />
      )}
      {session && cycle && detail && (
        <StructuralSessionDrawer
          programId={model.programKey}
          initial={session.snapshot}
          usage={(version: SessionVersion) =>
            cycles.filter((c) =>
              sourceDays(model, c).some((d) =>
                d.sessions.some((s) => sameRef(pinForSession(model, c, d.index, s.key), version)),
              ),
            ).length
          }
          pin={session.key ? pinForSession(model, cycle, detail.index, session.key) : undefined}
          onValidate={(snapshot, track, scope, reuse) => {
            sessionEdit(snapshot, track, scope, reuse);
          }}
          selectedTrack={session.track}
          tracks={tracks.map((t) => ({ ...t, name: trackDisplayName(model, t.key) }))}
          scope={scope}
          canPattern={canPattern}
          canInstance={canInstance && (!session.key || !!session.track)}
          editing={!!session.key}
          defaultPriorityForTrack={(key) => defaultTrackPriority(model, key)}
          context={
            (session.track ? trackDisplayName(model, session.track) : "Session") +
            " · Day " +
            detail.index +
            " · " +
            (phase ? instanceName(model, phase) : "Microcycle")
          }
          scopeDates={repeats
            .filter(
              (i) =>
                !session.key ||
                sourceDays(model, i)
                  .find((d) => d.index === detail.index)
                  ?.sessions.some((s) => s.key === session.key),
            )
            .map((i) => ({
              key: i.key,
              date: civilOffset(basis.startLocalDate, i.startRelativeDay + detail.index - 2),
              duration: session.key
                ? (sourceDays(model, i)
                    .find((d) => d.index === detail.index)
                    ?.sessions.find((s) => s.key === session.key)?.prescription
                    .plannedDurationMin ?? null)
                : 0,
            }))}
          selectedCycle={cycle.key}
          onClose={() => setSession(undefined)}
          placementSummary={
            session.key && sessionPlacement(model, cycle.cycleKey, detail.index, session.key)
              ? (() => {
                  const p = sessionPlacement(model, cycle.cycleKey, detail.index, session.key)!;
                  return (
                    p.startLocalTime +
                    "–" +
                    clockText(clockMinutes(p.startLocalTime) + p.durationMinutes) +
                    " · " +
                    p.flexibility
                  );
                })()
              : "No explicit time reserved"
          }
          onOpenPlacement={
            session.key && canPattern
              ? () => {
                  setPlacementDialog({ day: detail.index, assignment: session.key! });
                  setSession(undefined);
                }
              : undefined
          }
          onApply={(snapshot, track, editScope, reuse) => {
            const next = sessionEdit(snapshot, track, editScope, reuse);
            onChange(next);
            setMessage("Change applied to working copy. Save and review to update the plan.");
            setError("");
            if (
              !session.key &&
              canPattern &&
              dayPolicy(next, cycle.cycleKey, detail.index)?.windows.length
            ) {
              const keys = new Set(detail.sessions.map((s) => s.key));
              const added = sourceDays(next, cycle)
                .find((d) => d.index === detail.index)
                ?.sessions.find((s) => !keys.has(s.key));
              if (added) setPlacementDialog({ day: detail.index, assignment: added.key });
            }
            setSession(undefined);
          }}
        />
      )}
    </Stack>
  );
};
