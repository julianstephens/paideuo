import { Box, Button, Flex, Heading, Stack, Table, Text } from "@chakra-ui/react";
import { useState } from "react";
import type { buildProgramMatrix, MatrixColumn } from "./programMatrixModel";
import { matrixWindow } from "./programMatrixModel";

type Matrix = NonNullable<ReturnType<typeof buildProgramMatrix>>;
type Props = {
  matrix: Matrix;
  onOpenCycle: (column: MatrixColumn) => void;
  onAddPhase?: () => void;
  onManageTracks?: () => void;
  phaseOpen: boolean;
  tracksOpen: boolean;
};
const sticky = { position: "sticky", left: 0, zIndex: 1, bg: "bg.panel" } as const;
const label = (key: string) => key === "initial-microcycle" ? "Training pattern" : key.replace(/[-_]/g, " ");

export const ProgramMatrix = ({ matrix, onOpenCycle, onAddPhase, onManageTracks, phaseOpen, tracksOpen }: Props) => {
  const [offset, setOffset] = useState(0);
  const { start, end } = matrixWindow(matrix.columns.length, offset);
  const columns = matrix.columns.slice(start, end);
  const bands = (kind: "macrocycle" | "mesocycle") => {
    const spans: { title: string; count: number; key: string }[] = [];
    for (const c of columns) {
      const instance=kind==="mesocycle"?c.mesocycleInstance:c.macrocycleInstance;
      const key=instance?.key??"unassigned";
      const multiple=matrix.columns.some(other=>other[kind]===c[kind]&&
        (kind==="mesocycle"?other.mesocycleInstance:other.macrocycleInstance)?.key!==instance?.key);
      const title = (c[kind] ?? "Unassigned")+(multiple&&instance?" · "+instance.ordinal:"");
      const last = spans[spans.length - 1];
      if (last?.key === key) last.count++;
      else spans.push({ title, count: 1, key });
    }
    return spans;
  };
  return <Stack gap="3" minW="0">
    <Flex align="start" justify="space-between" wrap="wrap" gap="2">
      <Stack gap="1">
        <Heading as="h4" size="md">Program matrix</Heading>
        <Text color="fg.muted" fontSize="sm">{matrix.columns.length} microcycles · {matrix.daysPerCycle} days each · {matrix.assignedPerCycle} assigned workouts per cycle</Text>
      </Stack>
      <Flex gap="2" wrap="wrap">
        {onAddPhase && <Button size="sm" variant="outline" aria-expanded={phaseOpen} onClick={onAddPhase}>{phaseOpen ? "Hide phase editor" : "Add mesocycle"}</Button>}
        {onManageTracks && <Button size="sm" variant="outline" aria-expanded={tracksOpen} onClick={onManageTracks}>{tracksOpen ? "Hide track editor" : "Manage tracks"}</Button>}
      </Flex>
    </Flex>
    <Flex align="center" justify="space-between" gap="2" wrap="wrap">
      <Text fontSize="sm" color="fg.muted">Cycles {start + 1}–{end} of {matrix.columns.length}</Text>
      <Flex gap="2">
        <Button size="xs" variant="outline" disabled={start === 0} onClick={() => setOffset(Math.max(0, start - 8))}>Previous cycles</Button>
        <Button size="xs" variant="outline" disabled={end === matrix.columns.length} onClick={() => setOffset(end)}>Next cycles</Button>
      </Flex>
    </Flex>
    <Box overflowX="auto" borderWidth="1px" borderRadius="md" maxW="100%" tabIndex={0} aria-label="Scrollable program matrix">
      <Table.Root size="sm" aria-label="Program matrix" style={{ minWidth: columns.length * 112 + 180 }}>
        <Table.Header>
          {(["macrocycle", "mesocycle"] as const).filter(kind => columns.some(c => c[kind])).map(kind =>
            <Table.Row key={kind}>
              <Table.ColumnHeader {...sticky}>{kind === "macrocycle" ? "Macrocycle" : "Mesocycle"}</Table.ColumnHeader>
              {bands(kind).map(b => <Table.ColumnHeader key={b.key} colSpan={b.count} textAlign="center" bg="bg.muted" color="fg">
                {label(b.title)}
              </Table.ColumnHeader>)}
            </Table.Row>)}
          <Table.Row>
            <Table.ColumnHeader {...sticky} minW="180px">Workout / track</Table.ColumnHeader>
            {columns.map(c => <Table.ColumnHeader key={c.key} minW="112px" textAlign="center">
              <Button size="sm" variant="ghost" colorPalette="teal"
                aria-label={"Open microcycle " + c.ordinal + ", " + c.start + " to " + c.end}
                onClick={() => onOpenCycle(c)}>Cycle {c.ordinal}</Button>
              <Text fontSize="xs" color="fg.muted" whiteSpace="nowrap">{c.start.slice(5)} – {c.end.slice(5)}</Text>
              <Text fontSize="xs" color="fg.muted">{matrix.assignedPerCycle} assigned</Text>
            </Table.ColumnHeader>)}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {matrix.groups.length === 0 && <Table.Row><Table.Cell colSpan={columns.length + 1}>
            <Stack gap="2" py="3" align="start">
              <Text>No workouts in this pattern yet.</Text>
              <Button size="sm" colorPalette="teal" onClick={() => onOpenCycle(columns[0])}>Open microcycle</Button>
            </Stack>
          </Table.Cell></Table.Row>}
          {matrix.groups.map(group => <GroupRows key={group.key ?? "unassigned"} group={group}
            columns={columns} onOpenCycle={onOpenCycle} />)}
        </Table.Body>
      </Table.Root>
    </Box>
    <Text fontSize="sm" color="fg.muted">Assignments repeat with the shared microcycle pattern. Counts are saved training intentions, not dated or published sessions.
      {matrix.unassignedPerCycle > 0 && " Unassigned workouts are excluded from totals."}</Text>
  </Stack>;
};

const GroupRows = ({ group, columns, onOpenCycle }: { group: Matrix["groups"][number]; columns: MatrixColumn[];
  onOpenCycle: Props["onOpenCycle"] }) => <>
  <Table.Row>
    <Table.Cell {...sticky} fontWeight="semibold">{group.name}</Table.Cell>
    {columns.map(c => <Table.Cell key={c.key} bg="bg.muted" textAlign="center" fontWeight="medium">
      {group.key === null ? "—" : group.rows.length}
    </Table.Cell>)}
  </Table.Row>
  {group.rows.map(row => <Table.Row key={row.key}>
    <Table.Cell {...sticky} maxW="220px">
      <Text fontWeight="medium" overflowWrap="anywhere">{row.title}</Text>
      <Text color="fg.muted" fontSize="xs">Day {row.dayIndex}</Text>
    </Table.Cell>
    {columns.map(c => <Table.Cell key={c.key} textAlign="center" bg={row.assigned ? "teal.subtle" : undefined}>
      <Button size="xs" variant="ghost" colorPalette={row.assigned ? "teal" : "gray"}
        aria-label={row.title + ", day " + row.dayIndex + ", cycle " + c.ordinal + ", " + (row.assigned ? "1 assignment" : "unassigned")}
        onClick={() => onOpenCycle(c)}>{row.assigned ? "1" : "—"}</Button>
    </Table.Cell>)}
  </Table.Row>)}
</>;
