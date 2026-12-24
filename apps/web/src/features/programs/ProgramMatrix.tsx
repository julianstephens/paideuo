import { Box, Button, Dialog, Flex, Heading, Portal, Stack, Table, Text } from "@chakra-ui/react";
import { useState } from "react";
import type { ReactNode } from "react";
import type { buildProgramMatrix, MatrixColumn } from "./programMatrixModel";
import { matrixWindow } from "./programMatrixModel";

type Matrix = NonNullable<ReturnType<typeof buildProgramMatrix>>;
type Props = {
  matrix: Matrix;
  onOpenCycle: (column: MatrixColumn, dayIndex?: number) => void;
  onBuildPattern?: () => void;
  phaseEditor?: ReactNode;
  onAddPhase?: () => void;
  onManageTracks?: () => void;
  phaseOpen: boolean;
  tracksOpen: boolean;
  distributionMode?: boolean;
  distributionLocked?: boolean;
  onEditDistribution?: () => void;
  onToggleRepeat?: (key: string, ordinal: number) => void;
  onAssignWorkout?: (key: string) => void;
  onEditTrack?: (key: string) => void;
};
const sticky = { position: "sticky", left: 0, zIndex: 1, bg: "bg.panel" } as const;
const trackTones = ["teal", "purple", "orange", "blue", "pink"] as const;
const label = (key: string) =>
  key === "initial-microcycle" ? "Training pattern" : key.replace(/[-_]/g, " ");

