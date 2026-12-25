import { Box, Button, Flex, Heading, Stack, Table, Text } from "@chakra-ui/react";
import { useState, type ReactNode } from "react";
import { Link as RouterLink } from "react-router";
import { Notice, Panel } from "../../components/ui";
import { clockMinutes, clockText, dayPolicy, sessionPlacement } from "./programPlanningModel";
import { canonicalTrackColor, trackColorMap } from "./phaseTrackColors";
import {
  instanceDates,
  instanceName,
  sourceDays,
  trackIdentity,
  trackDisplayName,
  type workspacePath,
  type CycleInstance,
  type StructuralAnchor,
  type StructuralModel,
} from "./structuralWorkspaceModel";
export const Action = ({
  to,
  children,
  primary = false,
}: {
  to: string;
  children: ReactNode;
  primary?: boolean;
}) => (
  <Button
    asChild
    size="sm"
    h="auto"
    minH="8"
    whiteSpace="normal"
    overflowWrap="anywhere"
    variant={primary ? "solid" : "outline"}
    colorPalette={primary ? "teal" : "gray"}
  >
    <RouterLink to={to}>{children}</RouterLink>
  </Button>
);
type Selection = Parameters<typeof workspacePath>[1];
export type Path = (selection?: Selection) => string;
export const duration = (cycle: CycleInstance) =>
  cycle.endRelativeDayExclusive - cycle.startRelativeDay;
const count = (model: StructuralModel, cycle: CycleInstance) =>
  sourceDays(model, cycle).reduce((n, d) => n + d.sessions.length, 0);
export const span = (anchor: StructuralAnchor, cycle: CycleInstance) => {
  const { start, end } = instanceDates(anchor, cycle);
  return start + " – " + end;
};
const classification = (d: ReturnType<typeof sourceDays>[number]) =>
  d.protectedRest
    ? "Protected rest"
    : d.kind === "unplanned"
      ? "Unplanned"
      : d.kind === "mixed"
        ? "Mixed"
        : d.kind === "rest"
          ? "Rest"
          : "Training";

export const CycleList = ({
  cycles,
  all,
  model,
  anchor,
  path,
}: {
  cycles: CycleInstance[];
  all: CycleInstance[];
  model: StructuralModel;
  anchor: StructuralAnchor;
  path: Path;
}) => (
  <Stack gap="2">
    {cycles.map((c) => (
      <Flex
        key={c.key}
        gap="3"
        justify="space-between"
        align="center"
        wrap="wrap"
        borderBottomWidth="1px"
        py="2"
      >
        <Stack gap="0">
          <Text fontWeight="medium">Cycle {all.indexOf(c) + 1}</Text>
          <Text fontSize="sm" color="fg.muted">
            {span(anchor, c)} · {duration(c)} days · {count(model, c)} source assignments ·{" "}
            {all.filter((x) => x.cycleKey === c.cycleKey).length > 1
              ? "Shared pattern"
              : "Independent pattern"}
          </Text>
        </Stack>
        <Action to={path({ cycle: c.key })}>Open cycle</Action>
      </Flex>
    ))}
  </Stack>
);

