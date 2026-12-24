import type { ReactNode } from "react";
import { ProgramWorkspaceHeader, ProgramWorkspaceTabs } from "./ProgramWorkspaceChrome";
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
} from "@chakra-ui/react";
import { useMutation } from "@tanstack/react-query";
import { ClientResponseError } from "pocketbase";
import { useEffect, useRef, useState } from "react";
import { FormField, Notice } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { colorForTrack, trackColorMap } from "./phaseTrackColors";
import { timelineDate, timelineWindow } from "./phaseTimelineWindow";
import { orderedTracks } from "./phaseTrackOrder";
import { PhaseCalendarReview } from "./PhaseCalendarReview";
import { PhasePatternEditor } from "./PhasePatternEditor";
import type { MatrixClipboard } from "./phaseMatrixClipboard";
import type { PhasePattern } from "./PhasePatternEditor";
import { startingPatterns, type StartingPatternId } from "./phaseStartingPatterns";
import { errorMessage } from "./programs";

export type Phase = {
  key: string;
  index: number;
  name: string;
  microcycleDays: number;
  repeatCount: number;
  durationDays: number;
  startLocalDate: string;
  endLocalDate: string;
  startRelativeDay: number;
  startingPattern?: StartingPatternId;
};
export type PhasePlan = {
  programId: string;
  startLocalDate: string;
  endLocalDate: string | null;
  timezone: string;
  phases: Phase[];
  patterns: Record<string, PhasePattern>;
  revision: number;
  stateHash: string;
};
type Command = {
  name: string;
  microcycleDays: number;
  repeatCount: number;
  startingPattern: StartingPatternId;
};
type Preview = {
  phase: Phase;
  command: Command;
  previewHash: string;
  startingDays?: PhasePattern["days"];
};
const addDays = (date: string, days: number) =>
  new Date(Date.parse(date + "T00:00:00Z") + days * 86400000).toISOString().slice(0, 10);
