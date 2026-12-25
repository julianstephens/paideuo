import { Badge, Box, Button, Flex, Heading, Stack, Table, Text } from "@chakra-ui/react";
import { useEffect, useRef, useState } from "react";
import { Notice } from "../../components/ui";
import { timelineDate, timelineWindow } from "./phaseTimelineWindow";
import { colorById, colorForTrack, trackColorMap, phaseBandColor } from "./phaseTrackColors";
import type { PublishedWorkout } from "./v2PublishedPlanModel";

type Assignment = {
  executionId: string;
  contributionIdentity: string;
  trackKey: string;
  trackName: string;
  trainingTrackKey?: string | null;
  trackColor?: string;
  date: string;
};
export type PublishedCycle = {
  key: string;
  phaseKey: string | null;
  phaseName: string | null;
  startLocalDate: string;
  endLocalDate: string;
  days: { date: string; kind: string; protectedRest: boolean }[];
  assignments: Assignment[];
};
export type PublishedWorkspace = {
  kind: "published_program_workspace";
  programId: string;
  anchor: { startLocalDate: string; endLocalDate: string; timezone: string };
  planning?: { trainingTracks?: { key: string; name: string; color?: string }[] };
  cycles: PublishedCycle[];
};
const groupKey = (a: Assignment) =>
  a.trainingTrackKey ? "program:" + a.trainingTrackKey : "legacy:" + a.trackName;
const offsetDate = (date: string, n: number) =>
  new Date(Date.parse(date + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const dateValid = (v: unknown): v is string =>
  typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v + "T00:00:00Z")) &&
  offsetDate(v, 0) === v;
const fail = (): never => {
  throw Error("Published matrix does not match the sealed schedule.");
};
export const inspectPublishedWorkspace = (
  value: PublishedWorkspace,
  programId: string,
  workouts: PublishedWorkout[],
) => {
  if (
    !value ||
    value.kind !== "published_program_workspace" ||
    value.programId !== programId ||
    !dateValid(value.anchor?.startLocalDate) ||
    !dateValid(value.anchor?.endLocalDate) ||
    !value.anchor.timezone ||
    !Array.isArray(value.cycles) ||
    !value.cycles.length
  )
    fail();
  const expected = new Map(
    workouts.flatMap((w) => w.members.map((m) => [m.contributionIdentity, { w, m }] as const)),
  );
  const keys = new Set<string>();
  let prior = "";
  for (const c of value.cycles) {
    if (
      !c.key ||
      keys.has(c.key) ||
      !dateValid(c.startLocalDate) ||
      !dateValid(c.endLocalDate) ||
      c.startLocalDate <= prior ||
      c.startLocalDate < value.anchor.startLocalDate ||
      c.endLocalDate > value.anchor.endLocalDate ||
      !Array.isArray(c.days) ||
      !c.days.length ||
      c.days.length > 365 ||
      !Array.isArray(c.assignments) ||
      c.days.at(-1)?.date !== c.endLocalDate
    )
      fail();
    keys.add(c.key);
    prior = c.endLocalDate;
    c.days.forEach((d, i) => {
      if (
        d.date !== offsetDate(c.startLocalDate, i) ||
        typeof d.protectedRest !== "boolean" ||
        typeof d.kind !== "string"
      )
        fail();
    });
    for (const a of c.assignments) {
      const item = expected.get(a.contributionIdentity);
      if (
        !item ||
        item.w.executionId !== a.executionId ||
        item.w.plannedLocalDate !== a.date ||
        item.w.timezone !== value.anchor.timezone ||
        item.m.trackKey !== a.trackKey ||
        !a.trackName ||
        (a.trainingTrackKey != null &&
          (typeof a.trainingTrackKey !== "string" ||
            !a.trainingTrackKey ||
            !value.planning?.trainingTracks?.some((t) => t.key === a.trainingTrackKey))) ||
        !c.days.some((d) => d.date === a.date)
      )
        fail();
      expected.delete(a.contributionIdentity);
    }
  }
  if (expected.size) fail();
  return value;
};