export const ProgramMatrix = ({
  matrix,
  onOpenCycle,
  onAddPhase,
  onManageTracks,
  phaseOpen,
  distributionMode = false,
  distributionLocked = false,
  onEditDistribution,
  onToggleRepeat,
  onBuildPattern,
  phaseEditor,
  onAssignWorkout,
  onEditTrack,
}: Props) => {
  const [offset, setOffset] = useState(0);
  const { start, end } = matrixWindow(matrix.columns.length, offset);
  const columns = matrix.columns.slice(start, end);
  const bands = (kind: "macrocycle" | "mesocycle") => {
    const spans: { title: string; count: number; key: string }[] = [];
    for (const c of columns) {
      const instance = kind === "mesocycle" ? c.mesocycleInstance : c.macrocycleInstance;
      const key = instance?.key ?? "unassigned";
      const multiple = matrix.columns.some(
        (other) =>
          other[kind] === c[kind] &&
          (kind === "mesocycle" ? other.mesocycleInstance : other.macrocycleInstance)?.key !==
            instance?.key,
      );
      const title =
        (c[kind] ?? "Unassigned") + (multiple && instance ? " · " + instance.ordinal : "");
      const last = spans[spans.length - 1];
      if (last?.key === key) last.count++;
      else spans.push({ title, count: 1, key });
    }
    return spans;
  };
  return (
    <Stack gap="3" minW="0">
      <Flex align="start" justify="space-between" wrap="wrap" gap="2">
        <Stack gap="1">
          <Heading as="h4" size="md">
            Program timeline
          </Heading>
          <Text color="fg.muted" fontSize="sm">
            Select a microcycle to place sessions. Counts show assignments, not individual calendar
            dates.
          </Text>
        </Stack>
        <Flex gap="2" wrap="wrap">
          {onAddPhase && (
            <Button size="sm" variant="outline" aria-expanded={phaseOpen} onClick={onAddPhase}>
              + Add mesocycle
            </Button>
          )}
          {onEditDistribution && (
            <Button
              size="sm"
              variant={distributionMode ? "solid" : "outline"}
              colorPalette="teal"
              disabled={distributionLocked}
              aria-pressed={distributionMode}
              onClick={onEditDistribution}
            >
              {distributionMode ? "Done editing distribution" : "Edit distribution"}
            </Button>
          )}
        </Flex>
      </Flex>
      {phaseEditor && (
        <Dialog.Root
          open={phaseOpen}
          onOpenChange={(event) => {
            if (!event.open) onAddPhase?.();
          }}
          size="lg"
          scrollBehavior="inside"
        >
          <Portal>
            <Dialog.Backdrop />
            <Dialog.Positioner>
              <Dialog.Content>
                <Dialog.Header>
                  <Dialog.Title>Add mesocycle</Dialog.Title>
                </Dialog.Header>
                <Dialog.Body>{phaseEditor}</Dialog.Body>
                <Dialog.Footer>
                  <Button variant="outline" onClick={onAddPhase}>
                    Close
                  </Button>
                </Dialog.Footer>
              </Dialog.Content>
            </Dialog.Positioner>
          </Portal>
        </Dialog.Root>
      )}
      {distributionMode && (
        <Text fontSize="sm" color="fg.muted">
          Select a workout cell to include or omit it in that microcycle. Keep at least one repeat
          for each assigned workout.
        </Text>
      )}
      <Flex align="center" justify="space-between" gap="2" wrap="wrap">
        <Text fontSize="sm" color="fg.muted">
          {matrix.columns.length} microcycles ·{" "}
          {matrix.columns.filter((c) => c.mesocycleInstance).length
            ? new Set(matrix.columns.map((c) => c.mesocycleInstance?.key).filter(Boolean)).size
            : 0}{" "}
          mesocycles
        </Text>
        {matrix.columns.length > 8 && (
          <Flex gap="2">
            <Button
              size="xs"
              variant="outline"
              disabled={start === 0}
              onClick={() => setOffset(Math.max(0, start - 8))}
            >
              Previous cycles
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={end === matrix.columns.length}
              onClick={() => setOffset(end)}
            >
              Next cycles
            </Button>
          </Flex>
        )}
      </Flex>
      <Box
        overflowX="auto"
        borderWidth="1px"
        borderRadius="md"
        maxW="100%"
        tabIndex={0}
        aria-label="Scrollable program matrix"
      >
        <Table.Root
          size="sm"
          aria-label="Program matrix"
          tableLayout="fixed"
          w="full"
          style={{ minWidth: columns.length * 100 + 155 }}
        >
          <colgroup>
            <col style={{ width: "clamp(155px, 20%, 240px)" }} />
            {columns.map((c) => (
              <col key={c.key} />
            ))}
          </colgroup>
          <Table.Header>
            {(["macrocycle", "mesocycle"] as const)
              .filter((kind) => columns.some((c) => c[kind]))
              .map((kind) => (
                <Table.Row key={kind}>
                  <Table.ColumnHeader {...sticky}>
                    {kind === "macrocycle" ? "Macrocycle" : ""}
                  </Table.ColumnHeader>
                  {bands(kind).map((b) => (
                    <Table.ColumnHeader
                      key={b.key}
                      colSpan={b.count}
                      textAlign="center"
                      bg="teal.subtle"
                      color="fg.onTrack"
                      whiteSpace="normal"
                      overflowWrap="anywhere"
                    >
                      {label(b.title)}
                    </Table.ColumnHeader>
                  ))}
                </Table.Row>
              ))}
            <Table.Row>
              <Table.ColumnHeader {...sticky}>Training sessions</Table.ColumnHeader>
              {columns.map((c) => (
                <Table.ColumnHeader key={c.key} textAlign="center" px="1">
                  <Button
                    size="xs"
                    variant="ghost"
                    colorPalette="teal"
                    w="full"
                    px="1"
                    aria-label={"Open microcycle " + c.ordinal + ", " + c.start + " to " + c.end}
                    onClick={() => onOpenCycle(c)}
                  >
                    Cycle {c.ordinal}
                  </Button>
                  <Text fontSize="xs" color="fg.muted" whiteSpace="normal">
                    {c.start.slice(5)} · {matrix.daysPerCycle} days
                  </Text>
                </Table.ColumnHeader>
              ))}
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {matrix.groups.length === 0 && (
              <Table.Row>
                <Table.Cell colSpan={columns.length + 1}>
                  <Stack gap="2" py="3" align="start">
                    <Text>
                      No training sessions yet. Open a cycle to build the training pattern.
                    </Text>
                    <Button size="sm" colorPalette="teal" onClick={() => onOpenCycle(columns[0])}>
                      {onBuildPattern ? "Build training pattern" : "Open microcycle"}
                    </Button>
                  </Stack>
                </Table.Cell>
              </Table.Row>
            )}
            {matrix.groups.map((group, index) => (
              <GroupRows
                key={group.key ?? "unassigned"}
                group={group}
                tone={group.key === null ? "gray" : trackTones[index % trackTones.length]}
                columns={columns}
                onOpenCycle={onOpenCycle}
                onToggleRepeat={distributionMode ? onToggleRepeat : undefined}
                locked={distributionLocked}
                onAssignWorkout={onAssignWorkout}
                onEditTrack={onEditTrack}
              />
            ))}
            <Table.Row>
              <Table.Cell {...sticky} fontWeight="semibold">
                Total assignments
              </Table.Cell>
              {columns.map((c) => (
                <Table.Cell key={c.key} fontWeight="semibold" textAlign="center">
                  {matrix.counts[c.ordinal - 1]}
                </Table.Cell>
              ))}
            </Table.Row>
          </Table.Body>
        </Table.Root>
      </Box>
      <Flex justify="space-between" align="center" gap="3" wrap="wrap">
        {onManageTracks && (
          <Button size="sm" colorPalette="teal" variant="ghost" onClick={onManageTracks}>
            + Add training track
          </Button>
        )}
        <Text color="fg.muted" fontSize="sm">
          {matrix.columns.length} microcycles · {matrix.totalAssignments} session assignments
        </Text>
      </Flex>
      {matrix.unassignedPerCycle > 0 && (
        <Text fontSize="xs" color="fg.muted">
          Assign a track to include unassigned workouts in the timeline.
        </Text>
      )}
    </Stack>
  );
};