export const inspectPhasePlan = (value: PhasePlan, programId: string): PhasePlan => {
  if (
    !value ||
    value.programId !== programId ||
    !Array.isArray(value.phases) ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < value.phases.length + 1 ||
    !value.patterns ||
    typeof value.patterns !== "object" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value.startLocalDate) ||
    typeof value.timezone !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.stateHash)
  )
    throw Error("Invalid draft phase plan.");
  let elapsed = 0;
  for (const [i, p] of value.phases.entries()) {
    if (
      p.index !== i + 1 ||
      p.key !== "phase-" + p.index ||
      !p.name ||
      !Number.isSafeInteger(p.microcycleDays) ||
      p.microcycleDays < 1 ||
      !Number.isSafeInteger(p.repeatCount) ||
      p.repeatCount < 1 ||
      p.durationDays !== p.microcycleDays * p.repeatCount ||
      p.startRelativeDay !== elapsed + 1 ||
      p.startLocalDate !== addDays(value.startLocalDate, elapsed) ||
      p.endLocalDate !== addDays(value.startLocalDate, elapsed + p.durationDays - 1)
    )
      throw Error("Invalid saved phase dates.");
    elapsed += p.durationDays;
  }
  if (value.endLocalDate !== (elapsed ? addDays(value.startLocalDate, elapsed - 1) : null))
    throw Error("Invalid program horizon.");
  return value;
};
export const PhaseProgramWorkspace = ({
  plan,
  name,
  objective,
  onConfirmed,
  settings,
}: {
  plan: PhasePlan;
  name: string;
  objective: string;
  onConfirmed: () => Promise<unknown>;
  settings?: ReactNode;
}) => {
  const [opened, setOpened] = useState(false),
    [phaseName, setName] = useState(""),
    [days, setDays] = useState("8"),
    [repeats, setRepeats] = useState("1");
  const [startingPattern, setStartingPattern] = useState<StartingPatternId>("empty");
  const options = startingPatterns(Number(days));
  const chosen = options.find((p) => p.id === startingPattern) ?? options[0];
  const [pending, setPending] = useState<Command & { previewHash: string; operationId: string }>();
  const [uncertain, setUncertain] = useState(false);
  const [offset, setOffset] = useState(0);
  const timelineRef = useRef<HTMLDivElement>(null);
  const [timelineWidth, setTimelineWidth] = useState(0);
  const [clipboard, setClipboard] = useState<MatrixClipboard>();
  const [calendar, setCalendar] = useState(false);
  const [selected, setSelected] = useState<{ key: string; ordinal: number }>();
  const base = "/api/paideuo/programs/" + encodeURIComponent(plan.programId) + "/v2/mesocycles";
  const start = plan.endLocalDate ? addDays(plan.endLocalDate, 1) : plan.startLocalDate;
  const duration = Number(days) * Number(repeats);
  const total = plan.phases.reduce((sum, p) => sum + p.durationDays, 0);
  const count = plan.phases.reduce((sum, p) => sum + p.repeatCount, 0);
  const valid =
    !!phaseName.trim() &&
    phaseName.trim().length <= 100 &&
    Number.isSafeInteger(Number(days)) &&
    Number(days) >= 1 &&
    Number(days) <= 365 &&
    Number.isSafeInteger(Number(repeats)) &&
    Number(repeats) >= 1 &&
    count + Number(repeats) <= 520 &&
    total + duration <= 3650;
  const end = valid ? addDays(start, duration - 1) : null;
  const save = useMutation({
    retry: false,
    mutationFn: async () => {
      let request = pending;
      if (!request) {
        const command: Command = {
          name: phaseName.trim(),
          microcycleDays: Number(days),
          repeatCount: Number(repeats),
          startingPattern: chosen.id,
        };
        const preview = await apiRequest<Preview>(base + "/preview", "POST", command);
        const expectedDays = chosen.days.map((kind, i) => ({
          dayIndex: i + 1,
          kind,
          protectedRest: false,
          workouts: [],
        }));
        if (
          preview.command.startingPattern !== command.startingPattern ||
          (preview.phase.startingPattern !== undefined &&
            preview.phase.startingPattern !== command.startingPattern) ||
          (chosen.id !== "empty" &&
            (!Array.isArray(preview.startingDays) ||
              preview.startingDays.length !== expectedDays.length ||
              preview.startingDays.some(
                (d, i) =>
                  d.dayIndex !== expectedDays[i].dayIndex ||
                  d.kind !== expectedDays[i].kind ||
                  d.protectedRest !== false ||
                  !Array.isArray(d.workouts) ||
                  d.workouts.length !== 0,
              ))) ||
          preview.phase.startLocalDate !== start ||
          preview.phase.endLocalDate !== end ||
          preview.phase.name !== command.name ||
          preview.phase.microcycleDays !== command.microcycleDays ||
          preview.phase.repeatCount !== command.repeatCount ||
          !/^[a-f0-9]{64}$/.test(preview.previewHash)
        )
          throw Error("The draft changed. Reload the timeline before adding the phase.");
        request = {
          ...command,
          previewHash: preview.previewHash,
          operationId: "phase-append:" + crypto.randomUUID(),
        };
        setPending(request);
      }
      const result = inspectPhasePlan(
        await apiRequest<PhasePlan>(base + "/confirm", "POST", request),
        plan.programId,
      );
      if (
        !result.phases.some(
          (p) =>
            p.index === plan.phases.length + 1 &&
            p.name === request.name &&
            p.startLocalDate === start &&
            p.endLocalDate === end &&
            (p.startingPattern ?? "empty") === request.startingPattern,
        )
      )
        throw Error("Saved phase does not match the preview.");
      return result;
    },
    onSuccess: async () => {
      await onConfirmed();
      setPending(undefined);
      setUncertain(false);
      setOpened(false);
      setName("");
      setStartingPattern("empty");
    },
    onError: (e) => {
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
  const locked = save.isPending || uncertain;
  const columns = plan.phases.flatMap((p) =>
    Array.from({ length: p.repeatCount }, (_, i) => ({
      phase: p,
      ordinal: i + 1,
      start: addDays(p.startLocalDate, i * p.microcycleDays),
    })),
  );
  useEffect(() => {
    const element = timelineRef.current;
    if (!element) return;
    const measure = () => setTimelineWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [selected, calendar, columns.length]);
  const window = timelineWindow(timelineWidth, columns.length, offset);
  const visible = columns.slice(window.start, window.end);
  const bands = visible.reduce<{ phase: Phase; count: number }[]>((a, c) => {
    const last = a.at(-1);
    if (last?.phase.key === c.phase.key) last.count++;
    else a.push({ phase: c.phase, count: 1 });
    return a;
  }, []);
  const close = () => {
    if (!locked) {
      setOpened(false);
      setPending(undefined);
      save.reset();
    }
  };
  const selectedPhase = plan.phases.find((p) => p.key === selected?.key);
  const groups = [
    ...new Set(
      plan.phases.flatMap((p) =>
        (plan.patterns[p.key] ? orderedTracks(plan.patterns[p.key]) : []).map((t) => t.name),
      ),
    ),
  ];
  const palette = trackColorMap(groups);
  const phasePalette = trackColorMap(["Climbing", "Strength", "Conditioning"]);
  const sessions = (p: Phase, trackName: string, ordinal?: number) => {
    const pattern = plan.patterns[p.key];
    const assigned =
      pattern?.tracks
        .filter((t) => t.name === trackName)
        .flatMap((t) =>
          t.workoutKeys.filter(
            (k) =>
              ordinal == null ||
              (t.repeatAssignments?.find((r) => r.workoutKey === k)?.ordinals.includes(ordinal) ??
                true),
          ),
        ) ?? [];
    return pattern?.days.flatMap((d) => d.workouts.filter((w) => assigned.includes(w.key))) ?? [];
  };
  const titles = (group: string) => [
    ...new Set(plan.phases.flatMap((p) => sessions(p, group).map((w) => w.title))),
  ];
  const totals = (p: Phase, ordinal: number) =>
    groups.reduce((n, g) => n + sessions(p, g, ordinal).length, 0);
  return (
    <Stack gap="4" minW="0">
      <ProgramWorkspaceHeader
        name={name}
        status="Draft"
        objective={objective}
        settings={settings}
        dates={
          plan.startLocalDate +
          (plan.endLocalDate ? " – " + plan.endLocalDate : " · End date not set") +
          " · " +
          plan.timezone
        }
      />
      <ProgramWorkspaceTabs
        view={calendar ? "Calendar" : selected ? "Microcycle" : "Program"}
        microcycleDisabled={!plan.phases.length}
        onChange={(view) => {
          setCalendar(view === "Calendar");
          if (view === "Program") setSelected(undefined);
          if (view === "Microcycle")
            setSelected(selected ?? { key: plan.phases[0].key, ordinal: 1 });
        }}
      />
      {calendar ? (
        <PhaseCalendarReview
          plan={plan}
          onRefreshDraft={onConfirmed}
          onBack={() => {
            setCalendar(false);
            setSelected(undefined);
          }}
        />
      ) : selectedPhase && selected ? (
        <PhasePatternEditor
          key={selectedPhase.key + "-" + selected.ordinal + "-" + plan.revision}
          plan={plan}
          phase={selectedPhase}
          ordinal={selected.ordinal}
          clipboard={clipboard}
          onCopy={setClipboard}
          onConfirmed={onConfirmed}
          onBack={() => setSelected(undefined)}
        />
      ) : (
        <>
          <Flex align="center" justify="space-between" gap="3" wrap="wrap">
            <Stack gap="1" minW="0">
              <Heading size="md">Program timeline</Heading>
              <Text fontSize="sm" color="fg.muted">
                Select a cycle to place sessions. Counts show assignments.
              </Text>
            </Stack>
            <Button variant="outline" onClick={() => setOpened(true)}>
              + Add mesocycle
            </Button>
          </Flex>
          {!columns.length ? (
            <Stack borderWidth="1px" borderRadius="md" p="5" align="start">
              <Heading size="sm">No training phases yet</Heading>
              <Text color="fg.muted">
                Add a mesocycle to define the first repeating training pattern.
              </Text>
              <Button colorPalette="teal" onClick={() => setOpened(true)}>
                Add first mesocycle
              </Button>
            </Stack>
          ) : (
            <>
              <Flex justify="space-between" align="center" wrap="wrap" gap="2">
                <Text fontSize="xs" color="fg.muted">
                  {columns.length} {columns.length === 1 ? "microcycle" : "microcycles"} ·{" "}
                  {plan.phases.length} {plan.phases.length === 1 ? "mesocycle" : "mesocycles"}
                </Text>
                {columns.length > window.pageSize && (
                  <Flex gap="2" align="center" wrap="wrap">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!window.start}
                      onClick={() => setOffset(Math.max(0, window.start - window.pageSize))}
                    >
                      Previous cycles
                    </Button>
                    <Text fontSize="xs" color="fg.muted" aria-live="polite">
                      Cycles {window.start + 1}–{window.end} of {columns.length}
                    </Text>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={window.end >= columns.length}
                      onClick={() => setOffset(window.end)}
                    >
                      Next cycles
                    </Button>
                  </Flex>
                )}
              </Flex>
              <Box ref={timelineRef} w="full" minW="0" data-program-timeline>
                <Box
                  borderWidth="1px"
                  borderRadius="md"
                  w="full"
                  minW="0"
                  maxH="max(18rem, 65dvh)"
                  overflow="auto"
                  tabIndex={0}
                  role="region"
                  aria-label="Scrollable program matrix"
                >
                  <Table.Root size="sm" aria-label="Program matrix" tableLayout="fixed" w="full">
                    <colgroup>
                      <col style={{ width: window.labelWidth }} />
                      {visible.map((c) => (
                        <col key={c.phase.key + "-" + c.ordinal} />
                      ))}
                    </colgroup>
                    <Table.Header position="sticky" top="0" zIndex={1} bg="bg.panel">
                      <Table.Row>
                        <Table.ColumnHeader
                          rowSpan={2}
                          px="3"
                          py="2"
                          fontSize="xs"
                          verticalAlign="top"
                          whiteSpace="normal"
                        >
                          Training sessions
                        </Table.ColumnHeader>
                        {bands.map((b) => {
                          const color = colorForTrack(
                            phasePalette,
                            ["Climbing", "Strength", "Conditioning"][(b.phase.index - 1) % 3],
                          );
                          return (
                            <Table.ColumnHeader
                              key={b.phase.key}
                              colSpan={b.count}
                              px="1"
                              py="1"
                              textAlign="center"
                            >
                              <Box
                                bg={color.light}
                                _dark={{ bg: color.dark }}
                                color="fg.onTrack"
                                fontSize="xs"
                                fontWeight="semibold"
                                borderRadius="md"
                                px="1"
                                py="2"
                                whiteSpace="normal"
                                overflowWrap="anywhere"
                                lineClamp={2}
                                title={b.phase.name}
                              >
                                {b.phase.name}
                              </Box>
                            </Table.ColumnHeader>
                          );
                        })}
                      </Table.Row>
                      <Table.Row>
                        {visible.map((c, i) => (
                          <Table.ColumnHeader
                            key={c.phase.key + "-" + c.ordinal}
                            textAlign="center"
                            px="1"
                            py="1"
                          >
                            <Stack
                              bg="bg.muted"
                              borderRadius="md"
                              align="center"
                              justify="center"
                              h="16"
                              gap="1"
                              minW="0"
                            >
                              <Button
                                size="xs"
                                variant="ghost"
                                h="auto"
                                minH="6"
                                px="1"
                                w="full"
                                fontWeight="semibold"
                                color="fg"
                                onClick={() =>
                                  setSelected({ key: c.phase.key, ordinal: c.ordinal })
                                }
                              >
                                Cycle {window.start + i + 1}
                              </Button>
                              <Text
                                fontSize="xs"
                                color="fg.muted"
                                lineHeight="short"
                                textAlign="center"
                              >
                                {timelineDate(c.start)}
                                <Text as="span" display="block">
                                  {c.phase.microcycleDays} days
                                </Text>
                              </Text>
                            </Stack>
                          </Table.ColumnHeader>
                        ))}
                      </Table.Row>
                    </Table.Header>
                    <Table.Body>
                      {!groups.length && (
                        <Table.Row>
                          <Table.Cell
                            colSpan={visible.length + 1}
                            fontSize="sm"
                            whiteSpace="normal"
                          >
                            Select a cycle to add training tracks and sessions.
                          </Table.Cell>
                        </Table.Row>
                      )}
                      {groups.map((group) => (
                        <PhaseGroup
                          key={group}
                          name={group}
                          color={colorForTrack(palette, group)}
                          titles={titles(group)}
                          visible={visible}
                          sessions={sessions}
                          onOpen={(key, ordinal) => setSelected({ key, ordinal })}
                        />
                      ))}
                    </Table.Body>
                    <Table.Footer position="sticky" bottom="0" zIndex={1} bg="bg.panel">
                      <Table.Row>
                        <Table.Cell
                          fontSize="xs"
                          fontWeight="semibold"
                          px="3"
                          py="3"
                          whiteSpace="normal"
                        >
                          Total assignments
                        </Table.Cell>
                        {visible.map((c) => (
                          <Table.Cell
                            key={c.phase.key + "-" + c.ordinal}
                            textAlign="center"
                            fontSize="sm"
                            fontWeight="semibold"
                            px="1"
                            py="3"
                          >
                            {totals(c.phase, c.ordinal)}
                          </Table.Cell>
                        ))}
                      </Table.Row>
                    </Table.Footer>
                  </Table.Root>
                </Box>
              </Box>
            </>
          )}
        </>
      )}
      {!calendar && (
        <Flex
          position="sticky"
          bottom="0"
          zIndex={1}
          bg="bg.panel"
          borderTopWidth="1px"
          py="3"
          px="3"
          gap="2"
          align="center"
          justify="space-between"
          wrap="wrap"
        >
          <Text fontSize="sm" color="fg.muted">
            All draft changes saved · Not published
          </Text>
          <Flex gap="2">
            <Button variant="outline" onClick={() => setCalendar(true)}>
              Preview schedule
            </Button>
            <Button colorPalette="teal" disabled title="Changes are already saved by the builder">
              Save draft
            </Button>
          </Flex>
        </Flex>
      )}
      <Dialog.Root
        open={opened}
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
                <Stack gap="1">
                  <Dialog.Title>Add mesocycle</Dialog.Title>
                  <Text color="fg.muted" fontSize="sm">
                    Define the next training phase and its repeated cycles.
                  </Text>
                </Stack>
              </Dialog.Header>
              <Dialog.Body>
                <Stack gap="4">
                  <FormField htmlFor="phase-name">
                    Phase name
                    <Input
                      id="phase-name"
                      value={phaseName}
                      maxLength={100}
                      onChange={(e) => setName(e.target.value)}
                      disabled={locked}
                    />
                  </FormField>
                  <FormField htmlFor="phase-start">
                    Start
                    <Input
                      id="phase-start"
                      readOnly
                      value={
                        plan.phases.length
                          ? "After " + plan.phases.at(-1)?.name + " · " + start
                          : start
                      }
                    />
                  </FormField>
                  <Grid templateColumns={{ base: "1fr", sm: "repeat(2,minmax(0,1fr))" }} gap="3">
                    <FormField htmlFor="phase-days">
                      Microcycle length (days)
                      <Input
                        id="phase-days"
                        type="number"
                        min={1}
                        max={365}
                        value={days}
                        onChange={(e) => {
                          const value = e.target.value;
                          setDays(value);
                          if (
                            !startingPatterns(Number(value)).some((p) => p.id === startingPattern)
                          )
                            setStartingPattern("empty");
                        }}
                        disabled={locked}
                      />
                    </FormField>
                    <FormField htmlFor="phase-repeats">
                      Number of repeats
                      <Input
                        id="phase-repeats"
                        type="number"
                        min={1}
                        max={520}
                        value={repeats}
                        onChange={(e) => setRepeats(e.target.value)}
                        disabled={locked}
                      />
                    </FormField>
                  </Grid>
                  <FormField htmlFor="phase-pattern">
                    Starting pattern
                    <NativeSelect.Root disabled={locked}>
                      <NativeSelect.Field
                        id="phase-pattern"
                        value={chosen.id}
                        onChange={(e) => setStartingPattern(e.target.value as StartingPatternId)}
                      >
                        {options.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </NativeSelect.Field>
                      <NativeSelect.Indicator />
                    </NativeSelect.Root>
                  </FormField>
                  {chosen.days.length > 0 && (
                    <Stack gap="1">
                      <Text fontSize="sm" color="fg.muted">
                        Editable day types only. Sessions are added in the builder.
                      </Text>
                      {chosen.days.length <= 14 && (
                        <Flex gap="1" wrap="wrap">
                          {chosen.days.map((d, i) => (
                            <Badge key={i} colorPalette={d === "training" ? "teal" : "gray"}>
                              {i + 1} {d === "training" ? "Train" : "Rest"}
                            </Badge>
                          ))}
                        </Flex>
                      )}
                    </Stack>
                  )}
                  {end && (
                    <Stack bg="teal.subtle" borderRadius="md" p="3" gap="1">
                      <Text fontWeight="medium">
                        {start} – {end} · {duration} days
                      </Text>
                      <Text fontSize="sm" color="fg.muted">
                        {repeats} × {days}-day microcycles
                      </Text>
                    </Stack>
                  )}
                  {save.isError && (
                    <Notice role="alert">
                      {uncertain
                        ? "The outcome is unknown. Retry unchanged to avoid adding a duplicate phase."
                        : errorMessage(save.error, "Unable to add the mesocycle.")}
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
                  disabled={!valid || save.isPending}
                  loading={save.isPending}
                  onClick={() => save.mutate()}
                >
                  {uncertain ? "Retry phase" : "Add mesocycle"}
                </Button>
              </Dialog.Footer>
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
    </Stack>
  );
};

const PhaseGroup = ({
  name,
  color,
  titles,
  visible,
  sessions,
  onOpen,
}: {
  name: string;
  color: ReturnType<typeof colorForTrack>;
  titles: string[];
  visible: { phase: Phase; ordinal: number }[];
  sessions: (p: Phase, name: string, ordinal?: number) => { title: string }[];
  onOpen: (key: string, ordinal: number) => void;
}) => (
  <>
    <Table.Row>
      <Table.Cell
        bg="bg.subtle"
        fontWeight="semibold"
        fontSize="xs"
        py="1.5"
        px="3"
        colSpan={visible.length + 1}
      >
        <Text overflowWrap="anywhere" whiteSpace="normal">
          {name}
        </Text>
      </Table.Cell>
    </Table.Row>
    {titles.map((title) => (
      <Table.Row key={title}>
        <Table.Cell
          px="3"
          py="1"
          fontSize="sm"
          whiteSpace="normal"
          overflowWrap="anywhere"
          lineHeight="short"
        >
          {title}
        </Table.Cell>
        {visible.map((c) => (
          <Table.Cell key={c.phase.key + "-" + c.ordinal} textAlign="center" px="1" py="1">
            <Button
              size="xs"
              variant="outline"
              h="7"
              w="full"
              minW="0"
              px="1"
              data-track-color={color.id}
              bg={
                sessions(c.phase, name, c.ordinal).some((w) => w.title === title)
                  ? color.light
                  : undefined
              }
              _dark={{
                bg: sessions(c.phase, name, c.ordinal).some((w) => w.title === title)
                  ? color.dark
                  : undefined,
              }}
              color={
                sessions(c.phase, name, c.ordinal).some((w) => w.title === title)
                  ? "fg.onTrack"
                  : "fg"
              }
              onClick={() => onOpen(c.phase.key, c.ordinal)}
            >
              {sessions(c.phase, name, c.ordinal).filter((w) => w.title === title).length || "–"}
            </Button>
          </Table.Cell>
        ))}
      </Table.Row>
    ))}
  </>
);