export const SourceMatrix = ({
  model,
  anchor,
  cycles,
  path,
}: {
  model: StructuralModel;
  anchor: StructuralAnchor;
  cycles: CycleInstance[];
  path: Path;
}) => {
  const [offset, setOffset] = useState(0);
  const page = Math.min(offset, Math.max(0, cycles.length - 1));
  const visible = cycles.slice(page, page + 8);
  const data = cycles.map((c) => sourceDays(model, c).flatMap((d) => d.sessions));
  const tracks = [
    ...new Set([
      ...(model.planning?.trainingTracks?.map((t) => t.key) ?? []),
      ...data.flatMap((sessions) => sessions.map((s) => trackIdentity(model, s.trackKey))),
    ]),
  ];
  const name = (key: string) =>
    model.planning?.trainingTracks?.find((t) => t.key === key)?.name ??
    (key === "unassigned" ? "Unassigned" : trackDisplayName(model, key));
  const palette = trackColorMap(tracks.map(name));
  const color = (key: string) => canonicalTrackColor(model, palette, key, name(key));

  return (
    <Stack gap="2" minW="0">
      <Flex gap="2" wrap="wrap" align="center">
        <Heading size="md">Program timeline</Heading>
        <Text fontSize="sm" color="fg.muted">
          Source prescriptions
        </Text>
      </Flex>
      {!cycles.length ? (
        <Notice>No training cycles in this plan.</Notice>
      ) : (
        <>
          {cycles.length > 8 && (
            <Flex gap="2" align="center">
              <Button size="xs" disabled={!page} onClick={() => setOffset(Math.max(0, page - 8))}>
                Previous cycles
              </Button>
              <Text fontSize="sm">
                {page + 1}–{page + visible.length} of {cycles.length}
              </Text>
              <Button
                size="xs"
                disabled={page + visible.length >= cycles.length}
                onClick={() => setOffset(page + 8)}
              >
                Next cycles
              </Button>
            </Flex>
          )}
          <Box
            overflowX="auto"
            tabIndex={0}
            role="region"
            aria-label="Source program matrix"
            borderWidth="1px"
            borderRadius="md"
            bg="bg.panel"
          >
            <Table.Root size="sm" minW="600px">
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeader>Training sessions</Table.ColumnHeader>
                  {visible.map((c) => {
                    const phase = model.instances.find((p) => p.key === c.parentKey);
                    return (
                      <Table.ColumnHeader key={c.key} textAlign="center">
                        {phase && (
                          <Action to={path({ phase: phase.key })}>
                            {instanceName(model, phase)}
                          </Action>
                        )}
                        <Action to={path({ cycle: c.key })}>Cycle {cycles.indexOf(c) + 1}</Action>
                        <Text fontSize="xs">
                          {instanceDates(anchor, c).start} · {duration(c)} days
                        </Text>
                      </Table.ColumnHeader>
                    );
                  })}
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {tracks.flatMap((track) => [
                  <Table.Row key={track}>
                    <Table.Cell
                      colSpan={visible.length + 1}
                      bg="bg.subtle"
                      fontWeight="semibold"
                      fontSize="xs"
                      px="2"
                      py="1"
                    >
                      <Flex gap="2" align="center">
                        <Box
                          boxSize="2"
                          borderRadius="sm"
                          bg={{ base: color(track).accent, _dark: color(track).darkAccent }}
                        />
                        {name(track)}
                      </Flex>
                    </Table.Cell>
                  </Table.Row>,
                  ...[
                    ...new Set(
                      data.flatMap((items) =>
                        items
                          .filter((s) => trackIdentity(model, s.trackKey) === track)
                          .map((s) => s.prescription.title),
                      ),
                    ),
                  ].map((title) => (
                    <Table.Row key={track + ":" + title}>
                      <Table.Cell px="2" py="1">
                        {title}
                      </Table.Cell>
                      {visible.map((c, i) => (
                        <Table.Cell key={c.key} textAlign="center" py="1">
                          {data[page + i].filter(
                            (s) =>
                              trackIdentity(model, s.trackKey) === track &&
                              s.prescription.title === title,
                          ).length || "—"}
                        </Table.Cell>
                      ))}
                    </Table.Row>
                  )),
                ])}
                <Table.Row>
                  <Table.Cell fontWeight="medium">Total assignments</Table.Cell>
                  {visible.map((c, i) => (
                    <Table.Cell key={c.key} textAlign="center">
                      {data[page + i].length}
                    </Table.Cell>
                  ))}
                </Table.Row>
              </Table.Body>
            </Table.Root>
          </Box>
        </>
      )}
    </Stack>
  );
};