const GroupRows = ({
  group,
  columns,
  onOpenCycle,
  onToggleRepeat,
  locked,
  onAssignWorkout,
  onEditTrack,
  tone,
}: {
  group: Matrix["groups"][number];
  columns: MatrixColumn[];
  tone: string;
  onOpenCycle: Props["onOpenCycle"];
  onToggleRepeat: Props["onToggleRepeat"];
  locked: boolean;
  onAssignWorkout?: Props["onAssignWorkout"];
  onEditTrack?: Props["onEditTrack"];
}) => (
  <>
    <Table.Row>
      <Table.Cell
        {...sticky}
        fontWeight="semibold"
        bg="bg.muted"
        whiteSpace="normal"
        overflowWrap="anywhere"
      >
        <Flex gap="2" align="center">
          {group.key && onEditTrack ? (
            <Button
              variant="ghost"
              size="sm"
              h="auto"
              whiteSpace="normal"
              overflowWrap="anywhere"
              textAlign="start"
              aria-label={"Edit track " + group.name}
              onClick={() => onEditTrack(group.key!)}
            >
              {group.name} · Edit
            </Button>
          ) : (
            group.name
          )}
        </Flex>
      </Table.Cell>
      {columns.map((c) => (
        <Table.Cell key={c.key} bg="bg.muted" textAlign="center" fontWeight="medium">
          {group.key === null
            ? "—"
            : group.rows.filter((r) => r.ordinals.includes(c.ordinal)).length}
        </Table.Cell>
      ))}
    </Table.Row>
    {group.rows.map((row) => (
      <Table.Row key={row.key}>
        <Table.Cell {...sticky} maxW="220px">
          <Text fontWeight="medium" overflowWrap="anywhere">
            {row.title}
          </Text>
          <Text color="fg.muted" fontSize="xs">
            Day {row.dayIndex}
          </Text>
          {!row.assigned && onAssignWorkout && (
            <Button size="xs" variant="outline" onClick={() => onAssignWorkout(row.key)}>
              Assign track
            </Button>
          )}
        </Table.Cell>
        {columns.map((c) => {
          const included = row.ordinals.includes(c.ordinal),
            editing = !!onToggleRepeat && row.assigned;
          return (
            <Table.Cell key={c.key} textAlign="center" bg={included ? tone + ".subtle" : undefined}>
              <Button
                size="sm"
                width="100%"
                variant={included ? "subtle" : "ghost"}
                colorPalette={included ? tone : "gray"}
                color={included ? "fg.onTrack" : undefined}
                aria-label={
                  row.title +
                  ", day " +
                  row.dayIndex +
                  ", cycle " +
                  c.ordinal +
                  ", " +
                  (row.assigned ? (included ? "1 assignment" : "omitted") : "unassigned")
                }
                aria-pressed={editing ? included : undefined}
                disabled={editing && (locked || (included && row.ordinals.length === 1))}
                onClick={() =>
                  editing ? onToggleRepeat?.(row.key, c.ordinal) : onOpenCycle(c, row.dayIndex)
                }
              >
                {row.assigned ? (included ? "1" : "+") : "—"}
              </Button>
            </Table.Cell>
          );
        })}
      </Table.Row>
    ))}
  </>
);