export const PublishedProgramMatrix = ({
  workspace,
  workouts,
  cycleKey,
  onCycle,
  onPhase,
  onDay,
  mode,
  completed,
  showStatus = true,
}: {
  workspace: PublishedWorkspace;
  workouts: PublishedWorkout[];
  cycleKey?: string;
  onCycle: (key: string) => void;
  onPhase?: (key: string) => void;
  onDay?: (date: string) => void;
  mode: "Program" | "Microcycle";
  completed: Set<string>;
  showStatus?: boolean;
}) => {
  const [offset, setOffset] = useState(0),
    [width, setWidth] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    setWidth(node.clientWidth);
    const observer = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, [mode]);
  const { cycles } = workspace,
    window = timelineWindow(width, cycles.length, offset);
  const index = Math.max(
      0,
      cycles.findIndex((c) => c.key === cycleKey),
    ),
    cycle = cycles[index];
  const visible = cycles.slice(window.start, window.end);
  const phaseIdentity = (item: PublishedCycle) => item.phaseKey ?? item.phaseName ?? "unassigned";
  const phaseOrder = [...new Set(cycles.map(phaseIdentity))];
  // Group only the cycles on this page so a phase crossing a page boundary
  // still gets a correctly sized, independently navigable header.
  const phaseBands: { first: PublishedCycle; count: number }[] = [];
  for (const c of visible) {
    const last = phaseBands.at(-1);
    if (
      last &&
      last.first.phaseKey === c.phaseKey &&
      (c.phaseKey !== null || last.first.phaseName === c.phaseName)
    ) {
      last.count++;
    } else {
      phaseBands.push({ first: c, count: 1 });
    }
  }
  const [dayOffset, setDayOffset] = useState(0);
  const daysWindow = timelineWindow(width, cycle.days.length, dayOffset);
  const days = cycle.days.slice(daysWindow.start, daysWindow.end);
  const byContribution = new Map(
    workouts.flatMap((w) => w.members.map((m) => [m.contributionIdentity, m] as const)),
  );
  const trackGroups = [
    ...new Map(cycles.flatMap((c) => c.assignments.map((a) => [groupKey(a), a] as const))).values(),
  ].map((a) => {
    const track = workspace.planning?.trainingTracks?.find((t) => t.key === a.trainingTrackKey);
    return { ...a, trackName: track?.name ?? a.trackName, trackColor: track?.color };
  });
  const palette = trackColorMap(trackGroups.map((a) => a.trackName));
  const fill = (track: Assignment) => {
    const c = colorById(track.trackColor) ?? colorForTrack(palette, track.trackName);
    return { bg: c.light, _dark: { bg: c.dark } };
  };
  const choose = (key: string) => {
    setDayOffset(0);
    onCycle(key);
  };
  return (
    <Stack gap={{ base: "2", md: "1.5" }} minW="0" ref={ref}>
      <Flex justify="space-between" align="center" gap="2" wrap="wrap">
        <Flex
          gap={{ base: "1", md: "3" }}
          align={{ base: "start", md: "center" }}
          direction={{ base: "column", md: "row" }}
          wrap="wrap"
          minW="0"
        >
          <Heading as="h3" size="md">
            {mode === "Program"
              ? "Program timeline"
              : (cycle.phaseName ? cycle.phaseName + " · " : "") + "Cycle " + (index + 1)}
          </Heading>
          <Text fontSize="sm" color="fg.muted">
            {mode === "Program"
              ? (showStatus ? cycles.length + " microcycles · " : "") +
                "Published assignments · Read-only structure"
              : cycle.startLocalDate +
                " – " +
                cycle.endLocalDate +
                " · " +
                cycle.days.length +
                " days"}
          </Text>
        </Flex>
        {showStatus && mode === "Microcycle" && <Badge colorPalette="gray">Read only</Badge>}
        {mode === "Program" && cycles.length > window.pageSize && (
          <Flex gap="2" align="center" wrap="wrap">
            <Button
              size="xs"
              minH={{ base: "11", md: "6" }}
              h={{ base: "11", md: "6" }}
              variant="outline"
              disabled={!window.start}
              onClick={() => setOffset(Math.max(0, window.start - window.pageSize))}
            >
              Previous cycles
            </Button>
            <Text fontSize="xs">
              Cycles {window.start + 1}–{window.end} of {cycles.length}
            </Text>
            <Button
              size="xs"
              minH={{ base: "11", md: "6" }}
              h={{ base: "11", md: "6" }}
              variant="outline"
              disabled={window.end === cycles.length}
              onClick={() => setOffset(window.end)}
            >
              Next cycles
            </Button>
          </Flex>
        )}
        {mode === "Microcycle" && (
          <Flex gap="2">
            <Button
              size="sm"
              variant="outline"
              disabled={index === 0}
              onClick={() => choose(cycles[index - 1].key)}
            >
              Previous
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={index === cycles.length - 1}
              onClick={() => choose(cycles[index + 1].key)}
            >
              Next cycle
            </Button>
          </Flex>
        )}
      </Flex>
      {mode === "Program" ? (
        <>
          <Box
            borderWidth="1px"
            borderRadius="md"
            minW="0"
            maxH={{ base: "none", lg: "max(24rem, calc(100dvh - 15rem))" }}
            overflow="auto"
            tabIndex={0}
            role="region"
            aria-label="Scrollable program matrix"
          >
            <Table.Root size="sm" tableLayout="fixed" w="full" aria-label="Program matrix">
              <colgroup>
                <col style={{ width: window.labelWidth }} />
              </colgroup>
              {phaseBands.map(({ first, count }) => (
                <colgroup key={first.key} span={count} />
              ))}
              <Table.Header
                position={{ base: "static", lg: "sticky" }}
                top="0"
                zIndex={1}
                bg="bg.panel"
              >
                <Table.Row>
                  <Table.ColumnHeader
                    rowSpan={2}
                    verticalAlign="middle"
                    whiteSpace="normal"
                    p="2"
                    fontSize="xs"
                  >
                    Training sessions
                  </Table.ColumnHeader>
                  {phaseBands.map(({ first: c, count }) => {
                    const color = phaseBandColor(phaseOrder, phaseIdentity(c));
                    const label =
                      c.phaseName?.replace(/[-_]/g, " ") ||
                      (c.phaseKey ? "Mesocycle" : "Microcycles");
                    const bg = { base: color.light, _dark: color.dark };
                    return (
                      <Table.ColumnHeader
                        key={c.key}
                        colSpan={count}
                        scope="colgroup"
                        textAlign="center"
                        px="0.5"
                        py="1"
                        whiteSpace="normal"
                        overflowWrap="anywhere"
                        verticalAlign="middle"
                      >
                        {onPhase && c.phaseKey ? (
                          <Button
                            size="xs"
                            variant="plain"
                            w="full"
                            minW="0"
                            h="auto"
                            minH={{ base: "11", md: "7" }}
                            px="1"
                            py="1"
                            bg={bg}
                            color="fg.onTrack"
                            _hover={{ filter: "brightness(1.13)" }}
                            lineHeight="short"
                            whiteSpace="normal"
                            overflowWrap="anywhere"
                            onClick={() => onPhase(c.phaseKey!)}
                          >
                            {label}
                          </Button>
                        ) : (
                          <Box
                            bg={bg}
                            color="fg.onTrack"
                            borderRadius="sm"
                            px="1"
                            py="1"
                            minH="7"
                            display="grid"
                            placeItems="center"
                          >
                            <Text fontSize="xs" lineHeight="short" overflowWrap="anywhere">
                              {label}
                            </Text>
                          </Box>
                        )}
                      </Table.ColumnHeader>
                    );
                  })}
                </Table.Row>
                <Table.Row>
                  {visible.map((c) => (
                    <Table.ColumnHeader
                      key={c.key}
                      scope="col"
                      textAlign="center"
                      px="0.5"
                      pt="0"
                      pb="1"
                      whiteSpace="normal"
                      overflowWrap="anywhere"
                      verticalAlign="top"
                    >
                      <Button
                        size="xs"
                        variant="plain"
                        bg="bg.inset"
                        color="fg"
                        px="1"
                        py="1"
                        w="full"
                        minW="0"
                        h="auto"
                        minH={{ base: "11", md: "10" }}
                        lineHeight="short"
                        whiteSpace="normal"
                        aria-label={"Cycle " + (cycles.indexOf(c) + 1)}
                        onClick={() => choose(c.key)}
                      >
                        <Stack gap="0" align="center" minW="0">
                          <Text data-cycle-title>Cycle {cycles.indexOf(c) + 1}</Text>
                          <Text
                            data-cycle-date
                            fontSize="xs"
                            fontWeight="normal"
                            color="fg.muted"
                            lineHeight="short"
                            overflowWrap="anywhere"
                          >
                            {timelineDate(c.startLocalDate)} · {c.days.length} days
                          </Text>
                        </Stack>
                      </Button>
                    </Table.ColumnHeader>
                  ))}
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {trackGroups.map((track) => {
                  const titles = [
                    ...new Set(
                      cycles.flatMap((c) =>
                        c.assignments
                          .filter((a) => groupKey(a) === groupKey(track))
                          .map((a) => byContribution.get(a.contributionIdentity)!.title),
                      ),
                    ),
                  ];
                  return (
                    <TrackRows
                      key={groupKey(track)}
                      track={track}
                      titles={titles}
                      cycles={visible}
                      byContribution={byContribution}
                      fill={fill(track)}
                      onCycle={choose}
                    />
                  );
                })}
              </Table.Body>
              <Table.Footer
                position={{ base: "static", lg: "sticky" }}
                bottom="0"
                zIndex={1}
                bg="bg.panel"
              >
                <Table.Row>
                  <Table.Cell
                    as="th"
                    scope="row"
                    fontWeight="semibold"
                    whiteSpace="normal"
                    px="2"
                    py="1.5"
                  >
                    Total assignments
                  </Table.Cell>
                  {visible.map((c) => (
                    <Table.Cell key={c.key} textAlign="center" py="1.5" fontWeight="semibold">
                      {c.assignments.length}
                    </Table.Cell>
                  ))}
                </Table.Row>
              </Table.Footer>
            </Table.Root>
          </Box>
        </>
      ) : (
        <>
          {cycle.days.length > daysWindow.pageSize && (
            <Flex gap="2" align="center" wrap="wrap">
              <Button
                size="xs"
                variant="outline"
                disabled={!daysWindow.start}
                onClick={() => setDayOffset(Math.max(0, daysWindow.start - daysWindow.pageSize))}
              >
                Previous days
              </Button>
              <Text fontSize="xs">
                Days {daysWindow.start + 1}–{daysWindow.end} of {cycle.days.length}
              </Text>
              <Button
                size="xs"
                variant="outline"
                disabled={daysWindow.end === cycle.days.length}
                onClick={() => setDayOffset(daysWindow.end)}
              >
                Next days
              </Button>
            </Flex>
          )}
          <Box borderWidth="1px" borderRadius="md" minW="0">
            <Table.Root
              size="sm"
              tableLayout="fixed"
              w="full"
              aria-label="Published microcycle day grid"
            >
              <colgroup>
                <col style={{ width: daysWindow.labelWidth }} />
                {days.map((d) => (
                  <col key={d.date} />
                ))}
              </colgroup>
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeader>Training track</Table.ColumnHeader>
                  {days.map((d, i) => (
                    <Table.ColumnHeader key={d.date} textAlign="center" p="1" whiteSpace="normal">
                      {onDay ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          h={{ base: "11", md: "7" }}
                          minH={{ base: "11", md: "7" }}
                          onClick={() => onDay(d.date)}
                        >
                          Day {daysWindow.start + i + 1}
                        </Button>
                      ) : (
                        <Text>Day {daysWindow.start + i + 1}</Text>
                      )}
                      <Text fontSize="xs">{timelineDate(d.date)}</Text>
                      <Text fontSize="xs" color="fg.muted">
                        {d.protectedRest
                          ? "Protected rest"
                          : d.kind === "rest"
                            ? "Rest"
                            : d.kind === "training"
                              ? "Training"
                              : d.kind === "mixed"
                                ? "Mixed"
                                : "Unspecified"}
                      </Text>
                    </Table.ColumnHeader>
                  ))}
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {trackGroups.map((track) => (
                  <Table.Row key={groupKey(track)}>
                    <Table.Cell fontWeight="semibold" overflowWrap="anywhere" whiteSpace="normal">
                      {track.trackName}
                    </Table.Cell>
                    {days.map((d) => (
                      <Table.Cell key={d.date} p="1" verticalAlign="top">
                        <Stack gap="1">
                          {cycle.assignments
                            .filter((a) => groupKey(a) === groupKey(track) && a.date === d.date)
                            .map((a) => (
                              <Box
                                key={a.contributionIdentity}
                                {...fill(track)}
                                color="fg.onTrack"
                                p="1.5"
                                borderRadius="md"
                                minH="10"
                              >
                                <Text fontSize="xs" fontWeight="medium" overflowWrap="anywhere">
                                  {byContribution.get(a.contributionIdentity)!.title}
                                </Text>
                                {completed.has(a.executionId) && (
                                  <Text fontSize="xs">Completed</Text>
                                )}
                              </Box>
                            ))}
                          {d.protectedRest && (
                            <Text color="fg.muted" fontSize="xs" textAlign="center">
                              Rest
                            </Text>
                          )}
                        </Stack>
                      </Table.Cell>
                    ))}
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Root>
          </Box>
          {!cycle.assignments.length && <Notice>No published assignments in this cycle.</Notice>}
        </>
      )}
    </Stack>
  );
};
const TrackRows = ({
  track,
  titles,
  cycles,
  byContribution,
  fill,
  onCycle,
}: {
  track: Assignment;
  titles: string[];
  cycles: PublishedCycle[];
  byContribution: Map<string, PublishedWorkout["members"][number]>;
  fill: { bg: string; _dark: { bg: string } };
  onCycle: (key: string) => void;
}) => (
  <>
    <Table.Row>
      <Table.Cell
        colSpan={cycles.length + 1}
        bg="bg.subtle"
        fontWeight="semibold"
        fontSize="xs"
        px="2"
        py="1"
        overflowWrap="anywhere"
        whiteSpace="normal"
      >
        <Flex align="center" gap="2">
          <Box {...fill} borderRadius="sm" boxSize="2" flexShrink="0" />
          {track.trackName}
        </Flex>
      </Table.Cell>
    </Table.Row>
    {titles.map((title) => (
      <Table.Row key={title}>
        <Table.Cell overflowWrap="anywhere" whiteSpace="normal" px="2" py="1">
          {title}
        </Table.Cell>
        {cycles.map((c) => {
          const count = c.assignments.filter(
            (a) =>
              groupKey(a) === groupKey(track) &&
              byContribution.get(a.contributionIdentity)?.title === title,
          ).length;
          return (
            <Table.Cell key={c.key} px="0.5" py="0.5">
              <Button
                size="xs"
                h={{ base: "11", md: "7" }}
                minH={{ base: "11", md: "7" }}
                w="full"
                variant="plain"
                {...(count ? fill : { bg: "bg.emptyCell" })}
                color={count ? "fg.onTrack" : { base: "fg.muted", _dark: "fg.subtle" }}
                aria-label={title + ", " + count + " assignments, open " + c.startLocalDate}
                onClick={() => onCycle(c.key)}
              >
                {count || "–"}
              </Button>
            </Table.Cell>
          );
        })}
      </Table.Row>
    ))}
  </>
);