export const CycleGrid = ({
  model,
  anchor,
  cycle,
  cycles,
  path,
  day,
  session,
}: {
  model: StructuralModel;
  anchor: StructuralAnchor;
  cycle: CycleInstance;
  cycles: CycleInstance[];
  path: Path;
  day: string | null;
  session: string | null;
}) => {
  const index = cycles.indexOf(cycle);
  const days = sourceDays(model, cycle);
  const [offset, setOffset] = useState(0);
  const page = Math.min(offset, Math.max(0, days.length - 1));
  const visible = days.slice(page, page + 8);
  const tracks = [
    ...new Set([
      ...model.tracks
        .filter((t) => t.scopeCycleKey === cycle.cycleKey)
        .map((t) => trackIdentity(model, t.key)),
      ...days.flatMap((d) => d.sessions.map((s) => trackIdentity(model, s.trackKey))),
    ]),
  ];
  const name = (key: string) =>
    model.planning?.trainingTracks?.find((t) => t.key === key)?.name ??
    (key === "unassigned" ? "Unassigned" : trackDisplayName(model, key));
  const palette = trackColorMap(tracks.map(name));
  const color = (key: string) => canonicalTrackColor(model, palette, key, name(key));

  const selected = days.find((d) => String(d.index) === day);
  const selectedSession = selected?.sessions.find((s) => s.key === session);
  const policy = selected && dayPolicy(model, cycle.cycleKey, selected.index);
  const reserved =
    selected?.sessions.reduce(
      (n, s) =>
        n + (sessionPlacement(model, cycle.cycleKey, selected.index, s.key)?.durationMinutes ?? 0),
      0,
    ) ?? 0;
  return (
    <Panel gap="3" minW="0">
      <Flex justify="space-between" align="center" gap="2" wrap="wrap">
        <Stack gap="1">
          <Heading size="md">Cycle {index + 1}</Heading>
          <Text fontSize="sm" color="fg.muted">
            {span(anchor, cycle)} · {duration(cycle)} days ·{" "}
            {cycles.filter((c) => c.cycleKey === cycle.cycleKey).length} pattern instances
          </Text>
        </Stack>
        <Flex gap="2">
          {index > 0 && <Action to={path({ cycle: cycles[index - 1].key })}>Previous cycle</Action>}
          {index + 1 < cycles.length && (
            <Action to={path({ cycle: cycles[index + 1].key })}>Next cycle</Action>
          )}
        </Flex>
      </Flex>
      {days.length > 8 && (
        <Flex gap="2" align="center">
          <Button size="xs" disabled={!page} onClick={() => setOffset(Math.max(0, page - 8))}>
            Previous days
          </Button>
          <Text fontSize="sm">
            {page + 1}–{page + visible.length} of {days.length}
          </Text>
          <Button
            size="xs"
            disabled={page + visible.length >= days.length}
            onClick={() => setOffset(page + 8)}
          >
            Next days
          </Button>
        </Flex>
      )}
      <Box overflowX="auto" tabIndex={0} role="region" aria-label="Source day matrix">
        <Table.Root size="sm" minW="600px">
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeader>Training track</Table.ColumnHeader>
              {visible.map((d) => (
                <Table.ColumnHeader key={d.index}>
                  <Action to={path({ cycle: cycle.key, day: String(d.index) })}>
                    Day {d.index}
                  </Action>
                  <Text fontSize="xs">{classification(d)}</Text>
                </Table.ColumnHeader>
              ))}
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {tracks.map((track) => (
              <Table.Row key={track}>
                <Table.Cell fontWeight="medium">
                  <Flex gap="2" align="center">
                    <Box
                      boxSize="2"
                      borderRadius="sm"
                      bg={{ base: color(track).accent, _dark: color(track).darkAccent }}
                    />
                    {name(track)}
                  </Flex>
                </Table.Cell>
                {visible.map((d) => (
                  <Table.Cell key={d.index}>
                    <Stack gap="1">
                      {d.sessions
                        .filter((s) => trackIdentity(model, s.trackKey) === track)
                        .map((s) => (
                          <Action
                            key={s.key}
                            to={path({ cycle: cycle.key, day: String(d.index), session: s.key })}
                          >
                            {s.prescription.title}
                          </Action>
                        ))}
                      {d.protectedRest && "Rest"}
                    </Stack>
                  </Table.Cell>
                ))}
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Root>
      </Box>
      {selected && (
        <Panel gap="2">
          <Flex justify="space-between" wrap="wrap" gap="2">
            <Heading size="sm">
              Day {selected.index} · {classification(selected)}
            </Heading>
            <Action to={path({ cycle: cycle.key })}>Close day</Action>
          </Flex>
          {policy && (
            <Panel gap="1">
              <Heading size="sm">Availability and recovery</Heading>
              <Text fontSize="sm">
                {reserved} min reserved
                {policy.maxDurationMinutes !== undefined
                  ? " of " + policy.maxDurationMinutes + " min available"
                  : ""}{" "}
                · {policy.flexibility === "fixed" ? "Fixed day" : "Flexible day"}
              </Text>
              {policy.windows.map((w) => (
                <Text key={w.key} fontSize="sm">
                  {w.startLocalTime}–{w.endLocalTime}
                  {w.location ? " · " + w.location : ""}
                  {w.equipment?.length ? " · " + w.equipment.join(", ") : ""}
                </Text>
              ))}
              {policy.recoveryProtocol && (
                <Text fontSize="sm">
                  Recovery protocol · {policy.recoveryProtocol.key} · v
                  {policy.recoveryProtocol.version}
                </Text>
              )}
            </Panel>
          )}
          {!selected.sessions.length && <Text color="fg.muted">No sessions assigned.</Text>}
          {selected.sessions.map((s) => (
            <Flex key={s.key} align="center" justify="space-between" gap="2" wrap="wrap">
              <Stack gap="0">
                <Text>
                  {s.track} · {s.prescription.title}
                </Text>
                {(() => {
                  const p = sessionPlacement(model, cycle.cycleKey, selected.index, s.key);
                  return p ? (
                    <Text fontSize="xs">
                      {p.startLocalTime}–
                      {clockText(clockMinutes(p.startLocalTime) + p.durationMinutes)} ·{" "}
                      {p.location ?? "No location specified"} · {p.durationMinutes} min
                    </Text>
                  ) : policy ? (
                    <Text fontSize="xs" color="fg.muted">
                      No explicit placement
                    </Text>
                  ) : null;
                })()}
              </Stack>
              <Action to={path({ cycle: cycle.key, day: String(selected.index), session: s.key })}>
                Inspect session
              </Action>
            </Flex>
          ))}
          {selectedSession && (
            <Panel gap="2">
              <Heading size="sm">{selectedSession.prescription.title}</Heading>
              <Text fontSize="sm">
                {selectedSession.prescription.plannedDurationMin ?? "Unspecified"} min ·{" "}
                {selectedSession.prescription.trainingPeriod?.toUpperCase() ?? "No time preference"}
              </Text>
              {selectedSession.prescription.description && (
                <Text>{selectedSession.prescription.description}</Text>
              )}
              {selectedSession.prescription.notes && (
                <Text>{selectedSession.prescription.notes}</Text>
              )}
              {(selectedSession.prescription.components ?? []).map((c, i) => (
                <Text key={i} fontSize="sm">
                  {c.name ?? c.title ?? "Component " + (i + 1)}
                  {c.instructions ? " · " + c.instructions : ""}
                </Text>
              ))}
            </Panel>
          )}
        </Panel>
      )}
    </Panel>
  );
};
