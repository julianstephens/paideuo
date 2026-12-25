import {
  Box,
  Button,
  Drawer,
  Flex,
  NativeSelect,
  Portal,
  Stack,
  Table,
  Text,
} from "@chakra-ui/react";
import { useState, type Dispatch, type SetStateAction } from "react";
import { FormField, Notice } from "../../components/ui";
import { canonicalTrackColor, phaseBandColor, trackColorMap } from "./phaseTrackColors";
import { editStructuralModel, instanceEditable, type EditBasis } from "./structuralEditingModel";
import {
  civilOffset,
  instanceName,
  microcycles,
  sourceDays,
  trackIdentity,
  trackDisplayName,
  type StructuralModel,
} from "./structuralWorkspaceModel";

export type MatrixCell = { cycle: string; track: string; title: string };
type Cell = MatrixCell;
const cellKey = (cell: Cell) => JSON.stringify([cell.cycle, cell.track, cell.title]);
type Props = {
  model: StructuralModel;
  basis: EditBasis;
  locked: boolean;
  activeCycle?: string;
  selecting: boolean;
  selected: Cell[];
  setSelected: Dispatch<SetStateAction<Cell[]>>;
  anchor?: Cell;
  setAnchor: Dispatch<SetStateAction<Cell | undefined>>;
  onSelectingChange: (selecting: boolean) => void;
  onCycle: (key: string, day?: number) => void;
  onPhase: (key: string) => void;
  onAddTrack: () => void;
  onTrack: (cycle: string, track: string) => void;
  onProgramTrack: (key: string) => void;
  onChange: (model: StructuralModel) => void;
};
export const StructuralProgramMatrix = ({
  model,
  basis,
  locked,
  activeCycle,
  selecting,
  selected,
  setSelected,
  anchor,
  setAnchor,
  onSelectingChange,
  onCycle,
  onPhase,
  onAddTrack,
  onTrack,
  onProgramTrack,
  onChange,
}: Props) => {
  const cycles = microcycles(model);
  const phaseOrder = [...new Set(cycles.map((c) => c.parentKey ?? "unassigned"))];
  const data = cycles.map((c) =>
    sourceDays(model, c).flatMap((d) => d.sessions.map((s) => ({ ...s, day: d.index }))),
  );
  const trackNames = [
    ...new Set([
      ...(model.planning?.trainingTracks ?? []).map((t) => t.key),
      ...model.tracks.map((t) => trackIdentity(model, t.key)),
      ...data.flatMap((ss) => ss.map((s) => trackIdentity(model, s.trackKey))),
    ]),
  ];
  const name = (key: string) =>
    model.planning?.trainingTracks?.find((t) => t.key === key)?.name ??
    trackDisplayName(model, key === "unassigned" ? undefined : key);
  const palette = trackColorMap(trackNames.map(name));
  const rows = trackNames.flatMap((track) =>
    [
      ...new Set(
        data.flatMap((ss) =>
          ss
            .filter((s) => trackIdentity(model, s.trackKey) === track)
            .map((s) => s.prescription.title),
        ),
      ),
    ].map((title) => ({ track, title })),
  );
  const [bulk, setBulk] = useState(false);
  const [operation, setOperation] = useState("copy");
  const [destination, setDestination] = useState("");
  const [preview, setPreview] = useState<StructuralModel>();
  const [error, setError] = useState("");
  const [offset, setOffset] = useState(0);
  const page = Math.min(offset, Math.max(0, cycles.length - 1));
  const visible = cycles.slice(page, page + 8);
  const sessions = (cell: Cell) =>
    (data[cycles.findIndex((c) => c.key === cell.cycle)] ?? []).filter(
      (s) => trackIdentity(model, s.trackKey) === cell.track && s.prescription.title === cell.title,
    );
  const selection = selecting ? selected.filter((c) => sessions(c).length) : [];
  const assignments = selection.flatMap((c) => sessions(c).map((s) => ({ ...s, cycle: c.cycle })));
  const select = (cell: Cell, range: boolean) => {
    onSelectingChange(true);
    let next = [cell];
    if (range && anchor) {
      const a = cycles.findIndex((c) => c.key === anchor.cycle),
        b = cycles.findIndex((c) => c.key === cell.cycle);
      const x = rows.findIndex((r) => r.track === anchor.track && r.title === anchor.title),
        y = rows.findIndex((r) => r.track === cell.track && r.title === cell.title);
      if (a >= 0 && b >= 0 && x >= 0 && y >= 0)
        next = rows
          .slice(Math.min(x, y), Math.max(x, y) + 1)
          .flatMap((r) =>
            cycles.slice(Math.min(a, b), Math.max(a, b) + 1).map((c) => ({ ...r, cycle: c.key })),
          );
    }
    setSelected((s) =>
      range
        ? [...new Map([...s, ...next].map((c) => [cellKey(c), c])).values()]
        : s.some((c) => cellKey(c) === cellKey(cell))
          ? s.filter((c) => cellKey(c) !== cellKey(cell))
          : [...s, cell],
    );
    setAnchor(cell);
  };
  const prepare = () => {
    try {
      let next = model;
      if (!assignments.length) throw Error("Select one or more populated cells.");
      for (const s of assignments) {
        if (operation === "remove") {
          const c = cycles.find((c) => c.key === s.cycle)!;
          const current = sourceDays(next, c)
            .find((d) => d.index === s.day)
            ?.sessions.find((a) =>
              s.ruleKey ? a.ruleKey === s.ruleKey && a.trackKey === s.trackKey : a.key === s.key,
            );
          if (!current)
            throw Error("Selected assignment changed. Review the selection before removing.");
          next = editStructuralModel(next, basis, {
            kind: "removeSession",
            preserveReuse: true,
            instance: s.cycle,
            day: s.day,
            assignment: current.key,
            scope: "instance",
          });
        } else {
          const target = cycles.find((c) => c.key === destination);
          if (!target) throw Error("Choose a destination microcycle.");
          if (assignments.some((a) => a.cycle === target.key))
            throw Error("Choose a destination outside the selected source cycles.");
          const tracks = model.tracks.filter(
            (t) =>
              t.scopeCycleKey === target.cycleKey &&
              trackIdentity(model, t.key) === trackIdentity(model, s.trackKey),
          );
          if (tracks.length !== 1)
            throw Error(
              "Destination must have exactly one explicitly matching track for " + s.track + ".",
            );
          next = editStructuralModel(next, basis, {
            kind: "copySession",
            preserveReuse: true,
            instance: target.key,
            source: s.cycle,
            day: s.day,
            assignment: s.key,
            track: tracks[0].key,
            scope: "instance",
          });
        }
      }
      setPreview(next);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to preview selected cells.");
      setPreview(undefined);
    }
  };
  const close = () => {
    setBulk(false);
    setPreview(undefined);
    setError("");
  };
  return (
    <Stack gap="1.5" minW="0">
      <Flex justify="space-between" align="center" gap="2" wrap="wrap">
        <Text fontSize="xs" color="fg.muted">
          {selecting
            ? "Select populated cells. Shift-click to select a range."
            : "Select a phase or cycle header to drill down. Shift-click cells to select a range."}
        </Text>
        {selecting && (
          <Button size="sm" variant="outline" onClick={() => onSelectingChange(false)}>
            Done selecting
          </Button>
        )}
      </Flex>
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
        borderWidth="1px"
        borderRadius="md"
        tabIndex={0}
        role="region"
        aria-label="Draft program matrix"
        minW="0"
      >
        <Table.Root size="sm" minW={210 + visible.length * 110 + "px"} tableLayout="fixed">
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeader w="210px" rowSpan={2} p="2" fontSize="xs">
                Training sessions
              </Table.ColumnHeader>
              {visible.map((c, i) => {
                if (i && visible[i - 1].parentKey === c.parentKey) return null;
                const group = visible.slice(i).findIndex((x) => x.parentKey !== c.parentKey);
                const phase = model.instances.find((p) => p.key === c.parentKey);
                const color = phaseBandColor(phaseOrder, c.parentKey ?? "unassigned");
                return (
                  <Table.ColumnHeader
                    key={c.key}
                    colSpan={group < 0 ? visible.length - i : group}
                    px="0.5"
                    py="1"
                  >
                    <Button
                      size="xs"
                      w="full"
                      minW="0"
                      h="auto"
                      minH={{ base: "11", md: "7" }}
                      px="1"
                      py="1"
                      whiteSpace="normal"
                      overflowWrap="anywhere"
                      lineHeight="short"
                      bg={{ base: color.light, _dark: color.dark }}
                      color="fg.onTrack"
                      variant="plain"
                      _hover={{ filter: "brightness(1.13)" }}
                      onClick={() => (phase ? onPhase(phase.key) : onCycle(c.key))}
                    >
                      {phase ? instanceName(model, phase) : "Microcycles"} ▾
                    </Button>
                  </Table.ColumnHeader>
                );
              })}
            </Table.Row>
            <Table.Row>
              {visible.map((c) => (
                <Table.ColumnHeader key={c.key} px="0.5" pt="0" pb="1">
                  <Button
                    size="xs"
                    variant="plain"
                    bg="bg.inset"
                    color="fg"
                    w="full"
                    h="auto"
                    minH={{ base: "11", md: "10" }}
                    p="1"
                    onClick={() => onCycle(c.key)}
                    aria-label={
                      "Cycle " +
                      (cycles.indexOf(c) + 1) +
                      " · " +
                      (c.endRelativeDayExclusive - c.startRelativeDay) +
                      " days"
                    }
                  >
                    <Stack gap="0" minW="0">
                      <Text>Cycle {cycles.indexOf(c) + 1}</Text>
                      <Text fontSize="xs" fontWeight="normal" color="fg.muted" lineHeight="short">
                        {civilOffset(basis.startLocalDate, c.startRelativeDay - 1)} ·{" "}
                        {c.endRelativeDayExclusive - c.startRelativeDay} days
                      </Text>
                    </Stack>
                  </Button>
                </Table.ColumnHeader>
              ))}
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {trackNames.flatMap((track) => {
              const color = canonicalTrackColor(model, palette, track, name(track));
              const matching = cycles.filter((c) =>
                model.tracks.some(
                  (t) => t.scopeCycleKey === c.cycleKey && trackIdentity(model, t.key) === track,
                ),
              );
              const target = matching.find((c) => c.key === activeCycle) ?? matching[0];
              const t = model.tracks.find(
                (t) =>
                  t.scopeCycleKey === target?.cycleKey && trackIdentity(model, t.key) === track,
              );
              return [
                <Table.Row key={track} data-track-color={color.id}>
                  <Table.Cell colSpan={visible.length + 1} bg="bg.subtle" px="2" py="0.5">
                    <Flex align="center" gap="2" wrap="wrap">
                      <Box
                        bg={{ base: color.accent, _dark: color.darkAccent }}
                        boxSize="2"
                        borderRadius="sm"
                      />
                      <Button
                        size="xs"
                        variant="ghost"
                        px="1"
                        h={{ base: "11", md: "6" }}
                        minH={{ base: "11", md: "6" }}
                        disabled={
                          locked ||
                          (!t && !model.planning?.trainingTracks?.some((x) => x.key === track))
                        }
                        onClick={() =>
                          model.planning?.trainingTracks?.some((x) => x.key === track)
                            ? onProgramTrack(track)
                            : target && t && onTrack(target.key, t.key)
                        }
                      >
                        {name(track)}
                      </Button>
                      {track !== "unassigned" &&
                        !model.planning?.trainingTracks?.some((x) => x.key === track) && (
                          <Text fontSize="2xs" color="fg.muted">
                            Pattern-local
                          </Text>
                        )}
                      {target && (
                        <Button
                          size="xs"
                          variant="ghost"
                          colorPalette="teal"
                          h={{ base: "11", md: "6" }}
                          minH={{ base: "11", md: "6" }}
                          onClick={() => onCycle(target.key)}
                        >
                          + Add session
                        </Button>
                      )}
                    </Flex>
                  </Table.Cell>
                </Table.Row>,
                ...rows
                  .filter((r) => r.track === track)
                  .map((r) => (
                    <Table.Row key={JSON.stringify(r)}>
                      <Table.Cell fontSize="sm" overflowWrap="anywhere" px="2" py="1">
                        {r.title}
                      </Table.Cell>
                      {visible.map((c) => {
                        const cell = { ...r, cycle: c.key },
                          ss = sessions(cell),
                          checked = selection.some((x) => cellKey(x) === cellKey(cell));
                        return (
                          <Table.Cell key={c.key} p="0.5" textAlign="center">
                            <Button
                              size="xs"
                              w="full"
                              variant="ghost"
                              h={{ base: "11", md: "7" }}
                              minH={{ base: "11", md: "7" }}
                              bg={
                                ss.length
                                  ? { base: color.light, _dark: color.dark }
                                  : "bg.emptyCell"
                              }
                              color={ss.length ? "fg.onTrack" : "fg"}
                              borderColor={checked ? "focusRing" : "border"}
                              borderWidth={checked ? "2px" : "0"}
                              aria-label={
                                r.title +
                                ", Cycle " +
                                (cycles.indexOf(c) + 1) +
                                ", " +
                                ss.length +
                                " assignments"
                              }
                              aria-pressed={checked}
                              onClick={(e) => {
                                if (
                                  !locked &&
                                  (selecting || e.shiftKey || e.ctrlKey || e.metaKey)
                                ) {
                                  if (ss.length) select(cell, e.shiftKey);
                                } else onCycle(c.key, ss[0]?.day);
                              }}
                            >
                              {ss.length || "+"}
                            </Button>
                          </Table.Cell>
                        );
                      })}
                    </Table.Row>
                  )),
              ];
            })}
            <Table.Row>
              <Table.Cell fontWeight="semibold" px="2" py="1.5">
                Total assignments
              </Table.Cell>
              {visible.map((c) => (
                <Table.Cell key={c.key} textAlign="center" py="1.5" fontWeight="semibold">
                  {data[cycles.indexOf(c)].length}
                </Table.Cell>
              ))}
            </Table.Row>
          </Table.Body>
        </Table.Root>
      </Box>
      <Flex gap="2" wrap="wrap" align="center">
        <Button
          size="sm"
          colorPalette="teal"
          variant="ghost"
          disabled={locked || !cycles.length}
          onClick={onAddTrack}
        >
          + Add training track
        </Button>
        <Box flex="1" />
        {!selecting && (
          <Text fontSize="sm" color="fg.muted">
            {cycles.length} microcycles ·{" "}
            {new Set(cycles.map((c) => c.parentKey).filter(Boolean)).size} mesocycles
          </Text>
        )}
        {!!selection.length && (
          <>
            <Text fontSize="sm">{selection.length} selected cells</Text>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setSelected([]);
                setAnchor(undefined);
              }}
            >
              Clear selection
            </Button>
            <Button
              size="sm"
              colorPalette="teal"
              disabled={locked}
              onClick={() => {
                setBulk(true);
                setDestination("");
                setError("");
                setPreview(undefined);
              }}
            >
              Edit {selection.length} selected cells
            </Button>
          </>
        )}
      </Flex>
      {bulk && (
        <Drawer.Root
          open
          placement="end"
          size="md"
          onOpenChange={(e) => {
            if (!e.open) close();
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
                data-bulk-edit-drawer
                maxW={{ base: "100vw", md: "520px" }}
                bg="bg.panel"
                borderStartWidth="1px"
              >
                <Drawer.Header borderBottomWidth="1px">
                  <Drawer.Title>
                    {preview ? "Review bulk impact" : "Edit selected cells"}
                  </Drawer.Title>
                  <Drawer.CloseTrigger asChild>
                    <Button size="xs" variant="ghost" aria-label="Close bulk editor">
                      ×
                    </Button>
                  </Drawer.CloseTrigger>
                </Drawer.Header>
                <Drawer.Body py="5" overflowY="auto">
                  <Stack gap="3">
                    <Text>
                      {selection.length} selected cells · {assignments.length} assignments
                    </Text>
                    {selection.map((c) => (
                      <Text fontSize="sm" key={cellKey(c)}>
                        {c.title} · Cycle {cycles.findIndex((x) => x.key === c.cycle) + 1} ·{" "}
                        {sessions(c).length} assignments
                      </Text>
                    ))}
                    {!preview ? (
                      <>
                        <FormField>
                          Bulk operation
                          <NativeSelect.Root>
                            <NativeSelect.Field
                              value={operation}
                              onChange={(e) => setOperation(e.target.value)}
                            >
                              <option value="copy">Copy placements</option>
                              <option value="remove">Remove placements</option>
                            </NativeSelect.Field>
                            <NativeSelect.Indicator />
                          </NativeSelect.Root>
                        </FormField>
                        {operation === "copy" && (
                          <FormField>
                            Destination
                            <NativeSelect.Root>
                              <NativeSelect.Field
                                value={destination}
                                onChange={(e) => setDestination(e.target.value)}
                              >
                                <option value="">Choose cycle</option>
                                {cycles
                                  .filter(
                                    (c) =>
                                      instanceEditable(c, basis) &&
                                      !selection.some((s) => s.cycle === c.key),
                                  )
                                  .map((c) => (
                                    <option value={c.key} key={c.key}>
                                      Cycle {cycles.indexOf(c) + 1} ·{" "}
                                      {civilOffset(basis.startLocalDate, c.startRelativeDay - 1)}
                                    </option>
                                  ))}
                              </NativeSelect.Field>
                              <NativeSelect.Indicator />
                            </NativeSelect.Root>
                          </FormField>
                        )}
                        <Notice>
                          {operation === "copy"
                            ? "Copies append to the same relative days and matching tracks in the destination. Only the selected destination cycle changes, even if it shares a pattern."
                            : "Only the selected cycle instances change. Other repeats keep their placements."}
                        </Notice>
                      </>
                    ) : (
                      <Notice>
                        {operation === "copy" ? "Append" : "Remove"} {assignments.length}{" "}
                        assignments. Existing publication and historical results are unchanged.
                      </Notice>
                    )}
                    {error && <Notice role="alert">{error}</Notice>}
                  </Stack>
                </Drawer.Body>
                <Drawer.Footer borderTopWidth="1px" bg="bg.chrome">
                  <Button variant="outline" onClick={preview ? () => setPreview(undefined) : close}>
                    {preview ? "Back" : "Cancel"}
                  </Button>
                  <Button
                    colorPalette={operation === "remove" ? "red" : "teal"}
                    onClick={
                      preview
                        ? () => {
                            onChange(preview);
                            setSelected([]);
                            setAnchor(undefined);
                            close();
                          }
                        : prepare
                    }
                  >
                    {preview
                      ? "Apply to draft"
                      : operation === "copy"
                        ? "Preview copy"
                        : "Preview removal"}
                  </Button>
                </Drawer.Footer>
              </Drawer.Content>
            </Drawer.Positioner>
          </Portal>
        </Drawer.Root>
      )}
    </Stack>
  );
};
